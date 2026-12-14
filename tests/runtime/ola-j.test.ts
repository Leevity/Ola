import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  RESUME_POINT_KEY_PREFIX,
  clearResumePoint,
  getResumePoint,
  getResumePointStorageKey,
  isResumePointDefinitivelyDeleted,
  setResumePoint,
  subscribeResumePoint,
  undoResumePointOverwrite
} from '../../src/renderer/src/lib/resume-point'

class MockWindow extends EventTarget {
  localStorage: Storage
  shouldThrowOnWrite = false

  constructor(backing: Map<string, string>) {
    super()
    const throwCheck = (): void => {
      if (this.shouldThrowOnWrite) {
        throw new Error('QuotaExceededError')
      }
    }
    this.localStorage = {
      get length() {
        return backing.size
      },
      clear: () => backing.clear(),
      getItem: (key: string) => backing.get(key) ?? null,
      key: (index: number) => [...backing.keys()][index] ?? null,
      removeItem: (key: string) => {
        throwCheck()
        backing.delete(key)
      },
      setItem: (key: string, value: string) => {
        throwCheck()
        backing.set(key, value)
      }
    }
  }
}

describe('Task J manual resume point', () => {
  const originalWindow = globalThis.window
  const originalCustomEvent = globalThis.CustomEvent
  let backing: Map<string, string>
  let mockWin: MockWindow

  beforeEach(() => {
    backing = new Map()
    mockWin = new MockWindow(backing)
    Object.defineProperty(globalThis, 'window', {
      value: mockWin,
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

  it('persists one resume point per workspace/session without storing message bodies', () => {
    const key = getResumePointStorageKey('ws-1', 'sess-1')
    expect(key).toBe(`${RESUME_POINT_KEY_PREFIX}["ws-1","sess-1"]`)

    const res = setResumePoint('ws-1', 'sess-1', 'msg-42', 5000)
    expect(res.ok).toBe(true)
    expect(getResumePoint('ws-1', 'sess-1')).toEqual({
      v: 1,
      workspaceId: 'ws-1',
      sessionId: 'sess-1',
      messageId: 'msg-42',
      updatedAt: 5000
    })

    const raw = backing.get(key)
    expect(raw).toBeDefined()
    expect(Object.keys(JSON.parse(raw!))).toEqual([
      'v',
      'workspaceId',
      'sessionId',
      'messageId',
      'updatedAt'
    ])
    expect(getResumePoint('ws-2', 'sess-1')).toBeNull()
  })

  it('supports versioned undo on overwrite and refuses stale undo', () => {
    const first = setResumePoint('ws-1', 'sess-1', 'msg-1', 100)
    expect(first.ok).toBe(true)

    const second = setResumePoint('ws-1', 'sess-1', 'msg-2', 100) // monotonic bump -> 101
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.point.updatedAt).toBe(101)
    expect(second.previous?.messageId).toBe('msg-1')

    // Another window overwrites with msg-3 -> undo of second must be rejected
    setResumePoint('ws-1', 'sess-1', 'msg-3', 200)
    const staleUndo = undoResumePointOverwrite({
      workspaceId: 'ws-1',
      sessionId: 'sess-1',
      expectedUpdatedAt: second.point.updatedAt,
      expectedMessageId: second.point.messageId,
      previous: second.previous
    })
    expect(staleUndo).toEqual({ ok: false, reason: 'stale_version' })
    expect(getResumePoint('ws-1', 'sess-1')?.messageId).toBe('msg-3')

    // Valid undo matches current version
    const current = getResumePoint('ws-1', 'sess-1')!
    const validUndo = undoResumePointOverwrite({
      workspaceId: 'ws-1',
      sessionId: 'sess-1',
      expectedUpdatedAt: current.updatedAt,
      expectedMessageId: current.messageId,
      previous: first.ok ? first.point : null
    })
    expect(validUndo.ok).toBe(true)
    expect(getResumePoint('ws-1', 'sess-1')?.messageId).toBe('msg-1')
  })

  it('distinguishes definitively deleted messages from unloaded or paginated slices', () => {
    // Unloaded -> must NOT mark deleted
    expect(
      isResumePointDefinitivelyDeleted({
        messageId: 'msg-1',
        sessionLoaded: false,
        loadedRangeStart: 0,
        loadedMessageIds: new Set(),
        totalMessageCount: 50
      })
    ).toBe(false)

    // Paginated window (loadedRangeStart > 0) -> must NOT mark deleted
    expect(
      isResumePointDefinitivelyDeleted({
        messageId: 'msg-1',
        sessionLoaded: true,
        loadedRangeStart: 20,
        loadedMessageIds: new Set(['msg-21', 'msg-22']),
        totalMessageCount: 22
      })
    ).toBe(false)

    // Fully loaded from 0 and missing -> definitively deleted
    expect(
      isResumePointDefinitivelyDeleted({
        messageId: 'msg-1',
        sessionLoaded: true,
        loadedRangeStart: 0,
        loadedMessageIds: new Set(['msg-2', 'msg-3']),
        totalMessageCount: 2
      })
    ).toBe(true)
  })

  it('syncs cross-window storage events and reports storage write failures safely', () => {
    const listener = vi.fn()
    const unsub = subscribeResumePoint('ws-1', 'sess-1', listener)

    const key = getResumePointStorageKey('ws-1', 'sess-1')
    backing.set(
      key,
      JSON.stringify({
        v: 1,
        workspaceId: 'ws-1',
        sessionId: 'sess-1',
        messageId: 'msg-9',
        updatedAt: 999
      })
    )
    const storageEvent = new Event('storage') as StorageEvent
    Object.defineProperty(storageEvent, 'key', { value: key })
    window.dispatchEvent(storageEvent)
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: 'msg-9', updatedAt: 999 })
    )

    mockWin.shouldThrowOnWrite = true
    const writeErr = setResumePoint('ws-1', 'sess-1', 'msg-10', 1000)
    expect(writeErr.ok).toBe(false)
    const clearErr = clearResumePoint('ws-1', 'sess-1')
    expect(clearErr.ok).toBe(false)

    unsub()
  })
})
