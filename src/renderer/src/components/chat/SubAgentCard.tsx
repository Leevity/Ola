import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { Brain, CircleAlert, FileText, Loader2, ScrollText, StopCircle, icons } from 'lucide-react'

import {
  decodeStructuredToolResult,
  formatToolErrorForDisplay
} from '@renderer/lib/tools/tool-result-format'
import { formatTokens, getBillableTotalTokens } from '@renderer/lib/format-tokens'
import { parseSubAgentMeta } from '@renderer/lib/agent/sub-agents/create-tool'
import { subAgentRegistry } from '@renderer/lib/agent/sub-agents/registry'
import { agentBridge } from '@renderer/lib/ipc/agent-bridge'
import { useAgentStore } from '@renderer/stores/agent-store'
import { useRuntimeProjectionStore } from '@renderer/stores/runtime-projection-store'
import { useUIStore } from '@renderer/stores/ui-store'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@renderer/components/ui/hover-card'
import { cn } from '@renderer/lib/utils'
import type { ToolResultContent } from '@renderer/lib/api/types'
import type { AgentCategory } from '@renderer/lib/agent/sub-agents/profile'
import {
  findSubAgentInSelection,
  selectSessionScopedAgentState
} from '@renderer/lib/agent/session-scoped-agent-state'
import {
  ExecutionRow,
  ExecutionSurface,
  RowChevron,
  RowIcon,
  RowText
} from './ExecutionSurface'

interface SubAgentCardProps {
  name: string
  toolUseId: string
  input: Record<string, unknown>
  output?: ToolResultContent
  error?: string
  isLive?: boolean
  sessionId?: string | null
}

function getSubAgentIcon(agentName: string): React.ReactNode {
  const def = subAgentRegistry.get(agentName)
  if (def?.icon && def.icon in icons) {
    const IconComp = icons[def.icon as keyof typeof icons]
    return <IconComp className="size-4" />
  }
  return <Brain className="size-4" />
}

/**
 * Role identification colours. They may only tint the 13px icon and the role name: a row
 * never gets a coloured background or border for the sake of telling roles apart.
 */
const ROLE_TONE_BY_NAME: Record<string, string> = {
  'code-analyst': 'text-sky-600 dark:text-sky-400',
  'code-reviewer': 'text-amber-600 dark:text-amber-400'
}

const ROLE_TONE_BY_CATEGORY: Partial<Record<AgentCategory, string>> = {
  research: 'text-sky-600 dark:text-sky-400',
  data: 'text-sky-600 dark:text-sky-400',
  'project-intelligence': 'text-sky-600 dark:text-sky-400',
  quality: 'text-amber-600 dark:text-amber-400',
  security: 'text-amber-600 dark:text-amber-400',
  testing: 'text-amber-600 dark:text-amber-400'
}

function resolveRoleTone(agentName: string): string | null {
  const byName = ROLE_TONE_BY_NAME[agentName.trim().toLowerCase()]
  if (byName) return byName
  const category = subAgentRegistry.get(agentName)?.profileMeta.category
  return category ? (ROLE_TONE_BY_CATEGORY[category] ?? null) : null
}

const RECENT_ACTIVITY_LIMIT = 5

interface RecentActivityItem {
  id: string
  name: string
  status: string
}

function formatElapsed(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  const secs = ms / 1000
  if (secs < 60) return `${secs.toFixed(1)}s`
  return `${Math.floor(secs / 60)}m${Math.round(secs % 60)}s`
}

function extractToolResultText(content?: ToolResultContent): string {
  if (!content) return ''
  if (typeof content === 'string') return content
  return content
    .filter(
      (block): block is Extract<ToolResultContent[number], { type: 'text' }> =>
        block.type === 'text'
    )
    .map((block) => block.text)
    .join('\n')
    .trim()
}

