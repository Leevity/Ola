import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BOOKMARK_INDEX_BATCH_SIZE,
  filterBookmarkGroups,
  loadWorkspaceBookmarkIndex,
  subscribeWorkspaceBookmarkInvalidation
} from '../../src/renderer/src/lib/bookmark-index'
import {
  CONVERSATION_BOOKMARKS_STORAGE_PREFIX,
  getConversationBookmarks,
  readConversationBookmarksSafe,
  removeConversationBookmark,
  toggleConversationBookmark
} from '../../src/renderer/src/lib/conversation-bookmarks'

class MemoryWindow extends EventTarget {
  localStorage: Storage

  constructor(backing: Map<string, string>) {
    super()
    this.localStorage = {
      get length() {
        return backing.size
      },
      clear: () => backing.clear(),
      getItem: (key: string) => backing.get(key) ?? null,
      key: () => {
        throw new Error('localStorage.key() must not be called to scan all keys')
      },
      removeItem: (key: string) => {
        backing.delete(key)
      },
      setItem: (key: string, value: string) => {
        backing.set(key, value)
      }
    }
  }
}

describe('Task I workspace bookmark index', () => {
  const originalWindow = globalThis.window
  const originalCustomEvent = globalThis.CustomEvent
  let storageMap: Map<string, string>

  beforeEach(() => {
    storageMap = new Map()
    const win = new MemoryWindow(storageMap)
    Object.defineProperty(globalThis, 'window', {
      value: win,
      configurable: true,
      writable: true
    })
    if (typeof globalThis.CustomEvent === 'undefined') {
      Object.defineProperty(globalThis, 'CustomEvent', {
        value: class<T = unknown> extends Event {
          detail: T
          constructor(type: string, init?: { detail?: T }) {
            super(type)
            this.detail = init?.detail as T
          }
        },
        configurable: true,
        writable: true
      })
    }
  })

  afterEach(() => {
    Object.defineProperty(globalThis, 'window', {
      value: originalWindow,
      configurable: true,
      writable: true
    })
    Object.defineProperty(globalThis, 'CustomEvent', {
      value: originalCustomEvent,
      configurable: true,
      writable: true
    })
  })

  it('reads legacy bookmark keys without migration or scanning all localStorage keys', () => {
    storageMap.set(`${CONVERSATION_BOOKMARKS_STORAGE_PREFIX}s-old`, JSON.stringify(['m-2', 'm-1']))
    storageMap.set(`${CONVERSATION_BOOKMARKS_STORAGE_PREFIX}s-new`, JSON.stringify(['m-9']))
    storageMap.set('unrelated:key', '{"foo":"bar"}')

    expect(getConversationBookmarks('s-old')).toEqual(['m-2', 'm-1'])
    expect(storageMap.get(`${CONVERSATION_BOOKMARKS_STORAGE_PREFIX}s-old`)).toBe('["m-2","m-1"]')
  })

  it('batches reads at 40 sessions, groups by updatedAt desc, and keeps same-named sessions separate', async () => {
    const sessions = Array.from({ length: BOOKMARK_INDEX_BATCH_SIZE + 5 }, (_, idx) => ({
      id: `sess-${idx}`,
      workspaceId: 'ws-a',
      title: idx < 2 ? 'Duplicate Title' : `Session ${idx}`,
      updatedAt: 1000 + idx
    }))
    storageMap.set(`${CONVERSATION_BOOKMARKS_STORAGE_PREFIX}sess-0`, JSON.stringify(['m-a', 'm-b']))
    storageMap.set(`${CONVERSATION_BOOKMARKS_STORAGE_PREFIX}sess-1`, JSON.stringify(['m-c']))
    storageMap.set(`${CONVERSATION_BOOKMARKS_STORAGE_PREFIX}sess-44`, JSON.stringify(['m-z']))

    let batchYields = 0
    const result = await loadWorkspaceBookmarkIndex({
      workspaceId: 'ws-a',
      sessions,
      accessibleWorkspaceIds: ['ws-a'],
      getLoadedCompleteMessageIds: () => null, // unloaded -> must NOT mark stale or delete
      yieldBatch: async () => {
        batchYields += 1
      }
    })

    expect(batchYields).toBe(1) // 45 sessions -> 2 batches -> 1 yield
    expect(result.aborted).toBe(false)
    expect(result.groups.map((g) => g.sessionId)).toEqual(['sess-44', 'sess-1', 'sess-0'])
    expect(result.groups[2]?.entries.map((e) => `${e.ref.messageId}#${e.order}`)).toEqual([
      'm-a#1',
      'm-b#2'
    ])
    expect(result.groups.every((g) => g.entries.every((e) => !e.possiblyStale))).toBe(true)

    const filtered = filterBookmarkGroups(result.groups, 'Duplicate')
    expect(filtered.map((g) => g.sessionId)).toEqual(['sess-1', 'sess-0'])
  })

  it('tolerates malformed JSON without wiping data and blocks offline workspaces', async () => {
    storageMap.set(`${CONVERSATION_BOOKMARKS_STORAGE_PREFIX}s-bad`, '{corrupt-json')
    storageMap.set(`${CONVERSATION_BOOKMARKS_STORAGE_PREFIX}s-offline`, JSON.stringify(['m-1']))

    expect(readConversationBookmarksSafe('s-bad')).toEqual({ ids: [], malformed: true })
    expect(storageMap.get(`${CONVERSATION_BOOKMARKS_STORAGE_PREFIX}s-bad`)).toBe('{corrupt-json')

    const offlineResult = await loadWorkspaceBookmarkIndex({
      workspaceId: 'ws-offline',
      sessions: [{ id: 's-offline', workspaceId: 'ws-offline', title: 'Hidden', updatedAt: 100 }],
      accessibleWorkspaceIds: ['local-personal']
    })
    expect(offlineResult.groups).toEqual([])

    const malformedResult = await loadWorkspaceBookmarkIndex({
      workspaceId: 'ws-a',
      sessions: [{ id: 's-bad', workspaceId: 'ws-a', title: 'Corrupt', updatedAt: 100 }],
      accessibleWorkspaceIds: ['ws-a']
    })
    expect(malformedResult.groups).toEqual([])
    expect(malformedResult.malformedSessionIds).toEqual(['s-bad'])
  })

  it('cancels batched loading on workspace switch and refreshes on cross-window storage events', async () => {
    const controller = new AbortController()
    const sessions = Array.from({ length: 45 }, (_, idx) => ({
      id: `sess-${idx}`,
      workspaceId: 'ws-a',
      title: `Session ${idx}`,
      updatedAt: idx
    }))
    storageMap.set(`${CONVERSATION_BOOKMARKS_STORAGE_PREFIX}sess-44`, JSON.stringify(['m-1']))

    const abortedResult = await loadWorkspaceBookmarkIndex({
      workspaceId: 'ws-a',
      sessions,
      signal: controller.signal,
      yieldBatch: async () => {
        controller.abort()
      }
    })
    expect(abortedResult.aborted).toBe(true)
    expect(abortedResult.groups).toEqual([])

    const onInvalidate = vi.fn()
    const unsub = subscribeWorkspaceBookmarkInvalidation({
      sessionIds: new Set(['s-1']),
      onInvalidate
    })

    toggleConversationBookmark('s-1', 'm-1')
    expect(onInvalidate).toHaveBeenCalledTimes(1)

    const storageEvent = new Event('storage') as StorageEvent
    Object.defineProperty(storageEvent, 'key', {
      value: `${CONVERSATION_BOOKMARKS_STORAGE_PREFIX}s-1`
    })
    window.dispatchEvent(storageEvent)
    expect(onInvalidate).toHaveBeenCalledTimes(2)

    const otherEvent = new Event('storage') as StorageEvent
    Object.defineProperty(otherEvent, 'key', {
      value: `${CONVERSATION_BOOKMARKS_STORAGE_PREFIX}other-session`
    })
    window.dispatchEvent(otherEvent)
    expect(onInvalidate).toHaveBeenCalledTimes(2)

    expect(removeConversationBookmark('s-1', 'm-1')).toBe(true)
    expect(getConversationBookmarks('s-1')).toEqual([])
    unsub()
  })
})
