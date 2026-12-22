import * as React from 'react'
import { RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useStoreWithEqualityFn } from 'zustand/traditional'
import { useShallow } from 'zustand/react/shallow'
import { Popover, PopoverContent, PopoverTrigger } from '@renderer/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { useWorkspaceStore } from '@renderer/stores/workspace-store'
import { workspaceModelProviders } from '@renderer/lib/workspace-models'
import { useProviderStore } from '@renderer/stores/provider-store'
import { useSettingsStore } from '@renderer/stores/settings-store'
import { useUIStore } from '@renderer/stores/ui-store'
import { useChatStore } from '@renderer/stores/chat-store'
import { useChannelStore } from '@renderer/stores/channel-store'
import { resolveSessionModelSelection } from '@renderer/lib/session-model-resolution'
import { formatCacheHitRate, formatTokens, getUsageCacheHitRate } from '@renderer/lib/format-tokens'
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
import type { AIModelConfig } from '@renderer/lib/api/types'
import { cn } from '@renderer/lib/utils'

export interface ContextRingProps {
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

export function ContextRing({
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
  const workspaceSnapshot = useWorkspaceStore(
    useShallow((s) => ({
      activeWorkspaceId: s.activeWorkspaceId,
      olaWorkspaces: s.olaWorkspaces,
      resourcesByWorkspace: s.resourcesByWorkspace,
      modelSelections: s.modelSelections,
      modelSources: s.modelSources
    }))
  )
  const providerSnapshot = useProviderStore(
    useShallow((s) => ({
      providers: s.providers,
      activeProviderId: s.activeProviderId,
      activeModelId: s.activeModelId
    }))
  )
  const autoSelection = useUIStore((s) =>
    activeSession ? (s.autoModelSelectionsBySession[activeSession.id] ?? null) : null
  )

  const activeModelCfg = React.useMemo<AIModelConfig | null>(() => {
    const workspaceState = useWorkspaceStore.getState()
    const scopedProviders = [
      ...providerSnapshot.providers,
      ...workspaceModelProviders({ ...workspaceState, ...workspaceSnapshot })
    ]
    const workspaceSelection = workspaceState.getModelSelection(workspaceSnapshot.activeWorkspaceId)
    const activeChannel = activeSession?.pluginId
      ? (channels.find((item) => item.id === activeSession.pluginId) ?? null)
      : null
    const selection = resolveSessionModelSelection({
      session: activeSession,
      providers: scopedProviders,
      activeProviderId: workspaceSelection?.providerId ?? providerSnapshot.activeProviderId,
      activeModelId: workspaceSelection?.modelId ?? providerSnapshot.activeModelId,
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
  }, [
    activeSession,
    autoSelection,
    channels,
    mainModelSelectionMode,
    providerSnapshot,
    workspaceSnapshot
  ])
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
  const compactNumber = pct === null ? '–' : pct > 99 ? '99' : String(Math.round(pct))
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
