import * as React from 'react'
import { useState, useMemo, useEffect, useId } from 'react'
import { useTranslation } from 'react-i18next'
import { RotateCcw, Eraser, Pencil } from 'lucide-react'
import { ScaleIn } from '@renderer/components/animate-ui'
import { ModelThinkingIndicator, StreamingMarkdownContent } from './assistant-message/MarkdownBody'
import { formatTurnElapsed, RunCapabilityNotice } from './assistant-message/CompletionDebugBar'
import {
  buildToolCallRenderState,
  formatRetryDelay,
  normalizeStructuredBlocks,
  parseThinkTags,
  resolveLatestSessionRunChangeSet,
  resolveRunChangeSetForMessage,
  shouldShowToolInMessageList,
  stripThinkTags
} from './assistant-message/message-helpers'
import { renderAssistantToolBlock } from './assistant-message/ToolBlockRenderer'
import {
  AssistantActionBar,
  buildCompletionSummaryData
} from './assistant-message/AssistantActionBar'
import { ImageGeneratingLoader } from './ImageGeneratingLoader'
import { ImageGenerationErrorCard } from './ImageGenerationErrorCard'
import { AgentErrorCard } from './AgentErrorCard'
import { ImagePreview } from './ImagePreview'
import { BrowserToolCard } from './BrowserToolCard'
import { useChatStore } from '@renderer/stores/chat-store'
import { useAgentStore, type AgentRunFileChange } from '@renderer/stores/agent-store'
import { useTaskStore, type TaskItem } from '@renderer/stores/task-store'
import { useShallow } from 'zustand/react/shallow'
import type {
  ContentBlock,
  UnifiedMessage,
  TokenUsage,
  ToolResultContent,
  RequestDebugInfo,
  MessageMeta
} from '@renderer/lib/api/types'
import { useSettingsStore } from '@renderer/stores/settings-store'
import { ToolCallCard } from './ToolCallCard'
import { ToolCallGroup } from './ToolCallGroup'
import { ExecutionRunSummary } from './ExecutionRunSummary'
import { RowChevron, RowText } from './ExecutionSurface'
import { FOLD_HOLD_MS, useFoldAnchor } from './useFoldAnchor'
import { FinalOutcomeCard } from './FinalOutcomeCard'
import { buildChatRunPresentation } from './chat-run-view-model'
import { SessionChangeSummaryCard } from './SessionChangeSummaryCard'
import { DesktopExecutionReplayCard } from './DesktopExecutionReplayCard'
import { extractDesktopExecutionTrace } from './desktop-replay-trace'
import {
  buildExecutionOutline,
  type ToolExecutionItem,
  type ToolExecutionRun
} from './execution-outline'
import { ThinkingBlock } from './ThinkingBlock'
import { OrchestrationBlock } from './OrchestrationBlock'
import { ContextCompressionMessage } from './ContextCompressionMessage'
import type { OrchestrationRun } from '@renderer/lib/orchestration/types'
import { TASK_TOOL_NAME } from '@renderer/lib/agent/sub-agents/create-tool'
import { TEAM_TOOL_NAMES } from '@renderer/lib/agent/teams/register'
import { useProviderStore } from '@renderer/stores/provider-store'
import { resolveWorkspaceManagedModel } from '@renderer/lib/workspace-models'
import { useThinkingModel } from './assistant-message/use-thinking-model'
import { useMemoizedTokens } from '@renderer/hooks/use-estimated-tokens'
import { getLastDebugInfo, getRequestTraceInfo } from '@renderer/lib/debug-store'
import {
  getLiveOutputComponentClass,
  getLiveOutputCursorClass
} from '@renderer/lib/live-output-animation'
import type { RequestRetryState, ToolCallState } from '@renderer/lib/agent/types'
import { IMAGE_GENERATE_TOOL_NAME } from '@renderer/lib/app-plugin/types'
import { isBrowserToolName } from '@renderer/lib/app-plugin/browser-tool-names'
import { imageBlockToAttachment } from '@renderer/lib/image-attachments'
import { useImageEditStore } from '@renderer/stores/image-edit-store'
import { ModelIcon } from '@renderer/components/settings/provider-icons'

type AssistantRenderMode = 'default' | 'transcript' | 'static'

interface AssistantMessageProps {
  content: string | ContentBlock[]
  isStreaming?: boolean
  usage?: TokenUsage
  toolResults?: Map<string, { content: ToolResultContent; isError?: boolean }>
  liveToolCallMap?: Map<string, ToolCallState> | null
  inlineCompactSummaries?: readonly UnifiedMessage[]
  msgId?: string
  sessionId?: string | null
  sessionAssistantMessageIds?: readonly string[]
  sessionToolUseIds?: readonly string[]
  showRetry?: boolean
  showContinue?: boolean
  isLastAssistantMessage?: boolean
  onRetry?: (messageId: string) => void
  onContinue?: () => void
  onDelete?: (messageId: string) => void
  onRequestContextCompression?: (messageId: string) => void
  renderMode?: AssistantRenderMode
  orchestrationRun?: OrchestrationRun | null
  hiddenToolUseIds?: Set<string>
  requestRetryState?: RequestRetryState | null
  onCancelRequestRetry?: () => void
  requestDebugInfo?: RequestDebugInfo
  meta?: MessageMeta
}

type AssistantRenderItem =
  | { kind: 'block'; index: number }
  | { kind: 'group'; toolName: string; indices: number[] }
  | { kind: 'execution-run'; run: ToolExecutionRun }

type AssistantRenderItemWithInlineSummary =
  | AssistantRenderItem
  | { kind: 'compact-summary'; message: UnifiedMessage }

