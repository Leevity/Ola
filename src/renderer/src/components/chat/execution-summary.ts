import type { ToolExecutionItem, ToolExecutionStatus } from './execution-outline'
import { resolveToolDisplayKind, type ToolDisplayKind } from './tool-presentation-registry'

/**
 * Pure display model for one execution run. It never touches persisted data: both the run
 * summary row and a collapsed tool group read the same counts, so the two surfaces can never
 * disagree about what happened.
 */
export type ExecutionKind = ToolDisplayKind

/** Fixed reading order; the summary never re-sorts by magnitude. */
export const EXECUTION_KIND_ORDER: readonly ExecutionKind[] = [
  'command',
  'search',
  'read',
  'change',
  'orchestration',
  'other'
]

/** Deduplicated icons stop at four kinds; the full text stays available when expanded. */
export const EXECUTION_SUMMARY_ICON_LIMIT = 4

export interface ExecutionSummaryGroup {
  kind: ExecutionKind
  count: number
  unit: 'calls' | 'files'
}

export interface ExecutionSummaryView {
  groups: ExecutionSummaryGroup[]
  failedCount: number
  activeCount: number
  pendingApprovalCount: number
  /** Same span the outline measures; never labelled as a cumulative total. */
  durationMs?: number
}

export interface ExecutionSummaryItem {
  toolUseId: string
  name: string
  input: Record<string, unknown>
  status: ToolExecutionStatus
}

const PATH_KEYS = ['path', 'file_path', 'filePath'] as const

/** Only the caller's own canonical path counts; a basename is never treated as proof. */
function canonicalPath(input: Record<string, unknown>): string | undefined {
  for (const key of PATH_KEYS) {
    const value = input[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return undefined
}

function countsTowardBehaviour(status: ToolExecutionStatus): boolean {
  return status === 'running' || status === 'completed' || status === 'failed'
}

export function buildExecutionSummaryView(
  items: readonly ExecutionSummaryItem[],
  options: { durationMs?: number } = {}
): ExecutionSummaryView {
  const seen = new Set<string>()
  const counted: ExecutionSummaryItem[] = []
  for (const item of items) {
    // A live call and its persisted copy share one id, so the first occurrence wins and the
    // counts can never double.
    if (seen.has(item.toolUseId)) continue
    seen.add(item.toolUseId)
    counted.push(item)
  }

  const calls = new Map<ExecutionKind, number>()
  const readPaths = new Set<string>()
  let readsAreDistinctFiles = true
  let failedCount = 0
  let activeCount = 0
  let pendingApprovalCount = 0

  for (const item of counted) {
    if (item.status === 'pending-approval') pendingApprovalCount += 1
    if (item.status === 'running') activeCount += 1
    // A cancelled or still-pending call is not a failure and never claims to have run.
    if (item.status === 'failed') failedCount += 1
    if (!countsTowardBehaviour(item.status)) continue

    const kind = resolveToolDisplayKind(item.name)
    calls.set(kind, (calls.get(kind) ?? 0) + 1)
    if (kind !== 'read') continue
    const path = item.status === 'completed' ? canonicalPath(item.input) : undefined
    if (path) readPaths.add(path)
    else readsAreDistinctFiles = false
  }

  const groups: ExecutionSummaryGroup[] = []
  for (const kind of EXECUTION_KIND_ORDER) {
    const count = calls.get(kind)
    if (!count) continue
    if (kind === 'read' && readsAreDistinctFiles) {
      groups.push({ kind, count: readPaths.size, unit: 'files' })
      continue
    }
    groups.push({ kind, count, unit: 'calls' })
  }

  return {
    groups,
    failedCount,
    activeCount,
    pendingApprovalCount,
    ...(options.durationMs === undefined ? {} : { durationMs: options.durationMs })
  }
}

export function executionSummaryGroupKey(group: ExecutionSummaryGroup): string {
  return group.kind === 'read' && group.unit === 'files' ? 'readFiles' : group.kind
}

export interface FormattedExecutionSummary {
  text: string
  /** Groups the compact row dropped; their wording stays reachable in the expanded view. */
  hiddenGroups: ExecutionSummaryGroup[]
}

/**
 * Shared wording for every execution surface. `t` is the caller's translator so the helper
 * stays pure and testable outside React.
 */
export function formatExecutionSummary(
  view: ExecutionSummaryView,
  t: (key: string, options?: Record<string, unknown>) => string,
  options: { maxGroups?: number } = {}
): FormattedExecutionSummary {
  const limit = options.maxGroups ?? EXECUTION_SUMMARY_ICON_LIMIT
  const visible = view.groups.slice(0, limit)
  const hiddenGroups = view.groups.slice(limit)
  const text = visible
    .map((group) =>
      t(`executionSummary.${executionSummaryGroupKey(group)}`, { count: group.count })
    )
    .join(' · ')
  return { text, hiddenGroups }
}

/** Narrows outline items to the pure shape this helper needs. */
export function toExecutionSummaryItems(
  items: readonly ToolExecutionItem[]
): ExecutionSummaryItem[] {
  return items.map((item) => ({
    toolUseId: item.toolUseId,
    name: item.name,
    input: item.input,
    status: item.status
  }))
}
