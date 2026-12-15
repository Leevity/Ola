import * as React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2, Check, X } from 'lucide-react'
import type { ToolCallStatus } from '@renderer/lib/agent/types'
import type { ToolResultContent } from '@renderer/lib/api/types'
import { summarizeSearchToolOutput } from './tool-call-summary'
import {
  buildExecutionSummaryView,
  executionSummaryGroupKey,
  type ExecutionSummaryItem
} from './execution-summary'
import { ExecutionRow, ExecutionSurface, RowChevron, RowIcon, RowText } from './ExecutionSurface'
import { CollapsibleHeightPanel } from './CollapsibleHeightPanel'

interface ToolCallGroupItem {
  id: string
  name: string
  input: Record<string, unknown>
  output?: ToolResultContent
  status: ToolCallStatus | 'completed'
  error?: string
  startedAt?: number
  completedAt?: number
}

interface ToolCallGroupProps {
  toolName: string
  items: ToolCallGroupItem[]
  children: React.ReactNode
  collapsible?: boolean
}

/** Compute a group-level status from individual items */
function groupStatus(items: ToolCallGroupItem[]): ToolCallStatus | 'completed' {
  if (items.some((i) => i.status === 'error')) return 'error'
  if (items.some((i) => i.status === 'running')) return 'running'
  if (items.some((i) => i.status === 'streaming')) return 'streaming'
  if (items.some((i) => i.status === 'pending_approval')) return 'pending_approval'
  if (items.every((i) => i.status === 'completed')) return 'completed'
  return 'running'
}

function toSummaryStatus(status: ToolCallStatus | 'completed'): ExecutionSummaryItem['status'] {
  if (status === 'error') return 'failed'
  if (status === 'canceled') return 'canceled'
  if (status === 'pending_approval') return 'pending-approval'
  if (status === 'running' || status === 'streaming') return 'running'
  return 'completed'
}

/**
 * A group header names the behaviour and its count, never the raw call name. Richer search
 * wording wins when the outputs can be summarized; otherwise the shared execution wording
 * keeps this row identical to the run summary above it.
 */
function groupSummaryLabel(
  toolName: string,
  items: ToolCallGroupItem[],
  t: (key: string, opts?: Record<string, unknown>) => string
): string {
  const count = items.length
  if (toolName === 'Grep' || toolName === 'Glob') {
    const summaries = items
      .map((item) => summarizeSearchToolOutput(item.name, item.output))
      .filter((item): item is NonNullable<typeof item> => !!item)

    if (summaries.length > 0) {
      const matchCount = summaries.reduce((sum, item) => sum + item.matchCount, 0)
      const fileCount = summaries.reduce((sum, item) => sum + item.fileCount, 0)
      const hasWarnings = summaries.some((item) => item.truncated || item.timedOut || !!item.error)
      return toolName === 'Grep'
        ? t('toolGroup.grepResults', {
            matches: matchCount,
            files: fileCount,
            suffix: hasWarnings ? '+' : ''
          })
        : t('toolGroup.globResults', { count: matchCount, suffix: hasWarnings ? '+' : '' })
    }
  }
  // A group holds one tool name, so its single behaviour group is the whole summary.
  const view = buildExecutionSummaryView(
    items.map((item) => ({
      toolUseId: item.id,
      name: item.name,
      input: item.input,
      status: toSummaryStatus(item.status)
    }))
  )
  const group = view.groups[0]
  return group
    ? t(`executionSummary.${executionSummaryGroupKey(group)}`, { count: group.count })
    : t('executionRun.completedSteps', { count })
}

export function ToolCallGroup({
  toolName,
  items,
  children,
  collapsible = true
}: ToolCallGroupProps): React.JSX.Element {
  const { t } = useTranslation('chat')
  const status = groupStatus(items)
  const isActive = status === 'running' || status === 'streaming' || status === 'pending_approval'
  const failed = status === 'error'

  const [expanded, setExpanded] = useState(isActive || !collapsible)
  const previousCollapsibleRef = React.useRef(collapsible)

  React.useEffect(() => {
    if (!collapsible) {
      setExpanded(true)
    } else if (!previousCollapsibleRef.current) {
      setExpanded(isActive)
    } else if (isActive) {
      setExpanded(true)
    }

    previousCollapsibleRef.current = collapsible
  }, [collapsible, isActive])

  const summaryLabel = groupSummaryLabel(toolName, items, t)
  const contentVisible = !collapsible || expanded
  const contentId = `tool-group-${items[0]?.id ?? toolName}`

  // A group that is not forced to collapse needs no group shell: the row itself is the whole
  // surface, so one tool never renders as a group of one.
  if (!collapsible) {
    return <div className="my-1">{children}</div>
  }

  return (
    <div className="my-1">
      <ExecutionSurface>
        <ExecutionRow>
          <RowIcon>
            {isActive ? (
              <Loader2
                className="size-[13px] animate-spin text-muted-foreground"
                aria-hidden="true"
              />
            ) : failed ? (
              <X className="size-[13px] text-destructive" aria-hidden="true" />
            ) : (
              <Check className="size-[13px] text-muted-foreground/70" aria-hidden="true" />
            )}
          </RowIcon>
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={contentId}
            onClick={() => setExpanded((v) => !v)}
            className="flex min-w-0 flex-1 items-center gap-2 bg-transparent text-left"
          >
            <RowText tone="target" className="truncate">
              {summaryLabel}
            </RowText>
          </button>
          <RowChevron expanded={expanded} />
          <span className="sr-only">
            {expanded ? t('executionRun.collapseDetails') : t('executionRun.expandDetails')}
          </span>
        </ExecutionRow>
      </ExecutionSurface>

      <CollapsibleHeightPanel
        open={contentVisible}
        duration={0.2}
        collapseMotion="scroll-up"
        className="overflow-hidden"
      >
        <div id={contentId} className="mt-1">
          {children}
        </div>
      </CollapsibleHeightPanel>
    </div>
  )
}