function SubAgentHoverContent({
  displayName,
  descriptionText,
  promptText,
  icon
}: {
  displayName: string
  descriptionText: string
  promptText: string
  icon: React.ReactNode
}): React.JSX.Element {
  return (
    <HoverCardContent
      side="top"
      align="start"
      className="w-[min(32rem,calc(100vw-3rem))] border-white/10 bg-[#141414]/98 p-0 text-white shadow-2xl backdrop-blur"
    >
      <div className="space-y-3 p-3">
        <div className="flex items-center gap-2 border-b border-white/10 pb-3">
          <div className="flex size-8 items-center justify-center rounded-full border border-white/10 bg-[#1b1b1b] text-white/82">
            {icon}
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium text-white/88">{displayName}</div>
            <div className="mt-0.5 text-[11px] text-white/45">subAgent</div>
          </div>
        </div>

        {descriptionText ? (
          <section className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-[0.16em] text-white/40">
              <FileText className="size-3" />
              <span>Description</span>
            </div>
            <div className="whitespace-pre-wrap break-words rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-2 text-[12px] leading-5 text-white/72">
              {descriptionText}
            </div>
          </section>
        ) : null}

        {promptText ? (
          <section className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-[0.16em] text-white/40">
              <ScrollText className="size-3" />
              <span>Prompt</span>
            </div>
            <div className="max-h-[60vh] overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-2 text-[12px] leading-5 text-white/72">
              {promptText}
            </div>
          </section>
        ) : null}
      </div>
    </HoverCardContent>
  )
}

