import * as React from 'react'
import { Check, ChevronDown, ChevronRight, CircleAlert, Loader2, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { cn } from '@renderer/lib/utils'
import type { ToolExecutionRun } from './execution-outline'
import { CollapsibleHeightPanel } from './CollapsibleHeightPanel'

interface ExecutionRunSummaryProps {
  run: ToolExecutionRun
  expanded: boolean
  onToggle: () => void
  children: React.ReactNode
  collapsedContent?: React.ReactNode
}

function durationLabel(durationMs: number | undefined): string | null {
  if (durationMs === undefined) return null
  if (durationMs < 1000) return `${durationMs}ms`
  if (durationMs < 60_000) return `${(durationMs / 1000).toFixed(durationMs < 10_000 ? 1 : 0)}s`
  return `${Math.floor(durationMs / 60_000)}m ${Math.round((durationMs % 60_000) / 1000)}s`
}

function categorySummaries(
  run: ToolExecutionRun,
  t: (key: string, options?: Record<string, unknown>) => string
): string[] {
  const categories = run.categoryCounts
  const candidates: Array<[number, string]> = [
    [categories['file-change'] ?? 0, 'executionRun.fileChanges'],
    [categories.context ?? 0, 'executionRun.reviewedContext'],
    [categories.command ?? 0, 'executionRun.ranCommands'],
    [categories.mcp ?? 0, 'executionRun.externalTools'],
    [(categories.browser ?? 0) + (categories.desktop ?? 0), 'executionRun.browserActions'],
    [categories.orchestration ?? 0, 'executionRun.subTasks']
  ]
  const summaries = candidates
    .filter(([count]) => count > 0)
    .sort(([leftCount], [rightCount]) => rightCount - leftCount)
    .slice(0, 3)
    .map(([count, key]) => t(key, { count }))

  return summaries.length > 0
    ? summaries
    : [t('executionRun.completedSteps', { count: run.visibleItems.length })]
}

function completedSummary(
  run: ToolExecutionRun,
  t: (key: string, options?: Record<string, unknown>) => string
): string {
  return categorySummaries(run, t)[0]
}

export function ExecutionRunSummary({
  run,
  expanded,
  onToggle,
  children,
  collapsedContent
}: ExecutionRunSummaryProps): React.JSX.Element {
  const { t } = useTranslation('chat')
  const duration = durationLabel(run.durationMs)
  const statusLabel =
    run.status === 'running'
      ? t('executionRun.running')
      : run.status === 'failed'
        ? t('executionRun.failed')
        : run.status === 'canceled'
          ? t('executionRun.canceled')
          : run.status === 'pending-approval'
            ? t('executionRun.needsAttention')
            : completedSummary(run, t)
  const summary =
    run.status === 'completed'
      ? `${statusLabel}${duration ? ` · ${duration}` : ''}`
      : t('executionRun.summary', {
          count: run.visibleItems.length,
          status: statusLabel,
          duration: duration ? ` · ${duration}` : ''
        })
  return (
    <section className="my-1" data-run-id={run.id} aria-label={t('executionRun.title')}>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
        className={cn(
          'group flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs text-muted-foreground transition-colors hover:bg-muted/45 hover:text-foreground',
          run.status === 'failed' && 'bg-destructive/5 text-destructive hover:bg-destructive/10',
          run.status === 'pending-approval' &&
            'bg-amber-500/5 text-amber-700 hover:bg-amber-500/10 dark:text-amber-300'
        )}
      >
        <span className="flex size-4 shrink-0 items-center justify-center">
          {run.status === 'running' ? (
            <Loader2 className="size-3.5 animate-spin text-muted-foreground" aria-hidden="true" />
          ) : run.status === 'failed' ? (
            <X className="size-3.5 text-destructive" aria-hidden="true" />
          ) : run.status === 'pending-approval' ? (
            <CircleAlert className="size-3.5 text-amber-500" aria-hidden="true" />
          ) : run.status === 'canceled' ? (
            <X className="size-3.5 text-muted-foreground/70" aria-hidden="true" />
          ) : (
            <Check className="size-3.5 text-muted-foreground/70" aria-hidden="true" />
          )}
        </span>
        <span className="min-w-0 flex-1 truncate">{summary}</span>
        {run.status === 'failed' || run.status === 'pending-approval' ? (
          <span
            className={cn(
              'shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium',
              run.status === 'failed'
                ? 'bg-destructive/10 text-destructive'
                : 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
            )}
          >
            {statusLabel}
          </span>
        ) : null}
        <span className="sr-only">
          {expanded ? t('executionRun.collapseDetails') : t('executionRun.expandDetails')}
        </span>
        {expanded ? (
          <ChevronDown
            className="size-3.5 shrink-0 opacity-60 transition-opacity group-hover:opacity-100"
            aria-hidden="true"
          />
        ) : (
          <ChevronRight
            className="size-3.5 shrink-0 opacity-60 transition-opacity group-hover:opacity-100"
            aria-hidden="true"
          />
        )}
      </button>
      <CollapsibleHeightPanel
        open={expanded}
        collapseMotion="scroll-up"
        className="ml-3 overflow-hidden border-l border-border/50 pl-4"
        contentClassName="mt-1.5"
      >
        {children}
      </CollapsibleHeightPanel>
      {!expanded && collapsedContent ? <div className="mt-1.5">{collapsedContent}</div> : null}
    </section>
  )
}
