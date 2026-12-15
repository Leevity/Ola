import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createHistorySearchController,
  mergeSessionAndHistoryResults,
  splitHighlightSegments,
  type HistoryHit
} from '../../src/renderer/src/lib/history-search'
import {
  MESSAGE_TARGET_ACK_TIMEOUT_MS,
  createTargetNonce,
  publishDetachedMessageTarget,
  subscribeDetachedMessageTarget,
  useMessageTargetStore,
  type Target
} from '../../src/renderer/src/stores/message-target-store'

class FakeBroadcastChannel {
  private static peers = new Map<string, Set<FakeBroadcastChannel>>()
  private listeners = new Set<(event: MessageEvent<unknown>) => void>()
  readonly name: string

  constructor(name: string) {
    this.name = name
    const group = FakeBroadcastChannel.peers.get(name) ?? new Set()
    group.add(this)
    FakeBroadcastChannel.peers.set(name, group)
  }

  addEventListener(_type: string, listener: (event: MessageEvent<unknown>) => void): void {
    this.listeners.add(listener)
  }

  removeEventListener(_type: string, listener: (event: MessageEvent<unknown>) => void): void {
    this.listeners.delete(listener)
  }

  postMessage(data: unknown): void {
    const group = FakeBroadcastChannel.peers.get(this.name)
    if (!group) return
    for (const peer of group) {
      if (peer === this) continue
      const event = { data } as MessageEvent<unknown>
      for (const listener of peer.listeners) {
        listener(event)
      }
    }
  }

  close(): void {
    this.listeners.clear()
    FakeBroadcastChannel.peers.get(this.name)?.delete(this)
  }

  static reset(): void {
    FakeBroadcastChannel.peers.clear()
  }
}