function SubAgentCardInner({
  name,
  toolUseId,
  input,
  output,
  error,
  isLive = false,
  sessionId
}: SubAgentCardProps): React.JSX.Element {
  const { t } = useTranslation('chat')
  void isLive

  const displayName = String(input.subagent_type ?? name)
  const tracked = useAgentStore(
    useShallow((s) => {
      const scoped = sessionId
        ? findSubAgentInSelection(
            selectSessionScopedAgentState(s, sessionId, { mode: 'coarse' }),
            toolUseId
          )
        : null
      const item =
        scoped ??
        s.activeSubAgents[toolUseId] ??
        s.completedSubAgents[toolUseId] ??
        s.subAgentHistory.find((entry) => entry.toolUseId === toolUseId) ??
        null

      if (!item) return null

      return {
        isRunning: item.isRunning,
        isQueued: item.isQueued ?? false,
        reportStatus: item.reportStatus,
        success: item.success,
        errorMessage: item.errorMessage,
        iteration: item.iteration,
        toolCallCount: item.toolCalls.length,
        toolCalls: item.toolCalls,
        usage: item.usage ?? null,
        requestModel: item.requestModel ?? null,
        startedAt: item.startedAt,
        completedAt: item.completedAt
      }
    })
  )

  const outputStr = extractToolResultText(output)
  const parsed = React.useMemo(() => {
    if (!outputStr) return { meta: null, text: '' }
    return parseSubAgentMeta(outputStr)
  }, [outputStr])

  const histMeta = parsed.meta
  const histText = parsed.text || outputStr || ''
  const usage = tracked?.usage ?? histMeta?.usage ?? null
  const isQueued = tracked?.isQueued ?? false
  const reportStatus = tracked?.reportStatus
  const isRunning = (tracked?.isRunning ?? false) && !isQueued
  const historicalErrorMessage = outputStr
    ? (() => {
        const parsedOutput = decodeStructuredToolResult(outputStr)
        if (
          parsedOutput &&
          !Array.isArray(parsedOutput) &&
          typeof parsedOutput.error === 'string'
        ) {
          return formatToolErrorForDisplay(parsedOutput.error)
        }

        const parsedHistText = decodeStructuredToolResult(histText)
        if (
          parsedHistText &&
          !Array.isArray(parsedHistText) &&
          typeof parsedHistText.error === 'string'
        ) {
          return formatToolErrorForDisplay(parsedHistText.error)
        }
        return ''
      })()
    : ''
  const historicalError = Boolean(historicalErrorMessage)
  const isError =
    tracked?.success === false || !!tracked?.errorMessage || !!error || historicalError
  const errorText = isError
    ? formatToolErrorForDisplay(
        tracked?.errorMessage?.trim() ||
          error?.trim() ||
          historicalErrorMessage ||
          t('subAgent.failureUnknown', { defaultValue: 'Sub-Agent execution failed' })
      )
    : ''

  const [now, setNow] = React.useState(tracked?.startedAt ?? 0)
  React.useEffect(() => {
    if (!tracked?.isRunning) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [tracked?.isRunning, tracked?.startedAt])

  const elapsed = tracked
    ? (tracked.completedAt ?? (tracked.isRunning ? now : tracked.startedAt)) - tracked.startedAt
    : histMeta?.elapsed

  const descriptionText = input.description ? String(input.description) : ''
  const promptText = [input.prompt, input.query, input.task, input.target]
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter(Boolean)
    .join('\n\n')

  const iterationCount = tracked?.iteration ?? histMeta?.iterations ?? 0
  const callCount = tracked?.toolCallCount ?? histMeta?.toolCalls.length ?? 0
  const totalTokens = usage ? formatTokens(getBillableTotalTokens(usage)) : null
  const statusText = isQueued
    ? t('subAgent.queued', { defaultValue: 'Queued' })
    : isRunning
      ? reportStatus === 'retrying'
        ? t('subAgent.synthesizing', { defaultValue: 'Synthesizing report…' })
        : t('subAgent.working')
      : isError
        ? t('subAgent.failed')
        : reportStatus === 'fallback'
          ? t('subAgent.doneSynthesized', { defaultValue: 'Done (synthesized)' })
          : t('subAgent.done')
  const previewText = descriptionText || promptText.replace(/\s+/g, ' ').trim() || statusText
  const icon = getSubAgentIcon(displayName)
  const roleTone = resolveRoleTone(displayName)
  const modelName =
    tracked?.requestModel?.modelName?.trim() || tracked?.requestModel?.modelId?.trim() || ''
  const summaryText = descriptionText || promptText || histText
  const detailMetaText = [
    iterationCount > 0 ? t('subAgent.iter', { count: iterationCount }) : '',
    callCount > 0 ? t('subAgent.calls', { count: callCount }) : '',
    totalTokens ? `${totalTokens} tok` : ''
  ]
    .filter(Boolean)
    .join(' · ')
  const recentActivity = React.useMemo<RecentActivityItem[]>(() => {
    const calls = tracked?.toolCalls ?? histMeta?.toolCalls ?? []
    return calls
      .slice(-RECENT_ACTIVITY_LIMIT)
      .map((call) => ({ id: call.id, name: call.name, status: String(call.status) }))
  }, [tracked?.toolCalls, histMeta])

  const handleOpenPanel = (): void => {
    useUIStore
      .getState()
      .openSubAgentExecutionDetail(toolUseId, histText || undefined, displayName, sessionId)
  }

  // The stop control may only ever target the run this row belongs to. A run id borrowed from
  // another split pane could stop someone else's work, so a row without a resolvable parent
  // run simply offers no stop button.
  const parentRunId = useRuntimeProjectionStore((s) =>
    sessionId ? (s.projections[sessionId]?.runId ?? null) : null
  )
  const [cancelPending, setCancelPending] = React.useState(false)
  const [expanded, setExpanded] = React.useState(false)
  const contentId = `sub-agent-detail-${toolUseId}`
  const canCancel = isRunning && Boolean(parentRunId) && !cancelPending
  const handleCancel = React.useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation()
      event.preventDefault()
      const runId = parentRunId
      if (!runId || cancelPending) return
      setCancelPending(true)
      const target = agentBridge.cancelAgent(runId, toolUseId)
      target
        .then((result) => {
          if (!result?.cancelled) {
            console.warn('[SubAgentCard] cancel failed', result)
          }
        })
        .catch((err) => {
          console.warn('[SubAgentCard] cancel error', err)
        })
        .finally(() => {
          window.setTimeout(() => setCancelPending(false), 1200)
        })
    },
    [cancelPending, parentRunId, toolUseId]
  )

  const card = (
    <ExecutionSurface className="my-1">
      {/* Two columns: the disclosure owns the row, the action column is a sibling, so no
          control is ever nested inside another button. */}
      <ExecutionRow className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 hover:bg-foreground/5">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={contentId}
          onClick={() => setExpanded((value) => !value)}
          className="flex min-w-0 items-center gap-2 bg-transparent text-left outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <RowIcon
            className={cn(
              '[&_svg]:size-[13px]',
              roleTone ?? (isRunning ? 'text-foreground' : 'text-muted-foreground')
            )}
          >
            {icon}
          </RowIcon>
          {/* The identification colour stays on the icon and the role name; a failure tints the
              status in the action column instead, never the role itself. */}
          <RowText
            tone="target"
            className={cn('shrink-0 truncate text-[13px] font-medium', roleTone)}
          >
            {displayName}
          </RowText>
          {modelName ? (
            <>
              <span aria-hidden="true" className="shrink-0 text-muted-foreground/40">
                ·
              </span>
              <RowText tone="meta" className="shrink-0 truncate">
                {modelName}
              </RowText>
            </>
          ) : null}
          <RowText tone="meta" className="min-w-0 flex-1 truncate text-[12px]">
            {previewText}
          </RowText>
        </button>
        <div className="flex shrink-0 items-center gap-2">
          <RowText tone="action" failed={isError} className="text-[11px]">
            {statusText}
          </RowText>
          {elapsed != null ? (
            <span className="text-[11px] tabular-nums text-muted-foreground/60">
              {formatElapsed(elapsed)}
            </span>
          ) : null}
          <button
            type="button"
            onClick={handleOpenPanel}
            className="text-[11px] text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            {t('subAgent.fullRecord', { defaultValue: 'Full record' })}
          </button>
          {canCancel || cancelPending ? (
            <button
              type="button"
              onClick={handleCancel}
              aria-label={t('subAgent.cancel', { defaultValue: 'Cancel sub-agent' })}
              title={t('subAgent.cancel', { defaultValue: 'Cancel sub-agent' })}
              className={cn(
                'inline-flex size-6 items-center justify-center rounded-full transition-colors',
                'text-muted-foreground hover:bg-foreground/5 hover:text-foreground',
                'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                !canCancel && 'pointer-events-none opacity-60'
              )}
              data-testid="sub-agent-cancel-button"
            >
              {cancelPending ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <StopCircle className="size-3" />
              )}
            </button>
          ) : null}
          <RowChevron expanded={expanded} />
        </div>
      </ExecutionRow>
      {errorText ? (
        <div className="flex items-start gap-1.5 pl-[21px] text-[11px] leading-4 text-destructive">
          <CircleAlert className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
          <span className="line-clamp-2 break-words">{errorText}</span>
        </div>
      ) : null}
      {expanded ? (
        <div id={contentId} className="pb-1 pl-[21px] pr-1">
          {summaryText ? (
            <p className="line-clamp-6 whitespace-pre-wrap break-words text-[12px] leading-5 text-muted-foreground">
              {summaryText}
            </p>
          ) : null}
          {detailMetaText ? (
            <p className="mt-1 text-[11px] text-muted-foreground/60">{detailMetaText}</p>
          ) : null}
          {recentActivity.length > 0 ? (
            <ul className="mt-1 space-y-0.5">
              {recentActivity.map((item) => (
                <li
                  key={item.id}
                  className="flex min-w-0 items-center gap-2 text-[11px] text-muted-foreground/60"
                >
                  <span className="truncate">{item.name}</span>
                  <span className="shrink-0">{item.status}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </ExecutionSurface>
  )

  return descriptionText || promptText ? (
    <HoverCard>
      <HoverCardTrigger asChild>{card}</HoverCardTrigger>
      <SubAgentHoverContent
        displayName={displayName}
        descriptionText={descriptionText}
        promptText={promptText}
        icon={icon}
      />
    </HoverCard>
  ) : (
    card
  )
}

export const SubAgentCard = React.memo(SubAgentCardInner)
