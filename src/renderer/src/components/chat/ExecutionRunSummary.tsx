import * as React from 'react'
import { Check, CircleAlert, Loader2, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ToolExecutionRun } from './execution-outline'
import {
  buildExecutionSummaryView,
  executionSummaryGroupKey,
  formatExecutionSummary,
  toExecutionSummaryItems
} from './execution-summary'
import { ExecutionRow, ExecutionSurface, RowChevron, RowIcon, RowText } from './ExecutionSurface'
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

export function ExecutionRunSummary({
  run,
  expanded,
  onToggle,
  children,
  collapsedContent
}: ExecutionRunSummaryProps): React.JSX.Element {
  const { t } = useTranslation('chat')
  const duration = durationLabel(run.durationMs)
  const summaryView = buildExecutionSummaryView(toExecutionSummaryItems(run.visibleItems), {
    ...(run.durationMs === undefined ? {} : { durationMs: run.durationMs })
  })
  const { text, hiddenGroups } = formatExecutionSummary(summaryView, t)
  const statusLabel =
    run.status === 'running'
      ? t('executionRun.running')
      : run.status === 'failed'
        ? t('executionRun.failed')
        : run.status === 'canceled'
          ? t('executionRun.canceled')
          : run.status === 'pending-approval'
            ? t('executionRun.needsAttention')
            : null
  const summary = text || t('executionRun.completedSteps', { count: run.visibleItems.length })
  const failed = run.status === 'failed'
  const contentId = `execution-run-${run.id}`

  return (
    <section className="my-1" data-run-id={run.id} aria-label={t('executionRun.title')}>
      <ExecutionSurface>
        <ExecutionRow>
          <RowIcon>
            {run.status === 'running' ? (
              <Loader2
                className="size-[13px] animate-spin text-muted-foreground"
                aria-hidden="true"
              />
            ) : failed ? (
              <X className="size-[13px] text-destructive" aria-hidden="true" />
            ) : run.status === 'pending-approval' ? (
              <CircleAlert className="size-[13px] text-amber-500" aria-hidden="true" />
            ) : run.status === 'canceled' ? (
              <X className="size-[13px] text-muted-foreground/70" aria-hidden="true" />
            ) : (
              <Check className="size-[13px] text-muted-foreground/70" aria-hidden="true" />
            )}
          </RowIcon>
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={contentId}
            onClick={onToggle}
            className="flex min-w-0 flex-1 items-center gap-2 bg-transparent text-left"
          >
            <RowText tone="action" failed={failed} className="shrink-0">
              {statusLabel ?? t('executionRun.title')}
            </RowText>
            <RowText tone="target" className="truncate">
              {summary}
            </RowText>
            {duration ? (
              <RowText tone="meta" className="shrink-0 tabular-nums">
                {duration}
              </RowText>
            ) : null}
          </button>
          {summaryView.failedCount > 0 ? (
            <span className="shrink-0 text-[11px] text-destructive">
              {t('executionSummary.failedCount', { count: summaryView.failedCount })}
            </span>
          ) : null}
          {summaryView.pendingApprovalCount > 0 ? (
            <span className="shrink-0 text-[11px] text-amber-600 dark:text-amber-400">
              {t('executionSummary.pendingApproval', { count: summaryView.pendingApprovalCount })}
            </span>
          ) : null}
          <RowChevron expanded={expanded} />
          <span className="sr-only">
            {expanded ? t('executionRun.collapseDetails') : t('executionRun.expandDetails')}
          </span>
        </ExecutionRow>
      </ExecutionSurface>
      <CollapsibleHeightPanel
        open={expanded}
        collapseMotion="scroll-up"
        className="overflow-hidden"
        contentClassName="mt-1"
      >
        <div id={contentId}>
          {hiddenGroups.length > 0 ? (
            <p className="pl-[21px] text-[11px] text-muted-foreground/60">
              {hiddenGroups
                .map((group) =>
                  t(`executionSummary.${executionSummaryGroupKey(group)}`, { count: group.count })
                )
                .join(' · ')}
            </p>
          ) : null}
          {children}
        </div>
      </CollapsibleHeightPanel>
      {!expanded && collapsedContent ? <div className="mt-1.5">{collapsedContent}</div> : null}
    </section>
  )
}
