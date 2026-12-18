import { describe, expect, it } from 'vitest'
import {
  resolveChatAutoScrollState,
  resolveInitialChatAutoScrollMode,
  shouldAllowHistoryLoadOnScroll,
  shouldCompensateTranscriptRowResize,
  shouldCompleteInitialScrollToBottom
} from '../../src/renderer/src/components/chat/chat-scroll-policy'

describe('MessageList historical conversation scroll-to-latest policy', () => {
  it('enables bottom-follow mode when opening a historical (non-streaming) session', () => {
    const mode = resolveInitialChatAutoScrollMode({
      isOutputting: false,
      hasExplicitTarget: false
    })
    expect(mode).toBe('user')

    // Virtual row expansion while following should not trigger reverse resize compensation
    expect(
      shouldCompensateTranscriptRowResize({
        itemEnd: 400,
        scrollOffset: 900,
        followingOutput: true
      })
    ).toBe(false)

    // Bottom state stays true right after initial scroll settles
    const settled = resolveChatAutoScrollState({
      mode,
      distanceToBottom: 0,
      bottomThreshold: 24,
      previousOffset: 0,
      currentOffset: 1200,
      correctionEpsilon: 2,
      isProgrammatic: true,
      isOutputting: false
    })
    expect(settled).toEqual({ mode: 'user', isAtBottom: true })
  })

  it('uses stream mode for outputting sessions and off mode for explicit jump targets', () => {
    expect(resolveInitialChatAutoScrollMode({ isOutputting: true, hasExplicitTarget: false })).toBe(
      'stream'
    )
    expect(resolveInitialChatAutoScrollMode({ isOutputting: false, hasExplicitTarget: true })).toBe(
      'off'
    )
    expect(resolveInitialChatAutoScrollMode({ isOutputting: true, hasExplicitTarget: true })).toBe(
      'off'
    )
  })

  it('waits for visible rows and the latest tail window before completing initial scroll', () => {
    // Still awaiting renderable rows
    expect(
      shouldCompleteInitialScrollToBottom({
        activeSessionId: 's1',
        pendingSessionId: 's1',
        rowCount: 0,
        loadedRangeEnd: 30,
        totalMessageCount: 30,
        hasExplicitTarget: false
      })
    ).toBe(false)

    // Stale older window resident in memory while latest tail is still loading
    expect(
      shouldCompleteInitialScrollToBottom({
        activeSessionId: 's1',
        pendingSessionId: 's1',
        rowCount: 30,
        loadedRangeEnd: 30,
        totalMessageCount: 100,
        hasExplicitTarget: false
      })
    ).toBe(false)

    // Latest tail window arrived
    expect(
      shouldCompleteInitialScrollToBottom({
        activeSessionId: 's1',
        pendingSessionId: 's1',
        rowCount: 30,
        loadedRangeEnd: 100,
        totalMessageCount: 100,
        hasExplicitTarget: false
      })
    ).toBe(true)

    // Explicit target jump must suppress initial scroll-to-bottom
    expect(
      shouldCompleteInitialScrollToBottom({
        activeSessionId: 's1',
        pendingSessionId: 's1',
        rowCount: 30,
        loadedRangeEnd: 100,
        totalMessageCount: 100,
        hasExplicitTarget: true
      })
    ).toBe(false)
  })

  it('blocks history pagination triggers during initial or programmatic scroll', () => {
    expect(
      shouldAllowHistoryLoadOnScroll({ isProgrammatic: true, isInitialScrollPending: false })
    ).toBe(false)
    expect(
      shouldAllowHistoryLoadOnScroll({ isProgrammatic: false, isInitialScrollPending: true })
    ).toBe(false)
    expect(
      shouldAllowHistoryLoadOnScroll({ isProgrammatic: false, isInitialScrollPending: false })
    ).toBe(true)
  })

  it('immediately yields bottom-follow mode when the user manually scrolls up', () => {
    const next = resolveChatAutoScrollState({
      mode: 'user',
      distanceToBottom: 240,
      bottomThreshold: 24,
      previousOffset: 1200,
      currentOffset: 960,
      correctionEpsilon: 2,
      isProgrammatic: false,
      isOutputting: false
    })
    expect(next).toEqual({ mode: 'off', isAtBottom: false })
  })

  it('keeps bottom-follow mode when scrollHeight shrinks and browser clamps scrollTop at bottom', () => {
    const next = resolveChatAutoScrollState({
      mode: 'user',
      distanceToBottom: 0,
      bottomThreshold: 24,
      previousOffset: 1800,
      currentOffset: 1400,
      correctionEpsilon: 2,
      isProgrammatic: false,
      isOutputting: false
    })
    expect(next).toEqual({ mode: 'user', isAtBottom: true })
  })

  it('completes initial scroll after tail load settles even if DB message_count is stale', () => {
    expect(
      shouldCompleteInitialScrollToBottom({
        activeSessionId: 's2',
        pendingSessionId: 's2',
        rowCount: 18,
        loadedRangeEnd: 18,
        totalMessageCount: 25,
        hasExplicitTarget: false,
        tailLoadSettled: false
      })
    ).toBe(false)

    expect(
      shouldCompleteInitialScrollToBottom({
        activeSessionId: 's2',
        pendingSessionId: 's2',
        rowCount: 18,
        loadedRangeEnd: 18,
        totalMessageCount: 25,
        hasExplicitTarget: false,
        tailLoadSettled: true
      })
    ).toBe(true)
  })
})
