import { describe, expect, it } from 'vitest'
import {
  SessionScrollCache,
  isPinnedToBottom,
  resolveSessionScrollRestoreAction,
  shouldMarkUnseenNewContent
} from '../../src/renderer/src/lib/smart-scroll-controller'

describe('WP-UI-D4 streaming smart-scroll contract', () => {
  it('detects pinned bottom state against threshold', () => {
    expect(isPinnedToBottom(0, 48)).toBe(true)
    expect(isPinnedToBottom(48, 48)).toBe(true)
    expect(isPinnedToBottom(49, 48)).toBe(false)
    expect(isPinnedToBottom(-4, 48)).toBe(true)
  })

  it('marks unseen new content only when unpinned and content grows or new messages arrive', () => {
    expect(
      shouldMarkUnseenNewContent({
        isAtBottom: true,
        isOutputting: true,
        previousMessageCount: 4,
        nextMessageCount: 5,
        previousTailSignature: 'a',
        nextTailSignature: 'b'
      })
    ).toBe(false)

    expect(
      shouldMarkUnseenNewContent({
        isAtBottom: false,
        isOutputting: true,
        previousMessageCount: 4,
        nextMessageCount: 4,
        previousTailSignature: 'len:120',
        nextTailSignature: 'len:180'
      })
    ).toBe(true)

    expect(
      shouldMarkUnseenNewContent({
        isAtBottom: false,
        isOutputting: false,
        previousMessageCount: 4,
        nextMessageCount: 5,
        previousTailSignature: 'a',
        nextTailSignature: 'b'
      })
    ).toBe(true)

    expect(
      shouldMarkUnseenNewContent({
        isAtBottom: false,
        isOutputting: false,
        previousMessageCount: 4,
        nextMessageCount: 4,
        previousTailSignature: 'a',
        nextTailSignature: 'a'
      })
    ).toBe(false)
  })

  it('caches and restores per-session scroll position or bottom pin state with LRU eviction', () => {
    const cache = new SessionScrollCache(2)
    cache.save('s1', { scrollTop: 420, wasAtBottom: false })
    cache.save('s2', { scrollTop: 900, wasAtBottom: true })

    expect(resolveSessionScrollRestoreAction(cache.get('s1'))).toEqual({
      type: 'restore-offset',
      scrollTop: 420
    })
    expect(resolveSessionScrollRestoreAction(cache.get('s2'))).toEqual({
      type: 'scroll-to-bottom'
    })
    expect(resolveSessionScrollRestoreAction(cache.get('missing'))).toEqual({
      type: 'scroll-to-bottom'
    })

    cache.save('s3', { scrollTop: 150, wasAtBottom: false })
    expect(cache.size()).toBe(2)
    expect(cache.get('s1')).toBeNull()
    expect(resolveSessionScrollRestoreAction(cache.get('s3'))).toEqual({
      type: 'restore-offset',
      scrollTop: 150
    })
  })
})
