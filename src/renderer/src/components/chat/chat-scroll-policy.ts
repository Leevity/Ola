export function shouldCompensateTranscriptRowResize({
  itemEnd,
  scrollOffset,
  followingOutput
}: {
  itemEnd: number
  scrollOffset: number
  followingOutput: boolean
}): boolean {
  return !followingOutput && itemEnd < scrollOffset
}

export function preserveViewportOffsetAfterPrepend({
  previousScrollTop,
  previousScrollHeight,
  nextScrollHeight
}: {
  previousScrollTop: number
  previousScrollHeight: number
  nextScrollHeight: number
}): number {
  return Math.max(0, previousScrollTop + nextScrollHeight - previousScrollHeight)
}

export type ChatAutoScrollMode = 'off' | 'user' | 'stream'

export function resolveInitialChatAutoScrollMode({
  isOutputting,
  hasExplicitTarget
}: {
  isOutputting: boolean
  hasExplicitTarget: boolean
}): ChatAutoScrollMode {
  if (hasExplicitTarget) return 'off'
  return isOutputting ? 'stream' : 'user'
}

export function shouldCompleteInitialScrollToBottom({
  activeSessionId,
  pendingSessionId,
  rowCount,
  loadedRangeEnd,
  totalMessageCount,
  hasExplicitTarget,
  tailLoadSettled = false
}: {
  activeSessionId: string | null | undefined
  pendingSessionId: string | null | undefined
  rowCount: number
  loadedRangeEnd: number
  totalMessageCount: number
  hasExplicitTarget: boolean
  tailLoadSettled?: boolean
}): boolean {
  if (!activeSessionId || pendingSessionId !== activeSessionId) return false
  if (hasExplicitTarget) return false
  if (rowCount <= 0) return false
  if (!tailLoadSettled && totalMessageCount > 0 && loadedRangeEnd < totalMessageCount) return false
  return true
}

export function shouldAllowHistoryLoadOnScroll({
  isProgrammatic,
  isInitialScrollPending
}: {
  isProgrammatic: boolean
  isInitialScrollPending: boolean
}): boolean {
  return !isProgrammatic && !isInitialScrollPending
}

export function resolveChatAutoScrollState(input: {
  mode: ChatAutoScrollMode
  distanceToBottom: number
  bottomThreshold: number
  previousOffset: number
  currentOffset: number
  correctionEpsilon: number
  isProgrammatic: boolean
  isOutputting: boolean
}): { mode: ChatAutoScrollMode; isAtBottom: boolean } {
  // When scrollHeight shrinks (e.g. virtualizer row measurement or turnSpacerHeight shrink),
  // the browser clamps scrollTop downward while distanceToBottom remains ~0. Only treat a
  // decreasing scrollTop as a user scroll-up when the viewport actually moved away from bottom.
  const movedAwayFromBottom = input.distanceToBottom > input.correctionEpsilon
  const scrolledUp =
    movedAwayFromBottom && input.currentOffset < input.previousOffset - input.correctionEpsilon
  const scrolledDown = input.currentOffset > input.previousOffset
  if (scrolledUp && !input.isProgrammatic) return { mode: 'off', isAtBottom: false }

  let mode = input.mode
  if (
    input.distanceToBottom <= input.correctionEpsilon &&
    mode === 'off' &&
    scrolledDown &&
    !input.isProgrammatic
  ) {
    mode = input.isOutputting ? 'stream' : 'user'
  }
  const physicallyAtBottom = input.distanceToBottom <= input.bottomThreshold
  return {
    mode,
    isAtBottom: mode !== 'off' && (physicallyAtBottom || (input.isOutputting && mode === 'stream'))
  }
}
