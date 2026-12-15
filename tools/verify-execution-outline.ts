import assert from 'node:assert/strict'
import type { ContentBlock } from '../src/renderer/src/lib/api/types.ts'
import type { ToolCallState } from '../src/renderer/src/lib/agent/types.ts'
import {
  buildExecutionOutline,
  classifyTool
} from '../src/renderer/src/components/chat/execution-outline.ts'
import {
  buildExecutionSummaryView,
  formatExecutionSummary,
  type ExecutionSummaryItem
} from '../src/renderer/src/components/chat/execution-summary.ts'
import { resolveToolDisplayKind } from '../src/renderer/src/components/chat/tool-presentation-registry.ts'

const tool = (id: string, name: string): ContentBlock => ({ type: 'tool_use', id, name, input: {} })

assert.equal(classifyTool('Read'), 'context')
assert.equal(classifyTool('Bash'), 'command')
assert.equal(classifyTool('Edit'), 'file-change')
assert.equal(classifyTool('mcp__github__get_issue'), 'mcp')
assert.equal(classifyTool('browser_click'), 'browser')
assert.equal(classifyTool('desktop_screenshot'), 'desktop')
assert.equal(classifyTool('AskUserQuestion'), 'interactive')
assert.equal(classifyTool('codegraph_explore'), 'mcp')
assert.equal(classifyTool('wiki_generate'), 'mcp')
assert.equal(classifyTool('future_tool'), 'unknown')

const splitRuns = buildExecutionOutline([
  tool('read-1', 'Read'),
  tool('grep-1', 'Grep'),
  { type: 'text', text: '解释文本' },
  tool('bash-1', 'Bash')
])
assert.equal(splitRuns.length, 2)
assert.deepEqual(
  splitRuns.map((run) => run.visibleItems.length),
  [2, 1]
)
assert.equal(splitRuns[0].defaultExpanded, false)
assert.equal(buildExecutionOutline([{ type: 'text', text: '纯文本回答' }]).length, 0)

const readRun = buildExecutionOutline(
  Array.from({ length: 20 }, (_, index) => tool(`read-${index}`, index % 2 ? 'Grep' : 'Read'))
)[0]
assert.equal(readRun.visibleItems.length, 20)
assert.equal(readRun.defaultExpanded, false)

const failed = buildExecutionOutline([tool('unknown-1', 'future_tool')], {
  toolResults: new Map([['unknown-1', { content: '失败详情', isError: true }]])
})[0]
assert.equal(failed.status, 'failed')
assert.equal(failed.defaultExpanded, true)
assert.equal(failed.visibleItems[0].visibility, 'force')

const runningUnknown = buildExecutionOutline([tool('unknown-2', 'future_tool')], {
  isStreaming: true
})[0]
assert.equal(runningUnknown.status, 'running')
assert.equal(runningUnknown.visibleItems[0].visibility, 'ordinary')

const completedUnknown = buildExecutionOutline([tool('unknown-3', 'future_tool')])[0]
assert.equal(completedUnknown.status, 'completed')
assert.equal(completedUnknown.defaultExpanded, false)

const approval = buildExecutionOutline([tool('ask-1', 'AskUserQuestion')])[0]
assert.equal(approval.defaultExpanded, true)
assert.equal(approval.visibleItems[0].visibility, 'force')

const internal = buildExecutionOutline([tool('task-1', 'TaskCreate')])
assert.equal(internal.length, 0)

const alwaysExpanded = buildExecutionOutline([tool('read-2', 'Read')], { alwaysExpand: true })[0]
assert.equal(alwaysExpanded.defaultExpanded, true)

const canceledState: ToolCallState = {
  id: 'cancel-1',
  name: 'Bash',
  input: {},
  status: 'canceled',
  requiresApproval: false,
  startedAt: 100,
  completedAt: 350
}
const canceled = buildExecutionOutline([tool('cancel-1', 'Bash')], {
  liveToolCallMap: new Map([['cancel-1', canceledState]])
})[0]
assert.equal(canceled.status, 'canceled')
assert.equal(canceled.defaultExpanded, true)
assert.equal(canceled.durationMs, 250)

const startedAt = performance.now()
const largeRun = buildExecutionOutline(
  Array.from({ length: 100 }, (_, index) => tool(`large-${index}`, 'Read'))
)[0]
assert.equal(largeRun.visibleItems.length, 100)
assert.ok(
  performance.now() - startedAt < 100,
  '100 tool blocks should normalize without visible delay'
)

// --- P1.1 display model ---------------------------------------------------