interface InlineCompactSummaryEntry {
  message: UnifiedMessage
  afterContentBlockCount: number
  afterToolUseId?: string
}

const MARKDOWN_WRAPPER_CLASS = 'text-sm leading-relaxed text-foreground break-words'
const SPECIAL_TOOLS = new Set([
  'TaskCreate',
  'TaskUpdate',
  'Skill',
  'Write',
  'Edit',
  'Delete',
  'AskUserQuestion',
  'ExitPlanMode',
  'visualize_show_widget',
  IMAGE_GENERATE_TOOL_NAME,
  'desktop_observe',
  'desktop_act',
  'desktop_open',
  'desktop_guide',
  'desktop_stop'
])
const EMPTY_LIVE_TOOL_CALLS: ToolCallState[] = []
const EMPTY_SESSION_TASKS: TaskItem[] = []

export function AssistantMessage({
  content,
  isStreaming,
  usage,
  toolResults,
  liveToolCallMap,
  inlineCompactSummaries = [],
  msgId,
  sessionId,
  sessionAssistantMessageIds = [],
  sessionToolUseIds = [],
  showRetry,
  showContinue,
  isLastAssistantMessage,
  onRetry,
  onContinue,
  onDelete,
  onRequestContextCompression,
  renderMode = 'default',
  orchestrationRun,
  hiddenToolUseIds,
  requestRetryState,
  onCancelRequestRetry,
  requestDebugInfo,
  meta
}: AssistantMessageProps): React.JSX.Element {
  const { t } = useTranslation('chat')
  const devMode = useSettingsStore((s) => s.devMode)
  const liveOutputAnimationStyle = useSettingsStore((s) => s.liveOutputAnimationStyle)
  const liveComponentClassName = isStreaming
    ? getLiveOutputComponentClass(liveOutputAnimationStyle)
    : ''
  const liveScaleInClassName = liveComponentClassName
    ? `w-full origin-left ${liveComponentClassName}`
    : 'w-full origin-left'
  const liveFadeInClassName = liveComponentClassName ? `w-full ${liveComponentClassName}` : 'w-full'
  const debugInfo = devMode
    ? ((msgId ? getLastDebugInfo(msgId) : undefined) ?? requestDebugInfo)
    : undefined
  const openImageEditor = useImageEditStore((s) => s.openEditor)
  const [collapsed, setCollapsed] = useState(false)

  const sessionModelBinding = useChatStore(
    useShallow((state) => {
      const sessionIndex = sessionId ? state.sessionsById[sessionId] : undefined
      const session = sessionIndex !== undefined ? state.sessions[sessionIndex] : undefined
      return {
        providerId: session?.providerId ?? null,
        modelId: session?.modelId ?? null,
        workspaceId: session?.workspaceId ?? null
      }
    })
  )
  const { thinkingModel, activeWorkspaceId, olaWorkspaces, workspaceResourcesById } =
    useThinkingModel(sessionModelBinding)
  const canEditGeneratedImages = useProviderStore((state) => {
    if (renderMode !== 'default') return false
    const providerId = sessionModelBinding.providerId ?? state.activeProviderId
    if (!providerId) return false
    const provider = state.providers.find((item) => item.id === providerId)
    if (!provider) return false
    const fallbackModelId =
      provider.defaultModel ??
      provider.models.find((item) => item.enabled)?.id ??
      provider.models[0]?.id ??
      ''
    const resolvedModelId =
      sessionModelBinding.modelId ??
      (provider.id === state.activeProviderId ? state.activeModelId : fallbackModelId)
    const model = provider.models.find((item) => item.id === resolvedModelId)
    return (model?.type ?? provider.type) === 'openai-responses'
  })

  const plainTextForTokens = useMemo(() => {
    if (usage || isStreaming) return ''
    if (typeof content === 'string') return stripThinkTags(content)
    if (!Array.isArray(content)) return ''
    return content
      .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
      .map((b) => stripThinkTags(b.text))
      .join('\n')
  }, [content, usage, isStreaming])
  const fallbackTokens = useMemoizedTokens(plainTextForTokens)

  const isLiveMode = renderMode === 'default'
  const capabilityNotice = meta?.capabilityNotice

  const isGeneratingImage = useChatStore((s) =>
    isLiveMode && msgId ? !!s.generatingImageMessages[msgId] : false
  )
  const imageGenerationTiming = useChatStore((s) =>
    isLiveMode && msgId ? s.imageGenerationTimings[msgId] : undefined
  )
  const generatingImagePreview = useChatStore((s) =>
    isLiveMode && msgId ? s.generatingImagePreviews[msgId] : undefined
  )

  const stringSegments = useMemo(
    () => (typeof content === 'string' ? parseThinkTags(content) : null),
    [content]
  )
  const normalizedContent = useMemo(
    () => (Array.isArray(content) ? normalizeStructuredBlocks(content) : null),
    [content]
  )
  const hasRunError = normalizedContent?.some((block) => block.type === 'agent_error') ?? false
  const runOutcome = hasRunError ? undefined : meta?.runOutcome
  const messageToolUseIds = useMemo(() => {
    if (!normalizedContent) return []
    return normalizedContent
      .filter(
        (block): block is Extract<ContentBlock, { type: 'tool_use' }> => block.type === 'tool_use'
      )
      .map((block) => block.id)
  }, [normalizedContent])

  const desktopReplayTrace = useMemo(() => {
    if (isStreaming || !normalizedContent) return null
    return extractDesktopExecutionTrace(
      normalizedContent,
      toolResults,
      liveToolCallMap ?? undefined
    )
  }, [isStreaming, normalizedContent, toolResults, liveToolCallMap])
  const desktopReplayUserPrompt = useChatStore((state) => {
    if (!desktopReplayTrace || desktopReplayTrace.totalSteps === 0 || !sessionId || !msgId) {
      return undefined
    }
    const sessionIndex = state.sessionsById[sessionId]
    const session = sessionIndex !== undefined ? state.sessions[sessionIndex] : undefined
    if (!session) return undefined
    const msgIndex = session.messages.findIndex((m) => m.id === msgId)
    if (msgIndex <= 0) return undefined
    for (let i = msgIndex - 1; i >= 0; i -= 1) {
      const candidate = session.messages[i]
      if (candidate.role !== 'user') continue
      if (typeof candidate.content === 'string') {
        const trimmed = candidate.content.trim()
        if (trimmed) return trimmed.slice(0, 200)
      } else if (Array.isArray(candidate.content)) {
        const text = candidate.content
          .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
          .map((b) => b.text.trim())
          .filter(Boolean)
          .join(' ')
          .trim()
        if (text) return text.slice(0, 200)
      }
    }
    return undefined
  })
  const runChangeSet = useAgentStore((s) => {
    if (!isLiveMode) return undefined
    const directChangeSet = resolveRunChangeSetForMessage(
      s.runChangesByRunId,
      msgId,
      sessionId,
      messageToolUseIds
    )
    if (directChangeSet) return directChangeSet
    return isLastAssistantMessage
      ? resolveLatestSessionRunChangeSet(
          s.runChangesByRunId,
          sessionId,
          sessionAssistantMessageIds,
          sessionToolUseIds
        )
      : undefined
  })
  const refreshRunChanges = useAgentStore((s) => s.refreshRunChanges)
  const refreshSessionRunChanges = useAgentStore((s) => s.refreshSessionRunChanges)

  const liveToolCallIds = useMemo(
    () => (isStreaming ? messageToolUseIds : []),
    [isStreaming, messageToolUseIds]
  )
  const liveToolCalls = useAgentStore(
    useShallow((s) => {
      if (!isLiveMode || liveToolCallMap || !isStreaming || liveToolCallIds.length === 0) {
        return EMPTY_LIVE_TOOL_CALLS
      }
      const idSet = new Set(liveToolCallIds)
      const matches: ToolCallState[] = []
      for (const toolCall of s.pendingToolCalls) {
        if (idSet.has(toolCall.id)) matches.push(toolCall)
      }
      for (const toolCall of s.executedToolCalls) {
        if (idSet.has(toolCall.id)) matches.push(toolCall)
      }
      return matches
    })
  )
  const effectiveLiveToolCallMap = useMemo(() => {
    if (liveToolCallMap) return liveToolCallMap
    if (!isStreaming || liveToolCalls.length === 0) return null
    const map = new Map<string, ToolCallState>()
    for (const toolCall of liveToolCalls) map.set(toolCall.id, toolCall)
    return map
  }, [isStreaming, liveToolCalls, liveToolCallMap])
  const orchestrationAnchorIndex = useMemo(() => {
    if (!normalizedContent || !orchestrationRun) return -1
    return normalizedContent.findIndex(
      (block) =>
        block.type === 'tool_use' && block.name === TASK_TOOL_NAME && !block.input.run_in_background
    )
  }, [normalizedContent, orchestrationRun])
  const trackedChangeByToolUseId = useMemo(() => {
    const map = new Map<string, AgentRunFileChange>()
    for (const change of runChangeSet?.changes ?? []) {
      if (change.toolUseId) map.set(change.toolUseId, change)
    }
    return map
  }, [runChangeSet])
  const collapseExecutionRunsByDefault = useSettingsStore(
    (state) => state.collapseExecutionRunsByDefault
  )
  const toolExecutionDensity = useSettingsStore((state) => state.toolExecutionDensity)
  const sessionTasks = useTaskStore((state) => {
    if (!sessionId) return EMPTY_SESSION_TASKS
    return (
      state.tasksBySession[sessionId] ??
      (state.currentSessionId === sessionId ? state.tasks : EMPTY_SESSION_TASKS)
    )
  })
  const executionRuns = useMemo(
    () =>
      buildExecutionOutline(normalizedContent, {
        isStreaming,
        alwaysExpand: !collapseExecutionRunsByDefault,
        toolResults,
        liveToolCallMap: effectiveLiveToolCallMap
      }),
    [
      collapseExecutionRunsByDefault,
      effectiveLiveToolCallMap,
      isStreaming,
      normalizedContent,
      toolResults
    ]
  )
  const [executionRunState, setExecutionRunState] = useState<{
    msgId?: string
    expandedByRunId: Record<string, boolean>
  }>({ msgId, expandedByRunId: {} })
  const expandedRunOverrides =
    executionRunState.msgId === msgId ? executionRunState.expandedByRunId : {}
  const runPresentation = useMemo(
    () =>
      buildChatRunPresentation({
        runs: executionRuns,
        changeSet: runChangeSet,
        tasks: sessionTasks,
        usage,
        hasRunError
      }),
    [executionRuns, runChangeSet, sessionTasks, usage, hasRunError]
  )

  const turnAnchorRef = React.useRef<HTMLDivElement | null>(null)
  const turnFoldTopRef = React.useRef<HTMLDivElement | null>(null)
  const turnFoldContentId = `${useId()}-turn-process`
  const [turnFoldOverride, setTurnFoldOverride] = useState<{
    msgId?: string
    collapsed: boolean
  } | null>(null)
  const [turnAutoCollapsed, setTurnAutoCollapsed] = useState(false)
  const turnElapsedMs = useMemo(() => {
    let started: number | undefined
    let completed: number | undefined
    for (const run of executionRuns) {
      for (const item of run.visibleItems) {
        if (item.startedAt !== undefined) {
          started = started === undefined ? item.startedAt : Math.min(started, item.startedAt)
        }
        if (item.completedAt !== undefined) {
          completed =
            completed === undefined ? item.completedAt : Math.max(completed, item.completedAt)
        }
      }
    }
    return started !== undefined && completed !== undefined
      ? Math.max(0, completed - started)
      : undefined
  }, [executionRuns])
  const turnRunIds = useMemo(() => executionRuns.map((run) => run.id).join('|'), [executionRuns])
  const turnNeedsAttention = executionRuns.some(
    (run) =>
      run.status === 'running' || run.status === 'failed' || run.status === 'pending-approval'
  )
  const turnAllSucceeded =
    executionRuns.length > 0 && executionRuns.every((run) => run.status === 'completed')
  const turnManualOverride =
    turnFoldOverride && turnFoldOverride.msgId === msgId ? turnFoldOverride.collapsed : undefined
  const turnFolded = turnManualOverride ?? turnAutoCollapsed

  useEffect(() => {
    if (turnManualOverride !== undefined) return
    if (
      !turnRunIds ||
      !collapseExecutionRunsByDefault ||
      isStreaming ||
      !turnAllSucceeded ||
      turnNeedsAttention
    ) {
      return
    }
    if (!isLiveMode) {
      setTurnAutoCollapsed(true)
      return
    }
    const timer = setTimeout(() => setTurnAutoCollapsed(true), FOLD_HOLD_MS)
    return () => clearTimeout(timer)
  }, [
    collapseExecutionRunsByDefault,
    isLiveMode,
    isStreaming,
    turnAllSucceeded,
    turnManualOverride,
    turnNeedsAttention,
    turnRunIds
  ])

  useFoldAnchor(turnAnchorRef, turnFolded, turnFoldTopRef, executionRuns.length > 0)
  const hasStructuredThinkingBlocks = useMemo(
    () => normalizedContent?.some((block) => block.type === 'thinking') ?? false,
    [normalizedContent]
  )
  const lastStructuredTextIdx = useMemo(() => {
    if (!isStreaming || !normalizedContent) return -1
    return normalizedContent.reduce(
      (acc: number, block, idx) => (block.type === 'text' ? idx : acc),
      -1
    )
  }, [isStreaming, normalizedContent])

  useEffect(() => {
    if (!isLiveMode || !msgId || isStreaming) return
    void refreshRunChanges(msgId, {
      ...(sessionId ? { sessionId } : {}),
      ...(messageToolUseIds.length > 0 ? { toolUseIds: messageToolUseIds } : {})
    })
    if (isLastAssistantMessage && sessionId) {
      void refreshSessionRunChanges(sessionId, {
        ...(sessionAssistantMessageIds.length > 0
          ? { assistantMessageIds: [...sessionAssistantMessageIds] }
          : {}),
        ...(sessionToolUseIds.length > 0 ? { toolUseIds: [...sessionToolUseIds] } : {})
      })
    }
  }, [
    isLastAssistantMessage,
    isLiveMode,
    isStreaming,
    messageToolUseIds,
    msgId,
    refreshRunChanges,
    refreshSessionRunChanges,
    sessionAssistantMessageIds,
    sessionId,
    sessionToolUseIds
  ])

  const renderItems = useMemo(() => {
    if (!normalizedContent) return []
    const items: AssistantRenderItem[] = []
    const runByStartIndex = new Map(executionRuns.map((run) => [run.startBlockIndex, run]))
    const coveredToolIndices = new Set(
      executionRuns.flatMap((run) => run.items.map((item) => item.blockIndex))
    )
    for (let i = 0; i < normalizedContent.length; i++) {
      const block = normalizedContent[i]
      const executionRun = runByStartIndex.get(i)
      if (executionRun) {
        items.push({ kind: 'execution-run', run: executionRun })
        continue
      }
      if (block.type === 'tool_use' && coveredToolIndices.has(i)) continue
      if (block.type === 'tool_use' && !shouldShowToolInMessageList(block.name)) continue
      if (
        block.type === 'tool_use' &&
        !SPECIAL_TOOLS.has(block.name) &&
        !TEAM_TOOL_NAMES.has(block.name) &&
        block.name !== TASK_TOOL_NAME
      ) {
        const last = items[items.length - 1]
        if (last && last.kind === 'group' && last.toolName === block.name) {
          last.indices.push(i)
        } else {
          items.push({ kind: 'group', toolName: block.name, indices: [i] })
        }
        continue
      }
      items.push({ kind: 'block', index: i })
    }
    return items
  }, [executionRuns, normalizedContent])

  const inlineCompactSummaryEntries = useMemo(() => {
    if (!msgId || inlineCompactSummaries.length === 0) return []
    const entries: InlineCompactSummaryEntry[] = []
    for (const message of inlineCompactSummaries) {
      const anchor = message.meta?.compactSummary?.displayAnchor
      if (!anchor || anchor.assistantMessageId !== msgId) continue
      entries.push({
        message,
        afterContentBlockCount: Number.isFinite(anchor.afterContentBlockCount)
          ? Math.max(0, Math.floor(anchor.afterContentBlockCount))
          : 0,
        ...(anchor.afterToolUseId ? { afterToolUseId: anchor.afterToolUseId } : {})
      })
    }
    return entries.sort((a, b) => a.afterContentBlockCount - b.afterContentBlockCount)
  }, [inlineCompactSummaries, msgId])

  const renderItemsWithInlineSummaries = useMemo<AssistantRenderItemWithInlineSummary[]>(() => {
    if (!normalizedContent || inlineCompactSummaryEntries.length === 0) return renderItems
    const summariesByInsertIndex = new Map<number, UnifiedMessage[]>()
    const getItemIndices = (item: AssistantRenderItem): number[] =>
      item.kind === 'block'
        ? [item.index]
        : item.kind === 'execution-run'
          ? item.run.items.map((runItem) => runItem.blockIndex)
          : item.indices

    for (const entry of inlineCompactSummaryEntries) {
      let insertAfterIndex = -1
      if (entry.afterToolUseId) {
        insertAfterIndex = renderItems.findIndex((item) =>
          getItemIndices(item).some((index) => {
            const block = normalizedContent[index]
            return block?.type === 'tool_use' && block.id === entry.afterToolUseId
          })
        )
      }
      if (insertAfterIndex < 0) {
        for (let index = 0; index < renderItems.length; index += 1) {
          if (Math.max(...getItemIndices(renderItems[index])) < entry.afterContentBlockCount) {
            insertAfterIndex = index
          }
        }
      }
      const existing = summariesByInsertIndex.get(insertAfterIndex)
      if (existing) existing.push(entry.message)
      else summariesByInsertIndex.set(insertAfterIndex, [entry.message])
    }

    const items: AssistantRenderItemWithInlineSummary[] = []
    const pushSummaries = (insertAfterIndex: number): void => {
      for (const message of summariesByInsertIndex.get(insertAfterIndex) ?? []) {
        items.push({ kind: 'compact-summary', message })
      }
    }
    pushSummaries(-1)
    for (let index = 0; index < renderItems.length; index += 1) {
      items.push(renderItems[index])
      pushSummaries(index)
    }
    return items
  }, [inlineCompactSummaryEntries, normalizedContent, renderItems])

  const toolRenderCtx = {
    isStreaming,
    isLastAssistantMessage,
    sessionId,
    toolResults,
    effectiveLiveToolCallMap,
    hiddenToolUseIds,
    orchestrationRun,
    orchestrationAnchorIndex,
    trackedChangeByToolUseId,
    liveScaleInClassName,
    liveFadeInClassName
  }

  const renderContent = (): React.JSX.Element => {
    const shouldShowImageGeneratingLoader = isGeneratingImage && isStreaming
    const hasEmptyContent =
      (typeof content === 'string' && content.length === 0) ||
      (Array.isArray(normalizedContent) && normalizedContent.length === 0)
    const generatingImagePreviewSrc =
      generatingImagePreview?.source.type === 'base64' && generatingImagePreview.source.data
        ? `data:${generatingImagePreview.source.mediaType || 'image/png'};base64,${generatingImagePreview.source.data}`
        : (generatingImagePreview?.source.url ?? '')

    if (shouldShowImageGeneratingLoader && hasEmptyContent) {
      return (
        <div className={liveComponentClassName || undefined}>
          <ImageGeneratingLoader
            previewSrc={generatingImagePreviewSrc || undefined}
            previewFilePath={generatingImagePreview?.source.filePath}
            startedAt={imageGenerationTiming?.startedAt}
          />
        </div>
      )
    }
    if (generatingImagePreviewSrc && hasEmptyContent) {
      return (
        <div className={liveComponentClassName || undefined}>
          <ImagePreview
            src={generatingImagePreviewSrc}
            alt="Generated image preview"
            filePath={generatingImagePreview?.source.filePath}
          />
        </div>
      )
    }
    if (isStreaming && hasEmptyContent) {
      return (
        <div className={liveComponentClassName || undefined}>
          <ModelThinkingIndicator
            modelName={thinkingModel.modelName}
            label={t('assistantMessage.thinkingStatus', { defaultValue: 'Thinking...' })}
          />
        </div>
      )
    }
    if (hasEmptyContent) return <></>

    if (typeof content === 'string') {
      const segments = stringSegments ?? []
      if (!segments.some((s) => s.type === 'think')) {
        return (
          <div className="space-y-2">
            {isStreaming ? (
              <ModelThinkingIndicator
                modelName={thinkingModel.modelName}
                label={t('assistantMessage.thinkingStatus', { defaultValue: 'Thinking...' })}
              />
            ) : null}
            <div className={MARKDOWN_WRAPPER_CLASS}>
              <StreamingMarkdownContent text={content} isStreaming={!!isStreaming} />
              {isStreaming && (
                <span className={getLiveOutputCursorClass(liveOutputAnimationStyle)} />
              )}
            </div>
          </div>
        )
      }
      const lastTextSegIdx = segments.reduce(
        (acc: number, s, idx) => (s.type === 'text' ? idx : acc),
        -1
      )
      const lastSegment = segments[segments.length - 1]
      const showOuterCursor = isStreaming && !(lastSegment?.type === 'think' && !lastSegment.closed)
      return (
        <div className="space-y-2">
          {isStreaming ? (
            <ModelThinkingIndicator
              modelName={thinkingModel.modelName}
              label={t('assistantMessage.thinkingStatus', { defaultValue: 'Thinking...' })}
            />
          ) : null}
          {segments.map((seg, idx) =>
            seg.type === 'think' ? (
              <ThinkingBlock
                key={`${idx}-${seg.closed ? 'settled' : 'active'}`}
                thinking={seg.content}
                isStreaming={!!isStreaming && !seg.closed}
              />
            ) : (
              <div key={idx} className={MARKDOWN_WRAPPER_CLASS}>
                <StreamingMarkdownContent
                  text={seg.content}
                  isStreaming={!!isStreaming && idx === lastTextSegIdx}
                />
              </div>
            )
          )}
          {showOuterCursor && (
            <span className={getLiveOutputCursorClass(liveOutputAnimationStyle)} />
          )}
        </div>
      )
    }

    if (!normalizedContent) return <div className={MARKDOWN_WRAPPER_CLASS} />

    const turnElapsedLabel = formatTurnElapsed(turnElapsedMs)
    return (
      <div className="space-y-2" ref={turnAnchorRef}>
        {orchestrationRun && orchestrationAnchorIndex < 0 ? (
          <OrchestrationBlock run={orchestrationRun} />
        ) : null}
        {executionRuns.length > 0 ? (
          <div ref={turnFoldTopRef}>
            <button
              type="button"
              aria-expanded={!turnFolded}
              aria-controls={turnFoldContentId}
              onClick={() => setTurnFoldOverride({ msgId, collapsed: !turnFolded })}
              className="group/row flex min-h-[26px] w-full items-center gap-2 bg-transparent py-0.5 pl-[21px] pr-1 text-left text-[13px]"
            >
              <RowText tone="action">
                {turnElapsedLabel
                  ? t('assistantMessage.turnFold.elapsed', { duration: turnElapsedLabel })
                  : t('assistantMessage.turnFold.process')}
              </RowText>
              <RowChevron expanded={!turnFolded} />
              <span className="sr-only">
                {turnFolded
                  ? t('assistantMessage.turnFold.expand')
                  : t('assistantMessage.turnFold.collapse')}
              </span>
            </button>
          </div>
        ) : null}
        {turnFolded ? (
          <div id={turnFoldContentId} className="space-y-1">
            {executionRuns.flatMap((run) =>
              run.forcedItems.map((runItem) => {
                const block = normalizedContent[runItem.blockIndex]
                return block?.type === 'tool_use'
                  ? renderAssistantToolBlock(
                      block,
                      block.id,
                      runItem.blockIndex,
                      toolRenderCtx,
                      'full'
                    )
                  : null
              })
            )}
          </div>
        ) : null}
        {renderItemsWithInlineSummaries.map((item) => {
          if (item.kind === 'compact-summary') {
            return (
              <ContextCompressionMessage
                key={`compact-summary-${item.message.id}`}
                message={item.message}
              />
            )
          }

          if (item.kind === 'block') {
            const block = normalizedContent[item.index]
            switch (block.type) {
              case 'thinking':
                return (
                  <ThinkingBlock
                    key={`${item.index}-${block.completedAt ? 'settled' : 'active'}`}
                    thinking={block.thinking}
                    isStreaming={isStreaming}
                    startedAt={block.startedAt}
                    completedAt={block.completedAt}
                  />
                )
              case 'text': {
                if (hasStructuredThinkingBlocks) {
                  const visibleText = stripThinkTags(block.text)
                  if (!visibleText.trim()) return null
                  return (
                    <div key={item.index} className={MARKDOWN_WRAPPER_CLASS}>
                      <StreamingMarkdownContent
                        text={visibleText}
                        isStreaming={!!isStreaming && item.index === lastStructuredTextIdx}
                      />
                    </div>
                  )
                }
                const textSegments = parseThinkTags(block.text)
                if (!textSegments.some((s) => s.type === 'think')) {
                  return (
                    <div key={item.index} className={MARKDOWN_WRAPPER_CLASS}>
                      <StreamingMarkdownContent
                        text={block.text}
                        isStreaming={!!isStreaming && item.index === lastStructuredTextIdx}
                      />
                    </div>
                  )
                }
                const isBlockStreaming = !!(isStreaming && item.index === lastStructuredTextIdx)
                const lastTxtSeg = textSegments.reduce(
                  (acc: number, s, j) => (s.type === 'text' ? j : acc),
                  -1
                )
                return (
                  <div key={item.index}>
                    {textSegments.map((seg, j) =>
                      seg.type === 'think' ? (
                        <ThinkingBlock
                          key={`${item.index}-${j}-${seg.closed ? 'settled' : 'active'}`}
                          thinking={seg.content}
                          isStreaming={isBlockStreaming && !seg.closed}
                        />
                      ) : (
                        <div key={j} className={MARKDOWN_WRAPPER_CLASS}>
                          <StreamingMarkdownContent
                            text={seg.content}
                            isStreaming={isBlockStreaming && j === lastTxtSeg}
                          />
                        </div>
                      )
                    )}
                  </div>
                )
              }
              case 'image': {
                const imgBlock = block as Extract<ContentBlock, { type: 'image' }>
                const imgSrc =
                  imgBlock.source.type === 'base64' && imgBlock.source.data
                    ? `data:${imgBlock.source.mediaType || 'image/png'};base64,${imgBlock.source.data}`
                    : (imgBlock.source.url ?? '')
                if (!imgSrc && !imgBlock.source.filePath) return null
                const editableImage = imageBlockToAttachment(imgBlock)
                const actions =
                  canEditGeneratedImages && sessionId && editableImage
                    ? [
                        {
                          key: 'edit',
                          label: t('assistantMessage.editImage', { defaultValue: 'Edit image' }),
                          icon: <Pencil className="size-4" />,
                          onClick: () =>
                            openImageEditor({ sessionId, image: editableImage, mode: 'edit' })
                        },
                        {
                          key: 'mask',
                          label: t('assistantMessage.maskEditImage', { defaultValue: 'Mask edit' }),
                          icon: <Eraser className="size-4" />,
                          onClick: () =>
                            openImageEditor({ sessionId, image: editableImage, mode: 'mask' })
                        }
                      ]
                    : undefined
                return (
                  <ScaleIn key={item.index} className={liveScaleInClassName}>
                    <ImagePreview
                      src={imgSrc}
                      alt="Generated image"
                      filePath={imgBlock.source.filePath}
                      actions={actions}
                    />
                  </ScaleIn>
                )
              }
              case 'image_error':
                return (
                  <ScaleIn key={item.index} className={liveScaleInClassName}>
                    <ImageGenerationErrorCard code={block.code} message={block.message} />
                  </ScaleIn>
                )
              case 'agent_error':
                return (
                  <ScaleIn key={item.index} className={liveScaleInClassName}>
                    <AgentErrorCard
                      code={block.code}
                      message={block.message}
                      errorType={block.errorType}
                      details={block.details}
                      stackTrace={block.stackTrace}
                      onRetry={onRetry && msgId ? () => onRetry(msgId) : undefined}
                    />
                  </ScaleIn>
                )
              case 'tool_use':
                return renderAssistantToolBlock(block, block.id, item.index, toolRenderCtx)
              case 'extension':
                return (
                  <details
                    key={item.index}
                    className="rounded-lg border border-border/60 bg-muted/20 px-3 py-2 text-xs"
                  >
                    <summary className="cursor-pointer font-medium">
                      {t('assistantMessage.extensionContent', { kind: block.kind })}
                    </summary>
                    <pre className="mt-2 overflow-auto whitespace-pre-wrap break-words text-[11px] text-muted-foreground">
                      {JSON.stringify(block.data, null, 2)}
                    </pre>
                  </details>
                )
              default:
                return null
            }
          }

          if (item.kind === 'execution-run') {
            const run = item.run
            if (turnFolded) return null
            const expanded = expandedRunOverrides[run.id] ?? run.defaultExpanded
            const renderRunItems = (runItems: ToolExecutionItem[]): React.ReactNode =>
              runItems.map((runItem) => {
                const block = normalizedContent[runItem.blockIndex]
                return block?.type === 'tool_use'
                  ? renderAssistantToolBlock(
                      block,
                      block.id,
                      runItem.blockIndex,
                      toolRenderCtx,
                      runItem.visibility !== 'ordinary' || run.status === 'running'
                        ? 'full'
                        : toolExecutionDensity === 'verbose'
                          ? 'full'
                          : toolExecutionDensity === 'compact'
                            ? 'hidden-detail'
                            : 'summary'
                    )
                  : null
              })
            return (
              <ExecutionRunSummary
                key={run.id}
                run={run}
                expanded={expanded}
                onToggle={() =>
                  setExecutionRunState((current) => ({
                    msgId,
                    expandedByRunId: {
                      ...(current.msgId === msgId ? current.expandedByRunId : {}),
                      [run.id]: !expanded
                    }
                  }))
                }
                collapsedContent={renderRunItems(run.forcedItems)}
              >
                {renderRunItems(run.visibleItems)}
              </ExecutionRunSummary>
            )
          }

          const groupBlocks = item.indices.map(
            (idx) => normalizedContent[idx] as Extract<ContentBlock, { type: 'tool_use' }>
          )
          const groupToolCalls = groupBlocks.map((block) =>
            buildToolCallRenderState(block, {
              isStreaming,
              toolResults,
              liveToolCallMap: effectiveLiveToolCallMap
            })
          )
          const groupKey = groupBlocks[0]?.id ?? `group-${item.indices[0]}`
          return (
            <ScaleIn key={groupKey} className={liveScaleInClassName}>
              <ToolCallGroup
                toolName={item.toolName}
                items={groupToolCalls}
                collapsible={groupBlocks.length > 1}
              >
                {groupToolCalls.map((toolCall) =>
                  isBrowserToolName(toolCall.name) ? (
                    <BrowserToolCard
                      key={toolCall.toolUseId}
                      name={toolCall.name}
                      input={toolCall.input}
                      output={toolCall.output}
                      status={toolCall.status}
                      error={toolCall.error}
                    />
                  ) : (
                    <ToolCallCard
                      key={toolCall.toolUseId}
                      toolUseId={toolCall.toolUseId}
                      name={toolCall.name}
                      input={toolCall.input}
                      output={toolCall.output}
                      status={toolCall.status}
                      error={toolCall.error}
                      startedAt={toolCall.startedAt}
                      completedAt={toolCall.completedAt}
                    />
                  )
                )}
              </ToolCallGroup>
            </ScaleIn>
          )
        })}
        {isStreaming && <span className={getLiveOutputCursorClass(liveOutputAnimationStyle)} />}
        {shouldShowImageGeneratingLoader && (
          <div className={`pt-3${liveComponentClassName ? ` ${liveComponentClassName}` : ''}`}>
            <ImageGeneratingLoader
              previewSrc={generatingImagePreviewSrc || undefined}
              previewFilePath={generatingImagePreview?.source.filePath}
              startedAt={imageGenerationTiming?.startedAt}
            />
          </div>
        )}
      </div>
    )
  }

  const plainText =
    typeof content === 'string'
      ? stripThinkTags(content)
      : Array.isArray(content)
        ? content
            .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
            .map((b) => stripThinkTags(b.text))
            .join('\n')
        : ''

  const requestTrace = msgId ? getRequestTraceInfo(msgId) : undefined
  const completionSummary = useMemo(
    () =>
      buildCompletionSummaryData({
        usage,
        fallbackTokens,
        meta,
        renderMode,
        requestDebugInfo,
        requestTrace,
        sessionModelBinding,
        thinkingModel,
        t: (key, options) => String(t(key, options as never))
      }),
    [
      activeWorkspaceId,
      fallbackTokens,
      meta,
      olaWorkspaces,
      renderMode,
      requestDebugInfo,
      requestTrace,
      sessionModelBinding,
      t,
      thinkingModel,
      usage,
      workspaceResourcesById
    ]
  )

  const rawAvatarModel = meta?.requestModel ?? completionSummary ?? thinkingModel
  const avatarModel = useMemo(() => {
    const managed = resolveWorkspaceManagedModel(
      'providerId' in rawAvatarModel ? rawAvatarModel.providerId : null,
      rawAvatarModel.modelId
    )
    if (!managed) return rawAvatarModel
    const needsNameFix =
      !rawAvatarModel.modelName || rawAvatarModel.modelName === rawAvatarModel.modelId
    return {
      ...rawAvatarModel,
      modelName: needsNameFix ? managed.modelName : rawAvatarModel.modelName,
      modelIcon: rawAvatarModel.modelIcon ?? managed.modelIcon,
      providerName: rawAvatarModel.providerName ?? managed.providerName,
      providerBuiltinId: rawAvatarModel.providerBuiltinId ?? managed.providerBuiltinId
    }
  }, [activeWorkspaceId, olaWorkspaces, rawAvatarModel, workspaceResourcesById])
  const modelLabel = avatarModel.modelName?.trim() || avatarModel.modelId?.trim() || ''
  const providerLabel = avatarModel.providerName?.trim() || ''
  const headerModelText =
    providerLabel && modelLabel && providerLabel !== modelLabel
      ? `${providerLabel} / ${modelLabel}`
      : modelLabel

  const showActionBar =
    !isStreaming &&
    Boolean(
      plainText ||
        completionSummary ||
        (isLiveMode && sessionId && msgId) ||
        (msgId && onDelete) ||
        (devMode && debugInfo) ||
        (showContinue && onContinue) ||
        (showRetry && onRetry)
    )

  return (
    <div className="group/msg min-w-0">
      {headerModelText ? (
        <div
          data-testid="assistant-model-header"
          className="mb-1.5 flex items-center gap-1.5 text-[11.5px] text-muted-foreground/70"
        >
          <ModelIcon
            icon={avatarModel.modelIcon ?? undefined}
            modelId={avatarModel.modelId ?? undefined}
            providerBuiltinId={avatarModel.providerBuiltinId ?? undefined}
            size={13}
            className="shrink-0"
          />
          <span className="truncate">{headerModelText}</span>
        </div>
      ) : null}
      <div className="min-w-0 overflow-hidden">
        {requestRetryState && (
          <div className="mb-3 flex items-start gap-2 rounded-lg border border-amber-500/25 bg-amber-500/8 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
            <RotateCcw className="mt-0.5 size-3.5 shrink-0 animate-spin" />
            <div className="min-w-0 flex-1">
              <div className="font-medium">
                {t('assistantMessage.retryingRequest', { defaultValue: 'Request retrying' })}
              </div>
              <div className="mt-0.5 break-words text-[11px] text-amber-700/80 dark:text-amber-200/80">
                {t('assistantMessage.retryingRequestDetail', {
                  defaultValue:
                    'Attempt {{attempt}} / {{maxAttempts}} retry, resend after {{delay}}{{statusSuffix}}',
                  attempt: requestRetryState.attempt,
                  maxAttempts: requestRetryState.maxAttempts,
                  delay: formatRetryDelay(requestRetryState.delayMs),
                  statusSuffix: requestRetryState.statusCode
                    ? t('assistantMessage.retryStatusSuffix', {
                        statusCode: requestRetryState.statusCode
                      })
                    : ''
                })}
                {requestRetryState.reason ? ` · ${requestRetryState.reason}` : ''}
              </div>
            </div>
            {onCancelRequestRetry ? (
              <button
                type="button"
                className="shrink-0 rounded-md border border-amber-500/30 px-2 py-1 font-medium transition-colors hover:bg-amber-500/10"
                onClick={onCancelRequestRetry}
              >
                {t('assistantMessage.cancelRetry')}
              </button>
            ) : null}
          </div>
        )}
        {!isStreaming && capabilityNotice?.toolNames.length ? (
          <RunCapabilityNotice toolNames={capabilityNotice.toolNames} />
        ) : null}
        {collapsed ? (
          <div className="rounded-lg border border-border/60 bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
            <div className="max-h-10 overflow-hidden whitespace-pre-wrap break-words">
              {plainText.trim() || t('messageActions.collapsedMessage')}
            </div>
          </div>
        ) : (
          <>
            {renderContent()}
            {!isStreaming && runPresentation?.changeSummary.fileCount ? (
              <SessionChangeSummaryCard
                sessionId={sessionId}
                messageId={msgId}
                toolUseIds={messageToolUseIds}
              />
            ) : null}
            {!isStreaming && desktopReplayTrace && desktopReplayTrace.totalSteps > 0 ? (
              <DesktopExecutionReplayCard
                trace={desktopReplayTrace}
                userPrompt={desktopReplayUserPrompt}
                assistantSummary={plainText.trim().slice(0, 200)}
              />
            ) : null}
            {!isStreaming && isLiveMode && runOutcome && !plainText.trim() ? (
              <FinalOutcomeCard outcome={runOutcome.outcome} />
            ) : null}
          </>
        )}
        {showActionBar ? (
          <AssistantActionBar
            plainText={plainText}
            content={content}
            toolResults={toolResults}
            msgId={msgId}
            sessionId={sessionId}
            isLiveMode={isLiveMode}
            isLastAssistantMessage={isLastAssistantMessage}
            showContinue={showContinue}
            showRetry={showRetry}
            devMode={devMode}
            debugInfo={debugInfo}
            completionSummary={completionSummary}
            collapsed={collapsed}
            onToggleCollapsed={() => setCollapsed((value) => !value)}
            onContinue={onContinue}
            onRetry={onRetry}
            onDelete={onDelete}
            onRequestContextCompression={onRequestContextCompression}
          />
        ) : null}
      </div>
    </div>
  )
}
