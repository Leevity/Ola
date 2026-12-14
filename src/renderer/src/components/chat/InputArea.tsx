import { useWorkspaceStore } from '@renderer/stores/workspace-store'
import { workspaceModelProviders } from '@renderer/lib/workspace-models'
import * as React from 'react'
import { useState as useLocalState } from 'react'
import { toast } from 'sonner'
import {
  ArrowUp,
  Square,
  FolderOpen,
  AlertTriangle,
  FileUp,
  FileCode2,
  Sparkles,
  X,
  Trash2,
  ClipboardList,
  Globe,
  Wand2,
  Command,
  Target,
  Puzzle,
  ShieldAlert,
  ShieldCheck,
  Check,
  ChevronDown,
  FileText,
  RefreshCw,
  Settings2
} from 'lucide-react'
import { Button } from '@renderer/components/ui/button'
import { isImeCommitKey } from '@renderer/lib/keyboard-composition'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@renderer/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@renderer/components/ui/popover'
import { Spinner } from '@renderer/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import {
  modelExplicitlyRejectsVision,
  modelSupportsVision,
  useProviderStore
} from '@renderer/stores/provider-store'
import type {
  AIModelConfig,
  MessageRequestModelMeta,
  SelectedFileReference
} from '@renderer/lib/api/types'
import { useSettingsStore } from '@renderer/stores/settings-store'
import { updateWebSearchToolRegistration } from '@renderer/lib/tools'
import { useUIStore, type AppMode } from '@renderer/stores/ui-store'
import {
  isConversationMode,
  isPlanAwaitingDecision,
  makeSessionModeKey,
  mapConversationModeToSendParams,
  resolveEffectiveConversationMode,
  type ConversationMode
} from '@renderer/lib/conversation-mode'
import {
  formatCacheHitRate,
  formatTokens,
  getUsageCacheHitRate
} from '@renderer/lib/format-tokens'
import { buildSystemPromptParts } from '@renderer/lib/agent/system-prompt'
import {
  estimateContextBreakdown,
  type ContextBreakdownKind
} from '@renderer/lib/agent/context-usage'
import { toolRegistry } from '@renderer/lib/agent/tool-registry'
import {
  getEffectiveContextWindow,
  isCompactBoundaryMessage,
  resolveCompressionContextLength,
  resolveCompressionReservedOutputBudget,
  resolveCompressionThreshold
} from '@renderer/lib/agent/context-compression'
import { selectSessionPendingApproval } from '@renderer/lib/agent/session-scoped-agent-state'
import { usePromptRecommendation } from '@renderer/hooks/use-prompt-recommendation'
import { arbitrateComposerKey } from '@renderer/lib/recommendation/assist-policy'
import { useHotFileHint } from '@renderer/lib/recommendation/use-hot-file-hint'
import { PromptTemplatesModal } from './PromptTemplateDialog'
import { useAgentStore } from '@renderer/stores/agent-store'
import { useChatStore } from '@renderer/stores/chat-store'
import { useChannelStore } from '@renderer/stores/channel-store'
import {
  getHomeInputDraftKey,
  getProjectInputDraftKey,
  getSessionInputDraftKey,
  hasInputDraftContent,
  type InputDraftValue,
  useInputDraftStore
} from '@renderer/stores/input-draft-store'
import { useShallow } from 'zustand/react/shallow'
import { useStoreWithEqualityFn } from 'zustand/traditional'
import { useTranslation } from 'react-i18next'
import {
  ACCEPTED_IMAGE_TYPES,
  cloneImageAttachments,
  fileToImageAttachment,
  hasEditableDraftContent,
  isVisionInputUnsupportedError,
  type EditableUserMessageDraft,
  type ImageAttachment
} from '@renderer/lib/image-attachments'
import {
  createSelectFileToken,
  getSelectFileMentionQuery,
  selectFileTextToPlainText
} from '@renderer/lib/select-file-tags'
import {
  deserializeEditorState,
  documentHasFileReferences,
  editorDocumentToPlainText,
  ensureSelectedFile,
  mergeSelectedFiles,
  createPluginReferenceNode,
  createTextReplacementNode,
  removeReferenceNode,
  replaceEditorRange,
  serializeEditorDocument,
  type EditorDocumentNode,
  type SelectedFileItem
} from '@renderer/lib/select-file-editor'
import { SkillsMenu } from './SkillsMenu'
import { ConversationModeMenu } from './ConversationModeMenu'
import { ModelSwitcher } from './ModelSwitcher'
import { PendingQueue } from './PendingQueue'
import { ModelIcon } from '@renderer/components/settings/provider-icons'
import { FileAwareEditor, type FileAwareEditorHandle } from './FileAwareEditor'
import { listCommands, type CommandCatalogItem } from '@renderer/lib/commands/command-loader'
import { usePlanStore } from '@renderer/stores/plan-store'
import { useGoalStore } from '@renderer/stores/goal-store'
import { useSkillsStore } from '@renderer/stores/skills-store'
import { resolveSessionModelSelection } from '@renderer/lib/session-model-resolution'
import { resolvePluginsForProject, useAppPluginStore } from '@renderer/stores/app-plugin-store'
import { validateGoalObjective } from '@renderer/lib/agent/goal-context'
import {
  APP_PLUGIN_DESCRIPTORS,
  BROWSER_PLUGIN_ID,
  IMAGE_PLUGIN_ID,
  PRODUCT_DESIGN_PLUGIN_ID,
  type AppPluginId
} from '@renderer/lib/app-plugin/types'
import {
  clearPendingSessionMessages,
  dispatchNextQueuedMessageForSession,
  getPendingSessionMessages,
  hydratePendingSessionQueue,
  isPendingSessionDispatchPaused,
  promotePendingSessionMessageForImmediateDispatch,
  quotePendingSessionMessageIntoConversation,
  removePendingSessionMessage,
  subscribePendingSessionMessages,
  updatePendingSessionMessageDraft,
  type SendMessageOptions,
  type PendingSessionMessageItem,
  type ManualCompressionResult
} from '@renderer/hooks/use-chat-actions'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger
} from '@renderer/components/ui/alert-dialog'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@renderer/components/ui/dialog'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { IPC } from '@renderer/lib/ipc/channels'
import { cn } from '@renderer/lib/utils'
import { resolveProjectMemoryTextFile } from '@renderer/lib/agent/memory-files'
import { isProjectSession, workspaceContextAvailable } from '@renderer/lib/session-scope'
import { getDroppedLocalPaths } from '@renderer/lib/drag-folder'
import { GoalSessionBar } from '@renderer/components/goal/GoalSessionControls'

interface ContextRingProps {
  sessionId?: string | null
  onCompressContext?: () => void | Promise<void>
  isCompressing?: boolean
  isStreaming?: boolean
}

const CONTEXT_BREAKDOWN_LABELS: Record<ContextBreakdownKind, { key: string; fallback: string }> = {
  messages: { key: 'input.contextBreakdown.messages', fallback: '消息' },
  instructions: { key: 'input.contextBreakdown.instructions', fallback: '项目与个人指令' },
  'tools-builtin': { key: 'input.contextBreakdown.toolsBuiltin', fallback: '系统工具' },
  system: { key: 'input.contextBreakdown.system', fallback: '系统提示词' },
  skills: { key: 'input.contextBreakdown.skills', fallback: '技能' },
  'tools-mcp': { key: 'input.contextBreakdown.toolsMcp', fallback: 'MCP 工具' }
}