assert.equal(resolveToolDisplayKind('Read'), 'read')
assert.equal(resolveToolDisplayKind('Grep'), 'search')
assert.equal(resolveToolDisplayKind('Glob'), 'search')
assert.equal(resolveToolDisplayKind('LS'), 'search')
assert.equal(resolveToolDisplayKind('Bash'), 'command')
assert.equal(resolveToolDisplayKind('Shell'), 'command')
assert.equal(resolveToolDisplayKind('PowerShell'), 'command')
assert.equal(resolveToolDisplayKind('Edit'), 'change')
assert.equal(resolveToolDisplayKind('Write'), 'change')
assert.equal(resolveToolDisplayKind('Delete'), 'change')
assert.equal(resolveToolDisplayKind('Task'), 'orchestration')
assert.equal(resolveToolDisplayKind('mcp__github__get_issue'), 'other')

const summaryItem = (
  toolUseId: string,
  name: string,
  status: ExecutionSummaryItem['status'],
  input: Record<string, unknown> = {}
): ExecutionSummaryItem => ({ toolUseId, name, input, status })

// Fixed order command → search → read → change → orchestration → other, regardless of size.
const ordered = buildExecutionSummaryView([
  summaryItem('r1', 'Read', 'completed', { path: '/a.ts' }),
  summaryItem('o1', 'mcp__x__y', 'completed'),
  summaryItem('t1', 'Task', 'completed'),
  summaryItem('c1', 'Edit', 'completed', { path: '/a.ts' }),
  summaryItem('s1', 'Grep', 'completed'),
  summaryItem('b1', 'Bash', 'completed')
])
assert.deepEqual(
  ordered.groups.map((group) => group.kind),
  ['command', 'search', 'read', 'change', 'orchestration', 'other']
)

// A live call and its persisted copy share one id and count once.
const deduped = buildExecutionSummaryView([
  summaryItem('same', 'Bash', 'running'),
  summaryItem('same', 'Bash', 'completed')
])
assert.deepEqual(deduped.groups, [{ kind: 'command', count: 1, unit: 'calls' }])
assert.equal(deduped.activeCount, 1)

// Running, succeeded and failed calls all count as behaviour; failures are listed apart and
// a cancelled or still-pending call is never a failure.
const mixed = buildExecutionSummaryView([
  summaryItem('b1', 'Bash', 'running'),
  summaryItem('b2', 'Bash', 'completed'),
  summaryItem('b3', 'Bash', 'failed'),
  summaryItem('b4', 'Bash', 'canceled'),
  summaryItem('b5', 'Bash', 'pending-approval')
])
assert.deepEqual(mixed.groups, [{ kind: 'command', count: 3, unit: 'calls' }])
assert.equal(mixed.failedCount, 1)
assert.equal(mixed.activeCount, 1)
assert.equal(mixed.pendingApprovalCount, 1)

// Distinct files only when every successful read carries its own canonical path.
const distinctReads = buildExecutionSummaryView([
  summaryItem('r1', 'Read', 'completed', { path: '/repo/a.ts' }),
  summaryItem('r2', 'Read', 'completed', { file_path: '/repo/b.ts' }),
  summaryItem('r3', 'Read', 'completed', { path: '/repo/a.ts' })
])
assert.deepEqual(distinctReads.groups, [{ kind: 'read', count: 2, unit: 'files' }])

const partialReads = buildExecutionSummaryView([
  summaryItem('r1', 'Read', 'completed', { path: '/repo/a.ts' }),
  summaryItem('r2', 'Read', 'failed', { path: '/repo/b.ts' }),
  summaryItem('r3', 'Read', 'completed', {})
])
assert.deepEqual(partialReads.groups, [{ kind: 'read', count: 3, unit: 'calls' }])

// Two different directories with the same basename must not merge.
const basenameReads = buildExecutionSummaryView([
  summaryItem('r1', 'Read', 'completed', { path: '/repo-a/index.ts' }),
  summaryItem('r2', 'Read', 'completed', { path: '/repo-b/index.ts' })
])
assert.deepEqual(basenameReads.groups, [{ kind: 'read', count: 2, unit: 'files' }])

// The compact row keeps at most four kinds; the rest stay reachable in the expanded view.
const translate = (key: string, options?: Record<string, unknown>): string =>
  `${key}:${String(options?.count ?? '')}`
const compact = formatExecutionSummary(ordered, translate)
assert.equal(
  compact.text,
  'executionSummary.command:1 · executionSummary.search:1 · executionSummary.readFiles:1 · executionSummary.change:1'
)
assert.deepEqual(
  compact.hiddenGroups.map((group) => group.kind),
  ['orchestration', 'other']
)
assert.equal(formatExecutionSummary(ordered, translate, { maxGroups: 6 }).hiddenGroups.length, 0)

console.log('execution-outline verification passed')
