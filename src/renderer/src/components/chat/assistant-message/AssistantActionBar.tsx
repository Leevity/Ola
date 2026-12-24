import * as React from 'react'
import { useState, useCallback, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import {
  Check,
  Copy,
  ChevronsDownUp,
  ChevronsUpDown,
  Trash2,
  RotateCcw,
  Play,
  Ellipsis,
  Languages,
  Volume2,
  Square,
  Share2,
  GitFork,
  Archive,
  BookmarkCheck
} from 'lucide-react'
import { writeTextToClipboard } from '@renderer/lib/utils/clipboard'
import type {
  ContentBlock,
  MessageMeta,
  RequestDebugInfo,
  TokenUsage,
  ToolResultContent
} from '@renderer/lib/api/types'
import { useChatStore } from '@renderer/stores/chat-store'
import { useProviderStore } from '@renderer/stores/provider-store'
import {
  resolveWorkspaceManagedModel,
  workspaceModelProviders
} from '@renderer/lib/workspace-models'
import { useTranslateStore } from '@renderer/stores/translate-store'
import { useUIStore } from '@renderer/stores/ui-store'
import {
  isConversationBookmarked,
  toggleConversationBookmark
} from '@renderer/lib/conversation-bookmarks'
import {
  formatCacheHitRate,
  getBillableInputTokens,
  getCacheCreationTokens,
  getUsageCacheHitRate
} from '@renderer/lib/format-tokens'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@renderer/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { useMessageResumePoint } from '../ResumeAction'
import { useTtsPlayer, useVoiceTtsEnabled } from '@renderer/hooks/use-tts-player'
import { ActionIconButton } from './MarkdownBody'
import {
  CompletionSummaryBar,
  type CompletionDetailRow,
  type CompletionSummaryData,
  type CompletionTokenSegment,
  DebugToggleButton,
  formatPreciseDurationMs,
  formatThroughput,
  formatTokenMetric,
  hasAccountingUsage,
  toFiniteNumber
} from './CompletionDebugBar'

interface ThinkingModelInfo {
  modelId: string | null
  modelName: string
  modelIcon?: string
  providerName: string | null
  providerBuiltinId?: string
}

export function buildCompletionSummaryData(params: {
  usage?: TokenUsage
  fallbackTokens: number
  meta?: MessageMeta
  renderMode: 'default' | 'transcript' | 'static'
  requestDebugInfo?: RequestDebugInfo
  requestTrace?: { providerId?: string; model?: string }
  sessionModelBinding: { providerId: string | null; modelId: string | null }
  thinkingModel: ThinkingModelInfo
  t: (key: string, options?: Record<string, unknown>) => string
}): CompletionSummaryData | null {
  const {
    usage,
    fallbackTokens,
    meta,
    renderMode,
    requestDebugInfo,
    requestTrace,
    sessionModelBinding,
    thinkingModel,
    t
  } = params

  if (!hasAccountingUsage(usage)) {
    if (fallbackTokens <= 0) return null
    return {
      totalTokens: fallbackTokens,
      totalValue: formatTokenMetric(fallbackTokens),
      estimated: true,
      modelName: thinkingModel.modelName,
      modelId: thinkingModel.modelId,
      modelIcon: thinkingModel.modelIcon,
      providerName: thinkingModel.providerName,
      providerBuiltinId: thinkingModel.providerBuiltinId,
      segments: [],
      tokenRows: [],
      metricRows: []
    }
  }

  const providerStore = useProviderStore.getState()
  const providers = [...providerStore.providers, ...workspaceModelProviders()]
  const requestModel = meta?.requestModel
  const tracedProviderId = requestDebugInfo?.providerId ?? requestTrace?.providerId ?? null
  const tracedModelId = requestDebugInfo?.model ?? requestTrace?.model ?? null
  const fastProviderConfig =
    renderMode === 'transcript' && !requestModel?.providerId && !tracedProviderId
      ? providerStore.getFastProviderConfig()
      : null
  const fallbackProviderId =
    requestModel?.providerId ??
    tracedProviderId ??
    fastProviderConfig?.providerId ??
    sessionModelBinding.providerId ??
    null
  const provider = fallbackProviderId
    ? providers.find((item) => item.id === fallbackProviderId)
    : null
  const modelId =
    requestModel?.modelId ??
    tracedModelId ??
    fastProviderConfig?.model ??
    sessionModelBinding.modelId ??
    thinkingModel.modelId
  const modelCfg = provider?.models.find((item) => item.id === modelId) ?? null
  const managedModel = !modelCfg ? resolveWorkspaceManagedModel(fallbackProviderId, modelId) : null
  const billableInput = getBillableInputTokens(usage, modelCfg?.type)
  const cacheRead = Math.max(0, usage.cacheReadTokens ?? 0)
  const cacheCreation = getCacheCreationTokens(usage)
  const output = Math.max(0, usage.outputTokens ?? 0)
  const composedInput = billableInput + cacheRead + cacheCreation
  const rawInput = Math.max(0, usage.inputTokens ?? 0, composedInput)
  const totalTokens = rawInput + output
  const cacheHitRate = getUsageCacheHitRate(usage, modelCfg?.type)
  const uncachedColor = '#737373'
  const cacheReadColor = '#f59e0b'
  const cacheCreationColor = '#a78bfa'
  const outputColor = '#a3e635'
  const tokenRows: CompletionDetailRow[] = []
  const metricRows: CompletionDetailRow[] = []
  const segments: CompletionTokenSegment[] = []

  if (billableInput > 0 || rawInput > 0) {
    tokenRows.push({
      key: 'uncached-input',
      label: t('assistantMessage.uncachedInput', { defaultValue: 'Uncached input' }),
      value: formatTokenMetric(billableInput),
      color: uncachedColor
    })
    segments.push({
      key: 'uncached-input',
      label: t('assistantMessage.uncachedInput', { defaultValue: 'Uncached input' }),
      value: billableInput,
      color: uncachedColor
    })
  }

  if (cacheRead > 0) {
    tokenRows.push({
      key: 'cache-read',
      label: t('assistantMessage.cachedInput', { defaultValue: 'Input cache' }),
      value: formatTokenMetric(cacheRead),
      color: cacheReadColor
    })
    segments.push({
      key: 'cache-read',
      label: t('assistantMessage.cachedInput', { defaultValue: 'Input cache' }),
      value: cacheRead,
      color: cacheReadColor
    })
  }

  if (cacheCreation > 0) {
    tokenRows.push({
      key: 'cache-write',
      label: t('assistantMessage.cacheWrite', { defaultValue: 'Cache write' }),
      value: formatTokenMetric(cacheCreation),
      color: cacheCreationColor
    })
    segments.push({
      key: 'cache-write',
      label: t('assistantMessage.cacheWrite', { defaultValue: 'Cache write' }),
      value: cacheCreation,
      color: cacheCreationColor
    })
  }

  if (output > 0) {
    tokenRows.push({
      key: 'output',
      label: t('analytics.outputTokens', { ns: 'settings', defaultValue: 'Output Tokens' }),
      value: formatTokenMetric(output),
      color: outputColor
    })
    segments.push({
      key: 'output',
      label: t('analytics.outputTokens', { ns: 'settings', defaultValue: 'Output Tokens' }),
      value: output,
      color: outputColor
    })
  }

  if (usage.reasoningTokens) {
    tokenRows.push({
      key: 'reasoning',
      label: t('unit.reasoning', { ns: 'common', defaultValue: 'Reasoning' }),
      value: formatTokenMetric(usage.reasoningTokens),
      color: '#38bdf8'
    })
  }

  if (billableInput + cacheRead > 0) {
    metricRows.push({
      key: 'cache-hit-rate',
      label: t('analytics.cacheTokenShare', {
        ns: 'settings',
        defaultValue: 'Cached Token Share'
      }),
      value: formatCacheHitRate(cacheHitRate)
    })
  }

  if (totalTokens > 0) {
    metricRows.push({
      key: 'total-usage',
      label: t('assistantMessage.totalUsage', { defaultValue: 'Total usage' }),
      value: formatTokenMetric(totalTokens)
    })
  }

  const perRequest = usage.requestTimings ?? []
  const lastTiming = perRequest.length > 0 ? perRequest[perRequest.length - 1] : null
  if (lastTiming) {
    const tps = toFiniteNumber(lastTiming.tps)
    const ttftMs = toFiniteNumber(lastTiming.ttftMs)
    if (tps !== null) {
      metricRows.push({
        key: 'tps',
        label: t('assistantMessage.tps'),
        value: formatThroughput(tps),
        hint: t('assistantMessage.tpsHint', {
          defaultValue: 'Output tokens generated per second'
        })
      })
    }
    if (ttftMs !== null) {
      metricRows.push({
        key: 'ttft',
        label: t('assistantMessage.ttft'),
        value: formatPreciseDurationMs(ttftMs),
        hint: t('assistantMessage.ttftHint', {
          defaultValue: 'Time to first token'
        })
      })
    }
  }

  const resolvedModelName =
    requestModel?.modelName && requestModel.modelName !== modelId
      ? requestModel.modelName
      : (modelCfg?.name ??
        managedModel?.modelName ??
        requestModel?.modelName ??
        thinkingModel.modelName)

  return {
    totalTokens,
    totalValue: formatTokenMetric(totalTokens),
    estimated: false,
    modelName: resolvedModelName,
    modelId,
    modelIcon:
      requestModel?.modelIcon ??
      modelCfg?.icon ??
      managedModel?.modelIcon ??
      thinkingModel.modelIcon,
    providerName:
      requestModel?.providerName ??
      provider?.name ??
      managedModel?.providerName ??
      thinkingModel.providerName,
    providerBuiltinId:
      requestModel?.providerBuiltinId ??
      provider?.builtinId ??
      managedModel?.providerBuiltinId ??
      thinkingModel.providerBuiltinId,
    segments,
    tokenRows,
    metricRows
  }
}

interface AssistantActionBarProps {
  plainText: string
  content: string | ContentBlock[]
  toolResults?: Map<string, { content: ToolResultContent; isError?: boolean }>
  msgId?: string
  sessionId?: string | null
  isLiveMode: boolean
  isLastAssistantMessage?: boolean
  showContinue?: boolean
  showRetry?: boolean
  devMode: boolean
  debugInfo?: RequestDebugInfo
  completionSummary: CompletionSummaryData | null
  collapsed: boolean
  onToggleCollapsed: () => void
  onContinue?: () => void
  onRetry?: (messageId: string) => void
  onDelete?: (messageId: string) => void
  onRequestContextCompression?: (messageId: string) => void
}

export function AssistantActionBar({
  plainText,
  content,
  toolResults,
  msgId,
  sessionId,
  isLiveMode,
  isLastAssistantMessage,
  showContinue,
  showRetry,
  devMode,
  debugInfo,
  completionSummary,
  collapsed,
  onToggleCollapsed,
  onContinue,
  onRetry,
  onDelete,
  onRequestContextCompression
}: AssistantActionBarProps): React.JSX.Element {
  const { t } = useTranslation('chat')
  const openTranslatePage = useUIStore((s) => s.openTranslatePage)
  const navigateToSession = useUIStore((s) => s.navigateToSession)
  const setTranslateSourceText = useTranslateStore((s) => s.setSourceText)
  const forkSessionFromMessage = useChatStore((s) => s.forkSessionFromMessage)
  const [forking, setForking] = useState(false)
  const [copied, setCopied] = useState(false)
  const [bookmarked, setBookmarked] = useState(() =>
    isConversationBookmarked(sessionId, msgId ?? '')
  )
  const { isResumePoint, toggleResumePoint } = useMessageResumePoint(sessionId, msgId)
  const ttsEnabled = useVoiceTtsEnabled()
  const ttsPlayer = useTtsPlayer()
  const ttsMessageId = msgId ?? 'assistant-message'
  const isSpeakingThis =
    ttsPlayer.activeId === ttsMessageId && (ttsPlayer.isPlaying || ttsPlayer.isLoading)

  useEffect(() => {
    setBookmarked(isConversationBookmarked(sessionId, msgId ?? ''))
  }, [msgId, sessionId])

  const handleCopy = useCallback((): void => {
    if (!plainText) return
    void writeTextToClipboard(plainText).then((ok) => {
      if (!ok) {
        toast.error(t('messageActions.copyFailed', { defaultValue: 'Failed to copy text' }))
        return
      }
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    })
  }, [plainText, t])

  const handleTranslate = useCallback((): void => {
    const text = plainText.trim()
    if (!text) return
    setTranslateSourceText(text)
    openTranslatePage()
    toast.success(t('messageActions.sentToTranslator'))
  }, [openTranslatePage, plainText, setTranslateSourceText, t])

  const handleTtsToggle = useCallback(async (): Promise<void> => {
    if (isSpeakingThis) {
      ttsPlayer.stop()
      return
    }
    const text = plainText.trim()
    if (!text) return
    const result = await ttsPlayer.speak({
      id: ttsMessageId,
      text,
      source: 'chat-message'
    })
    if (!result.ok) {
      if (result.errorCode === 'LOCAL_MODEL_NOT_INSTALLED') {
        toast.error(
          t('messageActions.ttsModelNotInstalled', {
            defaultValue: 'Local TTS model is not installed. Please download it in Voice Settings.'
          })
        )
      } else if (result.errorCode === 'LOCAL_RUNTIME_UNAVAILABLE') {
        toast.error(
          t('messageActions.ttsRuntimeUnavailable', {
            defaultValue: 'Local voice runtime (sherpa-onnx) is unavailable on this machine.'
          })
        )
      } else if (result.errorCode === 'TTS_DISABLED') {
        toast.error(
          t('messageActions.ttsDisabled', {
            defaultValue: 'Voice read-aloud is disabled in Voice Settings.'
          })
        )
      } else {
        toast.error(
          t('messageActions.ttsFailed', {
            defaultValue: 'Failed to read message aloud'
          }),
          result.errorMessage ? { description: result.errorMessage } : undefined
        )
      }
    }
  }, [isSpeakingThis, plainText, t, ttsMessageId, ttsPlayer])

  const handleSpeak = useCallback((): void => {
    if (ttsEnabled) {
      void handleTtsToggle()
      return
    }
    const text = plainText.trim()
    if (!text) return
    if (
      typeof window === 'undefined' ||
      !('speechSynthesis' in window) ||
      typeof SpeechSynthesisUtterance === 'undefined'
    ) {
      toast.error(t('messageActions.speechNotSupported'))
      return
    }
    try {
      const utterance = new SpeechSynthesisUtterance(text)
      utterance.lang = /[\u4e00-\u9fff]/.test(text) ? 'zh-CN' : 'en-US'
      window.speechSynthesis.cancel()
      window.speechSynthesis.speak(utterance)
    } catch {
      toast.error(t('messageActions.speechNotSupported'))
    }
  }, [handleTtsToggle, plainText, t, ttsEnabled])

  const handleShare = useCallback(async (): Promise<void> => {
    const text = plainText.trim()
    if (!text) return
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({ text })
        return
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return
        // Fall through to clipboard share when Web Share API is unavailable/denied in Electron
      }
    }
    const ok = await writeTextToClipboard(text)
    if (ok) {
      toast.success(t('messageActions.copiedForShare'))
    } else {
      toast.error(t('messageActions.shareFailed'))
    }
  }, [plainText, t])

  const handleToggleBookmark = useCallback((): void => {
    if (!msgId) return
    setBookmarked(toggleConversationBookmark(sessionId, msgId))
  }, [msgId, sessionId])

  const handleFork = useCallback(async (): Promise<void> => {
    if (!sessionId || !msgId || forking) return
    setForking(true)
    try {
      const forkedSessionId = await forkSessionFromMessage(sessionId, msgId)
      if (!forkedSessionId) {
        toast.error(t('messageActions.forkFailed'))
        return
      }
      navigateToSession(forkedSessionId)
      toast.success(t('messageActions.forked'))
    } catch {
      toast.error(t('messageActions.forkFailed'))
    } finally {
      setForking(false)
    }
  }, [forkSessionFromMessage, forking, msgId, navigateToSession, sessionId, t])

  const handleDeleteAndRegenerate = useCallback((): void => {
    if (!showRetry || !onRetry || !msgId) return
    onRetry(msgId)
  }, [msgId, onRetry, showRetry])

  return (
    <div
      role="toolbar"
      aria-label={t('messageActions.toolbarLabel', { defaultValue: '消息操作' })}
      className={`mt-2 flex items-center gap-1 transition-opacity ${
        showContinue && onContinue
          ? 'opacity-100'
          : isLastAssistantMessage
            ? 'opacity-75 hover:opacity-100 focus-within:opacity-100'
            : 'opacity-0 group-hover/msg:opacity-100 group-focus-within/msg:opacity-100 focus-within:opacity-100'
      }`}
    >
      {plainText && (
        <ActionIconButton
          label={copied ? t('userMessage.copied') : t('action.copy', { ns: 'common' })}
          icon={
            copied ? <Check className="size-3.5 text-emerald-500" /> : <Copy className="size-3.5" />
          }
          onClick={handleCopy}
        />
      )}
      {plainText && ttsEnabled && (
        <ActionIconButton
          label={
            isSpeakingThis
              ? t('messageActions.stopReading', { defaultValue: 'Stop reading' })
              : t('messageActions.readAloud', { defaultValue: 'Read aloud' })
          }
          icon={
            isSpeakingThis ? (
              <Square className="size-3.5 fill-current text-primary" />
            ) : (
              <Volume2 className="size-3.5" />
            )
          }
          onClick={() => void handleTtsToggle()}
        />
      )}
      {isLiveMode && sessionId && msgId ? (
        <ActionIconButton
          label={t('messageActions.fork')}
          icon={<GitFork className="size-3.5" />}
          onClick={() => void handleFork()}
          disabled={forking}
        />
      ) : null}
      {showContinue && onContinue ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={onContinue}
              aria-label={t('assistantMessage.continueToolExecution', {
                defaultValue: 'Continue execution'
              })}
              className="flex size-6 items-center justify-center rounded-md text-muted-foreground/70 transition-colors hover:bg-muted/70 hover:text-foreground"
            >
              <Play className="size-3.5" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="top">
            {t('assistantMessage.continueToolExecutionHint', {
              defaultValue:
                'Detected that the last run stopped at tool execution. Click to continue in this message without creating a new AI message'
            })}
          </TooltipContent>
        </Tooltip>
      ) : null}
      {showRetry && onRetry ? (
        <ActionIconButton
          label={t('assistantMessage.regenerateReference', {
            defaultValue: 'Regenerate reference'
          })}
          icon={<RotateCcw className="size-3.5" />}
          onClick={() => msgId && onRetry?.(msgId)}
        />
      ) : null}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={t('action.showMore', { ns: 'common' })}
            title={t('action.showMore', { ns: 'common' })}
            className="flex size-6 items-center justify-center rounded-md text-muted-foreground/70 transition-colors hover:bg-muted/70 hover:text-foreground"
          >
            <Ellipsis className="size-3.5" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-56">
          <DropdownMenuItem onSelect={handleCopy} disabled={!plainText.trim()}>
            <Copy className="size-4" />
            {t('action.copy', { ns: 'common' })}
          </DropdownMenuItem>
          {isLiveMode && sessionId && msgId ? (
            <DropdownMenuItem onSelect={() => void handleFork()} disabled={forking}>
              <GitFork className="size-4" />
              {t('messageActions.fork')}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem onSelect={handleTranslate} disabled={!plainText.trim()}>
            <Languages className="size-4" />
            {t('messageActions.translate')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={handleSpeak} disabled={!plainText.trim()}>
            {isSpeakingThis ? (
              <Square className="size-4 fill-current" />
            ) : (
              <Volume2 className="size-4" />
            )}
            {isSpeakingThis
              ? t('messageActions.stopReading', { defaultValue: 'Stop reading' })
              : t('messageActions.readAloud')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void handleShare()} disabled={!plainText.trim()}>
            <Share2 className="size-4" />
            {t('messageActions.share')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={handleToggleBookmark} disabled={!sessionId || !msgId}>
            <Archive className="size-4" />
            {bookmarked ? t('messageActions.unbookmark') : t('messageActions.bookmark')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={toggleResumePoint} disabled={!sessionId || !msgId}>
            <BookmarkCheck className="size-4" />
            {isResumePoint
              ? t('resumePoint.clearMenu', {
                  ns: 'layout',
                  defaultValue: 'Clear resume point'
                })
              : t('resumePoint.setMenu', {
                  ns: 'layout',
                  defaultValue: 'Set as resume point'
                })}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onToggleCollapsed}>
            {collapsed ? (
              <ChevronsDownUp className="size-4" />
            ) : (
              <ChevronsUpDown className="size-4" />
            )}
            {collapsed ? t('messageActions.expand') : t('messageActions.collapse')}
          </DropdownMenuItem>
          {showContinue && onContinue && (
            <DropdownMenuItem onSelect={onContinue}>
              <Play className="size-4" />
              {t('assistantMessage.continueToolExecution', {
                defaultValue: 'Continue execution'
              })}
            </DropdownMenuItem>
          )}
          {showRetry && onRetry && (
            <DropdownMenuItem onSelect={() => msgId && onRetry?.(msgId)}>
              <RotateCcw className="size-4" />
              {t('assistantMessage.regenerateReference', {
                defaultValue: 'Regenerate reference'
              })}
            </DropdownMenuItem>
          )}
          {showRetry && onRetry && (
            <DropdownMenuItem onSelect={handleDeleteAndRegenerate}>
              <RotateCcw className="size-4" />
              {t('messageActions.deleteAndRegenerate')}
            </DropdownMenuItem>
          )}
          {msgId && onRequestContextCompression && (
            <DropdownMenuItem onSelect={() => onRequestContextCompression(msgId)}>
              <Archive className="size-4" />
              {t('messageActions.compressContext')}
            </DropdownMenuItem>
          )}
          {msgId && onDelete && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={() => onDelete(msgId)}>
                <Trash2 className="size-4" />
                {t('action.delete', { ns: 'common' })}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {devMode && debugInfo && (
        <DebugToggleButton debugInfo={debugInfo} content={content} toolResults={toolResults} />
      )}
      {completionSummary ? (
        <div className="ml-auto">
          <CompletionSummaryBar summary={completionSummary} inline />
        </div>
      ) : null}
    </div>
  )
}