function ContextRing({
  sessionId,
  onCompressContext,
  isCompressing = false,
  isStreaming = false
}: ContextRingProps): React.JSX.Element | null {
  const { t } = useTranslation('chat')
  const [popoverOpen, setPopoverOpen] = React.useState(false)
  const activeSession = useChatStore((s) => {
    if (!sessionId) return null
    const idx = s.sessionsById[sessionId]
    return idx !== undefined ? (s.sessions[idx] ?? null) : null
  })
  const mainModelSelectionMode = useSettingsStore((s) => s.mainModelSelectionMode)
  const contextCompressionThreshold = useSettingsStore((s) => s.contextCompressionThreshold)
  const channels = useChannelStore((s) => s.channels)
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId)
  const autoSelection = useUIStore((s) =>
    activeSession ? (s.autoModelSelectionsBySession[activeSession.id] ?? null) : null
  )

  const activeModelCfg = useProviderStore((s) => {
    const workspaceState = useWorkspaceStore.getState()
    const scopedProviders = [...s.providers, ...workspaceModelProviders(workspaceState)]
    const workspaceSelection = workspaceState.getModelSelection(activeWorkspaceId)
    const activeChannel = activeSession?.pluginId
      ? (channels.find((item) => item.id === activeSession.pluginId) ?? null)
      : null
    const selection = resolveSessionModelSelection({
      session: activeSession,
      providers: scopedProviders,
      activeProviderId: workspaceSelection?.providerId ?? s.activeProviderId,
      activeModelId: workspaceSelection?.modelId ?? s.activeModelId,
      globalMode: mainModelSelectionMode,
      channelProviderId: activeChannel?.providerId,
      channelModelId: activeChannel?.model
    })
    const providerId =
      selection.isAutoModeActive && autoSelection?.providerId
        ? autoSelection.providerId
        : selection.providerId
    const modelId =
      selection.isAutoModeActive && autoSelection?.modelId
        ? autoSelection.modelId
        : selection.modelId
    if (!providerId || !modelId) return null
    const provider = scopedProviders.find((p) => p.id === providerId)
    return provider?.models.find((m) => m.id === modelId) ?? null
  }) as AIModelConfig | null
  const compressionConfig = activeModelCfg
    ? {
        enabled: true,
        contextLength: resolveCompressionContextLength(activeModelCfg),
        threshold: resolveCompressionThreshold(contextCompressionThreshold),
        preCompressThreshold: 0.65,
        reservedOutputBudget: resolveCompressionReservedOutputBudget(activeModelCfg)
      }
    : null

  const [ctxUsedRaw, ctxLimitRaw, cacheHitRateRaw] = useStoreWithEqualityFn(
    useChatStore,
    React.useCallback(
      (s): [number | null, number | null, number | null] => {
        if (!sessionId) return [null, null, null]
        const idx = s.sessionsById[sessionId]
        const session = idx !== undefined ? s.sessions[idx] : undefined
        if (!session) return [null, null, null]
        const messages = session.messages
        for (let index = messages.length - 1; index >= 0; index -= 1) {
          const message = messages[index]
          if (isCompactBoundaryMessage(message)) break
          const usage = message.usage
          const contextTokens = usage?.contextTokens
          if (contextTokens === undefined || !Number.isFinite(contextTokens) || contextTokens <= 0)
            continue
          const contextLength = usage?.contextLength
          const hitRate = usage ? getUsageCacheHitRate(usage, activeModelCfg?.type) : null
          return [
            contextTokens,
            contextLength && Number.isFinite(contextLength) && contextLength > 0
              ? contextLength
              : null,
            hitRate && Number.isFinite(hitRate) && hitRate > 0 ? hitRate : null
          ]
        }
        return [session.messageCount === 0 ? 0 : null, null, null]
      },
      [activeModelCfg?.type, sessionId]
    ),
    (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2]
  )

  const breakdown = React.useMemo(() => {
    if (!popoverOpen || !activeSession) return null
    const systemParts = buildSystemPromptParts({
      mode: activeSession.mode === 'clarify' ? 'clarify' : 'execute',
      taskProfile: activeSession.taskProfile,
      workingFolder: activeSession.workingFolder,
      sessionId: activeSession.id,
      language: useSettingsStore.getState().language,
      planMode: Boolean(useUIStore.getState().planModesBySession[activeSession.id])
    })
    return estimateContextBreakdown({
      systemParts,
      messages: activeSession.messages,
      tools: toolRegistry.getStableDefinitions(),
      reportedContextTokens: ctxUsedRaw !== null && ctxUsedRaw > 0 ? ctxUsedRaw : undefined
    })
  }, [activeSession, ctxUsedRaw, popoverOpen])

  if (!sessionId || !activeSession) return null

  const ctxUsed = ctxUsedRaw
  const ctxLimit = ctxLimitRaw ?? compressionConfig?.contextLength ?? null
  const ctxGaugeLimit = compressionConfig ? getEffectiveContextWindow(compressionConfig) : ctxLimit

  if (!ctxGaugeLimit) return null

  const effectiveUsed = ctxUsed ?? breakdown?.totalTokens ?? null
  const pct = effectiveUsed === null ? null : (effectiveUsed / ctxGaugeLimit) * 100
  const clampedPct = Math.min(Math.max(pct ?? 0, 0), 100)
  const percentLabel = pct === null ? null : pct > 0 && pct < 0.1 ? '<0.1' : pct.toFixed(1)
  const usageLabel =
    percentLabel === null
      ? t('input.contextUsageUnavailable', { defaultValue: 'No context usage reported yet' })
      : t('input.contextUsageLabel', {
          defaultValue: 'Context usage: {{percent}}%',
          percent: percentLabel
        })
  const compactNumber =
    pct === null ? '–' : pct > 99 ? '99' : String(Math.round(pct))
  const tone = (pct ?? 0) >= 75 ? 'danger' : (pct ?? 0) >= 60 ? 'warn' : 'normal'
  const strokeColor =
    tone === 'danger'
      ? 'stroke-destructive'
      : tone === 'warn'
        ? 'stroke-amber-500'
        : 'stroke-primary'
  const barColor =
    tone === 'danger' ? 'bg-destructive' : tone === 'warn' ? 'bg-amber-500' : 'bg-primary'
  const canCompress = Boolean(onCompressContext) && !isCompressing && !isStreaming

  // Compact 16x16 SVG ring inside a 28x28 button
  const radius = 6
  const circumference = 2 * Math.PI * radius
  const dashOffset = circumference * (1 - clampedPct / 100)
  const maxSegmentTokens = breakdown
    ? Math.max(1, ...breakdown.segments.map((seg) => seg.tokens))
    : 1

  return (
    <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={usageLabel}
          title={usageLabel}
          className={cn(
            'flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring',
            isCompressing && 'opacity-70'
          )}
          onDoubleClick={() => {
            if (canCompress) onCompressContext?.()
          }}
          onMouseDown={(event) => {
            event.preventDefault()
          }}
        >
          <div className="relative flex size-4 items-center justify-center">
            <svg width={16} height={16} viewBox="0 0 16 16" className="-rotate-90">
              <circle
                cx={8}
                cy={8}
                r={radius}
                fill="none"
                className="stroke-muted-foreground/25"
                strokeWidth={2.5}
              />
              <circle
                cx={8}
                cy={8}
                r={radius}
                fill="none"
                className={`${strokeColor} transition-all duration-300`}
                strokeWidth={2.5}
                strokeDasharray={circumference}
                strokeDashoffset={dashOffset}
                strokeLinecap="round"
              />
            </svg>
            <span
              aria-hidden="true"
              className={cn(
                'absolute text-[8px] font-semibold leading-none tabular-nums select-none',
                tone === 'danger'
                  ? 'text-destructive'
                  : tone === 'warn'
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-foreground/80'
              )}
            >
              {compactNumber}
            </span>
          </div>
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        side="top"
        sideOffset={8}
        className="w-[268px] rounded-2xl border-border/60 p-2.5 shadow-lg"
      >
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11.5px] font-medium tabular-nums text-foreground">
              {t('input.contextBreakdown.title', { defaultValue: '上下文' })} ·{' '}
              {effectiveUsed !== null ? formatTokens(effectiveUsed) : '0'} /{' '}
              {formatTokens(ctxGaugeLimit)}
            </span>
            <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
              {breakdown?.isEstimate || ctxUsed === null || ctxUsed === 0
                ? t('input.contextBreakdown.estimated', { defaultValue: '估算' })
                : t('input.contextBreakdown.measured', { defaultValue: '实测' })}
            </span>
          </div>

          <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
            <div
              className={cn('h-full rounded-full transition-all duration-300', barColor)}
              style={{ width: `${clampedPct}%` }}
            />
          </div>

          {breakdown && (
            <div className="pt-1">
              <div className="mb-1 text-[10.5px] font-medium text-muted-foreground">
                {t('input.contextBreakdown.heading', { defaultValue: '占用归因' })}
              </div>
              <div className="space-y-0.5">
                {breakdown.segments.map((segment) => {
                  const labelSpec = CONTEXT_BREAKDOWN_LABELS[segment.kind]
                  const label = t(labelSpec.key, { defaultValue: labelSpec.fallback })
                  const dotOpacity = 0.25 + 0.75 * (segment.tokens / maxSegmentTokens)
                  const isMcp = segment.kind === 'tools-mcp'
                  const rowContent = (
                    <div
                      className={cn(
                        'flex items-center justify-between gap-2 rounded-lg px-1.5 py-1 text-[11.5px]',
                        isMcp && 'cursor-pointer transition-colors hover:bg-muted/70'
                      )}
                      onClick={
                        isMcp
                          ? () => {
                              setPopoverOpen(false)
                              useUIStore.getState().openSettingsPage('mcp')
                            }
                          : undefined
                      }
                    >
                      <span className="flex min-w-0 items-center gap-2 text-foreground/85">
                        <span
                          className="size-1.5 shrink-0 rounded-full bg-primary"
                          style={{ opacity: dotOpacity }}
                        />
                        <span className="truncate">{label}</span>
                      </span>
                      <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                        {segment.percent.toFixed(1)}%
                      </span>
                    </div>
                  )

                  if (isMcp && segment.detail && segment.detail.length > 0) {
                    return (
                      <Tooltip key={segment.kind}>
                        <TooltipTrigger asChild>{rowContent}</TooltipTrigger>
                        <TooltipContent side="left" className="max-w-[220px] space-y-1 p-2 text-xs">
                          <div className="font-medium text-foreground">
                            {t('input.contextBreakdown.mcpServers', {
                              defaultValue: 'MCP 服务占用'
                            })}
                          </div>
                          {segment.detail.map((entry) => (
                            <div
                              key={entry.name}
                              className="flex items-center justify-between gap-3 text-[11px]"
                            >
                              <span className="truncate text-muted-foreground">{entry.name}</span>
                              <span className="shrink-0 font-mono tabular-nums">
                                {formatTokens(entry.tokens)}
                              </span>
                            </div>
                          ))}
                        </TooltipContent>
                      </Tooltip>
                    )
                  }

                  return <React.Fragment key={segment.kind}>{rowContent}</React.Fragment>
                })}
              </div>
            </div>
          )}

          {cacheHitRateRaw !== null && cacheHitRateRaw > 0 && (
            <div className="flex items-center justify-between border-t border-border/50 pt-1.5 text-[11.5px]">
              <span className="text-muted-foreground">
                {t('input.contextBreakdown.cacheHitRate', { defaultValue: '缓存命中率' })}
              </span>
              <span className="font-mono text-[11px] font-medium tabular-nums text-foreground">
                {formatCacheHitRate(cacheHitRateRaw)}
              </span>
            </div>
          )}

          {onCompressContext && (
            <>
              <div className="my-1 h-px bg-border/60" />
              <button
                type="button"
                disabled={!canCompress}
                onClick={() => {
                  if (!canCompress) return
                  setPopoverOpen(false)
                  onCompressContext()
                }}
                className="flex w-full items-start gap-2 rounded-xl px-2 py-1.5 text-left transition-colors hover:bg-muted/70 disabled:cursor-not-allowed disabled:opacity-55"
              >
                <RefreshCw
                  className={cn(
                    'mt-0.5 size-3.5 shrink-0 text-muted-foreground',
                    isCompressing && 'animate-spin'
                  )}
                />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium text-foreground">
                    {t('input.compressNow', { defaultValue: '立即压缩' })}
                  </div>
                  <div className="truncate text-[10.5px] text-muted-foreground">
                    {isCompressing
                      ? t('input.compressingContext', { defaultValue: '正在压缩上下文…' })
                      : isStreaming
                        ? t('input.compressBlockedStreaming', {
                            defaultValue: '生成中无法压缩，请先停止当前输出'
                          })
                        : t('input.compressNowDesc', {
                            defaultValue: '整理历史对话，释放上下文空间'
                          })}
                  </div>
                </div>
              </button>
            </>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}

const placeholderKeys: Record<AppMode, string> = {
  chat: 'input.placeholder',
  clarify: 'input.placeholderClarify',
  execute: 'input.placeholderExecute'
}

const defaultRecommendationKeys: Record<AppMode, string> = {
  chat: 'input.recommendationDefaultChat',
  clarify: 'input.recommendationDefaultClarify',
  execute: 'input.recommendationDefaultExecute'
}

interface FileSearchItem {
  name: string
  path: string
}

interface SlashSuggestionItem {
  key: string
  name: string
  label?: string
  summary: string
  kind: 'command' | 'skill' | 'plugin'
  pluginId?: AppPluginId
}

interface AppPluginPromptItem {
  id: AppPluginId
  title: string
  description: string
}

const EMPTY_QUEUED_MESSAGES: PendingSessionMessageItem[] = []
const INTERNAL_FILE_DRAG_MIME = 'application/x-ola-file-paths'
const IMAGE_MEDIA_TYPE_BY_EXTENSION: Record<string, string> = {
  gif: 'image/gif',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp'
}
const MIN_INPUT_HEIGHT = 120
const DEFAULT_SESSION_INPUT_HEIGHT = 160
const MAX_INPUT_HEIGHT = 500
const MIN_MESSAGE_LIST_HEIGHT = 120
const EDITOR_MIN_HEIGHT = 60
const FALLBACK_MAX_VIEWPORT_RATIO = 0.6
const MAX_SLASH_COMMAND_RESULTS = 8
const BUILTIN_SLASH_COMMANDS: CommandCatalogItem[] = []
type ContextCompressionStatus = 'idle' | 'compressing' | ManualCompressionResult

function getAppPluginPromptContent(pluginId: AppPluginId): string {
  if (pluginId === PRODUCT_DESIGN_PLUGIN_ID) {
    return [
      `[Skill: ${PRODUCT_DESIGN_PLUGIN_ID}]`,
      'Use the Product Design workflow plugin for this request.',
      'Start by loading the product-design skill, confirm the design brief when needed, use saved Product Design context when relevant, and follow the workflow guardrails before building or handing off.'
    ].join('\n')
  }

  if (pluginId === IMAGE_PLUGIN_ID) {
    return [
      `[Plugin: ${pluginId}]`,
      'Use the Image Plugin for this request. When generating images, call ImageGenerate with a concrete prompt; when reference images are selected, pass them through reference_images.'
    ].join('\n')
  }

  if (pluginId === BROWSER_PLUGIN_ID) {
    return [
      `[Plugin: ${pluginId}]`,
      'Use the Browser Plugin for this request. Navigate, inspect, capture screenshots, and read page content with the browser tools when web evidence or prototype QA is needed.'
    ].join('\n')
  }

  return [
    `[Plugin: ${pluginId}]`,
    `Use the ${pluginId} plugin for this request when its tools or workflow are relevant.`
  ].join('\n')
}

function getSlashCommandQuery(text: string): string | null {
  const normalized = text.trimStart()
  const match = normalized.match(/^\/([^\s]*)$/)
  return match ? (match[1] ?? '') : null
}

function scoreSlashCommand(name: string, query: string): number {
  const normalizedName = name.toLowerCase()
  const normalizedQuery = query.trim().toLowerCase()

  if (!normalizedQuery) return 0
  if (normalizedName === normalizedQuery) return 0
  if (normalizedName.startsWith(normalizedQuery)) return 1

  const containsIndex = normalizedName.indexOf(normalizedQuery)
  if (containsIndex >= 0) return 10 + containsIndex

  let cursor = 0
  let gapScore = 0
  for (const char of normalizedQuery) {
    const nextIndex = normalizedName.indexOf(char, cursor)
    if (nextIndex < 0) return Number.POSITIVE_INFINITY
    gapScore += nextIndex - cursor
    cursor = nextIndex + 1
  }

  return 100 + gapScore
}

function areQueuedMessagesEqual(
  left: PendingSessionMessageItem[],
  right: PendingSessionMessageItem[]
): boolean {
  if (left === right) return true
  if (left.length !== right.length) return false
  for (let i = 0; i < left.length; i += 1) {
    const leftMsg = left[i]
    const rightMsg = right[i]
    if (leftMsg.id !== rightMsg.id) return false
    if (leftMsg.text !== rightMsg.text) return false
    if (leftMsg.createdAt !== rightMsg.createdAt) return false
    if (leftMsg.command?.name !== rightMsg.command?.name) return false
    if (leftMsg.command?.content !== rightMsg.command?.content) return false
    if (leftMsg.images.length !== rightMsg.images.length) return false
    for (let j = 0; j < leftMsg.images.length; j += 1) {
      if (leftMsg.images[j].id !== rightMsg.images[j].id) return false
    }
  }
  return true
}

function summarizeQueuedMessage(text: string): string {
  const normalized = selectFileTextToPlainText(text).replace(/\s+/g, ' ').trim()
  if (!normalized) return ''
  return normalized.length > 72 ? `${normalized.slice(0, 72)}…` : normalized
}

function isReferenceOnlyDocument(document: EditorDocumentNode[]): boolean {
  if (document.length === 0) return false

  return document.every((node) => node.type !== 'text' || node.text.trim().length === 0)
}

function getImageMediaTypeForPath(filePath: string): string | null {
  const normalized = filePath.split(/[?#]/, 1)[0]?.toLowerCase() ?? ''
  const extension = normalized.match(/\.([a-z0-9]+)$/)?.[1]
  return extension ? (IMAGE_MEDIA_TYPE_BY_EXTENSION[extension] ?? null) : null
}

function createImageAttachmentId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `image-${Date.now()}-${Math.random().toString(36)}`
}

function selectedFileItemToReference(file: SelectedFileItem): SelectedFileReference {
  return {
    id: file.id,
    name: file.name,
    originalPath: file.originalPath,
    sendPath: file.sendPath,
    previewPath: file.previewPath,
    isWorkspaceFile: file.isWorkspaceFile
  }
}

function ReadOnlyModelBadge({
  model
}: {
  model?: MessageRequestModelMeta | null
}): React.JSX.Element {
  const { t } = useTranslation('chat')
  const modelName =
    model?.modelName?.trim() ||
    model?.modelId?.trim() ||
    t('input.modelResolving', { defaultValue: 'Model pending' })
  const providerName =
    model?.providerName?.trim() ||
    model?.providerBuiltinId?.trim() ||
    model?.providerId?.trim() ||
    ''
  const title = providerName
    ? t('input.readOnlyModelWithProvider', {
        defaultValue: 'Sub-agent model: {{model}} · {{provider}}',
        model: modelName,
        provider: providerName
      })
    : t('input.readOnlyModel', {
        defaultValue: 'Sub-agent model: {{model}}',
        model: modelName
      })

  return (
    <div
      className="composer-control inline-flex h-8 max-w-[14rem] cursor-default items-center gap-2 rounded-lg border border-border/65 bg-muted/35 px-2 text-left text-foreground/85"
      title={title}
      aria-label={title}
      aria-readonly="true"
    >
      <ModelIcon
        icon={model?.modelIcon ?? undefined}
        modelId={model?.modelId ?? undefined}
        providerBuiltinId={model?.providerBuiltinId ?? undefined}
        size={16}
        className="shrink-0"
      />
      <span className="min-w-0 truncate text-xs font-medium">{modelName}</span>
    </div>
  )
}

function makePendingComposerModeScope(
  workspaceId: string,
  draftKey: string | null,
  projectId: string | null,
  workingFolder: string | undefined,
  chatView: string
): string {
  return JSON.stringify([
    workspaceId,
    draftKey,
    projectId,
    projectId ? null : (workingFolder ?? null),
    chatView
  ])
}

function getPendingComposerMode(
  selections: Readonly<Record<string, ConversationMode>>,
  scope: string
): ConversationMode | undefined {
  return selections[scope]
}

function getRestoredComposerMode(
  draft: InputDraftValue | null,
  scope: string,
  projectScoped: boolean
): ConversationMode | undefined {
  if (!draft) return undefined
  const restored = draft.conversationMode
  return restored?.scope === scope && isConversationMode(restored.mode) &&
    (restored.mode !== 'plan' || projectScoped)
    ? restored.mode
    : 'chat'
}

function canRestoreSubmittedDraft(
  mounted: boolean,
  currentScope: object,
  submittedScope: object,
  currentDraft: InputDraftValue
): boolean {
  return mounted && currentScope === submittedScope && !hasInputDraftContent(currentDraft)
}

function resolveComposerConversationMode(
  params: Parameters<typeof resolveEffectiveConversationMode>[0],
  pendingMode: ConversationMode | undefined
): ReturnType<typeof resolveEffectiveConversationMode> {
  return resolveEffectiveConversationMode({
    ...params,
    prefs: {
      defaultConversationMode: params.sessionId
        ? params.prefs?.defaultConversationMode
        : (pendingMode ?? params.prefs?.defaultConversationMode),
      nextBySession: params.prefs?.nextBySession ?? {}
    }
  })
}

interface InputAreaProps {
  sessionId?: string | null
  onSend: (
    text: string,
    images?: ImageAttachment[],
    options?: SendMessageOptions
  ) => void | Promise<void>
  onStop?: () => void
  onSelectFolder?: () => void
  isStreaming?: boolean
  workingFolder?: string
  hideWorkingFolderIndicator?: boolean
  hideWorkingFolderPicker?: boolean
  onCompressContext?: () => ManualCompressionResult | void | Promise<ManualCompressionResult | void>
  disabled?: boolean
  draftKeyOverride?: string | null
  modeProjectId?: string | null
  suppressPendingQueue?: boolean
  hideGoalSessionBar?: boolean
  hideModeSwitch?: boolean
  modelRoute?: 'main' | 'fast'
  readOnlyModel?: MessageRequestModelMeta | null
  attachedFooter?: boolean
  fullWidth?: boolean
}

export function InputArea({
  sessionId,
  onSend,
  onStop,
  onSelectFolder,
  isStreaming = false,
  workingFolder,
  hideWorkingFolderIndicator = false,
  hideWorkingFolderPicker = false,
  onCompressContext,
  disabled = false,
  draftKeyOverride,
  modeProjectId,
  suppressPendingQueue = false,
  hideGoalSessionBar = false,
  hideModeSwitch = false,
  modelRoute = 'main',
  readOnlyModel,
  attachedFooter = false,
  fullWidth = false
}: InputAreaProps): React.JSX.Element {
  const { t } = useTranslation('chat')
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId)
  const chatView = useUIStore((s) => s.chatView)
  const isSessionComposer = chatView === 'session' || Boolean(sessionId)
  const isHomeComposer = chatView === 'home' || chatView === 'project'
  const minComposerHeight = MIN_INPUT_HEIGHT
  const defaultSessionInputHeight = Math.max(DEFAULT_SESSION_INPUT_HEIGHT, minComposerHeight)
  const [documentNodes, setDocumentNodes] = React.useState<EditorDocumentNode[]>([])
  const [selectedFiles, setSelectedFiles] = React.useState<SelectedFileItem[]>([])
  const [highlightedFileId, setHighlightedFileId] = React.useState<string | null>(null)
  const [editorSelection, setEditorSelection] = React.useState({ start: 0, end: 0 })
  const text = React.useMemo(
    () => editorDocumentToPlainText(documentNodes, selectedFiles),
    [documentNodes, selectedFiles]
  )
  const finalSerializedText = React.useMemo(
    () => serializeEditorDocument(documentNodes, selectedFiles),
    [documentNodes, selectedFiles]
  )
  const [selectedSkill, setSelectedSkill] = React.useState<string | null>(null)
  const [slashCommands, setSlashCommands] = React.useState<CommandCatalogItem[]>([])
  const [slashCommandsLoading, setSlashCommandsLoading] = React.useState(false)
  const [selectedSlashIndex, setSelectedSlashIndex] = React.useState(0)
  const [fileSearchResults, setFileSearchResults] = React.useState<FileSearchItem[]>([])
  const [fileSearchLoading, setFileSearchLoading] = React.useState(false)
  const [selectedFileSearchIndex, setSelectedFileSearchIndex] = React.useState(0)
  const [attachedImages, setAttachedImages] = React.useState<ImageAttachment[]>([])
  const latestDraftRef = React.useRef<InputDraftValue>({
    text: '',
    images: [],
    skill: null,
    selectedFiles: []
  })
  const [previewImage, setPreviewImage] = React.useState<ImageAttachment | null>(null)
  const [pendingImageReads, setPendingImageReads] = React.useState(0)
  const [isOptimizing, setIsOptimizing] = React.useState(false)
  const [contextCompressionStatus, setContextCompressionStatus] =
    React.useState<ContextCompressionStatus>('idle')
  const [, setOptimizingText] = React.useState('')
  const [optimizationOptions, setOptimizationOptions] = React.useState<
    Array<{ title: string; focus: string; content: string }>
  >([])
  const [showOptimizationDialog, setShowOptimizationDialog] = React.useState(false)
  const [selectedOptionIndex, setSelectedOptionIndex] = React.useState(0)
  const currentLanguage = useSettingsStore((state) => state.language)
  const permissionPolicy = useSettingsStore((state) => state.permissionPolicy)
  const autoApprove = useSettingsStore((state) => state.autoApprove)
  const mainModelSelectionMode = useSettingsStore((state) => state.mainModelSelectionMode)
  const clarifyAutoAcceptRecommended = useSettingsStore(
    (state) => state.clarifyAutoAcceptRecommended
  )
  const contentScrollRef = React.useRef<HTMLDivElement>(null)
  const editorRef = React.useRef<FileAwareEditorHandle | null>(null)
  const queueFileInputRef = React.useRef<HTMLInputElement>(null)
  const rootRef = React.useRef<HTMLDivElement>(null)
  const draftSaveTimerRef = React.useRef<ReturnType<typeof setTimeout>>(undefined)
  const contextCompressionStatusTimerRef = React.useRef<ReturnType<typeof setTimeout>>(undefined)
  const contextCompressionPendingRef = React.useRef(false)
  const [inputHeight, setInputHeight] = React.useState<number | null>(() =>
    isSessionComposer ? defaultSessionInputHeight : null
  )
  const [autoInputHeight, setAutoInputHeight] = React.useState<number>(() => minComposerHeight)
  const dragRef = React.useRef<{
    startY: number
    startH: number
    minH: number
    maxH: number
  } | null>(null)
  const containerRef = React.useRef<HTMLDivElement>(null)
  const imagePreviewRef = React.useRef<HTMLDivElement>(null)
  const bottomToolbarRef = React.useRef<HTMLDivElement>(null)
  const textRef = React.useRef(text)
  const documentRef = React.useRef(documentNodes)
  const selectedFilesRef = React.useRef(selectedFiles)
  const compositionEndedAtRef = React.useRef(0)
  const isContextCompressing = contextCompressionStatus === 'compressing'

  latestDraftRef.current = {
    text: finalSerializedText,
    images: cloneImageAttachments(attachedImages),
    skill: selectedSkill,
    selectedFiles: selectedFiles.map((file) => ({ ...file }))
  }

  const getMaxInputHeight = React.useCallback(() => {
    const container = containerRef.current
    if (!container) {
      return Math.max(
        minComposerHeight,
        Math.min(MAX_INPUT_HEIGHT, Math.floor(window.innerHeight * FALLBACK_MAX_VIEWPORT_RATIO))
      )
    }
    const root = rootRef.current
    const messageListEl = root?.parentElement?.querySelector(
      '[data-message-list]'
    ) as HTMLElement | null
    if (messageListEl) {
      const messageListHeight = messageListEl.getBoundingClientRect().height
      const available = Math.max(0, messageListHeight - MIN_MESSAGE_LIST_HEIGHT)
      const dynamicMax = container.offsetHeight + available
      return Math.max(minComposerHeight, Math.min(MAX_INPUT_HEIGHT, Math.floor(dynamicMax)))
    }
    return Math.max(
      minComposerHeight,
      Math.min(MAX_INPUT_HEIGHT, Math.floor(window.innerHeight * FALLBACK_MAX_VIEWPORT_RATIO))
    )
  }, [minComposerHeight])
  const [autoMaxInputHeight, setAutoMaxInputHeight] = React.useState(() =>
    Math.max(
      MIN_INPUT_HEIGHT,
      Math.min(MAX_INPUT_HEIGHT, Math.floor(window.innerHeight * FALLBACK_MAX_VIEWPORT_RATIO))
    )
  )
  const composerWidthClass = fullWidth
    ? 'mx-auto w-full max-w-none'
    : 'mx-auto w-full max-w-[760px]'

  React.useEffect(() => {
    setInputHeight((current) => {
      if (!isSessionComposer) {
        return current === null ? current : null
      }

      return current ?? defaultSessionInputHeight
    })
  }, [defaultSessionInputHeight, isSessionComposer])

  React.useEffect(() => {
    return () => clearTimeout(contextCompressionStatusTimerRef.current)
  }, [])

  const getMinInputHeight = React.useCallback(() => {
    const container = containerRef.current
    const editorMetrics = editorRef.current?.getScrollMetrics()
    const imagePreviewHeight = imagePreviewRef.current?.offsetHeight ?? 0
    const bottomToolbarHeight = bottomToolbarRef.current?.offsetHeight ?? 0
    const explicitChromeHeight = imagePreviewHeight + bottomToolbarHeight + 28

    if (!container || !editorMetrics) {
      return Math.max(minComposerHeight, explicitChromeHeight + EDITOR_MIN_HEIGHT)
    }

    const chromeHeight = Math.max(0, container.offsetHeight - editorMetrics.clientHeight)
    return Math.max(
      minComposerHeight,
      Math.ceil(Math.max(chromeHeight, explicitChromeHeight) + EDITOR_MIN_HEIGHT)
    )
  }, [minComposerHeight])

  React.useEffect(() => {
    const updateAutoMaxInputHeight = (): void => {
      setAutoMaxInputHeight(getMaxInputHeight())
    }

    updateAutoMaxInputHeight()

    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            updateAutoMaxInputHeight()
          })
    const container = containerRef.current
    const root = rootRef.current
    const messageListEl = root?.parentElement?.querySelector(
      '[data-message-list]'
    ) as HTMLElement | null

    if (observer && container) {
      observer.observe(container)
    }
    if (observer && messageListEl) {
      observer.observe(messageListEl)
    }

    window.addEventListener('resize', updateAutoMaxInputHeight)
    return () => {
      window.removeEventListener('resize', updateAutoMaxInputHeight)
      observer?.disconnect()
    }
  }, [getMaxInputHeight])

  React.useEffect(() => {
    const onMouseMove = (e: MouseEvent): void => {
      if (!dragRef.current) return
      const delta = dragRef.current.startY - e.clientY
      const newH = Math.min(
        dragRef.current.maxH,
        Math.max(dragRef.current.minH, dragRef.current.startH + delta)
      )
      setInputHeight(newH)
    }
    const onMouseUp = (): void => {
      if (dragRef.current) {
        dragRef.current = null
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
      }
    }
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)
    return () => {
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
    }
  }, [])

  React.useEffect(() => {
    if (inputHeight === null) return
    const clampInputHeight = (): void => {
      const minH = getMinInputHeight()
      const maxH = Math.max(minH, getMaxInputHeight())
      setInputHeight((prev) => {
        if (prev === null) return prev
        return Math.min(Math.max(prev, minH), maxH)
      })
    }
    clampInputHeight()
    window.addEventListener('resize', clampInputHeight)
    return () => window.removeEventListener('resize', clampInputHeight)
  }, [getMaxInputHeight, getMinInputHeight, inputHeight])

  const handleDragStart = React.useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault()
      const el = containerRef.current
      if (!el) return
      const minH = getMinInputHeight()
      dragRef.current = {
        startY: e.clientY,
        startH: el.offsetHeight,
        minH,
        maxH: Math.max(minH, getMaxInputHeight())
      }
      document.body.style.cursor = 'row-resize'
      document.body.style.userSelect = 'none'
    },
    [getMaxInputHeight, getMinInputHeight]
  )
  const targetSession = useChatStore(
    useShallow((s) => {
      const targetSessionId = sessionId ?? s.activeSessionId
      const idx = targetSessionId ? s.sessionsById[targetSessionId] : undefined
      const session = idx !== undefined ? s.sessions[idx] : undefined
      if (!session) return undefined
      return {
        id: session.id,
        projectId: session.projectId,
        pluginId: session.pluginId,
        providerId: session.providerId,
        modelId: session.modelId,
        modelSelectionMode: session.modelSelectionMode
      } as Pick<
        import('@renderer/stores/chat-store').Session,
        'id' | 'projectId' | 'pluginId' | 'providerId' | 'modelId' | 'modelSelectionMode'
      >
    })
  )
  const channels = useChannelStore((s) => s.channels)
  const autoSelection = useUIStore((s) =>
    targetSession ? (s.autoModelSelectionsBySession[targetSession.id] ?? null) : null
  )
  const workspaceDirectory = useWorkspaceStore(
    useShallow((state) => ({
      activeWorkspaceId: state.activeWorkspaceId,
      olaWorkspaces: state.olaWorkspaces,
      resourcesByWorkspace: state.resourcesByWorkspace
    }))
  )
  const workspaceProviders = React.useMemo(
    () => workspaceModelProviders({ ...useWorkspaceStore.getState(), ...workspaceDirectory }),
    [workspaceDirectory]
  )
  const activeProvider = useProviderStore(
    useShallow((s) => {
      const { providers, activeProviderId, activeModelId } = s
      const fastConfig = modelRoute === 'fast' ? s.getFastProviderConfig() : null
      const session = isSessionComposer ? targetSession : null
      const channel = session?.pluginId
        ? (channels.find((item) => item.id === session.pluginId) ?? null)
        : null
      const selection = session
        ? resolveSessionModelSelection({
            session,
            providers,
            activeProviderId,
            activeModelId,
            globalMode: mainModelSelectionMode,
            channelProviderId: channel?.providerId,
            channelModelId: channel?.model
          })
        : null
      const providerId =
        fastConfig?.providerId ??
        (selection
          ? selection.isAutoModeActive && autoSelection?.providerId
            ? autoSelection.providerId
            : selection.providerId
          : activeProviderId)
      const modelId =
        fastConfig?.model ??
        (selection
          ? selection.isAutoModeActive && autoSelection?.modelId
            ? autoSelection.modelId
            : selection.modelId
          : activeModelId)
      if (!providerId || !modelId) return null
      const provider = [...providers, ...workspaceProviders].find((item) => item.id === providerId)
      if (!provider) return null
      const model = provider.models.find((item) => item.id === modelId)
      if (!model) return null
      return {
        apiKey: provider.apiKey,
        requiresApiKey: provider.requiresApiKey,
        type: provider.type,
        models: provider.models,
        modelId
      }
    })
  )
  const supportsVision = React.useMemo(() => {
    if (!activeProvider) return false
    const model = activeProvider.models.find((m) => m.id === activeProvider.modelId)
    return modelSupportsVision(model, activeProvider.type)
  }, [activeProvider])
  const composerModelCfg = React.useMemo<AIModelConfig | null>(() => {
    if (!activeProvider) return null
    return activeProvider.models.find((m) => m.id === activeProvider.modelId) ?? null
  }, [activeProvider])
  const shouldRejectSelectedModelVisionInput = React.useMemo(() => {
    if (!activeProvider || modelRoute !== 'main') return false
    const inheritsAutoRouting =
      targetSession?.modelSelectionMode !== 'manual' && mainModelSelectionMode === 'auto'
    if (targetSession?.modelSelectionMode === 'auto' || inheritsAutoRouting) return false
    const model = activeProvider.models.find((item) => item.id === activeProvider.modelId)
    return modelExplicitlyRejectsVision(model, activeProvider.type)
  }, [activeProvider, mainModelSelectionMode, modelRoute, targetSession?.modelSelectionMode])
  const webSearchEnabled = useSettingsStore((s) => s.webSearchEnabled)
  const webSearchProvider = useSettingsStore((s) => s.webSearchProvider)
  const [webSearchSecretConfigured, setWebSearchSecretConfigured] = React.useState(false)
  React.useEffect(() => {
    let disposed = false
    const refresh = (): void => {
      void ipcClient
        .invoke(IPC.WEB_SEARCH_SECRET_STATUS)
        .then((status) => {
          if (disposed || !status || typeof status !== 'object') return
          setWebSearchSecretConfigured((status as { configured?: unknown }).configured === true)
        })
        .catch(() => {
          if (!disposed) setWebSearchSecretConfigured(false)
        })
    }
    refresh()
    window.addEventListener('ola:web-search-secret-updated', refresh)
    return () => {
      disposed = true
      window.removeEventListener('ola:web-search-secret-updated', refresh)
    }
  }, [])
  const webSearchRequiresApiKey = [
    'tavily',
    'searxng',
    'exa',
    'exa-mcp',
    'bocha',
    'zhipu'
  ].includes(webSearchProvider)
  const canToggleWebSearch = !webSearchRequiresApiKey || webSearchSecretConfigured
  const toggleWebSearch = React.useCallback(() => {
    const store = useSettingsStore.getState()
    const newEnabled = !store.webSearchEnabled
    useSettingsStore.getState().updateSettings({ webSearchEnabled: newEnabled })
    updateWebSearchToolRegistration(newEnabled)
  }, [])
  const openSettingsPage = useUIStore((s) => s.openSettingsPage)
  const openFilePreview = useUIStore((s) => s.openFilePreview)
  const mode = useUIStore((s) => s.mode)
  // Only select fields actually used — avoids re-renders on every streaming message delta
  const activeProjectId = useChatStore((s) => {
    const targetSessionId = sessionId ?? s.activeSessionId
    const idx = targetSessionId ? s.sessionsById[targetSessionId] : undefined
    const targetSession = idx !== undefined ? s.sessions[idx] : undefined
    return targetSession?.projectId ?? s.activeProjectId
  })
  const activeSshConnectionId = useChatStore((s) => {
    const targetSessionId = sessionId ?? s.activeSessionId
    const idx = targetSessionId ? s.sessionsById[targetSessionId] : undefined
    const targetSession = idx !== undefined ? s.sessions[idx] : undefined
    const projectId = targetSession?.projectId ?? s.activeProjectId
    const activeProject = projectId
      ? s.projects.find((project) => project.id === projectId)
      : undefined
    return targetSession?.sshConnectionId ?? activeProject?.sshConnectionId ?? null
  })
  const showInlineClearConversation = false
  const { installedSkills, skillsLoading, loadSkills } = useSkillsStore(
    useShallow((s) => ({
      installedSkills: s.skills,
      skillsLoading: s.loading,
      loadSkills: s.loadSkills
    }))
  )
  const pluginsByProject = useAppPluginStore((s) => s.pluginsByProject)
  const { activeSessionId, hasMessages, clearSessionMessages } = useChatStore(
    useShallow((s) => {
      const targetSessionId = sessionId ?? s.activeSessionId
      const idx = targetSessionId ? s.sessionsById[targetSessionId] : undefined
      const targetSession = idx !== undefined ? s.sessions[idx] : undefined
      return {
        activeSessionId: targetSessionId,
        hasMessages: (targetSession?.messageCount ?? 0) > 0,
        clearSessionMessages: s.clearSessionMessages
      }
    })
  )
  // Stable getter — reads messages lazily so streaming deltas don't re-render InputArea
  const getSessionMessages = React.useCallback(
    () => useChatStore.getState().getSessionMessages(activeSessionId ?? ''),
    [activeSessionId]
  )
  const draftSessionId = sessionId ?? (chatView === 'session' ? activeSessionId : null)
  // Image reads finish long after they start, so both attachment paths compare the scope that
  // was active when the read began with the scope that is active when it resolves.
  const activeSessionIdRef = React.useRef(activeSessionId)
  React.useEffect(() => {
    activeSessionIdRef.current = activeSessionId
  }, [activeSessionId])
  const projectScoped = isProjectSession({
    chatView,
    session: targetSession,
    activeProjectId,
    workingFolder
  })
  const workspaceReady = workspaceContextAvailable({
    chatView,
    session: targetSession,
    activeProjectId,
    workingFolder
  })
  const permissionMode = autoApprove
    ? 'full-access'
    : permissionPolicy.enabled
      ? 'whitelist'
      : 'default'
  const showPermissionModeControl = true
  const handlePermissionModeChange = React.useCallback(
    (nextMode: 'default' | 'whitelist' | 'full-access'): void => {
      if (nextMode === 'full-access') {
        if (!autoApprove) setFullAccessConfirmOpen(true)
        return
      }

      const settings = useSettingsStore.getState()
      if (nextMode === 'default') {
        settings.updateSettings({
          autoApprove: false,
          permissionPolicy: { ...settings.permissionPolicy, enabled: false }
        })
        return
      }

      settings.updateSettings({
        autoApprove: false,
        permissionPolicy: { ...settings.permissionPolicy, enabled: true }
      })
      openSettingsPage('permission')
    },
    [autoApprove, openSettingsPage]
  )
  const activeDraftKey = React.useMemo(
    () =>
      draftKeyOverride ??
      (draftSessionId
        ? getSessionInputDraftKey(draftSessionId)
        : activeProjectId && mode !== 'chat'
          ? getProjectInputDraftKey(activeProjectId)
          : getHomeInputDraftKey(mode)),
    [activeProjectId, draftKeyOverride, draftSessionId, mode]
  )
  const composerMountedRef = React.useRef(true)
  React.useEffect(() => {
    composerMountedRef.current = true
    return () => {
      composerMountedRef.current = false
    }
  }, [])
  const inputDraftHydrated = useInputDraftStore((s) =>
    activeDraftKey ? Boolean(s.hydratedKeys[activeDraftKey]) : true
  )
  const persistedDraft = useInputDraftStore(
    React.useCallback(
      (state) => (activeDraftKey ? (state.draftsByKey[activeDraftKey] ?? null) : null),
      [activeDraftKey]
    )
  )
  const setPersistedDraft = useInputDraftStore((s) => s.setDraft)
  const removePersistedDraft = useInputDraftStore((s) => s.removeDraft)
  const hydratePersistedDraft = useInputDraftStore((s) => s.hydrateDraft)
  const draftReadyKeyRef = React.useRef<string | null>(null)
  const draftAppliedKeyRef = React.useRef<string | null>(null)
  const restoredDraftNoticeKeysRef = React.useRef(new Set<string>())
  const queuedMessagesSnapshotRef = React.useRef<PendingSessionMessageItem[]>(EMPTY_QUEUED_MESSAGES)
  const getQueuedMessagesSnapshot = React.useCallback(() => {
    if (suppressPendingQueue) return EMPTY_QUEUED_MESSAGES
    const next = activeSessionId
      ? getPendingSessionMessages(activeSessionId)
      : EMPTY_QUEUED_MESSAGES
    const prev = queuedMessagesSnapshotRef.current
    if (prev !== next && areQueuedMessagesEqual(prev, next)) {
      return prev
    }
    queuedMessagesSnapshotRef.current = next
    return next
  }, [activeSessionId, suppressPendingQueue])
  const queuedMessages = React.useSyncExternalStore(
    subscribePendingSessionMessages,
    getQueuedMessagesSnapshot,
    () => EMPTY_QUEUED_MESSAGES
  )
  React.useEffect(() => {
    if (activeSessionId && targetSession?.id === activeSessionId)
      void hydratePendingSessionQueue(activeSessionId)
  }, [activeSessionId, targetSession?.id])
  const isQueueDispatchPaused = React.useSyncExternalStore(
    subscribePendingSessionMessages,
    () =>
      !suppressPendingQueue && activeSessionId
        ? isPendingSessionDispatchPaused(activeSessionId)
        : false,
    () => false
  )
  const [editingQueueItemId, setEditingQueueItemId] = React.useState<string | null>(null)
  const [editingQueueText, setEditingQueueText] = React.useState('')
  const [editingQueueImages, setEditingQueueImages] = React.useState<ImageAttachment[]>([])
  const [queueClearConfirmOpen, setQueueClearConfirmOpen] = React.useState(false)
  const [autoAcceptCountdown, setAutoAcceptCountdown] = React.useState<number | null>(null)
  const [isWorkspaceAgentsMissing, setIsWorkspaceAgentsMissing] = React.useState(false)
  const [pendingModeSelections, setPendingModeSelections] = React.useState<
    Record<string, ConversationMode>
  >({})
  const pendingModeScope = makePendingComposerModeScope(
    activeWorkspaceId,
    activeDraftKey,
    modeProjectId === undefined ? activeProjectId : modeProjectId,
    workingFolder,
    chatView
  )
  const composerScope = JSON.stringify([pendingModeScope, draftSessionId])
  const composerScopeRef = React.useRef({ scope: composerScope, generation: 0 })
  if (composerScopeRef.current.scope !== composerScope) {
    composerScopeRef.current = {
      scope: composerScope,
      generation: composerScopeRef.current.generation + 1
    }
  }
  const draftSnapshotsRef = React.useRef<Record<string, InputDraftValue>>({})
  const pendingSendDraftsRef = React.useRef(new Map<string, object>())
  const selectedPendingMode = getPendingComposerMode(pendingModeSelections, pendingModeScope)
  const pendingConversationMode = selectedPendingMode === 'plan' && !projectScoped
    ? 'chat'
    : selectedPendingMode ?? getRestoredComposerMode(persistedDraft, pendingModeScope, projectScoped)
  const pendingPlanMode = pendingConversationMode === 'plan'
  const [pendingGoalMode, setPendingGoalMode] = React.useState(false)
  const [fullAccessConfirmOpen, setFullAccessConfirmOpen] = React.useState(false)

  React.useLayoutEffect(() => {
    if (inputHeight === null) return
    const minH = getMinInputHeight()
    const maxH = Math.max(minH, getMaxInputHeight())
    setInputHeight((prev) => {
      if (prev === null) return prev
      if (prev >= minH && prev <= maxH) return prev
      return Math.min(Math.max(prev, minH), maxH)
    })
  }, [attachedImages.length, selectedSkill, getMaxInputHeight, getMinInputHeight, inputHeight])

  const syncAutoInputHeight = React.useCallback(() => {
    if (inputHeight !== null) return
    const container = containerRef.current
    const editorMetrics = editorRef.current?.getScrollMetrics()
    if (!container || !editorMetrics) return

    const chromeHeight = Math.max(0, container.offsetHeight - editorMetrics.clientHeight)
    const minHeight = Math.max(minComposerHeight, Math.ceil(chromeHeight + EDITOR_MIN_HEIGHT))
    const nextHeight = Math.max(
      minHeight,
      Math.min(
        autoMaxInputHeight,
        Math.ceil(chromeHeight + Math.max(EDITOR_MIN_HEIGHT, editorMetrics.scrollHeight))
      )
    )

    setAutoInputHeight((prev) => (prev === nextHeight ? prev : nextHeight))
  }, [autoMaxInputHeight, inputHeight, minComposerHeight])

  React.useLayoutEffect(() => {
    syncAutoInputHeight()
  }, [syncAutoInputHeight, documentNodes, selectedFiles, attachedImages.length, selectedSkill])

  React.useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return

    const observer = new ResizeObserver(() => {
      if (inputHeight === null) {
        syncAutoInputHeight()
        return
      }

      const minH = getMinInputHeight()
      const maxH = Math.max(minH, getMaxInputHeight())
      setInputHeight((prev) => {
        if (prev === null) return prev
        return Math.min(Math.max(prev, minH), maxH)
      })
    })

    const container = containerRef.current
    const imagePreview = imagePreviewRef.current
    const bottomToolbar = bottomToolbarRef.current

    if (container) observer.observe(container)
    if (imagePreview) observer.observe(imagePreview)
    if (bottomToolbar) observer.observe(bottomToolbar)

    return () => {
      observer.disconnect()
    }
  }, [getMaxInputHeight, getMinInputHeight, inputHeight, syncAutoInputHeight])

  const startEditQueuedMessage = React.useCallback((msg: PendingSessionMessageItem) => {
    setEditingQueueItemId(msg.id)
    setEditingQueueText(msg.text)
    setEditingQueueImages(cloneImageAttachments(msg.images))
  }, [])

  const cancelEditQueuedMessage = React.useCallback(() => {
    setEditingQueueItemId(null)
    setEditingQueueText('')
    setEditingQueueImages([])
  }, [])

  const removeQueuedMessage = React.useCallback(
    (id: string) => {
      if (!activeSessionId) return
      removePendingSessionMessage(activeSessionId, id)
      if (editingQueueItemId === id) {
        setEditingQueueItemId(null)
        setEditingQueueText('')
        setEditingQueueImages([])
      }
    },
    [activeSessionId, editingQueueItemId]
  )

  const addQueuedImages = React.useCallback(async (files: File[]) => {
    const originSessionId = activeSessionIdRef.current
    const results = await Promise.all(files.map(fileToImageAttachment))
    const valid = results.filter(Boolean) as ImageAttachment[]
    if (valid.length === 0) return
    // A session switch resets the queue editor, so an image that arrives late must never be
    // appended to another conversation's queue item.
    if (!composerMountedRef.current || originSessionId !== activeSessionIdRef.current) return
    setEditingQueueImages((prev) => [...prev, ...valid])
  }, [])

  const getPastedImageFiles = React.useCallback(
    (clipboardData: DataTransfer | null | undefined): File[] => {
      // Keep pasted images in the draft even when model metadata does not advertise
      // vision. Some OpenAI-compatible providers omit that capability flag although
      // the selected model accepts image blocks. The provider/runtime can reject an
      // unsupported image explicitly; silently dropping it here makes the user send
      // a different request than the one shown in the composer.
      if (!clipboardData) return []
      return Array.from(clipboardData.items)
        .filter((item) => item.kind === 'file' && ACCEPTED_IMAGE_TYPES.includes(item.type))
        .map((item) => item.getAsFile())
        .filter(Boolean) as File[]
    },
    []
  )

  const removeQueuedImage = React.useCallback((id: string) => {
    setEditingQueueImages((prev) => prev.filter((img) => img.id !== id))
    setPreviewImage((current) => (current?.id === id ? null : current))
  }, [])

  const saveQueuedMessage = React.useCallback(
    (id: string) => {
      if (!activeSessionId) return
      const targetMessage = queuedMessages.find((msg) => msg.id === id)
      if (!targetMessage) return

      const nextDraft: EditableUserMessageDraft = {
        text: editingQueueText.trim(),
        images: cloneImageAttachments(editingQueueImages),
        command: targetMessage.command
      }

      if (!hasEditableDraftContent(nextDraft)) {
        removePendingSessionMessage(activeSessionId, id)
        setEditingQueueItemId(null)
        setEditingQueueText('')
        setEditingQueueImages([])
        return
      }

      updatePendingSessionMessageDraft(activeSessionId, id, nextDraft)
      setEditingQueueItemId(null)
      setEditingQueueText('')
      setEditingQueueImages([])
    },
    [activeSessionId, queuedMessages, editingQueueText, editingQueueImages]
  )

  const clearQueuedMessagesForActiveSession = React.useCallback(() => {
    if (!activeSessionId) return
    const cleared = clearPendingSessionMessages(activeSessionId)
    if (cleared === 0) return
    setQueueClearConfirmOpen(false)
    cancelEditQueuedMessage()
    toast.success(t('input.queueCleared', { defaultValue: 'Queued messages cleared' }))
  }, [activeSessionId, cancelEditQueuedMessage, t])

  const handleClearQueuedMessages = React.useCallback(() => {
    if (queuedMessages.length <= 1) {
      clearQueuedMessagesForActiveSession()
      return
    }
    setQueueClearConfirmOpen(true)
  }, [clearQueuedMessagesForActiveSession, queuedMessages.length])

  const resumeQueuedMessages = React.useCallback(() => {
    if (!activeSessionId) return
    dispatchNextQueuedMessageForSession(activeSessionId)
  }, [activeSessionId])

  const promoteQueuedMessage = React.useCallback(
    (id: string) => {
      if (!activeSessionId) return
      promotePendingSessionMessageForImmediateDispatch(activeSessionId, id)
    },
    [activeSessionId]
  )

  React.useEffect(() => {
    textRef.current = text
  }, [text])
  React.useEffect(() => {
    documentRef.current = documentNodes
  }, [documentNodes])
  React.useEffect(() => {
    selectedFilesRef.current = selectedFiles
  }, [selectedFiles])

  React.useEffect(() => {
    if (!highlightedFileId) return
    const timer = window.setTimeout(() => {
      setHighlightedFileId((current) => (current === highlightedFileId ? null : current))
    }, 1600)
    return () => window.clearTimeout(timer)
  }, [highlightedFileId])

  const applyEditorStateFromSerializedText = React.useCallback(
    (nextText: string, baseFiles: SelectedFileItem[] = selectedFilesRef.current) => {
      const nextState = deserializeEditorState(nextText, workingFolder, baseFiles)
      setDocumentNodes(nextState.document)
      setSelectedFiles(nextState.selectedFiles)
    },
    [workingFolder]
  )

  const setText = React.useCallback(
    (value: string | ((prev: string) => string)) => {
      const previousText = textRef.current
      const nextText = typeof value === 'function' ? value(previousText) : value
      applyEditorStateFromSerializedText(nextText, selectedFilesRef.current)
    },
    [applyEditorStateFromSerializedText]
  )

  const focusInputAtEnd = React.useCallback(() => {
    editorRef.current?.focusAtEnd()
  }, [])

  const hasFileReferences = React.useMemo(() => selectedFiles.length > 0, [selectedFiles])

  const quoteQueuedMessage = React.useCallback(
    (id: string) => {
      if (!activeSessionId) return
      const quoted = quotePendingSessionMessageIntoConversation(activeSessionId, id)
      if (!quoted) return
      if (editingQueueItemId === id) {
        setEditingQueueItemId(null)
        setEditingQueueText('')
        setEditingQueueImages([])
      }
      toast.success(t('input.queueQuoted', { defaultValue: 'Inserted into conversation' }))
    },
    [activeSessionId, editingQueueItemId, t]
  )

  const replaceSelectionWithText = React.useCallback(
    (
      replacement: string,
      selection: { start: number; end: number } = editorSelection,
      cursorOffset = 0,
      nextSelectedFiles?: SelectedFileItem[]
    ) => {
      const replacementState = deserializeEditorState(
        replacement,
        workingFolder,
        nextSelectedFiles ?? selectedFilesRef.current
      )
      const candidateFiles = mergeSelectedFiles(
        nextSelectedFiles ?? selectedFilesRef.current,
        replacementState.selectedFiles
      )
      const nextDocument = replaceEditorRange(
        documentRef.current,
        selectedFilesRef.current,
        selection.start,
        selection.end,
        replacementState.document
      )
      const referencedFileIds = new Set(
        nextDocument
          .filter(
            (node): node is Extract<EditorDocumentNode, { type: 'file' }> => node.type === 'file'
          )
          .map((node) => node.fileId)
      )
      const nextFiles = candidateFiles.filter((file) => referencedFileIds.has(file.id))
      const nextCursor =
        selection.start +
        editorDocumentToPlainText(replacementState.document, candidateFiles).length +
        cursorOffset

      setDocumentNodes(nextDocument)
      setSelectedFiles(nextFiles)
      requestAnimationFrame(() => {
        editorRef.current?.focus()
        editorRef.current?.setSelectionOffsets(nextCursor, nextCursor)
        setEditorSelection({ start: nextCursor, end: nextCursor })
      })
    },
    [editorSelection, workingFolder]
  )

  const shouldRecommendInit = workspaceReady && !activeSshConnectionId && isWorkspaceAgentsMissing
  const recommendationFallback = shouldRecommendInit
    ? t('input.recommendationInitWorkspace')
    : t(defaultRecommendationKeys[mode])
  const shouldAutoAcceptRecommendation =
    mode === 'clarify' && clarifyAutoAcceptRecommended && !disabled && !isOptimizing && !isStreaming
  const getCaretAtEnd = React.useCallback(() => {
    return editorSelection.start === editorSelection.end && editorSelection.end === text.length
  }, [editorSelection.end, editorSelection.start, text.length])
  const hasPendingApproval = useAgentStore((s) => {
    const targetId = draftSessionId ?? activeSessionId
    return targetId ? selectSessionPendingApproval(s, targetId).pendingApprovalCount > 0 : false
  })
  const {
    suggestionText,
    effectivePlaceholder,
    hintKind,
    hintRef,
    acceptSuggestion,
    suppressNextAutoSuggest,
    dismissHint,
    cancelPendingRequest: cancelPromptRecommendation,
    handleFocus: handleRecommendationFocus,
    handleBlur: handleRecommendationBlur,
    handleSelectionChange: handleRecommendationSelectionChange,
    handleCompositionStart: handleRecommendationCompositionStart,
    handleCompositionEnd: handleRecommendationCompositionEnd
  } = usePromptRecommendation({
    mode,
    workspaceId: activeWorkspaceId,
    sessionId: activeSessionId,
    text,
    getRecentMessages: getSessionMessages,
    selectedSkill,
    images: attachedImages,
    hasFileAttachments: selectedFiles.length > 0,
    hasPendingApproval,
    disabled: disabled || isOptimizing,
    isStreaming,
    fallbackSuggestion: recommendationFallback,
    getCaretAtEnd
  })

  const [templateModalOpen, setTemplateModalOpen] = React.useState(false)

  React.useEffect(() => {
    setTemplateModalOpen(false)
  }, [activeWorkspaceId])

  const insertRenderedTemplate = React.useCallback(
    (renderedText: string, insertMode: 'replace' | 'append') => {
      if (!renderedText) return
      const currentPlain = textRef.current
      const prefix =
        insertMode === 'append' && currentPlain.length > 0 && !/\s$/.test(currentPlain) ? '\n' : ''
      const inserted = `${prefix}${renderedText}`
      const nextFullText =
        insertMode === 'append' || currentPlain.length > 0
          ? `${currentPlain}${inserted}`
          : renderedText

      suppressNextAutoSuggest(nextFullText)

      const rangeStart =
        insertMode === 'append' || currentPlain.length > 0 ? currentPlain.length : 0
      const rangeEnd = currentPlain.length
      const nextDocument = replaceEditorRange(
        documentRef.current,
        selectedFilesRef.current,
        rangeStart,
        rangeEnd,
        [
          {
            id: `tpl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            type: 'text',
            text: inserted
          }
        ]
      )
      setDocumentNodes(nextDocument)
      requestAnimationFrame(() => {
        focusInputAtEnd()
      })
    },
    [focusInputAtEnd, suppressNextAutoSuggest]
  )
  const activeFileMention = React.useMemo(() => {
    if (editorSelection.start === editorSelection.end) {
      const selectionMention = getSelectFileMentionQuery(text, editorSelection.end)
      if (selectionMention) return selectionMention
    }

    return getSelectFileMentionQuery(text, text.length)
  }, [editorSelection.end, editorSelection.start, text])
  const fileQuery = activeFileMention?.query.trim() ?? ''
  const fileMenuOpen = projectScoped && Boolean(activeFileMention)
  const slashQuery = React.useMemo(() => getSlashCommandQuery(text), [text])
  const availableAppPlugins = React.useMemo<AppPluginPromptItem[]>(() => {
    const projectPlugins = resolvePluginsForProject(pluginsByProject, activeProjectId)

    return APP_PLUGIN_DESCRIPTORS.filter((descriptor) => !descriptor.hidden)
      .map((descriptor) => {
        const plugin = projectPlugins.find((item) => item.id === descriptor.id)
        if (!plugin?.enabled) return null

        return {
          id: descriptor.id,
          title: t(`plugin.items.${descriptor.id}.title`, {
            ns: 'settings',
            defaultValue: descriptor.id
          }),
          description: t(`plugin.items.${descriptor.id}.description`, {
            ns: 'settings',
            defaultValue: ''
          })
        }
      })
      .filter((item): item is AppPluginPromptItem => item !== null)
  }, [activeProjectId, pluginsByProject, t])
  const filteredSlashSuggestions = React.useMemo(() => {
    const query = slashQuery ?? ''
    const suggestionsByIdentity = new Map<string, SlashSuggestionItem>()

    for (const command of [...BUILTIN_SLASH_COMMANDS, ...slashCommands]) {
      suggestionsByIdentity.set(`command:${command.name.toLowerCase()}`, {
        key: `command:${command.name}`,
        name: command.name,
        summary: command.summary,
        kind: 'command'
      })
    }

    for (const plugin of availableAppPlugins) {
      suggestionsByIdentity.set(`plugin:${plugin.id}`, {
        key: `plugin:${plugin.id}`,
        name: plugin.id,
        label: plugin.title,
        summary: plugin.description,
        kind: 'plugin',
        pluginId: plugin.id
      })
    }

    const appPluginIds = new Set(
      APP_PLUGIN_DESCRIPTORS.filter((descriptor) => !descriptor.hidden).map(
        (descriptor) => descriptor.id
      )
    )
    for (const skill of installedSkills) {
      if (appPluginIds.has(skill.name as AppPluginId)) continue
      suggestionsByIdentity.set(`skill:${skill.name.toLowerCase()}`, {
        key: `skill:${skill.name}`,
        name: skill.name,
        summary: skill.description,
        kind: 'skill'
      })
    }

    return [...suggestionsByIdentity.values()]
      .map((item) => ({ item, score: scoreSlashCommand(item.name, query) }))
      .filter((item) => Number.isFinite(item.score))
      .sort((left, right) => {
        if (left.score !== right.score) return left.score - right.score
        if (left.item.kind !== right.item.kind) {
          const order = { command: 0, plugin: 1, skill: 2 }
          return order[left.item.kind] - order[right.item.kind]
        }
        return left.item.name.localeCompare(right.item.name, undefined, {
          sensitivity: 'base'
        })
      })
      .slice(0, MAX_SLASH_COMMAND_RESULTS)
      .map((item) => item.item)
  }, [availableAppPlugins, installedSkills, slashCommands, slashQuery])
  const slashMenuOpen = slashQuery !== null
  const slashSuggestionsLoading = slashCommandsLoading || skillsLoading

  React.useEffect(() => {
    if (!slashMenuOpen) {
      setSelectedSlashIndex(0)
      setSlashCommandsLoading(false)
      return
    }

    let cancelled = false
    setSlashCommandsLoading(true)

    void Promise.all([listCommands(), loadSkills()])
      .then(([commands]) => {
        if (cancelled) return
        setSlashCommands(commands)
      })
      .finally(() => {
        if (cancelled) return
        setSlashCommandsLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [loadSkills, slashMenuOpen])

  React.useEffect(() => {
    setSelectedSlashIndex(0)
  }, [slashQuery])

  React.useEffect(() => {
    setSelectedFileSearchIndex(0)
  }, [fileQuery])

  React.useEffect(() => {
    if (!fileMenuOpen || fileSearchResults.length === 0) return
    const frame = requestAnimationFrame(() => {
      rootRef.current
        ?.querySelector<HTMLElement>(`[data-file-suggestion-index="${selectedFileSearchIndex}"]`)
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    })
    return () => cancelAnimationFrame(frame)
  }, [fileMenuOpen, fileSearchResults.length, selectedFileSearchIndex])

  React.useEffect(() => {
    if (!slashMenuOpen || filteredSlashSuggestions.length === 0) return
    const frame = requestAnimationFrame(() => {
      rootRef.current
        ?.querySelector<HTMLElement>(`[data-slash-suggestion-index="${selectedSlashIndex}"]`)
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    })
    return () => cancelAnimationFrame(frame)
  }, [filteredSlashSuggestions.length, selectedSlashIndex, slashMenuOpen])

  React.useEffect(() => {
    if (!fileMenuOpen) {
      setFileSearchResults([])
      setFileSearchLoading(false)
      return
    }

    if (!workingFolder) {
      setFileSearchResults([])
      setFileSearchLoading(false)
      return
    }

    let cancelled = false
    setFileSearchLoading(true)

    const timer = window.setTimeout(() => {
      void ipcClient
        .invoke('fs:search-files', {
          path: workingFolder,
          query: fileQuery,
          limit: 20
        })
        .then((result) => {
          if (cancelled) return
          if (Array.isArray(result)) {
            setFileSearchResults(result as FileSearchItem[])
            return
          }
          setFileSearchResults([])
        })
        .finally(() => {
          if (cancelled) return
          setFileSearchLoading(false)
        })
    }, 120)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [fileMenuOpen, fileQuery, workingFolder])

  const recordHotFileRef = React.useRef<(filePath: string) => void>(() => undefined)

  const insertSelectedFile = React.useCallback(
    (filePath: string) => {
      setSelectedSkill(null)

      const { files: nextFiles, file } = ensureSelectedFile(
        selectedFilesRef.current,
        filePath,
        workingFolder
      )
      if (!file) return

      recordHotFileRef.current(file.sendPath)

      const mention = activeFileMention ?? {
        start: editorSelection.start,
        end: editorSelection.end
      }
      const suffix =
        text.slice(mention.end).startsWith(' ') ||
        text.slice(mention.end).startsWith('\n') ||
        mention.end >= text.length
          ? ''
          : ' '

      replaceSelectionWithText(
        `${createSelectFileToken(file.sendPath)}${suffix}`,
        mention,
        0,
        nextFiles
      )
    },
    [
      activeFileMention,
      editorSelection.end,
      editorSelection.start,
      replaceSelectionWithText,
      text,
      workingFolder
    ]
  )

  const hotFileHint = useHotFileHint({
    projectScoped,
    workspaceId: activeWorkspaceId,
    workingFolder,
    text,
    selection: editorSelection,
    disabled: disabled || isOptimizing,
    fileMenuOpen,
    slashMenuOpen,
    hasActiveFileMention: Boolean(activeFileMention),
    onAcceptValidatedFile: React.useCallback(
      (matchedPath: string, range: { start: number; end: number }) => {
        const { files: nextFiles, file } = ensureSelectedFile(
          selectedFilesRef.current,
          matchedPath,
          workingFolder
        )
        if (!file) return
        recordHotFileRef.current(file.sendPath)
        replaceSelectionWithText(`${createSelectFileToken(file.sendPath)} `, range, 0, nextFiles)
      },
      [replaceSelectionWithText, workingFolder]
    )
  })
  recordHotFileRef.current = hotFileHint.recordSelectedFile

  const insertSlashCommand = React.useCallback(
    (commandName: string) => {
      setSelectedSkill(null)
      applyEditorStateFromSerializedText(`/${commandName} `, selectedFiles)
      requestAnimationFrame(() => {
        focusInputAtEnd()
      })
    },
    [applyEditorStateFromSerializedText, focusInputAtEnd, selectedFiles]
  )
  const selectSlashSkill = React.useCallback(
    (skillName: string) => {
      setSelectedSkill(skillName)
      applyEditorStateFromSerializedText('')
      requestAnimationFrame(() => {
        focusInputAtEnd()
      })
    },
    [applyEditorStateFromSerializedText, focusInputAtEnd]
  )
  const insertPluginPrompt = React.useCallback(
    (pluginId: AppPluginId, replaceAll = false) => {
      setSelectedSkill(null)
      const plugin = availableAppPlugins.find((item) => item.id === pluginId)
      const label = plugin?.title ?? pluginId
      const pluginNode = createPluginReferenceNode(
        pluginId,
        label,
        getAppPluginPromptContent(pluginId)
      )
      const pluginDocument: EditorDocumentNode[] = [pluginNode, createTextReplacementNode('\n')]

      if (replaceAll) {
        setDocumentNodes(pluginDocument)
        setSelectedFiles([])
        requestAnimationFrame(() => {
          focusInputAtEnd()
        })
        return
      }

      if (
        documentRef.current.some((node) => node.type === 'plugin' && node.pluginId === pluginId)
      ) {
        requestAnimationFrame(() => {
          focusInputAtEnd()
        })
        return
      }

      const selection = editorRef.current?.getSelectionOffsets() ?? editorSelection
      const nextDocument = replaceEditorRange(
        documentRef.current,
        selectedFilesRef.current,
        selection.start,
        selection.end,
        pluginDocument
      )
      const referencedFileIds = new Set(
        nextDocument
          .filter(
            (node): node is Extract<EditorDocumentNode, { type: 'file' }> => node.type === 'file'
          )
          .map((node) => node.fileId)
      )

      setDocumentNodes(nextDocument)
      setSelectedFiles((currentFiles) =>
        currentFiles.filter((file) => referencedFileIds.has(file.id))
      )
      requestAnimationFrame(() => {
        focusInputAtEnd()
      })
    },
    [availableAppPlugins, editorSelection, focusInputAtEnd]
  )
  const applySlashSuggestion = React.useCallback(
    (item: SlashSuggestionItem) => {
      if (item.kind === 'skill') {
        selectSlashSkill(item.name)
        return
      }
      if (item.kind === 'plugin' && item.pluginId) {
        insertPluginPrompt(item.pluginId, true)
        return
      }
      insertSlashCommand(item.name)
    },
    [insertPluginPrompt, insertSlashCommand, selectSlashSkill]
  )
  const hasApiKey = !!activeProvider?.apiKey || activeProvider?.requiresApiKey === false
  const needsWorkingFolder = projectScoped && !workingFolder
  const planMode = useUIStore((s) =>
    draftSessionId ? Boolean(s.planModesBySession[draftSessionId]) : pendingPlanMode
  )
  // The single mode selector resolves the session's own history before falling back to a
  // new-conversation default. External folder attachments do not change this resolution.
  const legacyModeState = useChatStore(
    useShallow((s) => {
      const idx = draftSessionId ? s.sessionsById[draftSessionId] : undefined
      const session = idx !== undefined ? s.sessions[idx] : undefined
      return {
        appMode: session?.mode ?? null,
        taskProfile: session?.taskProfile ?? null,
        scenarioPolicy: session?.scenarioPolicy ?? null
      }
    })
  )
  const acpAvailable = !legacyModeState.scenarioPolicy
  const sessionModeOverride = useUIStore((s) =>
    draftSessionId
      ? s.conversationModeBySession[makeSessionModeKey(activeWorkspaceId, draftSessionId)]
      : undefined
  )
  const defaultConversationMode = useSettingsStore((s) => s.defaultConversationMode)
  const legacyDefaultProfile = useSettingsStore((s) => s.defaultTaskProfile)
  const resolvedConversationMode = React.useMemo(
    () =>
      resolveComposerConversationMode(
        {
          workspaceId: activeWorkspaceId,
          sessionId: draftSessionId,
          isRunning: isStreaming,
          runningSnapshotMode: undefined,
          hasActivePlanOrApproval: planMode,
          sessionAppMode: legacyModeState.appMode,
          sessionTaskProfile: legacyModeState.taskProfile,
          sessionEnablePlanMode: planMode,
          prefs: {
            defaultConversationMode,
            nextBySession: sessionModeOverride
              ? {
                  [makeSessionModeKey(activeWorkspaceId, draftSessionId ?? '')]: sessionModeOverride
                }
              : {}
          },
          legacyDefaultProfile
        },
        pendingConversationMode
      ),
    [
      activeWorkspaceId,
      defaultConversationMode,
      draftSessionId,
      isStreaming,
      legacyDefaultProfile,
      legacyModeState.appMode,
      legacyModeState.taskProfile,
      pendingConversationMode,
      planMode,
      sessionModeOverride
    ]
  )
  const draftConversationMode = !draftSessionId
    ? !selectedPendingMode && persistedDraft?.conversationMode?.scope !== pendingModeScope &&
      persistedDraft?.conversationMode
      ? persistedDraft.conversationMode
      : { scope: pendingModeScope, mode: resolvedConversationMode.mode }
    : undefined
  if (draftConversationMode) latestDraftRef.current.conversationMode = draftConversationMode
  if (activeDraftKey && draftReadyKeyRef.current === activeDraftKey) {
    draftSnapshotsRef.current[activeDraftKey] = latestDraftRef.current
  }
  const activeGoal = useGoalStore((s) =>
    draftSessionId ? s.goalsBySession[draftSessionId] : undefined
  )
  const hasActiveGoal = activeGoal?.status === 'active'
  const hasPendingGoalMode = pendingGoalMode && !hasActiveGoal
  const goalModeEnabled = hasActiveGoal || hasPendingGoalMode
  const pendingReviewPlanId = usePlanStore((s) =>
    draftSessionId ? (s.getPendingReviewPlan(draftSessionId)?.id ?? null) : null
  )

  React.useEffect(() => {
    if (draftSessionId) {
      setPendingModeSelections({})
    }
    setPendingGoalMode(false)
  }, [draftSessionId])

  React.useEffect(() => {
    if (hasActiveGoal) {
      setPendingGoalMode(false)
    }
  }, [hasActiveGoal])

  React.useEffect(() => {
    let cancelled = false

    if (!workspaceReady || activeSshConnectionId) {
      setIsWorkspaceAgentsMissing(false)
      return
    }

    setIsWorkspaceAgentsMissing(false)

    void resolveProjectMemoryTextFile(ipcClient, workingFolder ?? '', 'AGENTS.md').then(
      ({ missingFile }) => {
        if (cancelled) return
        setIsWorkspaceAgentsMissing(missingFile)
      }
    )

    return () => {
      cancelled = true
    }
  }, [activeSshConnectionId, workspaceReady, workingFolder])

  React.useEffect(() => {
    if (
      !shouldAutoAcceptRecommendation ||
      hintKind !== 'inline' ||
      !suggestionText ||
      !text.trim()
    ) {
      setAutoAcceptCountdown(null)
      return
    }

    setAutoAcceptCountdown(8)

    const intervalId = window.setInterval(() => {
      setAutoAcceptCountdown((prev) => {
        if (prev === null) return null
        return prev > 1 ? prev - 1 : 0
      })
    }, 1000)

    const timeoutId = window.setTimeout(() => {
      const acceptedSuggestion = acceptSuggestion()
      if (!acceptedSuggestion) return
      applyEditorStateFromSerializedText(acceptedSuggestion, selectedFiles)
      setAutoAcceptCountdown(null)
      requestAnimationFrame(() => {
        focusInputAtEnd()
        handleRecommendationSelectionChange()
      })
    }, 8000)

    return () => {
      window.clearInterval(intervalId)
      window.clearTimeout(timeoutId)
    }
  }, [
    acceptSuggestion,
    applyEditorStateFromSerializedText,
    focusInputAtEnd,
    handleRecommendationSelectionChange,
    hintKind,
    selectedFiles,
    shouldAutoAcceptRecommendation,
    suggestionText,
    text
  ])

  React.useEffect(() => {
    setEditingQueueItemId(null)
    setEditingQueueText('')
    setEditingQueueImages([])
    setQueueClearConfirmOpen(false)
  }, [activeSessionId])

  React.useEffect(() => {
    if (!editingQueueItemId) return
    if (queuedMessages.some((msg) => msg.id === editingQueueItemId)) return
    setEditingQueueItemId(null)
    setEditingQueueText('')
    setEditingQueueImages([])
  }, [queuedMessages, editingQueueItemId])

  React.useEffect(() => {
    if (!isStreaming) {
      cancelEditQueuedMessage()
    }
  }, [isStreaming, cancelEditQueuedMessage])

  React.useEffect(() => {
    if (queuedMessages.length > 0) return
    setQueueClearConfirmOpen(false)
  }, [queuedMessages.length])

  React.useEffect(() => {
    if (!activeDraftKey) return
    void hydratePersistedDraft(activeDraftKey).catch((error) => {
      console.warn('[InputDrafts] hydrate failed:', error)
    })

    return () => {
      clearTimeout(draftSaveTimerRef.current)
      if (draftReadyKeyRef.current !== activeDraftKey) return
      const draft = draftSnapshotsRef.current[activeDraftKey]
      if (!draft || (!hasInputDraftContent(draft) && pendingSendDraftsRef.current.has(activeDraftKey))) return
      const operation = hasInputDraftContent(draft)
        ? setPersistedDraft(activeDraftKey, draft)
        : removePersistedDraft(activeDraftKey)
      void operation.catch((error) => {
        console.warn('[InputDrafts] flush before scope switch failed:', error)
      })
    }
  }, [activeDraftKey, hydratePersistedDraft, removePersistedDraft, setPersistedDraft])

  React.useEffect(() => {
    if (!inputDraftHydrated) return
    if (draftAppliedKeyRef.current === activeDraftKey) return

    clearTimeout(draftSaveTimerRef.current)
    const persistedText = persistedDraft?.text ?? ''
    const persistedSelectedFiles = persistedDraft?.selectedFiles ?? []
    const shouldResetHomeReferenceDraft =
      isHomeComposer &&
      !persistedDraft?.skill &&
      (persistedDraft?.images?.length ?? 0) === 0 &&
      isReferenceOnlyDocument(
        deserializeEditorState(persistedText, workingFolder, persistedSelectedFiles).document
      )

    draftReadyKeyRef.current = null
    draftAppliedKeyRef.current = activeDraftKey
    applyEditorStateFromSerializedText(
      shouldResetHomeReferenceDraft ? '' : persistedText,
      shouldResetHomeReferenceDraft ? [] : persistedSelectedFiles
    )
    setAttachedImages(persistedDraft?.images ? cloneImageAttachments(persistedDraft.images) : [])
    setPreviewImage(null)
    setSelectedSkill(persistedDraft?.skill ?? null)
    if (
      activeDraftKey &&
      persistedDraft &&
      hasInputDraftContent(persistedDraft) &&
      !shouldResetHomeReferenceDraft &&
      !restoredDraftNoticeKeysRef.current.has(activeDraftKey)
    ) {
      restoredDraftNoticeKeysRef.current.add(activeDraftKey)
      toast.info(t('input.draftRestored'))
    }
    setHighlightedFileId(null)
    setEditorSelection({ start: 0, end: 0 })

    const rafId = window.requestAnimationFrame(() => {
      draftReadyKeyRef.current = activeDraftKey
    })

    return () => {
      window.cancelAnimationFrame(rafId)
    }
  }, [
    activeDraftKey,
    applyEditorStateFromSerializedText,
    inputDraftHydrated,
    isHomeComposer,
    persistedDraft,
    t,
    workingFolder
  ])

  React.useEffect(() => {
    if (isStreaming || disabled || !inputDraftHydrated) return

    const rafId = window.requestAnimationFrame(() => {
      if (activeDraftKey && draftReadyKeyRef.current !== activeDraftKey) return

      const activeElement = document.activeElement
      if (
        activeElement &&
        activeElement !== document.body &&
        !rootRef.current?.contains(activeElement)
      ) {
        return
      }

      editorRef.current?.focus()
    })

    return () => {
      window.cancelAnimationFrame(rafId)
    }
  }, [activeDraftKey, disabled, inputDraftHydrated, isStreaming])

  React.useEffect(() => {
    if (!activeDraftKey || !inputDraftHydrated) return
    if (draftReadyKeyRef.current !== activeDraftKey) return

    clearTimeout(draftSaveTimerRef.current)
    draftSaveTimerRef.current = setTimeout(() => {
      const nextDraft = {
        text: finalSerializedText,
        images: cloneImageAttachments(attachedImages),
        skill: selectedSkill,
        selectedFiles: selectedFiles.map((file) => ({ ...file })),
        ...(draftConversationMode && { conversationMode: draftConversationMode })
      }

      if (hasInputDraftContent(nextDraft)) {
        void setPersistedDraft(activeDraftKey, nextDraft).catch((error) => {
          console.warn('[InputDrafts] save failed:', error)
        })
        return
      }

      if (!pendingSendDraftsRef.current.has(activeDraftKey)) {
        void removePersistedDraft(activeDraftKey).catch((error) => {
          console.warn('[InputDrafts] delete failed:', error)
        })
      }
    }, 400)

    return () => clearTimeout(draftSaveTimerRef.current)
  }, [
    activeDraftKey,
    attachedImages,
    draftConversationMode?.scope,
    draftConversationMode?.mode,
    finalSerializedText,
    inputDraftHydrated,
    removePersistedDraft,
    selectedFiles,
    selectedSkill,
    setPersistedDraft
  ])

  // Consume pendingInsertText from FileTree clicks
  const pendingInsert = useUIStore((s) => s.pendingInsertText)
  React.useEffect(() => {
    if (!pendingInsert || !inputDraftHydrated) return

    const selection = editorRef.current?.getSelectionOffsets() ?? {
      start: text.length,
      end: text.length
    }
    const pendingPlainText = selectFileTextToPlainText(pendingInsert)
    const needsPrefix =
      selection.start === selection.end &&
      selection.start > 0 &&
      text.trim().length > 0 &&
      !/\s$/.test(text.slice(0, selection.start)) &&
      pendingPlainText.length > 0 &&
      !/^\s/.test(pendingPlainText)

    replaceSelectionWithText(`${needsPrefix ? ' ' : ''}${pendingInsert}`, selection)
    useUIStore.getState().setPendingInsertText(null)
  }, [inputDraftHydrated, pendingInsert, replaceSelectionWithText, text])

  // --- Image helpers ---
  const addImages = React.useCallback(async (files: File[]) => {
    if (files.length === 0 || !inputDraftHydrated) return
    const originScope = composerScopeRef.current

    setPendingImageReads((prev) => prev + files.length)
    try {
      const results = await Promise.all(files.map(fileToImageAttachment))
      const valid = results.filter(Boolean) as ImageAttachment[]
      if (valid.length === 0) return

      // A composer that already unmounted cannot receive state either, so both a scope change
      // and an unmount take the late path.
      const stillInScope =
        composerMountedRef.current && composerScopeRef.current === originScope
      if (stillInScope) {
        setAttachedImages((prev) => [...prev, ...valid])
        return
      }
      console.warn('[InputDrafts] discarded attachment read after composer scope changed')
    } finally {
      setPendingImageReads((prev) => Math.max(0, prev - files.length))
    }
  }, [inputDraftHydrated])

  const removeImage = React.useCallback((id: string) => {
    setAttachedImages((prev) => prev.filter((img) => img.id !== id))
    setPreviewImage((current) => (current?.id === id ? null : current))
  }, [])

  const readImagePathAsAttachment = React.useCallback(
    async (filePath: string): Promise<ImageAttachment | null> => {
      const mediaType = getImageMediaTypeForPath(filePath)
      if (!mediaType) return null

      const result = (await ipcClient.invoke(IPC.FS_READ_FILE_BINARY, { path: filePath })) as {
        data?: string
        error?: string
      }
      if (result.error || !result.data) {
        console.warn('[InputArea] Failed to read selected image:', result.error ?? filePath)
        return null
      }

      return {
        id: createImageAttachmentId(),
        dataUrl: `data:${mediaType};base64,${result.data}`,
        mediaType
      }
    },
    []
  )

  const addFilesToEditor = React.useCallback(
    (filePaths: string[], selection?: { start: number; end: number }) => {
      const nextSelection = selection ??
        editorRef.current?.getSelectionOffsets() ?? {
          start: editorSelection.start,
          end: editorSelection.end
        }
      const filesToInsert: SelectedFileItem[] = []
      let mergedFiles = selectedFilesRef.current

      for (const filePath of filePaths) {
        const ensured = ensureSelectedFile(mergedFiles, filePath, workingFolder)
        mergedFiles = ensured.files
        if (ensured.file) {
          filesToInsert.push(ensured.file)
        }
      }

      if (filesToInsert.length === 0) return

      const replacement = filesToInsert
        .map((file) => createSelectFileToken(file.sendPath))
        .filter(Boolean)
        .join('\n')

      replaceSelectionWithText(replacement, nextSelection, 0, mergedFiles)
    },
    [editorSelection.end, editorSelection.start, replaceSelectionWithText, workingFolder]
  )

  const handleAttachMedia = React.useCallback(async (): Promise<void> => {
    if (!inputDraftHydrated) return
    const originScope = composerScopeRef.current
    const stillInScope = (): boolean => composerMountedRef.current && composerScopeRef.current === originScope
    try {
      const result = (await ipcClient.invoke(IPC.FS_SELECT_FILE, {
        multiSelections: true,
        filters: [
          {
            name: t('input.mediaFilter'),
            extensions: [
              'png',
              'jpg',
              'jpeg',
              'gif',
              'webp',
              'md',
              'txt',
              'docx',
              'pdf',
              'html',
              'csv',
              'json',
              'xml',
              'yaml',
              'yml',
              'ts',
              'js',
              'tsx',
              'jsx'
            ]
          },
          { name: t('input.allFilesFilter'), extensions: ['*'] }
        ]
      })) as { canceled?: boolean; path?: string; paths?: string[] }

      if (!stillInScope()) return
      const paths = Array.from(
        new Set(
          (Array.isArray(result.paths) && result.paths.length > 0
            ? result.paths
            : result.path
              ? [result.path]
              : []
          ).filter((filePath): filePath is string => Boolean(filePath))
        )
      )
      if (result.canceled || paths.length === 0) return

      const imagePaths = paths.filter((filePath) => Boolean(getImageMediaTypeForPath(filePath)))
      const filePaths = paths.filter((filePath) => !imagePaths.includes(filePath))
      const imageFallbackPaths: string[] = []

      if (imagePaths.length > 0) {
        setPendingImageReads((prev) => prev + imagePaths.length)
        try {
          const images = await Promise.all(
            imagePaths.map(async (filePath) => {
              const attachment = await readImagePathAsAttachment(filePath)
              if (!attachment) imageFallbackPaths.push(filePath)
              return attachment
            })
          )
          if (!stillInScope()) return
          const validImages = images.filter((image): image is ImageAttachment => Boolean(image))
          if (validImages.length > 0) {
            setAttachedImages((prev) => [...prev, ...validImages])
          }
        } finally {
          setPendingImageReads((prev) => Math.max(0, prev - imagePaths.length))
        }
      }

      const pathsForFileReferences = [...filePaths, ...imageFallbackPaths]
      if (pathsForFileReferences.length > 0) {
        addFilesToEditor(pathsForFileReferences)
      }
    } catch (error) {
      console.error('[InputArea] Failed to attach media:', error)
      toast.error(t('input.attachMediaFailed'))
    }
  }, [addFilesToEditor, inputDraftHydrated, readImagePathAsAttachment, t])

  const handlePreviewFile = React.useCallback(
    (fileId: string) => {
      const file = selectedFilesRef.current.find((item) => item.id === fileId)
      if (file) {
        openFilePreview(file.previewPath)
      }
    },
    [openFilePreview]
  )

  const handleLocateFileReference = React.useCallback((fileId: string) => {
    setHighlightedFileId(fileId)
    editorRef.current?.scrollToReference(fileId)
    editorRef.current?.focus()
  }, [])

  const handleEditorSelectionChange = React.useCallback(
    (selection: { start: number; end: number }) => {
      setEditorSelection((current) =>
        current.start === selection.start && current.end === selection.end ? current : selection
      )
      handleRecommendationSelectionChange()
    },
    [handleRecommendationSelectionChange]
  )

  const handleRemoveFileReference = React.useCallback((nodeId: string) => {
    const currentDocument = documentRef.current
    const targetNode = currentDocument.find((node) => node.type !== 'text' && node.id === nodeId)
    if (!targetNode) return

    const nextDocument = removeReferenceNode(currentDocument, nodeId, selectedFilesRef.current)
    const nextFiles =
      targetNode.type === 'file' && !documentHasFileReferences(nextDocument, targetNode.fileId)
        ? selectedFilesRef.current.filter((file) => file.id !== targetNode.fileId)
        : selectedFilesRef.current

    setDocumentNodes(nextDocument)
    setSelectedFiles(nextFiles)
  }, [])

  const handleEditorDocumentChange = React.useCallback((nextDocument: EditorDocumentNode[]) => {
    const referencedFileIds = new Set(
      nextDocument
        .filter(
          (node): node is Extract<EditorDocumentNode, { type: 'file' }> => node.type === 'file'
        )
        .map((node) => node.fileId)
    )
    setDocumentNodes(nextDocument)
    setSelectedFiles((currentFiles) =>
      currentFiles.filter((file) => referencedFileIds.has(file.id))
    )
  }, [])

  const getLiveEditorState = React.useCallback(() => {
    const liveDocument = editorRef.current?.getDocumentSnapshot() ?? documentRef.current
    const referencedFileIds = new Set(
      liveDocument
        .filter(
          (node): node is Extract<EditorDocumentNode, { type: 'file' }> => node.type === 'file'
        )
        .map((node) => node.fileId)
    )
    const liveSelectedFiles = selectedFilesRef.current.filter((file) =>
      referencedFileIds.has(file.id)
    )

    return {
      plainText: editorDocumentToPlainText(liveDocument, liveSelectedFiles),
      serializedText: serializeEditorDocument(liveDocument, liveSelectedFiles),
      promptText: serializeEditorDocument(liveDocument, liveSelectedFiles, {
        expandPluginPrompts: true
      }),
      selectedFiles: liveSelectedFiles
    }
  }, [])

  const resetComposer = React.useCallback((): void => {
    clearTimeout(draftSaveTimerRef.current)
    latestDraftRef.current = { text: '', images: [], skill: null, selectedFiles: [] }
    if (activeDraftKey) draftSnapshotsRef.current[activeDraftKey] = latestDraftRef.current

    setDocumentNodes([])
    setSelectedFiles([])
    setHighlightedFileId(null)
    setEditorSelection({ start: 0, end: 0 })
    setAttachedImages([])
    setPreviewImage(null)
    setSelectedSkill(null)
    requestAnimationFrame(() => {
      editorRef.current?.setSelectionOffsets(0, 0)
    })
  }, [activeDraftKey])

  const handleSend = React.useCallback((): void => {
    const liveEditorState = getLiveEditorState()
    const promptText = liveEditorState.promptText.trim()
    if (!promptText && attachedImages.length === 0) return
    if (disabled || !inputDraftHydrated || needsWorkingFolder || pendingImageReads > 0) return

    if (attachedImages.length > 0 && shouldRejectSelectedModelVisionInput) {
      const modelName = composerModelCfg?.name?.trim() || activeProvider?.modelId || 'Model'
      toast.error(t('input.visionUnsupportedTitle'), {
        description: t('input.visionUnsupportedDescription', { model: modelName }),
        action: {
          label: t('input.openModelSettings'),
          onClick: () => openSettingsPage('model')
        }
      })
      return
    }

    let goalObjective: string | undefined
    if (hasPendingGoalMode && promptText) {
      const validation = validateGoalObjective(promptText)
      if (validation) {
        toast.error(t('goal.toasts.objectiveInvalid'), { description: validation })
        return
      }
      goalObjective = promptText
    }

    cancelPromptRecommendation()

    const hasLeadingSlashCommand = liveEditorState.plainText.trimStart().startsWith('/')
    const message =
      selectedSkill && !hasLeadingSlashCommand
        ? `[Skill: ${selectedSkill}]\n${promptText}`
        : promptText
    const sendOptions: SendMessageOptions = {
      clearCompletedTasksOnTurnStart: true,
      enablePlanMode: planMode || undefined,
      conversationMode: resolvedConversationMode.mode
    }
    const selectedFileReferences = liveEditorState.selectedFiles.map(selectedFileItemToReference)
    if (selectedFileReferences.length > 0) {
      sendOptions.selectedFileReferences = selectedFileReferences
    }
    if (goalObjective) {
      sendOptions.goalObjective = goalObjective
    }

    const submittedDraft: InputDraftValue = {
      ...latestDraftRef.current,
      text: liveEditorState.serializedText,
      selectedFiles: liveEditorState.selectedFiles.map((file) => ({ ...file }))
    }
    const submittedScope = composerScopeRef.current
    let sendResult: void | Promise<void>
    try {
      sendResult = onSend(
        message,
        attachedImages.length > 0 ? attachedImages : undefined,
        sendOptions
      )
    } catch (error) {
      console.error('[InputDrafts] send failed; retaining draft:', error)
      toast.error(t('input.sendFailedDraftRetained'))
      return
    }

    const sendToken = {}
    if (activeDraftKey) {
      pendingSendDraftsRef.current.set(activeDraftKey, sendToken)
      void setPersistedDraft(activeDraftKey, submittedDraft).catch((error) => {
        console.warn('[InputDrafts] failed to preserve submitted draft:', error)
      })
    }
    resetComposer()
    if (goalObjective) {
      setPendingGoalMode(false)
    }

    void Promise.resolve(sendResult).then(() => {
      if (!activeDraftKey || pendingSendDraftsRef.current.get(activeDraftKey) !== sendToken) return
      pendingSendDraftsRef.current.delete(activeDraftKey)
      if (canRestoreSubmittedDraft(
        composerMountedRef.current,
        composerScopeRef.current,
        submittedScope,
        latestDraftRef.current
      )) {
        void removePersistedDraft(activeDraftKey).catch((error) => {
          console.warn('[InputDrafts] delete after send failed:', error)
        })
      }
    }).catch((error) => {
      console.error('[InputDrafts] send failed; restoring draft:', error)
      const isCurrentSend = !activeDraftKey || pendingSendDraftsRef.current.get(activeDraftKey) === sendToken
      if (activeDraftKey && isCurrentSend) pendingSendDraftsRef.current.delete(activeDraftKey)
      if (isCurrentSend && canRestoreSubmittedDraft(
        composerMountedRef.current,
        composerScopeRef.current,
        submittedScope,
        latestDraftRef.current
      )) {
        applyEditorStateFromSerializedText(submittedDraft.text, submittedDraft.selectedFiles)
        setAttachedImages(cloneImageAttachments(submittedDraft.images))
        setSelectedSkill(submittedDraft.skill)
      }
      if (!isVisionInputUnsupportedError(error)) {
        toast.error(t('input.sendFailedDraftRetained'))
      }
    })
  }, [
    activeDraftKey,
    applyEditorStateFromSerializedText,
    getLiveEditorState,
    attachedImages,
    disabled,
    inputDraftHydrated,
    needsWorkingFolder,
    pendingImageReads,
    shouldRejectSelectedModelVisionInput,
    composerModelCfg?.name,
    activeProvider?.modelId,
    openSettingsPage,
    hasPendingGoalMode,
    cancelPromptRecommendation,
    selectedSkill,
    onSend,
    planMode,
    resolvedConversationMode.mode,
    resetComposer,
    removePersistedDraft,
    setPersistedDraft,
    t
  ])

  const handlePlanModeChange = React.useCallback(
    (enabled: boolean): void => {
      if (disabled || isStreaming || hasPendingApproval) return
      const planStatus = draftSessionId
        ? usePlanStore.getState().plansBySession[draftSessionId]?.status
        : undefined
      if (!enabled && isPlanAwaitingDecision(planStatus)) {
        toast.error(t('commandPalette.modeActivePlan', { ns: 'layout' }))
        return
      }
      if (enabled && !projectScoped) {
        toast.error(
          t('input.planModeUnavailable', {
            defaultValue: 'Plan Mode needs a project working folder.'
          })
        )
        return
      }

      if (draftSessionId) {
        if (enabled) {
          useUIStore.getState().enterPlanMode(draftSessionId)
        } else {
          const ui = useUIStore.getState()
          ui.exitPlanMode(draftSessionId)
          if (ui.conversationModeBySession[makeSessionModeKey(activeWorkspaceId, draftSessionId)] === 'plan') {
            ui.clearSessionConversationMode(activeWorkspaceId, draftSessionId)
          }
        }
        return
      }

      const fallbackMode =
        defaultConversationMode === 'plan'
          ? 'execute'
          : (defaultConversationMode ?? (legacyDefaultProfile === 'code' ? 'code' : 'execute'))
      setPendingModeSelections((current) => ({
        ...current,
        [pendingModeScope]: enabled ? 'plan' : fallbackMode
      }))
    },
    [
      activeWorkspaceId,
      defaultConversationMode,
      disabled,
      draftSessionId,
      hasPendingApproval,
      isStreaming,
      legacyDefaultProfile,
      pendingModeScope,
      projectScoped,
      t
    ]
  )

  const handleConversationModeChange = React.useCallback(
    (nextMode: ConversationMode): void => {
      if (disabled || isStreaming || hasPendingApproval) return
      const planStatus = draftSessionId
        ? usePlanStore.getState().plansBySession[draftSessionId]?.status
        : undefined
      if (nextMode !== 'plan' && isPlanAwaitingDecision(planStatus)) {
        toast.error(t('commandPalette.modeActivePlan', { ns: 'layout' }))
        return
      }
      const params = mapConversationModeToSendParams(nextMode)
      if (nextMode === 'acp' && !acpAvailable) {
        toast.error(
          t('conversationMode.acp.unavailable', {
            defaultValue: 'Delegation is unavailable in this session'
          })
        )
        return
      }
      if (params.enablePlanMode && !projectScoped) {
        toast.error(
          t('input.planModeUnavailable', {
            defaultValue: 'Plan Mode needs a project working folder.'
          })
        )
        return
      }
      const ui = useUIStore.getState()
      if (draftSessionId) {
        ui.setMode(params.appMode)
        ui.setSessionConversationMode(activeWorkspaceId, draftSessionId, nextMode)
        if (params.enablePlanMode) ui.enterPlanMode(draftSessionId)
        else if (planMode) ui.exitPlanMode(draftSessionId)
        const session = useChatStore
          .getState()
          .sessions.find((item) => item.id === draftSessionId)
        if (session) {
          if (session.mode !== params.appMode) {
            useChatStore.getState().updateSessionMode(draftSessionId, params.appMode)
          }
          if (params.taskProfile && session.taskProfile !== params.taskProfile) {
            useChatStore.getState().updateSessionTaskProfile(draftSessionId, params.taskProfile)
          }
        }
        return
      }
      setPendingModeSelections((current) => ({ ...current, [pendingModeScope]: nextMode }))
    },
    [
      acpAvailable,
      activeWorkspaceId,
      disabled,
      draftSessionId,
      hasPendingApproval,
      isStreaming,
      pendingModeScope,
      planMode,
      projectScoped,
      t
    ]
  )

  const handleSetDefaultConversationMode = React.useCallback(
    (nextMode: ConversationMode): void => {
      useSettingsStore.getState().updateSettings({ defaultConversationMode: nextMode })
    },
    []
  )

  const handleGoalModeChange = React.useCallback(
    (enabled: boolean): void => {
      if (disabled || isStreaming || isOptimizing || pendingImageReads > 0) return

      if (!enabled) {
        setPendingGoalMode(false)
        if (draftSessionId && hasActiveGoal) {
          void useGoalStore
            .getState()
            .loadGoalForSession(draftSessionId, true)
            .then(() => useGoalStore.getState().updateGoal(draftSessionId, { status: 'paused' }))
            .then((result) => {
              if (!result.success) {
                toast.error(t('goal.toasts.updateFailed'), { description: result.error })
              }
            })
        }
        return
      }

      if (hasActiveGoal) return
      setPendingGoalMode(true)
      requestAnimationFrame(() => {
        focusInputAtEnd()
      })
    },
    [
      disabled,
      draftSessionId,
      focusInputAtEnd,
      hasActiveGoal,
      isOptimizing,
      isStreaming,
      pendingImageReads,
      t
    ]
  )

  const handleKeyDown = React.useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>): void => {
      const action = arbitrateComposerKey({
        isComposing: isImeCommitKey(e, compositionEndedAtRef.current),
        isOptimizing,
        fileMenuOpen,
        slashMenuOpen,
        hasHotFile: Boolean(hotFileHint.candidateRef.current),
        hasModelHint: Boolean(hintRef.current),
        key: e.key,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey
      })

      if (action === 'ime_or_busy') return

      if (action === 'file_menu') {
        if (!e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'ArrowDown') {
          e.preventDefault()
          setSelectedFileSearchIndex((prev) =>
            fileSearchResults.length === 0 ? 0 : (prev + 1) % fileSearchResults.length
          )
          return
        }
        if (!e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'ArrowUp') {
          e.preventDefault()
          setSelectedFileSearchIndex((prev) =>
            fileSearchResults.length === 0
              ? 0
              : (prev - 1 + fileSearchResults.length) % fileSearchResults.length
          )
          return
        }
        if (!e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'Tab' || e.key === 'Enter')) {
          const selectedFile = fileSearchResults[selectedFileSearchIndex]
          if (selectedFile) {
            e.preventDefault()
            insertSelectedFile(selectedFile.path)
            return
          }
        }
        if (!e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'Escape') {
          e.preventDefault()
          const nextCursor = activeFileMention?.start ?? 0
          editorRef.current?.focus()
          editorRef.current?.setSelectionOffsets(nextCursor, nextCursor)
          setEditorSelection({ start: nextCursor, end: nextCursor })
          handleRecommendationSelectionChange()
          return
        }
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault()
          handleSend()
        }
        return
      }

      if (action === 'slash_menu') {
        if (!e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'ArrowDown') {
          e.preventDefault()
          setSelectedSlashIndex((prev) =>
            filteredSlashSuggestions.length === 0 ? 0 : (prev + 1) % filteredSlashSuggestions.length
          )
          return
        }
        if (!e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'ArrowUp') {
          e.preventDefault()
          setSelectedSlashIndex((prev) =>
            filteredSlashSuggestions.length === 0
              ? 0
              : (prev - 1 + filteredSlashSuggestions.length) % filteredSlashSuggestions.length
          )
          return
        }
        if (!e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'Tab' || e.key === 'Enter')) {
          const selectedSuggestion = filteredSlashSuggestions[selectedSlashIndex]
          if (selectedSuggestion) {
            e.preventDefault()
            applySlashSuggestion(selectedSuggestion)
            return
          }
        }
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault()
          handleSend()
        }
        return
      }

      if (action === 'dismiss_hint') {
        e.preventDefault()
        if (hotFileHint.candidateRef.current) {
          hotFileHint.dismiss()
        } else {
          dismissHint()
        }
        return
      }

      if (action === 'accept_file') {
        if (hotFileHint.acceptCurrentCandidate()) {
          e.preventDefault()
        }
        return
      }

      if (action === 'accept_model') {
        const acceptedSuggestion = acceptSuggestion()
        if (acceptedSuggestion) {
          e.preventDefault()
          applyEditorStateFromSerializedText(acceptedSuggestion, selectedFiles)
          requestAnimationFrame(() => {
            focusInputAtEnd()
            handleRecommendationSelectionChange()
          })
        }
        return
      }

      if (action === 'send') {
        e.preventDefault()
        handleSend()
      }
    },
    [
      isOptimizing,
      fileMenuOpen,
      slashMenuOpen,
      hotFileHint,
      hintRef,
      fileSearchResults,
      selectedFileSearchIndex,
      filteredSlashSuggestions,
      selectedSlashIndex,
      activeFileMention,
      insertSelectedFile,
      applySlashSuggestion,
      dismissHint,
      acceptSuggestion,
      applyEditorStateFromSerializedText,
      selectedFiles,
      focusInputAtEnd,
      handleRecommendationSelectionChange,
      handleSend
    ]
  )

  const handlePaste = React.useCallback(
    (e: React.ClipboardEvent<HTMLDivElement>): void => {
      const imageFiles = getPastedImageFiles(e.clipboardData)

      if (imageFiles.length > 0) {
        e.preventDefault()
        void addImages(imageFiles)
        return
      }

      const plainText = e.clipboardData.getData('text/plain')
      if (!plainText) return

      e.preventDefault()
      const selection = editorRef.current?.getSelectionOffsets() ?? editorSelection
      replaceSelectionWithText(plainText, selection)
    },
    [addImages, editorSelection, getPastedImageFiles, replaceSelectionWithText]
  )

  const handleQueueEditPaste = React.useCallback(
    (e: React.ClipboardEvent<HTMLTextAreaElement>): void => {
      const imageFiles = getPastedImageFiles(e.clipboardData)
      if (imageFiles.length === 0) return
      e.preventDefault()
      void addQueuedImages(imageFiles)
    },
    [addQueuedImages, getPastedImageFiles]
  )

  const getDraggedFilePaths = React.useCallback((dataTransfer: DataTransfer | null): string[] => {
    if (!dataTransfer) return []
    const payload = dataTransfer.getData(INTERNAL_FILE_DRAG_MIME)
    if (!payload) return []

    try {
      const parsed = JSON.parse(payload)
      if (!Array.isArray(parsed)) return []
      return parsed.filter((item): item is string => typeof item === 'string' && item.length > 0)
    } catch {
      return []
    }
  }, [])

  const handleDropFiles = React.useCallback(
    (dataTransfer: DataTransfer | null) => {
      if (!dataTransfer || dataTransfer.files.length === 0) return
      const paths = getDroppedLocalPaths(dataTransfer)
      const fallbackPaths = Array.from(dataTransfer.files)
        .map((f) => (f as File & { path?: string }).path)
        .filter((filePath): filePath is string => Boolean(filePath))
      const uniquePaths = Array.from(new Set([...paths, ...fallbackPaths]))

      if (uniquePaths.length > 0) {
        addFilesToEditor(uniquePaths)
      }
    },
    [addFilesToEditor]
  )

  const [dragging, setDragging] = useLocalState(false)

  const handleDragOver = React.useCallback(
    (e: React.DragEvent<HTMLDivElement>): void => {
      const transfer = e.dataTransfer
      const types = Array.from(transfer?.types ?? [])
      const canHandle = types.includes('Files') || types.includes(INTERNAL_FILE_DRAG_MIME)
      if (!canHandle) return
      e.preventDefault()
      if (transfer) {
        transfer.dropEffect = 'copy'
      }
      setDragging(true)
    },
    [setDragging]
  )

  const handleDragLeave = React.useCallback(
    (e: React.DragEvent<HTMLDivElement>): void => {
      const nextTarget = e.relatedTarget as Node | null
      if (nextTarget && e.currentTarget.contains(nextTarget)) return
      setDragging(false)
    },
    [setDragging]
  )

  const handleDropWrapped = React.useCallback(
    (e: React.DragEvent<HTMLDivElement>): void => {
      const draggedPaths = getDraggedFilePaths(e.dataTransfer)
      const hasNativeFiles = (e.dataTransfer?.files?.length ?? 0) > 0
      if (draggedPaths.length === 0 && !hasNativeFiles) return
      e.preventDefault()
      setDragging(false)
      if (draggedPaths.length > 0) {
        addFilesToEditor(draggedPaths)
        return
      }
      handleDropFiles(e.dataTransfer ?? null)
    },
    [addFilesToEditor, getDraggedFilePaths, handleDropFiles, setDragging]
  )

  // Optimize prompt handler
  const handleOptimizePrompt = React.useCallback(async () => {
    const trimmed = text.trim()
    if (!trimmed || isOptimizing) return

    console.log('[Optimizer] Starting optimization...')
    setIsOptimizing(true)
    setOptimizingText('')
    setOptimizationOptions([])

    try {
      const { optimizePrompt } = await import('@renderer/lib/prompt-optimizer/optimizer')

      console.log('[Optimizer] Current language:', currentLanguage)

      // Find a fast model (haiku) from available providers
      const providerStore = useProviderStore.getState()
      const { providers } = providerStore

      let fastProvider = providers.find(
        (p) =>
          p.enabled &&
          p.models.some(
            (m) =>
              m.enabled &&
              (m.id.includes('haiku') || m.id.includes('4o-mini') || m.id.includes('gpt-4o-mini'))
          )
      )

      if (!fastProvider) {
        fastProvider = providers.find((p) => p.enabled && p.models.some((m) => m.enabled))
      }

      if (!fastProvider) {
        console.error('[Optimizer] No enabled provider found')
        toast.error(t('input.noProvider'), { description: t('input.noProviderDescription') })
        setIsOptimizing(false)
        return
      }

      const fastModel =
        fastProvider.models.find(
          (m) =>
            m.enabled &&
            (m.id.includes('haiku') || m.id.includes('4o-mini') || m.id.includes('gpt-4o-mini'))
        ) || fastProvider.models.find((m) => m.enabled)

      if (!fastModel) {
        console.error('[Optimizer] No enabled model found')
        toast.error(t('input.noModel'), { description: t('input.noModelDescription') })
        setIsOptimizing(false)
        return
      }

      console.log('[Optimizer] Using provider:', fastProvider.type, 'model:', fastModel.id)

      const providerConfig = {
        type: fastProvider.type,
        apiKey: fastProvider.apiKey,
        baseUrl: fastProvider.baseUrl,
        model: fastModel.id,
        providerId: fastProvider.id,
        maxTokens: 4096,
        temperature: 0.7,
        systemPrompt: ''
      }

      console.log('[Optimizer] Starting optimization stream...')
      for await (const event of optimizePrompt(trimmed, providerConfig, currentLanguage)) {
        console.log('[Optimizer] Event:', event.type)
        if (event.type === 'text') {
          setOptimizingText((prev) => prev + event.content)
        } else if (event.type === 'result' && event.options && event.options.length > 0) {
          console.log('[Optimizer] Got results:', event.options.length, 'options')
          setOptimizationOptions(event.options)
          setSelectedOptionIndex(0)
          setShowOptimizationDialog(true)
        } else if (event.type === 'result') {
          toast.error(t('input.optimizationFailed'), {
            description: t('input.optimizationFailedDescription')
          })
        }
      }
      console.log('[Optimizer] Stream completed')
    } catch (error) {
      console.error('[Optimizer] Error:', error)
      toast.error(t('input.optimizationFailed'), {
        description: `${t('input.optimizationFailedDescription')} ${error instanceof Error ? error.message : String(error)}`
      })
    } finally {
      console.log('[Optimizer] Cleanup')
      setIsOptimizing(false)
    }
  }, [text, isOptimizing, currentLanguage, t])

  const handleSelectOption = React.useCallback(
    (content: string) => {
      setText(content)
      setOptimizationOptions([])
      setOptimizingText('')
      setSelectedOptionIndex(0)
      setShowOptimizationDialog(false)
      requestAnimationFrame(() => {
        focusInputAtEnd()
      })
    },
    [focusInputAtEnd, setText]
  )

  const handleCancelOptimization = React.useCallback(() => {
    setOptimizationOptions([])
    setOptimizingText('')
    setSelectedOptionIndex(0)
    setShowOptimizationDialog(false)
  }, [])

  const handleCompressContext = React.useCallback(() => {
    if (!onCompressContext || contextCompressionPendingRef.current) return

    contextCompressionPendingRef.current = true
    clearTimeout(contextCompressionStatusTimerRef.current)
    setContextCompressionStatus('compressing')
    void Promise.resolve()
      .then(() => onCompressContext())
      .then((result) => {
        setContextCompressionStatus(result ?? 'compressed')
      })
      .catch((error) => {
        console.error('[InputArea] Context compression failed', error)
        setContextCompressionStatus('failed')
      })
      .finally(() => {
        contextCompressionPendingRef.current = false
        contextCompressionStatusTimerRef.current = setTimeout(() => {
          setContextCompressionStatus('idle')
        }, 3200)
      })
  }, [onCompressContext])

  // Only the session composer gets the single-layer 20px shell; the home and project
  // composers share this component but keep their own surface.
  const composerVariant = isSessionComposer ? 'session' : 'project'
  const composerIconControlClass = 'composer-control size-7 rounded-full'

  const webSearchToggleControl = canToggleWebSearch && (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className={composerIconControlClass}
          data-active={webSearchEnabled ? 'true' : 'false'}
          onClick={toggleWebSearch}
          disabled={disabled || isStreaming}
        >
          <Globe className="size-3.5" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>
        {webSearchEnabled
          ? t('input.disableWebSearch', { defaultValue: 'Disable web search' })
          : t('input.enableWebSearch', { defaultValue: 'Enable web search' })}
      </TooltipContent>
    </Tooltip>
  )

  const skillsMenuControl = (
    <SkillsMenu
      onSelectSkill={(name) => {
        setSelectedSkill(name)
        editorRef.current?.focus()
      }}
      onSelectCommand={(name) => {
        insertSlashCommand(name)
      }}
      onSelectPlugin={(pluginId) => {
        insertPluginPrompt(pluginId)
      }}
      onAttachMedia={() => void handleAttachMedia()}
      disabled={disabled || isStreaming || !inputDraftHydrated}
      projectId={activeProjectId}
      showChannels
      triggerClassName=""
      menuClassName="composer-flyout"
      showModeToggles={!hideModeSwitch}
      planModeEnabled={planMode}
      goalModeEnabled={goalModeEnabled}
      planModeDisabled={disabled || isStreaming || (!projectScoped && !workingFolder)}
      goalModeDisabled={disabled || isStreaming || isOptimizing || pendingImageReads > 0}
      onPlanModeChange={handlePlanModeChange}
      onGoalModeChange={handleGoalModeChange}
    />
  )

  const folderControl = onSelectFolder && !hideWorkingFolderPicker && (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className={composerIconControlClass}
          onClick={onSelectFolder}
        >
          <FolderOpen className="size-3.5" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{t('input.selectFolder')}</TooltipContent>
    </Tooltip>
  )

  const canSend =
    (Boolean(finalSerializedText.trim()) || attachedImages.length > 0) &&
    !disabled &&
    inputDraftHydrated &&
    !needsWorkingFolder &&
    pendingImageReads === 0 &&
    !isOptimizing

  const optimizeControl = (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className={composerIconControlClass}
          aria-label={isOptimizing ? t('input.optimizing') : t('input.optimizePrompt')}
          onClick={handleOptimizePrompt}
          disabled={!text.trim() || disabled || isOptimizing}
        >
          {isOptimizing ? <Spinner className="size-3.5" /> : <Wand2 className="size-3.5" />}
        </Button>
      </TooltipTrigger>
      <TooltipContent>
        {isOptimizing ? t('input.optimizing') : t('input.optimizePrompt')}
      </TooltipContent>
    </Tooltip>
  )

  const actionControl = isStreaming ? (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size="icon-sm"
          className="composer-send size-7 rounded-full"
          aria-label={t('input.stopTooltip')}
          data-composer-variant={composerVariant}
          onClick={onStop}
        >
          <Square className="size-3 fill-current" aria-hidden="true" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{t('input.stopTooltip')}</TooltipContent>
    </Tooltip>
  ) : (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size="icon-sm"
          className={cn(
            'size-7 rounded-full transition-colors',
            canSend
              ? 'composer-send'
              : 'bg-muted text-muted-foreground/50 hover:bg-muted disabled:opacity-100'
          )}
          aria-label={t('input.sendTooltip')}
          data-composer-variant={composerVariant}
          onMouseDown={(event) => {
            event.preventDefault()
          }}
          onClick={handleSend}
          disabled={!canSend}
        >
          <ArrowUp className="size-3.5" strokeWidth={2.25} aria-hidden="true" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{t('input.sendTooltip')}</TooltipContent>
    </Tooltip>
  )

  const queuedMessagesPanel = (
    <PendingQueue
      items={queuedMessages}
      isDispatchPaused={isQueueDispatchPaused}
      isStreaming={isStreaming}
      composerWidthClass={composerWidthClass}
      editingQueueItemId={editingQueueItemId}
      editingQueueText={editingQueueText}
      editingQueueImages={editingQueueImages}
      supportsVision={supportsVision}
      clearConfirmOpen={queueClearConfirmOpen}
      onClearConfirmOpenChange={setQueueClearConfirmOpen}
      onStartEdit={startEditQueuedMessage}
      onChangeEditText={setEditingQueueText}
      onSaveEdit={saveQueuedMessage}
      onCancelEdit={cancelEditQueuedMessage}
      onPasteEditImages={handleQueueEditPaste}
      onOpenAttachImages={() => queueFileInputRef.current?.click()}
      onPreviewImage={setPreviewImage}
      onRemoveEditImage={removeQueuedImage}
      onPromote={promoteQueuedMessage}
      onQuote={quoteQueuedMessage}
      onRemove={removeQueuedMessage}
      onResume={resumeQueuedMessages}
      onRequestClearAll={handleClearQueuedMessages}
      onConfirmClearAll={clearQueuedMessagesForActiveSession}
      summarizeText={summarizeQueuedMessage}
    />
  )

  return (
    <div
      ref={rootRef}
      data-tour="composer"
      className={cn(
        'pending-session-composer-root max-h-[50vh] shrink-0 overflow-y-auto px-4 py-3',
        attachedFooter ? 'pb-0' : 'pb-4'
      )}
    >
      {/* API key warning */}
      {!hasApiKey && (
        <button
          type="button"
          className={cn(
            composerWidthClass,
            'mb-2 flex items-center gap-2 rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-left text-xs text-amber-600 transition-colors hover:bg-amber-500/10 dark:text-amber-400'
          )}
          onClick={() => openSettingsPage('provider')}
        >
          <AlertTriangle className="size-3.5 shrink-0" />
          <span>{t('input.noApiKey')}</span>
        </button>
      )}

      {/* Working folder required warning */}
      {needsWorkingFolder && onSelectFolder && (
        <button
          type="button"
          className={cn(
            composerWidthClass,
            'mb-2 flex items-center gap-2 rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-left text-xs text-amber-600 transition-colors hover:bg-amber-500/10 dark:text-amber-400'
          )}
          onClick={onSelectFolder}
        >
          <FolderOpen className="size-3.5 shrink-0" />
          <span>{t('input.noWorkingFolder', { mode })}</span>
        </button>
      )}

      {/* Plan mode banner */}
      {planMode && projectScoped && (
        <div
          className={cn(
            composerWidthClass,
            'mb-2 flex items-center justify-between gap-2 rounded-md border border-violet-500/30 bg-violet-500/5 px-3 py-1.5'
          )}
        >
          <div className="flex items-center gap-1.5 text-xs text-violet-600 dark:text-violet-400">
            <ClipboardList className="size-3.5 shrink-0" />
            <span>
              {t('input.planModeActive', {
                defaultValue: 'Plan Mode — exploring codebase, no file changes'
              })}
            </span>
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="h-5 px-1.5 text-[10px] text-violet-600 dark:text-violet-400 hover:bg-violet-500/10"
            onClick={() => handlePlanModeChange(false)}
          >
            {t('input.exitPlanMode', { defaultValue: 'Exit Plan Mode' })}
          </Button>
        </div>
      )}

      {/* Working folder indicator */}
      {workingFolder && !hideWorkingFolderIndicator && (
        <div className="mb-2 flex items-center gap-1.5 text-xs text-muted-foreground">
          <FolderOpen className="size-3" />
          <span className="truncate">{workingFolder}</span>
        </div>
      )}

      {queuedMessagesPanel}

      {!hideGoalSessionBar && draftSessionId && (
        <GoalSessionBar
          sessionId={draftSessionId}
          className={cn('mb-2', fullWidth && 'max-w-none')}
        />
      )}

      {hasPendingGoalMode && (
        <div
          className={cn(
            composerWidthClass,
            'mb-2 flex items-center gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/5 px-3 py-1.5 text-xs text-emerald-700 dark:text-emerald-300'
          )}
        >
          <Target className="size-3.5 shrink-0" />
          <span>
            {t('input.pendingGoalBanner', {
              defaultValue:
                'Goal pursuit is ready. Your next text message will be used as the goal and sent normally.'
            })}
          </span>
        </div>
      )}

      <div className={composerWidthClass}>
        <div
          ref={containerRef}
          className={cn(
            'composer-shell relative flex flex-col transition-[box-shadow,border-color] duration-200',
            fileMenuOpen || slashMenuOpen ? 'overflow-visible' : 'overflow-hidden',
            attachedFooter && 'composer-shell--attached-footer',
            dragging && 'ring-2 ring-primary/50'
          )}
          data-composer-variant={composerVariant}
          style={
            inputHeight !== null
              ? { height: inputHeight }
              : { height: autoInputHeight, maxHeight: autoMaxInputHeight }
          }
        >
          {/* Top drag handle */}
          {isSessionComposer && (
            <div
              className="composer-drag-handle flex h-3 cursor-row-resize items-center justify-center"
              onMouseDown={handleDragStart}
            >
              <div className="composer-drag-grip h-1 w-11 rounded-full" />
            </div>
          )}
          {/* Skill tag */}
          {selectedSkill && (
            <div className="shrink-0 px-3 pt-3 pb-0">
              <span className="composer-skill-tag inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium">
                <Sparkles className="size-3" />
                {selectedSkill}
                <button
                  type="button"
                  className="ml-0.5 rounded-full p-0.5 transition-colors hover:bg-black/5 dark:hover:bg-white/10"
                  onClick={() => setSelectedSkill(null)}
                >
                  <X className="size-3" />
                </button>
              </span>
            </div>
          )}

          {/* Image preview strip */}
          {attachedImages.length > 0 && (
            <div
              ref={imagePreviewRef}
              className="shrink-0 flex gap-2 overflow-x-auto px-3 pt-3 pb-1"
            >
              {attachedImages.map((img) => (
                <div key={img.id} className="relative group/img shrink-0">
                  <button
                    type="button"
                    className="block cursor-zoom-in rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    aria-label={t('userMessage.imagePreview')}
                    title={t('userMessage.imagePreview')}
                    onClick={() => setPreviewImage(img)}
                  >
                    <img
                      src={img.dataUrl}
                      alt=""
                      className="composer-image-thumb size-16 rounded-xl object-cover transition-transform group-hover/img:scale-[1.03]"
                    />
                  </button>
                  <button
                    type="button"
                    className="absolute -top-1.5 -right-1.5 size-5 rounded-full bg-destructive text-destructive-foreground shadow-md opacity-0 group-hover/img:opacity-100 transition-opacity flex items-center justify-center"
                    aria-label={t('userMessage.removeImage')}
                    title={t('userMessage.removeImage')}
                    onClick={() => removeImage(img.id)}
                  >
                    <X className="size-3" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <Dialog
            open={Boolean(previewImage)}
            onOpenChange={(open) => {
              if (!open) setPreviewImage(null)
            }}
          >
            <DialogContent className="max-h-[90vh] !w-fit !max-w-[min(96vw,1100px)] overflow-hidden p-2 sm:!max-w-[min(96vw,1100px)]">
              <DialogTitle className="sr-only">{t('userMessage.imagePreview')}</DialogTitle>
              {previewImage && (
                <div className="flex max-w-full items-center justify-center overflow-hidden">
                  <img
                    src={previewImage.dataUrl}
                    alt={t('userMessage.imagePreview')}
                    className="block h-auto max-h-[calc(90vh-1rem)] w-auto max-w-[min(92vw,1068px)] rounded object-contain"
                  />
                </div>
              )}
            </DialogContent>
          </Dialog>

          {/* Optimizing indicator - only show spinner, hide text */}
          {isOptimizing && (
            <div className="shrink-0 px-3 pt-3 pb-1">
              <div className="composer-panel rounded-[14px] px-3 py-2">
                <div className="flex items-center gap-2 text-[var(--composer-chip-text)]">
                  <Spinner className="size-3.5" />
                  <span className="text-xs font-semibold">
                    {t('input.optimizing', { defaultValue: 'Optimizing your prompt...' })}
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* Optimization Dialog */}
          <Dialog open={showOptimizationDialog} onOpenChange={setShowOptimizationDialog}>
            <DialogContent className="max-w-7xl max-h-[90vh] overflow-hidden flex flex-col gap-4">
              <DialogHeader className="space-y-2">
                <DialogTitle className="text-xl flex items-center gap-2">
                  <Wand2 className="size-5 text-primary" />
                  {t('input.optimizationResults', { defaultValue: 'Optimized Prompt Options' })}
                </DialogTitle>
                <DialogDescription className="text-sm">
                  {t('input.optimizationResultsDesc', {
                    defaultValue:
                      'Select one of the optimized versions below to use in your prompt.'
                  })}
                </DialogDescription>
              </DialogHeader>

              {/* Tab-style Layout */}
              <div className="flex-1 flex flex-col overflow-hidden gap-4">
                {/* Tabs - Options as tabs at top */}
                <div className="flex gap-2 border-b border-border pb-2">
                  {optimizationOptions.map((option, idx) => (
                    <button
                      key={idx}
                      type="button"
                      className={`flex-1 px-4 py-3 rounded-t-lg border-2 border-b-0 transition-all ${
                        selectedOptionIndex === idx
                          ? 'border-primary bg-primary/5 -mb-[2px] border-b-2 border-b-background'
                          : 'border-transparent hover:bg-muted/30'
                      }`}
                      onClick={() => {
                        setSelectedOptionIndex(idx)
                        // Scroll content to top when switching tabs
                        if (contentScrollRef.current) {
                          contentScrollRef.current.scrollTop = 0
                        }
                      }}
                    >
                      <div className="flex items-center justify-center gap-2">
                        <span
                          className={`inline-flex items-center justify-center size-6 rounded-full text-xs font-bold ${
                            selectedOptionIndex === idx
                              ? 'bg-primary text-primary-foreground'
                              : 'bg-muted text-muted-foreground'
                          }`}
                        >
                          {idx + 1}
                        </span>
                        <div className="text-left">
                          <p className="text-sm font-semibold text-foreground">{option.title}</p>
                          <p className="text-xs text-muted-foreground truncate max-w-[200px]">
                            {option.focus}
                          </p>
                        </div>
                      </div>
                    </button>
                  ))}
                </div>

                {/* Content Area - Show selected option's detailed content */}
                <div className="flex-1 overflow-hidden rounded-lg border border-border bg-background">
                  <div ref={contentScrollRef} className="h-full overflow-y-auto px-6 py-4">
                    <div className="prose prose-sm dark:prose-invert max-w-none">
                      <div className="text-sm text-foreground/90 whitespace-pre-wrap leading-relaxed font-sans">
                        {optimizationOptions[selectedOptionIndex]?.content}
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <DialogFooter className="flex items-center justify-between">
                <Button variant="outline" onClick={handleCancelOptimization}>
                  {t('action.cancel', { ns: 'common' })}
                </Button>
                <Button
                  onClick={() =>
                    handleSelectOption(optimizationOptions[selectedOptionIndex]?.content)
                  }
                >
                  {t('input.useThisOption', { defaultValue: 'Use This' })}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>

          {/* Text input area */}
          <div
            className={cn(
              'composer-editor-region relative flex min-h-0 flex-1 flex-col px-3',
              selectedSkill || attachedImages.length > 0 ? 'pt-1.5' : 'pt-3'
            )}
            onDrop={handleDropWrapped}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
          >
            {dragging && (
              <div className="composer-drop-overlay absolute inset-0 z-10 flex items-center justify-center pointer-events-none">
                <span className="flex items-center gap-1.5 text-xs text-primary/70 font-medium">
                  <FileUp className="size-3.5" />
                  {supportsVision ? t('input.dropImages') : t('input.dropFiles')}
                </span>
              </div>
            )}
            <div className="relative flex-1 min-h-0 overflow-visible">
              {shouldAutoAcceptRecommendation &&
                hintKind === 'inline' &&
                autoAcceptCountdown !== null &&
                suggestionText &&
                !hasFileReferences && (
                  <div className="pointer-events-none absolute right-2 top-2 z-20 rounded bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                    {autoAcceptCountdown}s
                  </div>
                )}
              <FileAwareEditor
                ref={editorRef}
                document={documentNodes}
                files={selectedFiles}
                disabled={disabled || isOptimizing || !inputDraftHydrated}
                placeholder={
                  pendingReviewPlanId
                    ? t('input.placeholderPlanReview', {
                        defaultValue:
                          'Enter suggestions for this plan, or click the card above to implement it...'
                      })
                    : hasPendingGoalMode
                      ? t('input.placeholderPendingGoal', {
                          defaultValue: 'Describe the goal to pursue...'
                        })
                      : (effectivePlaceholder ??
                        (shouldRecommendInit
                          ? t('input.placeholderInitWorkspace')
                          : t(placeholderKeys[mode] ?? 'input.placeholder')))
                }
                suggestionText={suggestionText}
                showSuggestion={Boolean(
                  suggestionText &&
                    ((hintKind === 'next' && text.length === 0) || text.length > 0) &&
                    !hasFileReferences &&
                    !activeFileMention &&
                    !slashMenuOpen &&
                    !hotFileHint.candidate
                )}
                highlightedFileId={highlightedFileId}
                onDocumentChange={handleEditorDocumentChange}
                onSelectionChange={handleEditorSelectionChange}
                onFocus={() => {
                  hotFileHint.onFocus()
                  handleRecommendationFocus()
                }}
                onBlur={() => {
                  hotFileHint.onBlur()
                  handleRecommendationBlur()
                }}
                onKeyDown={handleKeyDown}
                onPaste={handlePaste}
                onCompositionStart={() => {
                  compositionEndedAtRef.current = Number.POSITIVE_INFINITY
                  hotFileHint.onCompositionStart()
                  handleRecommendationCompositionStart()
                }}
                onCompositionEnd={() => {
                  compositionEndedAtRef.current = performance.now()
                  hotFileHint.onCompositionEnd()
                  handleRecommendationCompositionEnd()
                }}
                onReferencePreview={handlePreviewFile}
                onReferenceLocate={handleLocateFileReference}
                onReferenceDelete={handleRemoveFileReference}
                className="h-full w-full"
              />
              {hotFileHint.candidate ? (
                <div
                  data-hot-file-hint="true"
                  className="pointer-events-none mt-1 flex items-center gap-1.5 text-[12px] leading-[18px] text-(--desk-muted)"
                >
                  <span className="rounded-[4px] border border-(--desk-line) bg-(--desk-shell) px-1.5 py-0.5 text-[11px] font-medium text-(--desk-ink)">
                    {t('hotFile.localSource', { ns: 'layout', defaultValue: 'Local file' })}
                  </span>
                  <span className="truncate font-mono text-[11px]">
                    {hotFileHint.candidate.file.relativePath}
                  </span>
                  <span className="ml-auto shrink-0 text-[11px]">
                    {t('hotFile.tabHint', { ns: 'layout', defaultValue: 'Tab to reference' })}
                  </span>
                </div>
              ) : null}
              {fileMenuOpen && (
                <div className="composer-flyout absolute inset-x-0 bottom-full z-30 mb-2 overflow-hidden rounded-[18px]">
                  <div className="composer-flyout-header flex items-center gap-2 px-3 py-2 text-[11px] text-muted-foreground">
                    <Command className="size-3.5" />
                    <span>{t('input.fileSuggestions', { defaultValue: 'File suggestions' })}</span>
                    <span className="composer-status-pill ml-auto rounded-full px-1.5 py-0.5 text-[10px]">
                      @{fileQuery || ''}
                    </span>
                  </div>
                  <div className="max-h-64 overflow-y-auto p-1.5">
                    {!workingFolder ? (
                      <button
                        type="button"
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-3 text-left text-xs text-amber-600 transition-colors hover:bg-amber-500/10 dark:text-amber-400"
                        onMouseDown={(event) => {
                          event.preventDefault()
                          onSelectFolder?.()
                        }}
                      >
                        <FolderOpen className="size-3.5 shrink-0" />
                        <span>
                          {t('input.noWorkingFolderSelected', {
                            defaultValue: 'Please select a working directory first'
                          })}
                        </span>
                      </button>
                    ) : fileSearchLoading ? (
                      <div className="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground">
                        <Spinner className="size-3.5" />
                        <span>
                          {t('input.loadingFiles', { defaultValue: 'Searching files...' })}
                        </span>
                      </div>
                    ) : fileSearchResults.length === 0 ? (
                      <div className="px-2 py-3 text-xs text-muted-foreground">
                        {t('input.noFilesFound', { defaultValue: 'No matching files' })}
                      </div>
                    ) : (
                      fileSearchResults.map((file, index) => {
                        const isSelected = index === selectedFileSearchIndex
                        return (
                          <button
                            key={file.path}
                            type="button"
                            data-file-suggestion-index={index}
                            className={`flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left transition-colors ${
                              isSelected
                                ? 'bg-accent text-accent-foreground'
                                : 'hover:bg-muted/50 text-foreground'
                            }`}
                            onMouseDown={(event) => {
                              event.preventDefault()
                              insertSelectedFile(file.path)
                            }}
                            onClick={(event) => {
                              event.preventDefault()
                            }}
                          >
                            <FileCode2 className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-sm font-medium">{file.name}</div>
                              <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                                {file.path}
                              </div>
                            </div>
                          </button>
                        )
                      })
                    )}
                  </div>
                </div>
              )}
              {slashMenuOpen && (
                <div className="composer-flyout absolute inset-x-0 bottom-full z-30 mb-2 overflow-hidden rounded-[18px]">
                  <div className="composer-flyout-header flex items-center gap-2 px-3 py-2 text-[11px] text-muted-foreground">
                    <Command className="size-3.5" />
                    <span>
                      {t('input.slashSuggestions', {
                        defaultValue: 'Command, plugin & skill suggestions'
                      })}
                    </span>
                    <span className="composer-status-pill ml-auto rounded-full px-1.5 py-0.5 text-[10px]">
                      /{slashQuery ?? ''}
                    </span>
                  </div>
                  <div className="max-h-64 overflow-y-auto p-1">
                    {slashSuggestionsLoading ? (
                      <div className="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground">
                        <Spinner className="size-3.5" />
                        <span>
                          {t('input.loadingSlashSuggestions', {
                            defaultValue: 'Loading commands, plugins, and skills...'
                          })}
                        </span>
                      </div>
                    ) : filteredSlashSuggestions.length === 0 ? (
                      <div className="px-2 py-3 text-xs text-muted-foreground">
                        {t('input.noSlashSuggestionsFound', {
                          defaultValue: 'No matching commands, plugins, or skills'
                        })}
                      </div>
                    ) : (
                      filteredSlashSuggestions.map((item, index) => {
                        const isSelected = index === selectedSlashIndex
                        return (
                          <button
                            key={item.key}
                            type="button"
                            data-slash-suggestion-index={index}
                            className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors ${
                              isSelected
                                ? 'bg-accent text-accent-foreground'
                                : 'hover:bg-muted/50 text-foreground'
                            }`}
                            onMouseDown={(event) => {
                              event.preventDefault()
                              applySlashSuggestion(item)
                            }}
                          >
                            {item.kind === 'skill' ? (
                              <Sparkles className="size-3.5 shrink-0 text-muted-foreground" />
                            ) : item.kind === 'plugin' ? (
                              <Puzzle className="size-3.5 shrink-0 text-muted-foreground" />
                            ) : (
                              <Command className="size-3.5 shrink-0 text-muted-foreground" />
                            )}
                            <div className="min-w-0 flex flex-1 items-center gap-2 overflow-hidden">
                              <div className="max-w-[45%] shrink-0 truncate text-sm font-medium">
                                {item.kind === 'command'
                                  ? `/${item.name}`
                                  : (item.label ?? item.name)}
                              </div>
                              {item.summary && (
                                <div className="truncate text-[11px] text-muted-foreground">
                                  {item.summary}
                                </div>
                              )}
                            </div>
                            <span className="composer-status-pill shrink-0 rounded-full px-1.5 py-0.5 text-[10px]">
                              {item.kind === 'command'
                                ? t('skills.commandsLabel')
                                : item.kind === 'plugin'
                                  ? t('skills.pluginsLabel')
                                  : t('skills.skillsLabel')}
                            </span>
                          </button>
                        )
                      })
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Hidden file input for queue image upload */}
          <input
            ref={queueFileInputRef}
            type="file"
            accept={ACCEPTED_IMAGE_TYPES.join(',')}
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files) {
                void addQueuedImages(Array.from(e.target.files))
              }
              e.target.value = ''
            }}
          />

          <PromptTemplatesModal
            open={templateModalOpen}
            onOpenChange={setTemplateModalOpen}
            workspaceId={activeWorkspaceId}
            hasExistingDraft={text.trim().length > 0 || hasFileReferences}
            onInsertTemplate={insertRenderedTemplate}
          />
          {/* Bottom toolbar */}
          <AlertDialog open={fullAccessConfirmOpen} onOpenChange={setFullAccessConfirmOpen}>
            <AlertDialogContent size="sm">
              <AlertDialogHeader>
                <AlertDialogTitle>{t('permission.mode.fullAccessConfirmTitle')}</AlertDialogTitle>
                <AlertDialogDescription>
                  {t('permission.mode.fullAccessConfirmDescription')}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>{t('action.cancel', { ns: 'common' })}</AlertDialogCancel>
                <AlertDialogAction
                  variant="destructive"
                  onClick={() => {
                    const settings = useSettingsStore.getState()
                    settings.updateSettings({
                      autoApprove: true,
                      permissionPolicy: { ...settings.permissionPolicy, enabled: true }
                    })
                  }}
                >
                  {t('permission.mode.fullAccessConfirmAction')}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>

          {/* Bottom toolbar: balanced left (mode + permission + tools) / right (model + context + send) */}
          <div
            ref={bottomToolbarRef}
            className="composer-toolbar relative z-20 mt-1 flex h-11 shrink-0 items-center justify-between gap-3 px-3 pb-1"
          >
            <div className="flex w-full items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto pr-1 [scrollbar-width:none]">
                {!hideModeSwitch && (
                  <ConversationModeMenu
                    mode={resolvedConversationMode.mode}
                    isLegacyClarify={resolvedConversationMode.isLegacyClarify}
                    isRunning={resolvedConversationMode.isLockedByRun || isStreaming}
                    hasPendingApproval={hasPendingApproval}
                    acpAvailable={acpAvailable}
                    defaultMode={defaultConversationMode}
                    onSelectMode={handleConversationModeChange}
                    onSetDefaultMode={handleSetDefaultConversationMode}
                    className="conversation-mode-trigger"
                  />
                )}
                {showPermissionModeControl && (
                  <DropdownMenu>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <DropdownMenuTrigger asChild>
                          <button
                            type="button"
                            className={cn(
                              'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors',
                              permissionMode === 'full-access'
                                ? 'bg-amber-500/12 text-amber-700 hover:bg-amber-500/18 dark:text-amber-300'
                                : permissionMode === 'whitelist'
                                  ? 'bg-primary/10 text-primary hover:bg-primary/15'
                                  : 'bg-muted/65 text-foreground/80 hover:bg-muted hover:text-foreground'
                            )}
                            data-composer-group="permission"
                            aria-label={t('permission.mode.label')}
                          >
                            {permissionMode === 'full-access' ? (
                              <ShieldAlert className="size-3.5 shrink-0" />
                            ) : (
                              <ShieldCheck className="size-3.5 shrink-0" />
                            )}
                            <span className="max-w-20 truncate">
                              {permissionMode === 'full-access'
                                ? t('permission.mode.fullAccess')
                                : permissionMode === 'whitelist'
                                  ? t('permission.mode.whitelist')
                                  : t('permission.mode.defaultShort', {
                                      defaultValue: t('permission.mode.default')
                                    })}
                            </span>
                            <ChevronDown className="size-3 shrink-0 opacity-65" />
                          </button>
                        </DropdownMenuTrigger>
                      </TooltipTrigger>
                      <TooltipContent>
                        {permissionMode === 'full-access'
                          ? t('permission.mode.fullAccess')
                          : permissionMode === 'whitelist'
                            ? t('permission.mode.whitelist')
                            : t('permission.mode.default')}
                      </TooltipContent>
                    </Tooltip>
                    <DropdownMenuContent
                      align="start"
                      className="w-[276px] rounded-2xl border-border/60 p-1.5 shadow-lg"
                    >
                      <DropdownMenuLabel className="px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
                        {t('permission.mode.label', { defaultValue: '权限模式' })}
                      </DropdownMenuLabel>
                      {([
                        {
                          value: 'default',
                          title: t('permission.mode.default'),
                          desc: t('permission.mode.defaultDesc', {
                            defaultValue: '修改文件或执行命令前先征求确认'
                          })
                        },
                        {
                          value: 'whitelist',
                          title: t('permission.mode.whitelist'),
                          desc: t('permission.mode.whitelistDesc', {
                            defaultValue: '命中的安全规则自动放行，其余询问'
                          })
                        },
                        {
                          value: 'full-access',
                          title: t('permission.mode.fullAccess'),
                          desc: t('permission.mode.fullAccessDesc', {
                            defaultValue: '自动批准所有工具与终端命令执行'
                          })
                        }
                      ] as const).map((option) => {
                        const selected = permissionMode === option.value
                        return (
                          <DropdownMenuItem
                            key={option.value}
                            onSelect={() => handlePermissionModeChange(option.value)}
                            className={cn(
                              'flex items-start gap-2.5 rounded-xl px-2.5 py-2',
                              selected && 'bg-primary/8'
                            )}
                          >
                            {option.value === 'full-access' ? (
                              <ShieldAlert className="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                            ) : (
                              <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="text-xs font-medium text-foreground">
                                {option.title}
                              </div>
                              <div className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
                                {option.desc}
                              </div>
                            </div>
                            {selected && (
                              <Check className="mt-0.5 size-3.5 shrink-0 text-primary" />
                            )}
                          </DropdownMenuItem>
                        )
                      })}
                      <DropdownMenuSeparator className="my-1" />
                      <DropdownMenuItem
                        onSelect={() => openSettingsPage('permission')}
                        className="flex items-center gap-2 rounded-xl px-2.5 py-2 text-xs text-muted-foreground hover:text-foreground"
                      >
                        <Settings2 className="size-3.5 shrink-0" />
                        <span>{t('permission.mode.manageWhitelist')}</span>
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
                {skillsMenuControl}
                <span className="flex shrink-0 items-center gap-0.5" data-composer-group="capability">
                  {webSearchToggleControl}
                  {folderControl}
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        disabled={disabled || isOptimizing}
                        onClick={() => setTemplateModalOpen(true)}
                        className={composerIconControlClass}
                        aria-label={t('promptTemplates.openButton', {
                          ns: 'layout',
                          defaultValue: 'Prompt templates'
                        })}
                      >
                        <FileText className="size-3.5" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>
                      {t('promptTemplates.openButton', {
                        ns: 'layout',
                        defaultValue: 'Prompt templates'
                      })}
                    </TooltipContent>
                  </Tooltip>
                </span>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <div className="shrink-0" data-composer-group="model">
                  {readOnlyModel !== undefined ? (
                    <ReadOnlyModelBadge model={readOnlyModel} />
                  ) : (
                    <ModelSwitcher modelRoute={modelRoute} sessionId={draftSessionId} />
                  )}
                </div>
                <ContextRing
                  sessionId={draftSessionId}
                  onCompressContext={onCompressContext ? handleCompressContext : undefined}
                  isCompressing={isContextCompressing}
                  isStreaming={isStreaming}
                />

                {showInlineClearConversation && hasMessages && !isStreaming && (
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="composer-control rounded-lg"
                        data-tone="danger"
                        aria-label={t('input.clearConversation')}
                        title={t('input.clearConversation')}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent size="sm">
                      <AlertDialogHeader>
                        <AlertDialogTitle>{t('input.clearConfirmTitle')}</AlertDialogTitle>
                        <AlertDialogDescription>
                          {queuedMessages.length > 0
                            ? t('input.clearConfirmDescWithQueue', {
                                defaultValue:
                                  'This will delete all messages in this conversation and clear {{count}} pending messages in the current session. This action cannot be undone.',
                                count: queuedMessages.length
                              })
                            : t('input.clearConfirmDesc')}
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel size="sm">
                          {t('action.cancel', { ns: 'common' })}
                        </AlertDialogCancel>
                        <AlertDialogAction
                          variant="destructive"
                          size="sm"
                          onClick={async () => {
                            if (!activeSessionId) return
                            if (!(await clearSessionMessages(activeSessionId))) return
                            clearPendingSessionMessages(activeSessionId)
                          }}
                        >
                          {t('action.clear', { ns: 'common' })}
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                )}

                {optimizeControl}
                {actionControl}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
