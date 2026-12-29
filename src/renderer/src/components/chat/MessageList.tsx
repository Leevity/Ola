import * as React from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { useShallow } from 'zustand/react/shallow'
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual'
import { ArrowDown } from 'lucide-react'
import type { UnifiedMessage } from '@renderer/lib/api/types'
import { useChatStore } from '@renderer/stores/chat-store'
import { useUIStore } from '@renderer/stores/ui-store'
import { useAgentStore } from '@renderer/stores/agent-store'
import { useTeamStore } from '@renderer/stores/team-store'
import { useRuntimeProjectionStore } from '@renderer/stores/runtime-projection-store'
import { RunStatusLine } from './RunStatusLine'
import { LiveCompressionStatus } from './CompressionStatusMessage'
import { TurnNavigationRail } from './TurnNavigationRail'
import {
  buildChatRenderableMessageMetaFromAnalysis,
  buildTranscriptStaticAnalysis
} from './transcript-utils'
import { buildOrchestrationRuns } from '@renderer/lib/orchestration/build-runs'
import { type EditableUserMessageDraft } from '@renderer/lib/image-attachments'
import { isStreamingPerfEnabled, recordStreamingReactCommit } from '@renderer/lib/streaming-perf'
import { invokeMessagePackBinary } from '@renderer/lib/ipc/messagepack-ipc-client'
import { selectSessionScopedAgentState } from '@renderer/lib/agent/session-scoped-agent-state'
import { getCompactSummaryDisplayText } from '@renderer/lib/agent/context-compression'
import {
  subscribeToConversationNavigation,
  type ConversationNavigationTarget
} from '@renderer/lib/conversation-navigation-events'
import {
  resolveChatAutoScrollState,
  resolveInitialChatAutoScrollMode,
  shouldAllowHistoryLoadOnScroll,
  shouldCompensateTranscriptRowResize,
  shouldCompleteInitialScrollToBottom
} from './chat-scroll-policy'
import {
  resolveSessionScrollRestoreAction,
  sharedSessionScrollCache,
  shouldMarkUnseenNewContent
} from '@renderer/lib/smart-scroll-controller'
import {
  getDistanceToBottom,
  getMessageAnchorCorrection,
  measureRenderedTurnHeight,
  readVisibleMessageAnchor,
  restorePrependScrollOffset,
  VIEWPORT
} from './message-list-viewport'
import { EXECUTION_RESIZE_EVENT } from './CollapsibleHeightPanel'
import { toast } from 'sonner'
import { useMessageListViewport } from './use-message-list-viewport'
import { DB_MESSAGES_LIST_LOCATOR_MSGPACK_CHANNEL } from '../../../../shared/messagepack/binary-ipc'
import {
  subscribeDetachedMessageTarget,
  useMessageTargetStore,
  type Target as MessageTarget
} from '@renderer/stores/message-target-store'

import {
  MessageListEmptyState,
  MessageListLoadingSkeleton,
  modeHints
} from './message-list/MessageListEmptyState'
import {
  buildHiddenAssistantRailSummaryIds,
  buildInlineCompactSummaryState,
  buildMessageLocatorSources,
  LoadOlderMessagesButton,
  MessageListExportView,
  VirtualMessageRow
} from './message-list/MessageListExportView'
import {
  StaticMessageTranscript,
  type StaticMessageTranscriptProps
} from './message-list/StaticMessageTranscript'
import {
  ASSISTANT_RAIL_SCROLL_OFFSET,
  AUTO_SCROLL_BOTTOM_THRESHOLD,
  AUTO_SCROLL_MIN_DELTA,
  type AssistantRailMarkerKind,
  type AssistantReplyRailItem,
  type AssistantReplyRailLayout,
  type AutoScrollMode,
  BOTTOM_SCROLL_CORRECTION_EPSILON,
  collectDuplicatePlanReviewToolUseIds,
  type ConversationJumpTarget,
  countImageBlocks,
  EMPTY_MESSAGE_LOCATOR_ROWS,
  EMPTY_ORCHESTRATION_STATE,
  findPendingAskUserQuestion,
  FOLLOW_BOTTOM_SETTLE_FRAMES,
  getAssistantRailKind,
  getMessageColumnClass,
  getMessageToolUseIds,
  getUserMessageText,
  hasCompleteTailToolExecutionResults,
  hasEmptyAssistantContent,
  INITIAL_SCROLL_SETTLE_FRAMES,
  INITIAL_TAIL_RENDER_COUNT,
  type MessageListRow,
  type MessageLocatorIndexRow,
  type MessageLocatorSource,
  MIN_RENDERABLE_HISTORY_ROWS,
  normalizeLocatorPreview,
  OLDER_MESSAGE_LOAD_SCROLL_THRESHOLD,
  PROGRAMMATIC_SCROLL_GUARD_MS,
  selectMessageListSession,
  selectSessionScopedTeamState,
  STREAMING_AUTO_SCROLL_BOTTOM_THRESHOLD,
  STREAMING_AUTO_SCROLL_POLL_MS,
  TAIL_LIVE_MESSAGE_COUNT,
  TAIL_STATIC_MESSAGE_COUNT,
  TURN_SPACER_MIN_HEIGHT,
  USER_LOCATOR_HIGHLIGHT_MS,
  VIRTUAL_ROW_ESTIMATED_HEIGHT,
  VIRTUAL_ROW_OVERSCAN
} from './message-list/message-list-helpers'

export { StaticMessageTranscript, type StaticMessageTranscriptProps }

interface MessageListProps {
  sessionId?: string | null
  onRetry?: () => void
  onContinue?: () => void
  onEditUserMessage?: (messageId: string, draft: EditableUserMessageDraft) => void
  onDeleteMessage?: (messageId: string) => void
  onRequestContextCompression?: (messageId: string) => void
  onCancelRequestRetry?: () => void
  exportAll?: boolean
  fullWidth?: boolean
}

const ASSISTANT_RAIL_PREVIEW_LIMIT = 120

function truncateAssistantRailPreview(text: string): string {
  if (text.length <= ASSISTANT_RAIL_PREVIEW_LIMIT) return text
  return `${text.slice(0, ASSISTANT_RAIL_PREVIEW_LIMIT - 1).trimEnd()}...`
}

function getAssistantVisibleText(content: UnifiedMessage['content']): string {
  if (typeof content === 'string') return content
  return content
    .filter((block) => block.type === 'text' || block.type === 'agent_error')
    .map((block) => (block.type === 'text' ? block.text : block.message))
    .join('\n')
}

function countToolUseBlocks(content: UnifiedMessage['content']): number {
  return typeof content === 'string'
    ? 0
    : content.filter((block) => block.type === 'tool_use').length
}

function buildAssistantRailPreview(
  source: MessageLocatorSource,
  kind: AssistantRailMarkerKind,
  t: TFunction
): string {
  const text =
    kind === 'summary'
      ? getCompactSummaryDisplayText({
          id: source.id,
          role: source.role,
          content: source.content,
          meta: source.meta,
          createdAt: source.createdAt
        })
      : kind === 'user'
        ? getUserMessageText(source.content)
        : getAssistantVisibleText(source.content)
  const preview = truncateAssistantRailPreview(normalizeLocatorPreview(text))
  if (preview) return preview
  if (kind === 'user') {
    const imageCount = countImageBlocks(source.content)
    return imageCount > 0
      ? t('messageList.userLocator.imageMessage', {
          count: imageCount,
          defaultValue: '{{count}} images'
        })
      : t('messageList.userLocator.emptyMessage', { defaultValue: 'Empty message' })
  }
  const toolUseCount = countToolUseBlocks(source.content)
  if (toolUseCount > 0) {
    return t('messageList.assistantRail.toolOnlyPreview', {
      count: toolUseCount,
      defaultValue: toolUseCount === 1 ? '1 tool call' : '{{count}} tool calls'
    })
  }
  return kind === 'summary'
    ? t('messageList.assistantRail.summaryPreview', { defaultValue: 'Compressed history summary' })
    : t('messageList.assistantRail.emptyPreview', { defaultValue: 'Assistant reply' })
}