describe('Task E unified command palette history search & message target locator', () => {
  afterEach(() => {
    vi.useRealTimers()
    FakeBroadcastChannel.reset()
    useMessageTargetStore.getState().clear()
  })

  it('debounces 200ms, drops out-of-order responses and errors, and queues latest query', async () => {
    vi.useFakeTimers()
    let open = true
    let activeWorkspace = 'ws-a'
    const results: HistoryHit[][] = []
    const errors: unknown[] = []
    const loadingStates: boolean[] = []

    let resolveFirst!: (hits: HistoryHit[]) => void
    let rejectSecond!: (err: Error) => void
    let callCount = 0

    const searchFn = vi.fn(() => {
      callCount += 1
      if (callCount === 1) {
        return new Promise<HistoryHit[]>((resolve) => {
          resolveFirst = resolve
        })
      }
      if (callCount === 2) {
        return new Promise<HistoryHit[]>((_resolve, reject) => {
          rejectSecond = reject
        })
      }
      return Promise.resolve([{ session_id: 's-3', snippet: 'final hit', message_id: 'm-3' }])
    })

    const controller = createHistorySearchController({
      searchFn,
      stillOpenIn: (ws) => open && activeWorkspace === ws,
      onLoadingChange: (loading) => loadingStates.push(loading),
      onResults: (hits) => results.push(hits),
      onError: (err) => errors.push(err)
    })

    controller.schedule('ws-a', 'first')
    vi.advanceTimersByTime(199)
    expect(searchFn).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(searchFn).toHaveBeenCalledTimes(1)

    // Schedule a second query while first is still in flight
    controller.schedule('ws-a', 'second')
    vi.advanceTimersByTime(200)
    expect(searchFn).toHaveBeenCalledTimes(1)

    // Stale first response settles after second query was scheduled -> must be ignored
    resolveFirst([{ session_id: 's-1', snippet: 'stale hit', message_id: 'm-1' }])
    await vi.advanceTimersByTimeAsync(0)
    expect(results).toEqual([])

    // Queued second query runs now; schedule third before it finishes
    expect(searchFn).toHaveBeenCalledTimes(2)
    controller.schedule('ws-a', 'third')
    await vi.advanceTimersByTimeAsync(200)

    // Stale second error must be ignored because third query bumped seq
    rejectSecond(new Error('stale failure'))
    await vi.advanceTimersByTimeAsync(0)
    expect(errors).toEqual([])

    // Third query settles cleanly
    await vi.advanceTimersByTimeAsync(0)
    expect(results).toEqual([[{ session_id: 's-3', snippet: 'final hit', message_id: 'm-3' }]])

    // Workspace switch cancels pending searches
    activeWorkspace = 'ws-b'
    controller.cancel()
    open = false
    controller.dispose()
    expect(loadingStates.at(-1)).toBe(false)
  })

  it('drops a queued query when a newer query is still debouncing', async () => {
    vi.useFakeTimers()
    let resolveFirst!: (hits: HistoryHit[]) => void
    const searchFn = vi.fn((query: { query: string }) =>
      query.query === 'first'
        ? new Promise<HistoryHit[]>((resolve) => {
            resolveFirst = resolve
          })
        : Promise.resolve([{ session_id: query.query, snippet: query.query }])
    )
    const results: HistoryHit[][] = []
    const controller = createHistorySearchController({
      searchFn,
      stillOpenIn: () => true,
      onLoadingChange: () => {},
      onResults: (hits) => results.push(hits),
      onError: () => {}
    })

    controller.schedule('ws-a', 'first')
    vi.advanceTimersByTime(200)
    controller.schedule('ws-a', 'second')
    vi.advanceTimersByTime(200)
    controller.schedule('ws-a', 'third')
    resolveFirst([])
    await vi.advanceTimersByTimeAsync(0)
    expect(searchFn).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(200)
    expect(searchFn).toHaveBeenCalledTimes(2)
    expect(searchFn.mock.calls[1][0].query).toBe('third')
    expect(results).toEqual([[{ session_id: 'third', snippet: 'third' }]])
    controller.dispose()
  })

  it('merges title and body hits by sessionId and produces plain text highlight segments', () => {
    const merged = mergeSessionAndHistoryResults({
      activeSessionId: 's-active',
      query: 'alpha',
      sessions: [
        {
          id: 's-title-and-body',
          title: 'Alpha plan',
          mode: 'execute',
          updatedAt: 10,
          messageCount: 5
        },
        {
          id: 's-body-only',
          title: 'Unrelated title',
          mode: 'chat',
          updatedAt: 9,
          messageCount: 20
        },
        { id: 's-title-only', title: 'Alpha notes', mode: 'clarify', updatedAt: 8, messageCount: 2 }
      ],
      hits: [
        {
          session_id: 's-title-and-body',
          snippet: 'deep alpha match',
          message_id: 'm-10',
          sort_order: 42
        },
        {
          session_id: 's-body-only',
          snippet: 'found alpha beyond 500 chars',
          message_id: 'm-99',
          sort_order: 88
        }
      ]
    })

    expect(merged).toEqual([
      {
        sessionId: 's-title-and-body',
        title: 'Alpha plan',
        mode: 'execute',
        pinned: undefined,
        messageCount: 5,
        snippet: 'deep alpha match',
        messageId: 'm-10',
        sortOrder: 42
      },
      {
        sessionId: 's-title-only',
        title: 'Alpha notes',
        mode: 'clarify',
        pinned: undefined,
        messageCount: 2
      },
      {
        sessionId: 's-body-only',
        title: 'Unrelated title',
        mode: 'chat',
        pinned: undefined,
        messageCount: 20,
        snippet: 'found alpha beyond 500 chars',
        messageId: 'm-99',
        sortOrder: 88
      }
    ])

    expect(splitHighlightSegments('Use <script> Alpha now', 'alpha')).toEqual([
      { text: 'Use <script> ', highlighted: false },
      { text: 'Alpha', highlighted: true },
      { text: ' now', highlighted: false }
    ])
  })

  it('consumes target nonces once and delivers ID-only detached BroadcastChannel targets with 2s timeout', () => {
    vi.useFakeTimers()
    const nonce = createTargetNonce()
    const target: Target = {
      workspaceId: 'local-personal',
      sessionId: 's-1',
      messageId: 'm-42',
      sortOrder: 42,
      nonce
    }

    useMessageTargetStore.getState().request(target)
    expect(useMessageTargetStore.getState().consume('wrong-nonce')).toBeNull()
    expect(useMessageTargetStore.getState().consume(nonce)).toEqual(target)
    expect(useMessageTargetStore.getState().pending).toBeNull()

    // Detached window matching workspace + session receives ID-only payload and sends ack
    const received: Target[] = []
    const onAck = vi.fn()
    const onAckTimeout = vi.fn()

    const unsubscribe = subscribeDetachedMessageTarget({
      workspaceId: 'local-personal',
      sessionId: 's-1',
      onTarget: (item) => received.push(item),
      createChannel: (name) => new FakeBroadcastChannel(name) as unknown as BroadcastChannel
    })

    const cancelPub = publishDetachedMessageTarget(target, {
      onAck,
      onAckTimeout,
      createChannel: (name) => new FakeBroadcastChannel(name) as unknown as BroadcastChannel
    })

    expect(received).toEqual([target])
    expect(onAck).toHaveBeenCalledTimes(1)
    expect(onAckTimeout).not.toHaveBeenCalled()
    cancelPub()
    unsubscribe()

    // Timeout fires after 2s when no matching detached window acknowledges
    const timedOut = vi.fn()
    publishDetachedMessageTarget(
      { ...target, nonce: 'no-receiver' },
      {
        onAckTimeout: timedOut,
        createChannel: (name) => new FakeBroadcastChannel(name) as unknown as BroadcastChannel
      }
    )
    vi.advanceTimersByTime(MESSAGE_TARGET_ACK_TIMEOUT_MS - 1)
    expect(timedOut).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(timedOut).toHaveBeenCalledTimes(1)
  })
})