function appendAssistantRailSummary(current: string, next: string): string {
  const parts = [current, next]
    .map((value) => normalizeLocatorPreview(value))
    .filter((value, index, values) => value.length > 0 && values.indexOf(value) === index)
  return truncateAssistantRailPreview(parts.join(' | '))
}

function MessageListInner(props: MessageListProps): React.JSX.Element {
  const {
    sessionId,
    onRetry,
    onContinue,
    onEditUserMessage,
    onDeleteMessage,
    onRequestContextCompression,
    onCancelRequestRetry,
    exportAll = false,
    fullWidth = false
  } = props
  const { t } = useTranslation('chat')
  const currentActiveSessionId = useChatStore((s) => s.activeSessionId)
  const targetSessionId = sessionId ?? currentActiveSessionId
  const sessionSelection = useChatStore(
    useShallow((s) => selectMessageListSession(s, targetSessionId))
  )
  const {
    messages,
    messagesLoaded: activeSessionLoaded,
    messageCount: activeSessionMessageCount,
    workingFolder: activeWorkingFolder,
    loadedRangeStart,
    loadedRangeEnd,
    projectId: activeProjectId
  } = sessionSelection
  const activeProjectName = useChatStore((s) => {
    if (!activeProjectId) return null
    return s.projects.find((project) => project.id === activeProjectId)?.name ?? null
  })
  const streamingMessageId = useChatStore((s) =>
    targetSessionId ? (s.streamingMessages[targetSessionId] ?? null) : null
  )
  const activeSessionId = targetSessionId
  const isMainChatSession =
    !sessionId && Boolean(activeSessionId) && activeSessionId === currentActiveSessionId
  const isDetachedSessionView = Boolean(sessionId && activeSessionId)
  const requestedMode = useUIStore((s) => s.mode)
  const mode = requestedMode in modeHints ? requestedMode : 'chat'
  const hasStreamingMessage = useChatStore((s) =>
    activeSessionId ? Boolean(s.streamingMessages[activeSessionId]) : false
  )
  const {
    activeSubAgents,
    completedSubAgents,
    subAgentHistory,
    hasActiveToolCallOutput,
    isSessionRunning: isAgentSessionRunning,
    hasOrchestrationData: hasAgentOrchestrationData
  } = useAgentStore((s) => selectSessionScopedAgentState(s, activeSessionId, { mode: 'coarse' }))
  const primarySessionStatus = useAgentStore((s) =>
    activeSessionId ? (s.runningSessions[activeSessionId] ?? null) : null
  )
  const {
    activeTeam,
    teamHistory,
    isTeamRunning,
    hasOrchestrationData: hasTeamOrchestrationData
  } = useTeamStore((s) => selectSessionScopedTeamState(s, activeSessionId))
  const isPrimarySessionRunning =
    primarySessionStatus === 'running' || primarySessionStatus === 'retrying'
  const isAgentExecutionActive = isPrimarySessionRunning || isTeamRunning || hasStreamingMessage
  const isSessionRunning = isAgentSessionRunning || isTeamRunning || hasStreamingMessage
  const hasSessionOrchestrationData = React.useMemo(
    () => hasAgentOrchestrationData || hasTeamOrchestrationData,
    [hasAgentOrchestrationData, hasTeamOrchestrationData]
  )
  const sessionRequestRetryState = useAgentStore((s) =>
    activeSessionId ? (s.sessionRequestRetryState[activeSessionId] ?? null) : null
  )
  const runtimeProjection = useRuntimeProjectionStore((state) =>
    activeSessionId ? state.projections[activeSessionId] : undefined
  )
  const hasProjectedRuntime =
    runtimeProjection?.status === 'preparing' ||
    runtimeProjection?.status === 'thinking' ||
    runtimeProjection?.status === 'executing' ||
    runtimeProjection?.status === 'waiting_user' ||
    runtimeProjection?.status === 'summarizing'
  const isSessionOutputting = hasStreamingMessage || hasActiveToolCallOutput || hasProjectedRuntime
  const canSessionTriggerStreamingAutoScroll =
    (isMainChatSession || isDetachedSessionView) && isSessionOutputting

  const transcriptAnalysis = React.useMemo(
    () => buildTranscriptStaticAnalysis(messages),
    [messages]
  )
  const {
    messageLookup,
    toolResultsLookup,
    tailToolExecutionState,
    orchestrationBindingSignature: orchestrationMessageBindingSignature
  } = transcriptAnalysis
  const duplicatePlanReviewToolUseIds = React.useMemo(
    () => collectDuplicatePlanReviewToolUseIds(messages, toolResultsLookup),
    [messages, toolResultsLookup]
  )
  const [orchestrationMessageSnapshot, setOrchestrationMessageSnapshot] = React.useState<{
    messages: UnifiedMessage[]
    bindingSignature: string
  }>(() => ({
    messages,
    bindingSignature: orchestrationMessageBindingSignature
  }))
  const useCurrentMessagesForOrchestration =
    (!streamingMessageId && !hasActiveToolCallOutput) ||
    orchestrationMessageSnapshot.bindingSignature !== orchestrationMessageBindingSignature
  const orchestrationMessages = useCurrentMessagesForOrchestration
    ? messages
    : orchestrationMessageSnapshot.messages

  React.useEffect(() => {
    if (!useCurrentMessagesForOrchestration) return
    setOrchestrationMessageSnapshot((previous) => {
      if (
        previous.messages === messages &&
        previous.bindingSignature === orchestrationMessageBindingSignature
      ) {
        return previous
      }
      return {
        messages,
        bindingSignature: orchestrationMessageBindingSignature
      }
    })
  }, [messages, orchestrationMessageBindingSignature, useCurrentMessagesForOrchestration])

  const listRef = React.useRef<HTMLDivElement | null>(null)
  const containerRef = React.useRef<HTMLDivElement | null>(null)
  const pendingInitialScrollSessionIdRef = React.useRef<string | null>(activeSessionId ?? null)
  const initialScrollStartedSessionIdRef = React.useRef<string | null>(null)
  const pendingScrollSettledCallbackRef = React.useRef<(() => void) | null>(null)
  const autoScrollModeRef = React.useRef<AutoScrollMode>('off')
  const scheduledScrollFrameRef = React.useRef<number | null>(null)
  const scheduledExecutionResizeFrameRef = React.useRef<number | null>(null)
  const scheduledAssistantRailSyncRef = React.useRef<number | null>(null)
  const highlightedMessageTimerRef = React.useRef<number | null>(null)
  const lastScrollOffsetRef = React.useRef(0)
  const programmaticScrollUntilRef = React.useRef(0)
  const wasSessionOutputtingRef = React.useRef(isSessionOutputting)
  const measuredMessageHeightsRef = React.useRef(new Map<string, number>())
  const [isAtBottom, setIsAtBottom] = React.useState(true)
  const [hasUnseenNewContent, setHasUnseenNewContent] = React.useState(false)
  const prevContentTrackRef = React.useRef<{
    sessionId: string | null
    messageCount: number
    tailSignature: string | null
    lastUserMessageId: string | null
  }>({ sessionId: null, messageCount: 0, tailSignature: null, lastUserMessageId: null })
  const [tailLoadSettledSessionId, setTailLoadSettledSessionId] = React.useState<string | null>(
    null
  )
  const [activeAssistantRailMessageIds, setActiveAssistantRailMessageIds] = React.useState<
    Set<string>
  >(() => new Set())
  const [assistantRailMeasureVersion, setAssistantRailMeasureVersion] = React.useState(0)
  const [highlightedMessageId, setHighlightedMessageId] = React.useState<string | null>(null)
  const [isLoadingOlderMessages, setIsLoadingOlderMessages] = React.useState(false)
  const [isLoadingNewerMessages, setIsLoadingNewerMessages] = React.useState(false)
  const [messageLocatorSnapshot, setMessageLocatorSnapshot] = React.useState<{
    sessionId: string | null
    rows: MessageLocatorIndexRow[]
  }>({ sessionId: null, rows: EMPTY_MESSAGE_LOCATOR_ROWS })
  const messageLocatorRows =
    messageLocatorSnapshot.sessionId === activeSessionId
      ? messageLocatorSnapshot.rows
      : EMPTY_MESSAGE_LOCATOR_ROWS

  const orchestrationState = React.useMemo(
    () =>
      hasSessionOrchestrationData
        ? buildOrchestrationRuns({
            sessionId: activeSessionId,
            messages: orchestrationMessages,
            activeSubAgents,
            completedSubAgents,
            subAgentHistory,
            activeTeam,
            teamHistory
          })
        : EMPTY_ORCHESTRATION_STATE,
    [
      activeSessionId,
      activeSubAgents,
      activeTeam,
      completedSubAgents,
      hasSessionOrchestrationData,
      orchestrationMessages,
      subAgentHistory,
      teamHistory
    ]
  )

  const continueAssistantMessageId = React.useMemo(() => {
    if (streamingMessageId || isSessionRunning) return null
    if (!hasCompleteTailToolExecutionResults(tailToolExecutionState)) return null
    return tailToolExecutionState?.assistantMessageId ?? null
  }, [isSessionRunning, streamingMessageId, tailToolExecutionState])
  const renderableMessages = React.useMemo(
    () =>
      buildChatRenderableMessageMetaFromAnalysis(
        transcriptAnalysis,
        streamingMessageId,
        continueAssistantMessageId
      ),
    [continueAssistantMessageId, streamingMessageId, transcriptAnalysis]
  )
  const inlineCompactSummaryState = React.useMemo(
    () => buildInlineCompactSummaryState(messages),
    [messages]
  )
  const assistantChangeTargets = React.useMemo(
    () =>
      messages
        .filter((message) => message.role === 'assistant')
        .map((message) => ({
          messageId: message.id,
          toolUseIds: getMessageToolUseIds(message)
        })),
    [messages]
  )
  const sessionAssistantMessageIds = React.useMemo(
    () => assistantChangeTargets.map((target) => target.messageId),
    [assistantChangeTargets]
  )
  const sessionToolUseIds = React.useMemo(
    () => Array.from(new Set(assistantChangeTargets.flatMap((target) => target.toolUseIds))),
    [assistantChangeTargets]
  )

  const messageLocatorSources = React.useMemo<MessageLocatorSource[]>(
    () => buildMessageLocatorSources(messageLocatorRows, messages, loadedRangeStart),
    [loadedRangeStart, messageLocatorRows, messages]
  )

  const hiddenAssistantRailSummaryIds = React.useMemo(
    () =>
      buildHiddenAssistantRailSummaryIds(
        inlineCompactSummaryState.summaryIds,
        messageLocatorSources
      ),
    [inlineCompactSummaryState.summaryIds, messageLocatorSources]
  )

  const assistantRailLayout = React.useMemo<AssistantReplyRailLayout>(() => {
    void assistantRailMeasureVersion
    const items: AssistantReplyRailItem[] = []
    const itemIdByMessageId = new Map<string, string>()
    let activeTurn: AssistantReplyRailItem | null = null

    for (const source of messageLocatorSources) {
      const kind = getAssistantRailKind(source, streamingMessageId, hiddenAssistantRailSummaryIds)
      if (!kind) continue

      const isQuestion = kind === 'user'
      if (isQuestion || !activeTurn) {
        activeTurn = {
          id: source.id,
          index: items.length + 1,
          preview: buildAssistantRailPreview(source, kind, t),
          summary: '',
          sortOrder: source.sortOrder,
          kind,
          messageIds: [source.id]
        }
        items.push(activeTurn)
      } else {
        activeTurn.messageIds.push(source.id)
        activeTurn.summary = appendAssistantRailSummary(
          activeTurn.summary,
          buildAssistantRailPreview(source, kind, t)
        )
        if (kind === 'streaming') activeTurn.kind = 'streaming'
      }

      itemIdByMessageId.set(source.id, activeTurn.id)
    }

    return { items, itemIdByMessageId }
  }, [
    assistantRailMeasureVersion,
    hiddenAssistantRailSummaryIds,
    messageLocatorSources,
    streamingMessageId,
    t
  ])

  const assistantRailItems = assistantRailLayout.items

  React.useEffect(() => {
    let cancelled = false
    if (!activeSessionId) {
      setMessageLocatorSnapshot({ sessionId: null, rows: EMPTY_MESSAGE_LOCATOR_ROWS })
      return
    }

    const loadMessageLocatorRows = async (): Promise<void> => {
      try {
        const locatorRows = await invokeMessagePackBinary<MessageLocatorIndexRow[] | null>(
          DB_MESSAGES_LIST_LOCATOR_MSGPACK_CHANNEL,
          {
            sessionId: activeSessionId,
            workspaceId: sessionSelection?.workspaceId ?? 'local-personal'
          }
        )
        if (!cancelled) {
          setMessageLocatorSnapshot({
            sessionId: activeSessionId,
            rows: Array.isArray(locatorRows) ? locatorRows : EMPTY_MESSAGE_LOCATOR_ROWS
          })
        }
      } catch (err) {
        console.error('[MessageList] Failed to load message locator rows:', err)
        if (!cancelled) {
          setMessageLocatorSnapshot({
            sessionId: activeSessionId,
            rows: EMPTY_MESSAGE_LOCATOR_ROWS
          })
        }
      }
    }

    void loadMessageLocatorRows()
    return () => {
      cancelled = true
    }
  }, [activeSessionId, sessionSelection.workspaceId])

  const rows = React.useMemo<MessageListRow[]>(() => {
    return renderableMessages
      .filter((message) => !inlineCompactSummaryState.summaryIds.has(message.messageId))
      .map<MessageListRow>((message) => ({
        type: 'message',
        key: message.messageId,
        data: message
      }))
  }, [inlineCompactSummaryState.summaryIds, renderableMessages])
  const rowsRef = React.useRef<MessageListRow[]>(rows)
  rowsRef.current = rows
  const currentWorkspaceId = sessionSelection.workspaceId ?? 'local-personal'
  const activeSessionRef = React.useRef<string | null>(activeSessionId)
  const activeWorkspaceRef = React.useRef<string>(currentWorkspaceId)
  activeSessionRef.current = activeSessionId
  activeWorkspaceRef.current = currentWorkspaceId
  const hasLoadOlderRow = loadedRangeStart > 0
  const virtualRowCount = rows.length + (hasLoadOlderRow ? 1 : 0)
  const lastUserMessageId = React.useMemo(
    () =>
      [...messages]
        .reverse()
        .find((message) => message.role === 'user' && message.source !== 'team')?.id ?? null,
    [messages]
  )
  const [turnSpacerHeight, setTurnSpacerHeight] = React.useState(TURN_SPACER_MIN_HEIGHT)
  const canAutoScroll = React.useCallback(() => {
    const mode = autoScrollModeRef.current
    return mode === 'user' || (mode === 'stream' && canSessionTriggerStreamingAutoScroll)
  }, [canSessionTriggerStreamingAutoScroll])

  const shouldAdjustScrollPositionOnItemSizeChange = React.useCallback(
    (item: { end: number }, _delta: number, instance: { scrollOffset: number | null }): boolean => {
      return shouldCompensateTranscriptRowResize({
        itemEnd: item.end,
        scrollOffset: instance.scrollOffset ?? 0,
        followingOutput: canAutoScroll()
      })
    },
    [canAutoScroll]
  )

  const rowVirtualizer = useVirtualizer({
    count: virtualRowCount,
    getScrollElement: () => listRef.current,
    estimateSize: () => VIRTUAL_ROW_ESTIMATED_HEIGHT,
    initialOffset: () => virtualRowCount * VIRTUAL_ROW_ESTIMATED_HEIGHT,
    overscan: VIRTUAL_ROW_OVERSCAN,
    rangeExtractor: (range) => {
      if (pendingInitialScrollSessionIdRef.current !== activeSessionId || range.count === 0) {
        return defaultRangeExtractor(range)
      }

      const startIndex = Math.max(0, range.count - INITIAL_TAIL_RENDER_COUNT)
      return Array.from({ length: range.count - startIndex }, (_, offset) => startIndex + offset)
    },
    getItemKey: (index) => {
      if (hasLoadOlderRow && index === 0) return `load-older:${activeSessionId ?? 'none'}`
      const row = rows[index - (hasLoadOlderRow ? 1 : 0)]
      return row?.key ?? `row:${index}`
    },
    paddingEnd: turnSpacerHeight
  })
  // Visible transcript rows grow in place. Only compensate rows that are fully above the
  // viewport; bottom-following remains owned by the chat scroll state machine.
  rowVirtualizer.shouldAdjustScrollPositionOnItemSizeChange =
    shouldAdjustScrollPositionOnItemSizeChange
  // Spacer changes are an output of measurement, not a reason to measure again.
  const virtualContentSize = rowVirtualizer.getTotalSize() - turnSpacerHeight
  const virtualItems = rowVirtualizer.getVirtualItems()
  const virtualItemsSignature = virtualItems.map((item) => `${item.index}:${item.key}`).join('|')

  const syncTurnSpacer = React.useCallback(() => {
    const viewport = listRef.current
    if (!viewport || !lastUserMessageId || rows.length === 0) {
      setTurnSpacerHeight((current) =>
        current === TURN_SPACER_MIN_HEIGHT ? current : TURN_SPACER_MIN_HEIGHT
      )
      return
    }

    const renderedHeight = measureRenderedTurnHeight(viewport, lastUserMessageId)
    if (renderedHeight === null) return
    const nextHeight = Math.max(
      TURN_SPACER_MIN_HEIGHT,
      Math.round(viewport.clientHeight - renderedHeight)
    )
    setTurnSpacerHeight((current) => (Math.abs(current - nextHeight) <= 2 ? current : nextHeight))
  }, [lastUserMessageId, rows.length])

  React.useLayoutEffect(() => {
    syncTurnSpacer()
  }, [syncTurnSpacer, virtualContentSize, virtualItemsSignature])
  const pendingAskUserQuestion = React.useMemo(
    () => findPendingAskUserQuestion(rows, toolResultsLookup, messageLookup),
    [messageLookup, rows, toolResultsLookup]
  )
  const isAwaitingInitialMessages =
    Boolean(activeSessionId) &&
    messages.length === 0 &&
    (!activeSessionLoaded || activeSessionMessageCount > 0 || loadedRangeStart > 0)
  const viewport = useMessageListViewport({
    sessionId: activeSessionId,
    scrollerRef: listRef,
    messageCount: rows.length,
    initialLoading: isAwaitingInitialMessages,
    isStreaming: isSessionOutputting
  })

  const lastMessageRowIndex = rows.length - 1
  const conversationSortOrderByMessageId = React.useMemo(
    () => new Map(messageLocatorSources.map((source) => [source.id, source.sortOrder])),
    [messageLocatorSources]
  )

  const markProgrammaticScroll = React.useCallback(() => {
    programmaticScrollUntilRef.current = window.performance.now() + PROGRAMMATIC_SCROLL_GUARD_MS
  }, [])

  const scrollToBottomImmediate = React.useCallback(
    (behavior: ScrollBehavior = 'auto') => {
      const ref = listRef.current
      if (!ref || rows.length === 0) return
      markProgrammaticScroll()
      if (behavior === 'auto' && virtualRowCount > 0) {
        rowVirtualizer.scrollToIndex(virtualRowCount - 1, { align: 'end', behavior: 'auto' })
      }
      ref.scrollTo({ top: ref.scrollHeight, behavior })
      if (behavior === 'auto') {
        lastScrollOffsetRef.current = ref.scrollTop
      }
    },
    [markProgrammaticScroll, rowVirtualizer, rows.length, virtualRowCount]
  )

  const syncBottomState = React.useCallback(() => {
    const ref = listRef.current
    if (!ref) return

    const distanceToBottom = getDistanceToBottom(ref)
    const threshold = isSessionOutputting
      ? STREAMING_AUTO_SCROLL_BOTTOM_THRESHOLD
      : AUTO_SCROLL_BOTTOM_THRESHOLD
    const previousOffset = lastScrollOffsetRef.current
    const currentOffset = ref.scrollTop
    const isProgrammaticScroll = window.performance.now() < programmaticScrollUntilRef.current

    lastScrollOffsetRef.current = currentOffset
    const next = resolveChatAutoScrollState({
      mode: autoScrollModeRef.current,
      distanceToBottom,
      bottomThreshold: threshold,
      previousOffset,
      currentOffset,
      correctionEpsilon: BOTTOM_SCROLL_CORRECTION_EPSILON,
      isProgrammatic: isProgrammaticScroll,
      isOutputting: isSessionOutputting
    })
    if (next.mode === 'off' && !isProgrammaticScroll) {
      pendingInitialScrollSessionIdRef.current = null
      pendingScrollSettledCallbackRef.current = null
    }
    autoScrollModeRef.current = next.mode
    setIsAtBottom((previous) => (previous === next.isAtBottom ? previous : next.isAtBottom))
    if (next.isAtBottom) {
      setHasUnseenNewContent(false)
    }
    const currentSessionId = activeSessionRef.current
    if (currentSessionId && pendingInitialScrollSessionIdRef.current !== currentSessionId) {
      sharedSessionScrollCache.save(currentSessionId, {
        scrollTop: currentOffset,
        wasAtBottom: next.isAtBottom
      })
    }
  }, [isSessionOutputting])

  const setActiveAssistantRailIds = React.useCallback((nextIds: Set<string>) => {
    setActiveAssistantRailMessageIds((previousIds) => {
      if (previousIds.size === nextIds.size && [...previousIds].every((id) => nextIds.has(id))) {
        return previousIds
      }
      return nextIds
    })
  }, [])

  const syncActiveAssistantRail = React.useCallback(() => {
    const ref = listRef.current
    if (!ref || assistantRailItems.length === 0) {
      setActiveAssistantRailIds(new Set())
      return
    }

    let didMeasure = false
    const visibleIds = new Set<string>()
    const viewport = ref.getBoundingClientRect()
    for (const element of ref.querySelectorAll<HTMLElement>('[data-message-id]')) {
      const messageId = element.dataset.messageId
      if (!messageId) continue
      const height = element.offsetHeight
      const previousHeight = measuredMessageHeightsRef.current.get(messageId)
      if (height > 0 && (previousHeight === undefined || Math.abs(previousHeight - height) > 2)) {
        measuredMessageHeightsRef.current.set(messageId, height)
        didMeasure = true
      }
      const rect = element.getBoundingClientRect()
      const itemId = assistantRailLayout.itemIdByMessageId.get(messageId)
      if (itemId && rect.bottom > viewport.top && rect.top < viewport.bottom) {
        visibleIds.add(itemId)
      }
    }
    if (didMeasure) setAssistantRailMeasureVersion((version) => version + 1)
    setActiveAssistantRailIds(visibleIds)
  }, [assistantRailItems.length, assistantRailLayout.itemIdByMessageId, setActiveAssistantRailIds])

  const requestAssistantRailSync = React.useCallback(() => {
    if (scheduledAssistantRailSyncRef.current !== null) return
    scheduledAssistantRailSyncRef.current = window.requestAnimationFrame(() => {
      scheduledAssistantRailSyncRef.current = null
      syncActiveAssistantRail()
    })
  }, [syncActiveAssistantRail])

  const handleJumpToConversationTarget = React.useCallback(
    async (target: ConversationJumpTarget): Promise<boolean> => {
      const messageId = target.messageId
      pendingInitialScrollSessionIdRef.current = null
      initialScrollStartedSessionIdRef.current = null
      pendingScrollSettledCallbackRef.current = null
      autoScrollModeRef.current = 'off'
      if (scheduledScrollFrameRef.current !== null) {
        window.cancelAnimationFrame(scheduledScrollFrameRef.current)
        scheduledScrollFrameRef.current = null
      }

      const scrollToTarget = (behavior: ScrollBehavior = 'smooth'): boolean => {
        const ref = listRef.current
        if (!ref) return false
        const targetElement = Array.from(
          ref.querySelectorAll<HTMLElement>('[data-message-id]')
        ).find((element) => element.dataset.messageId === messageId)
        if (!targetElement) return false

        markProgrammaticScroll()
        setActiveAssistantRailIds(new Set([messageId]))
        setHighlightedMessageId(messageId)
        const targetTop =
          ref.scrollTop +
          (targetElement.getBoundingClientRect().top - ref.getBoundingClientRect().top)
        ref.scrollTo({ top: Math.max(0, targetTop - ASSISTANT_RAIL_SCROLL_OFFSET), behavior })
        if (target.runId) {
          const runHeader = targetElement.querySelector<HTMLElement>(
            `[data-run-id="${target.runId}"] button`
          )
          if (runHeader?.getAttribute('aria-expanded') === 'false') runHeader.click()
        }
        if (target.runId && target.changeId !== undefined) {
          useUIStore.getState().openDetailPanel({
            type: 'change-review',
            runId: target.runId,
            initialChangeId: target.changeId ?? null
          })
        }
        if (highlightedMessageTimerRef.current !== null)
          window.clearTimeout(highlightedMessageTimerRef.current)
        highlightedMessageTimerRef.current = window.setTimeout(() => {
          setHighlightedMessageId((previous) => (previous === messageId ? null : previous))
          highlightedMessageTimerRef.current = null
        }, USER_LOCATOR_HIGHLIGHT_MS)
        requestAssistantRailSync()
        return true
      }

      if (scrollToTarget()) return true
      if (!activeSessionId) return false
      await useChatStore
        .getState()
        .loadMessageWindowAround(activeSessionId, { messageId, sortOrder: target.sortOrder }, 30)
      await new Promise<void>((resolve) => {
        window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()))
      })
      if (scrollToTarget()) return true

      // `rows` excludes tool-result and compact-summary messages. The session message index
      // therefore cannot be passed to the virtualizer: it points at a different visible row.
      const targetRowIndex = rowsRef.current.findIndex((row) => row.data.messageId === messageId)
      if (targetRowIndex >= 0) {
        const targetSession = useChatStore
          .getState()
          .sessions.find((session) => session.id === activeSessionId)
        rowVirtualizer.scrollToIndex(
          targetRowIndex + ((targetSession?.loadedRangeStart ?? 0) > 0 ? 1 : 0),
          { align: 'center' }
        )
        await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()))
        return scrollToTarget('auto')
      }
      return false
    },
    [
      activeSessionId,
      markProgrammaticScroll,
      requestAssistantRailSync,
      rowVirtualizer,
      setActiveAssistantRailIds
    ]
  )

  const locateMessageTarget = React.useCallback(
    async (target: MessageTarget): Promise<void> => {
      if (
        activeSessionRef.current !== target.sessionId ||
        activeWorkspaceRef.current !== target.workspaceId
      ) {
        return
      }
      const located = await handleJumpToConversationTarget({
        messageId: target.messageId,
        sortOrder: target.sortOrder
      })
      if (
        activeSessionRef.current !== target.sessionId ||
        activeWorkspaceRef.current !== target.workspaceId
      ) {
        return
      }
      if (!located) {
        toast.info(
          t('commandPalette.targetUnavailable', {
            ns: 'layout',
            defaultValue: 'Message is no longer visible in this session'
          })
        )
      }
    },
    [handleJumpToConversationTarget, t]
  )

  const pendingMessageTarget = useMessageTargetStore((state) => state.pending)
  const consumeMessageTarget = useMessageTargetStore((state) => state.consume)

  React.useEffect(() => {
    if (!activeSessionId || !pendingMessageTarget) return
    if (
      pendingMessageTarget.sessionId !== activeSessionId ||
      pendingMessageTarget.workspaceId !== currentWorkspaceId
    ) {
      return
    }
    const consumed = consumeMessageTarget(pendingMessageTarget.nonce)
    if (!consumed) return
    void locateMessageTarget(consumed)
  }, [
    activeSessionId,
    consumeMessageTarget,
    currentWorkspaceId,
    locateMessageTarget,
    pendingMessageTarget
  ])

  React.useEffect(() => {
    if (!isDetachedSessionView || !activeSessionId) return
    return subscribeDetachedMessageTarget({
      workspaceId: currentWorkspaceId,
      sessionId: activeSessionId,
      onTarget: (target) => {
        void locateMessageTarget(target)
      }
    })
  }, [activeSessionId, currentWorkspaceId, isDetachedSessionView, locateMessageTarget])

  React.useEffect(() => {
    return subscribeToConversationNavigation((target: ConversationNavigationTarget) => {
      if (target.sessionId && target.sessionId !== activeSessionId) return
      void handleJumpToConversationTarget({
        messageId: target.messageId,
        sortOrder: conversationSortOrderByMessageId.get(target.messageId) ?? 0,
        runId: target.runId,
        changeId: target.changeId
      })
    })
  }, [activeSessionId, conversationSortOrderByMessageId, handleJumpToConversationTarget])

  const loadOlderMessages = React.useCallback(async (): Promise<number> => {
    if (!activeSessionId || isLoadingOlderMessages || loadedRangeStart <= 0) return 0

    const ref = listRef.current
    const anchor = ref ? readVisibleMessageAnchor(ref) : null
    const previousScrollHeight = ref?.scrollHeight ?? 0
    const previousScrollTop = ref?.scrollTop ?? 0

    autoScrollModeRef.current = 'off'
    setIsLoadingOlderMessages(true)
    try {
      const loaded = await useChatStore.getState().loadOlderSessionMessages(activeSessionId)
      if (loaded <= 0) return 0

      await new Promise<void>((resolve) => {
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => resolve())
        })
      })

      rowVirtualizer.measure()
      const nextRef = listRef.current
      if (nextRef) {
        const scrollDelta = nextRef.scrollHeight - previousScrollHeight
        if (scrollDelta !== 0) {
          markProgrammaticScroll()
          nextRef.scrollTop = restorePrependScrollOffset({
            previousScrollTop,
            previousScrollHeight,
            nextScrollHeight: nextRef.scrollHeight
          })
        }
        // Height compensation makes the first paint stable; the identity anchor keeps the
        // visible row stable while the virtualizer mounts and measures prepended content.
        if (anchor) {
          for (let attempt = 0; attempt < VIEWPORT.historyCorrectFrames; attempt += 1) {
            await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()))
            const correction = getMessageAnchorCorrection(nextRef, anchor)
            if (correction === null || Math.abs(correction) <= 1) break
            markProgrammaticScroll()
            nextRef.scrollTop = Math.max(0, nextRef.scrollTop + correction)
            rowVirtualizer.measure()
          }
        }
      }
      syncBottomState()
      requestAssistantRailSync()
      return loaded
    } finally {
      setIsLoadingOlderMessages(false)
    }
  }, [
    activeSessionId,
    isLoadingOlderMessages,
    loadedRangeStart,
    markProgrammaticScroll,
    requestAssistantRailSync,
    rowVirtualizer,
    syncBottomState
  ])

  const loadNewerMessages = React.useCallback(async (): Promise<number> => {
    if (!activeSessionId || isLoadingNewerMessages || loadedRangeEnd >= activeSessionMessageCount) {
      return 0
    }

    setIsLoadingNewerMessages(true)
    try {
      const loaded = await useChatStore.getState().loadNewerSessionMessages(activeSessionId)
      if (loaded > 0) {
        await new Promise<void>((resolve) => {
          window.requestAnimationFrame(() => resolve())
        })
        requestAssistantRailSync()
      }
      return loaded
    } finally {
      setIsLoadingNewerMessages(false)
    }
  }, [
    activeSessionId,
    activeSessionMessageCount,
    isLoadingNewerMessages,
    loadedRangeEnd,
    requestAssistantRailSync
  ])

  const requestScrollToBottom = React.useCallback(
    ({
      behavior = 'auto',
      force = false,
      maxFrames = 1,
      onSettled
    }: {
      behavior?: ScrollBehavior
      force?: boolean
      maxFrames?: number
      onSettled?: () => void
    } = {}) => {
      if (onSettled) {
        pendingScrollSettledCallbackRef.current = onSettled
      }
      if (scheduledScrollFrameRef.current !== null) {
        window.cancelAnimationFrame(scheduledScrollFrameRef.current)
      }

      const flushSettledCallback = (): void => {
        const callback = pendingScrollSettledCallbackRef.current
        if (!callback) return
        pendingScrollSettledCallbackRef.current = null
        callback()
      }

      let framesLeft = Math.max(1, maxFrames)
      const run = (): void => {
        scheduledScrollFrameRef.current = null
        const ref = listRef.current
        if (!ref) {
          flushSettledCallback()
          return
        }
        if (!force && !canAutoScroll()) {
          flushSettledCallback()
          return
        }

        if (force || getDistanceToBottom(ref) > AUTO_SCROLL_MIN_DELTA) {
          scrollToBottomImmediate(behavior)
        }
        framesLeft -= 1
        if (framesLeft > 0) {
          scheduledScrollFrameRef.current = window.requestAnimationFrame(run)
          return
        }
        syncBottomState()
        flushSettledCallback()
      }

      scheduledScrollFrameRef.current = window.requestAnimationFrame(run)
    },
    [canAutoScroll, scrollToBottomImmediate, syncBottomState]
  )

  React.useEffect(() => {
    if (!canSessionTriggerStreamingAutoScroll) return
    if (pendingAskUserQuestion) return

    const intervalId = window.setInterval(() => {
      if (!canAutoScroll()) return
      requestScrollToBottom({ maxFrames: FOLLOW_BOTTOM_SETTLE_FRAMES })
    }, STREAMING_AUTO_SCROLL_POLL_MS)

    return () => {
      window.clearInterval(intervalId)
    }
  }, [
    canAutoScroll,
    canSessionTriggerStreamingAutoScroll,
    pendingAskUserQuestion,
    requestScrollToBottom
  ])

  React.useEffect(() => {
    const scroller = listRef.current
    if (!scroller) return

    const schedulePostMeasure = (): void => {
      if (scheduledExecutionResizeFrameRef.current !== null) return
      scheduledExecutionResizeFrameRef.current = window.requestAnimationFrame(() => {
        scheduledExecutionResizeFrameRef.current = null
        syncTurnSpacer()
        requestAssistantRailSync()
        if (canAutoScroll()) requestScrollToBottom({ maxFrames: 2 })
      })
    }

    // TanStack's built-in observer intentionally skips some measurements during a smooth
    // bottom-follow scroll. A streamed Markdown answer can therefore outgrow its cached
    // virtual row while the next turn is already positioned from that stale height. Observe
    // each mounted row ourselves and update its exact size regardless of scroll state.
    const measuredHeights = new Map<HTMLElement, number>()
    const measureRow = (element: HTMLElement, height: number): boolean => {
      const index = Number(element.dataset.index)
      if (!Number.isInteger(index) || index < 0) return false
      const nextHeight = Math.ceil(height)
      const previousHeight = measuredHeights.get(element)
      if (
        nextHeight <= 0 ||
        (previousHeight !== undefined && Math.abs(previousHeight - nextHeight) <= 1)
      ) {
        return false
      }
      measuredHeights.set(element, nextHeight)
      rowVirtualizer.resizeItem(index, nextHeight)
      return true
    }

    const mountedRows = Array.from(scroller.querySelectorAll<HTMLElement>('[data-index]'))
    let initiallyChanged = false
    for (const row of mountedRows) {
      if (measureRow(row, row.getBoundingClientRect().height)) initiallyChanged = true
    }

    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver((entries) => {
            let changed = false
            for (const entry of entries) {
              if (measureRow(entry.target as HTMLElement, entry.contentRect.height)) changed = true
            }
            if (changed) schedulePostMeasure()
          })
    for (const row of mountedRows) observer?.observe(row)
    if (initiallyChanged) schedulePostMeasure()

    const remeasure = (): void => {
      for (const row of mountedRows) {
        measureRow(row, row.getBoundingClientRect().height)
      }
      schedulePostMeasure()
    }
    scroller.addEventListener(EXECUTION_RESIZE_EVENT, remeasure)
    return () => {
      observer?.disconnect()
      scroller.removeEventListener(EXECUTION_RESIZE_EVENT, remeasure)
      if (scheduledExecutionResizeFrameRef.current !== null) {
        window.cancelAnimationFrame(scheduledExecutionResizeFrameRef.current)
        scheduledExecutionResizeFrameRef.current = null
      }
    }
  }, [
    canAutoScroll,
    requestAssistantRailSync,
    requestScrollToBottom,
    rowVirtualizer,
    syncTurnSpacer,
    virtualItemsSignature
  ])

  const handleListScroll = React.useCallback(() => {
    const isProgrammatic = window.performance.now() < programmaticScrollUntilRef.current
    viewport.syncScrollMode({
      isProgrammatic,
      userIntent: true
    })
    syncBottomState()
    requestAssistantRailSync()
    const ref = listRef.current
    const allowHistoryLoad = shouldAllowHistoryLoadOnScroll({
      isProgrammatic,
      isInitialScrollPending: pendingInitialScrollSessionIdRef.current === activeSessionId
    })
    if (
      ref &&
      allowHistoryLoad &&
      !isLoadingOlderMessages &&
      loadedRangeStart > 0 &&
      ref.scrollTop <= OLDER_MESSAGE_LOAD_SCROLL_THRESHOLD
    ) {
      if (viewport.requestOlderLoad('history', { hasOlder: true, loading: false })) {
        void loadOlderMessages()
      }
    }
    if (
      ref &&
      allowHistoryLoad &&
      !isLoadingNewerMessages &&
      loadedRangeEnd < activeSessionMessageCount &&
      getDistanceToBottom(ref) <= OLDER_MESSAGE_LOAD_SCROLL_THRESHOLD
    ) {
      void loadNewerMessages()
    }
  }, [
    activeSessionId,
    activeSessionMessageCount,
    isLoadingNewerMessages,
    loadNewerMessages,
    isLoadingOlderMessages,
    loadOlderMessages,
    loadedRangeEnd,
    loadedRangeStart,
    requestAssistantRailSync,
    syncBottomState,
    viewport
  ])

  React.useEffect(() => {
    if (!activeSessionId) return
    let cancelled = false
    const store = useChatStore.getState()
    const currentSession = store.sessions.find((session) => session.id === activeSessionId)
    const shouldForceTail = Boolean(
      currentSession &&
        currentSession.messageCount > 0 &&
        currentSession.loadedRangeEnd < currentSession.messageCount
    )
    void store.loadRecentSessionMessages(activeSessionId, shouldForceTail).finally(() => {
      if (!cancelled) {
        setTailLoadSettledSessionId(activeSessionId)
      }
    })
    return () => {
      cancelled = true
    }
  }, [activeSessionId])

  React.useEffect(() => {
    if (!activeSessionId || !streamingMessageId) return

    const hasStreamingMessageInView = messages.some((message) => message.id === streamingMessageId)
    if (hasStreamingMessageInView) return

    void useChatStore.getState().loadRecentSessionMessages(activeSessionId, true)
  }, [activeSessionId, messages, streamingMessageId])

  const hasPendingMessageTargetForSession = Boolean(
    activeSessionId &&
      pendingMessageTarget &&
      pendingMessageTarget.sessionId === activeSessionId &&
      pendingMessageTarget.workspaceId === currentWorkspaceId
  )
  const lastRowKey = rows[rows.length - 1]?.key ?? null

  React.useLayoutEffect(() => {
    const sessionIdForCleanup = activeSessionId
    pendingInitialScrollSessionIdRef.current = activeSessionId
    initialScrollStartedSessionIdRef.current = null
    pendingScrollSettledCallbackRef.current = null
    setTailLoadSettledSessionId(null)
    setHasUnseenNewContent(false)
    autoScrollModeRef.current = 'off'
    lastScrollOffsetRef.current = 0
    programmaticScrollUntilRef.current = 0
    measuredMessageHeightsRef.current.clear()
    setActiveAssistantRailIds(new Set())
    setAssistantRailMeasureVersion((version) => version + 1)
    return () => {
      const scroller = listRef.current
      if (sessionIdForCleanup && scroller) {
        const dist = getDistanceToBottom(scroller)
        sharedSessionScrollCache.save(sessionIdForCleanup, {
          scrollTop: scroller.scrollTop,
          wasAtBottom: autoScrollModeRef.current !== 'off' || dist <= AUTO_SCROLL_BOTTOM_THRESHOLD
        })
      }
    }
  }, [activeSessionId, setActiveAssistantRailIds])

  React.useLayoutEffect(() => {
    if (!activeSessionId) return
    if (pendingInitialScrollSessionIdRef.current !== activeSessionId) return
    if (initialScrollStartedSessionIdRef.current === activeSessionId) return

    if (hasPendingMessageTargetForSession) {
      autoScrollModeRef.current = 'off'
      pendingInitialScrollSessionIdRef.current = null
      initialScrollStartedSessionIdRef.current = null
      return
    }

    if (
      !shouldCompleteInitialScrollToBottom({
        activeSessionId,
        pendingSessionId: pendingInitialScrollSessionIdRef.current,
        rowCount: rows.length,
        loadedRangeEnd,
        totalMessageCount: activeSessionMessageCount,
        hasExplicitTarget: false,
        tailLoadSettled: tailLoadSettledSessionId === activeSessionId
      })
    ) {
      return
    }

    if (!listRef.current) return

    initialScrollStartedSessionIdRef.current = activeSessionId
    const restoreAction = resolveSessionScrollRestoreAction(
      sharedSessionScrollCache.get(activeSessionId)
    )
    if (restoreAction.type === 'restore-offset') {
      autoScrollModeRef.current = 'off'
      setIsAtBottom(false)
      pendingInitialScrollSessionIdRef.current = null
      markProgrammaticScroll()
      listRef.current.scrollTop = restoreAction.scrollTop
      lastScrollOffsetRef.current = listRef.current.scrollTop
      return
    }

    autoScrollModeRef.current = resolveInitialChatAutoScrollMode({
      isOutputting: isSessionOutputting,
      hasExplicitTarget: false
    })
    setIsAtBottom(true)
    scrollToBottomImmediate('auto')
    const sessionIdForSettle = activeSessionId
    requestScrollToBottom({
      force: true,
      maxFrames: INITIAL_SCROLL_SETTLE_FRAMES,
      onSettled: () => {
        if (pendingInitialScrollSessionIdRef.current === sessionIdForSettle) {
          pendingInitialScrollSessionIdRef.current = null
        }
      }
    })
  }, [
    activeSessionId,
    activeSessionMessageCount,
    hasPendingMessageTargetForSession,
    isSessionOutputting,
    loadedRangeEnd,
    requestScrollToBottom,
    rows.length,
    scrollToBottomImmediate,
    tailLoadSettledSessionId
  ])

  React.useEffect(() => {
    const wasOutputting = wasSessionOutputtingRef.current
    if (
      !wasOutputting &&
      isSessionOutputting &&
      isAtBottom &&
      autoScrollModeRef.current !== 'off' &&
      !pendingAskUserQuestion
    ) {
      autoScrollModeRef.current = 'stream'
    } else if (wasOutputting && !isSessionOutputting && autoScrollModeRef.current === 'stream') {
      autoScrollModeRef.current = 'user'
    }
    wasSessionOutputtingRef.current = isSessionOutputting
  }, [isAtBottom, isSessionOutputting, pendingAskUserQuestion])

  React.useEffect(() => {
    if (pendingAskUserQuestion) return
    if (!canAutoScroll()) return
    requestScrollToBottom({ maxFrames: FOLLOW_BOTTOM_SETTLE_FRAMES })
  }, [
    canAutoScroll,
    lastRowKey,
    pendingAskUserQuestion,
    requestScrollToBottom,
    rows.length,
    turnSpacerHeight
  ])

  React.useEffect(() => {
    if (!activeSessionId || isAwaitingInitialMessages || isLoadingOlderMessages) return
    if (rows.length !== 0) return
    if (
      viewport.requestOlderLoad('visibility', { hasOlder: loadedRangeStart > 0, loading: false })
    ) {
      void loadOlderMessages()
    }
  }, [
    activeSessionId,
    isAwaitingInitialMessages,
    isLoadingOlderMessages,
    loadOlderMessages,
    loadedRangeStart,
    rows.length,
    viewport
  ])

  React.useEffect(() => {
    if (!activeSessionId || isAwaitingInitialMessages || isLoadingOlderMessages) return
    if (loadedRangeStart <= 0 || renderableMessages.length >= MIN_RENDERABLE_HISTORY_ROWS) return
    if (viewport.requestOlderLoad('fill', { hasOlder: loadedRangeStart > 0, loading: false })) {
      void loadOlderMessages()
    }
  }, [
    activeSessionId,
    isAwaitingInitialMessages,
    isLoadingOlderMessages,
    loadOlderMessages,
    loadedRangeStart,
    renderableMessages.length,
    viewport
  ])

  React.useEffect(() => {
    requestAssistantRailSync()
  }, [requestAssistantRailSync])

  React.useEffect(() => {
    return () => {
      if (scheduledScrollFrameRef.current !== null) {
        window.cancelAnimationFrame(scheduledScrollFrameRef.current)
      }
      if (scheduledAssistantRailSyncRef.current !== null) {
        window.cancelAnimationFrame(scheduledAssistantRailSyncRef.current)
      }
      if (highlightedMessageTimerRef.current !== null) {
        window.clearTimeout(highlightedMessageTimerRef.current)
      }
    }
  }, [])

  const lastMessage = messages[messages.length - 1]
  const tailContentSignature = lastMessage
    ? `${lastMessage.id}:${typeof lastMessage.content === 'string' ? lastMessage.content.length : lastMessage.content.length}`
    : null

  React.useEffect(() => {
    const prev = prevContentTrackRef.current
    if (prev.sessionId !== activeSessionId) {
      prevContentTrackRef.current = {
        sessionId: activeSessionId,
        messageCount: messages.length,
        tailSignature: tailContentSignature,
        lastUserMessageId
      }
      return
    }

    const userSentNewMessage =
      lastUserMessageId !== null && lastUserMessageId !== prev.lastUserMessageId
    if (userSentNewMessage) {
      autoScrollModeRef.current = isSessionOutputting ? 'stream' : 'user'
      setIsAtBottom(true)
      setHasUnseenNewContent(false)
      requestScrollToBottom({ behavior: 'smooth', force: true })
    } else if (
      shouldMarkUnseenNewContent({
        isAtBottom,
        isOutputting: isSessionOutputting,
        previousMessageCount: prev.messageCount,
        nextMessageCount: messages.length,
        previousTailSignature: prev.tailSignature,
        nextTailSignature: tailContentSignature
      })
    ) {
      setHasUnseenNewContent(true)
    }

    prevContentTrackRef.current = {
      sessionId: activeSessionId,
      messageCount: messages.length,
      tailSignature: tailContentSignature,
      lastUserMessageId
    }
  }, [
    activeSessionId,
    isAtBottom,
    isSessionOutputting,
    lastUserMessageId,
    messages.length,
    requestScrollToBottom,
    tailContentSignature
  ])

  const scrollToBottom = React.useCallback(() => {
    autoScrollModeRef.current = isSessionOutputting ? 'stream' : 'user'
    setIsAtBottom(true)
    setHasUnseenNewContent(false)
    if (activeSessionId && loadedRangeEnd < activeSessionMessageCount) {
      void useChatStore.getState().loadRecentSessionMessages(activeSessionId, true)
    }
    requestScrollToBottom({ behavior: 'smooth', force: true })
  }, [
    activeSessionId,
    activeSessionMessageCount,
    isSessionOutputting,
    loadedRangeEnd,
    requestScrollToBottom
  ])

  if (isAwaitingInitialMessages) {
    return <MessageListLoadingSkeleton fullWidth={fullWidth} />
  }

  if (messages.length === 0) {
    return (
      <MessageListEmptyState
        mode={mode}
        fullWidth={fullWidth}
        activeProjectId={activeProjectId}
        activeProjectName={activeProjectName}
        activeWorkingFolder={activeWorkingFolder}
      />
    )
  }

  if (exportAll) {
    return (
      <MessageListExportView
        containerRef={containerRef}
        renderableMessages={renderableMessages}
        messageLookup={messageLookup}
        targetSessionId={targetSessionId}
        sessionAssistantMessageIds={sessionAssistantMessageIds}
        sessionToolUseIds={sessionToolUseIds}
        streamingMessageId={streamingMessageId}
        toolResultsLookup={toolResultsLookup}
        inlineCompactSummariesByAssistantId={inlineCompactSummaryState.byAssistantId}
        orchestrationByMessageId={orchestrationState.byMessageId}
        duplicatePlanReviewToolUseIds={duplicatePlanReviewToolUseIds}
        sessionRequestRetryState={sessionRequestRetryState ?? null}
        fullWidth={fullWidth}
        onRetry={onRetry}
        onContinue={onContinue}
        onEditUserMessage={onEditUserMessage}
        onDeleteMessage={onDeleteMessage}
        onRequestContextCompression={onRequestContextCompression}
        onCancelRequestRetry={onCancelRequestRetry}
      />
    )
  }

  const messageListContent = (
    <div ref={containerRef} className="relative flex-1" data-message-list>
      <div
        ref={listRef}
        className="absolute inset-0 overflow-y-auto pl-7 md:pl-9"
        data-message-content
        data-viewport-phase={viewport.phase}
        data-viewport-mode={viewport.mode}
        style={{ overflowAnchor: 'none', scrollbarGutter: 'stable' }}
        onScroll={handleListScroll}
      >
        <div className="relative w-full" style={{ height: `${rowVirtualizer.getTotalSize()}px` }}>
          {virtualItems.map((virtualRow) => {
            const isLoadOlderRow = hasLoadOlderRow && virtualRow.index === 0
            const rowIndex = virtualRow.index - (hasLoadOlderRow ? 1 : 0)
            const row = isLoadOlderRow ? null : rows[rowIndex]
            const message = row ? messageLookup.get(row.data.messageId) : undefined

            return (
              <div
                key={virtualRow.key}
                ref={rowVirtualizer.measureElement}
                data-index={virtualRow.index}
                className="absolute left-0 top-0 w-full"
                style={{ transform: `translateY(${virtualRow.start}px)` }}
              >
                {isLoadOlderRow ? (
                  <LoadOlderMessagesButton
                    fullWidth={fullWidth}
                    isLoadingOlderMessages={isLoadingOlderMessages}
                    label={
                      isLoadingOlderMessages
                        ? t('messageList.loadingOlder')
                        : t('messageList.loadOlder', { count: loadedRangeStart })
                    }
                    onClick={() => {
                      if (
                        viewport.requestOlderLoad('history', { hasOlder: true, loading: false })
                      ) {
                        void loadOlderMessages()
                      }
                    }}
                  />
                ) : row && message ? (
                  <VirtualMessageRow
                    rowIndex={rowIndex}
                    lastMessageRowIndex={lastMessageRowIndex}
                    messageId={row.data.messageId}
                    isLastUserMessage={row.data.isLastUserMessage}
                    isLastAssistantMessage={row.data.isLastAssistantMessage}
                    showContinue={row.data.showContinue}
                    message={message}
                    targetSessionId={targetSessionId}
                    sessionAssistantMessageIds={sessionAssistantMessageIds}
                    sessionToolUseIds={sessionToolUseIds}
                    streamingMessageId={streamingMessageId}
                    isAgentExecutionActive={isAgentExecutionActive}
                    hasEmptyContent={hasEmptyAssistantContent(message)}
                    liveTailCount={TAIL_LIVE_MESSAGE_COUNT}
                    staticTailCount={TAIL_STATIC_MESSAGE_COUNT}
                    toolResults={toolResultsLookup.get(row.data.messageId)}
                    inlineCompactSummaries={inlineCompactSummaryState.byAssistantId.get(
                      row.data.messageId
                    )}
                    orchestrationEntry={orchestrationState.byMessageId.get(row.data.messageId)}
                    duplicatePlanReviewToolUseIds={duplicatePlanReviewToolUseIds}
                    highlightedMessageId={highlightedMessageId}
                    sessionRequestRetryState={sessionRequestRetryState ?? null}
                    fullWidth={fullWidth}
                    onRetry={onRetry}
                    onContinue={onContinue}
                    onEditUserMessage={onEditUserMessage}
                    onDeleteMessage={onDeleteMessage}
                    onRequestContextCompression={onRequestContextCompression}
                  />
                ) : null}
              </div>
            )
          })}
        </div>
        {/* Tail run feedback sits at the end of the transcript, not in the top-right corner:
            that corner belongs to the activity capsule. */}
        <div className={getMessageColumnClass(fullWidth)}>
          <RunStatusLine
            sessionId={activeSessionId}
            active={isMainChatSession || isDetachedSessionView}
          />
        </div>
      </div>

      <TurnNavigationRail
        items={assistantRailItems}
        activeMessageIds={activeAssistantRailMessageIds}
        onJump={(item) =>
          void handleJumpToConversationTarget({ messageId: item.id, sortOrder: item.sortOrder })
        }
      />

      {targetSessionId ? <LiveCompressionStatus sessionId={targetSessionId} /> : null}

      {!isAtBottom && messages.length > 0 && (
        <button
          type="button"
          onClick={scrollToBottom}
          aria-label={
            hasUnseenNewContent ? '有新内容，点击回到底部' : t('messageList.scrollToBottom')
          }
          title={hasUnseenNewContent ? '有新内容，点击回到底部' : t('messageList.scrollToBottom')}
          data-has-unseen-content={hasUnseenNewContent ? 'true' : 'false'}
          className={
            hasUnseenNewContent
              ? 'absolute bottom-4 left-1/2 z-20 inline-flex h-8 -translate-x-1/2 items-center gap-1.5 rounded-full border border-primary/35 bg-background/95 px-3 text-xs font-medium text-foreground shadow-md backdrop-blur-xs transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring'
              : 'absolute bottom-4 left-1/2 z-20 grid size-8 -translate-x-1/2 place-items-center rounded-full border border-border bg-background/95 text-muted-foreground shadow-sm backdrop-blur-xs transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring'
          }
        >
          {hasUnseenNewContent && (
            <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-emerald-500" />
          )}
          <ArrowDown className="size-3.5 shrink-0" aria-hidden="true" />
          {hasUnseenNewContent && <span>有新内容</span>}
        </button>
      )}
    </div>
  )

  return isStreamingPerfEnabled() ? (
    <React.Profiler
      id="MessageList"
      onRender={(_id, phase, actualDuration, baseDuration) => {
        recordStreamingReactCommit(actualDuration, { phase, baseDuration })
      }}
    >
      {messageListContent}
    </React.Profiler>
  ) : (
    messageListContent
  )
}

function areMessageListPropsEqual(prev: MessageListProps, next: MessageListProps): boolean {
  return (
    prev.sessionId === next.sessionId &&
    prev.onRetry === next.onRetry &&
    prev.onContinue === next.onContinue &&
    prev.onEditUserMessage === next.onEditUserMessage &&
    prev.onDeleteMessage === next.onDeleteMessage &&
    prev.onRequestContextCompression === next.onRequestContextCompression &&
    prev.exportAll === next.exportAll &&
    prev.fullWidth === next.fullWidth
  )
}

export const MessageList = React.memo(MessageListInner, areMessageListPropsEqual)
