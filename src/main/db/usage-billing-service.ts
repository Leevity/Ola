import type { UsageEventRow } from './usage-events-dao'

export interface BillingLineItem {
  day: string
  projectId: string
  projectName: string
  agentSource: string
  modelId: string
  modelName: string
  requests: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  costUsd: number
  unpricedRequests: number
}

export interface BillingStatement {
  from: string
  to: string
  generatedAt: number
  currency: 'USD'
  totalCostUsd: number
  totalRequests: number
  unpricedRequests: number
  items: BillingLineItem[]
  byProject: Record<string, { costUsd: number; requests: number }>
  byModel: Record<string, { costUsd: number; requests: number; tokens: number }>
}

export interface ProjectBudgetWarning {
  projectId: string
  spentUsd: number
  budgetUsd: number
  remainingUsd: number
  reached: boolean
}

/** Pure hook for consumers that own project budget configuration and notifications. */
export function evaluateProjectBudgetWarnings(
  byProject: BillingStatement['byProject'],
  budgetsByProject: Record<string, number>
): ProjectBudgetWarning[] {
  const warnings: ProjectBudgetWarning[] = []
  for (const [projectId, budgetUsd] of Object.entries(budgetsByProject)) {
    if (!Number.isFinite(budgetUsd) || budgetUsd < 0) continue
    const spentUsd = byProject[projectId]?.costUsd ?? 0
    if (spentUsd < budgetUsd) continue
    warnings.push({
      projectId,
      spentUsd,
      budgetUsd,
      remainingUsd: Math.max(0, budgetUsd - spentUsd),
      reached: spentUsd >= budgetUsd
    })
  }
  return warnings.sort((a, b) => a.projectId.localeCompare(b.projectId))
}

type Prices = { inputPerM?: number; outputPerM?: number }
type BillingUsageRow = Pick<
  UsageEventRow,
  | 'created_at'
  | 'project_id'
  | 'source_kind'
  | 'model_id'
  | 'input_tokens'
  | 'output_tokens'
  | 'cache_read_tokens'
  | 'cache_creation_tokens'
  | 'total_cost_usd'
> & {
  model_name?: string | null
}

export function assertBillingDateRange(range: { from: string; to: string }): void {
  const isValidDate = (value: string): boolean => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
    const date = new Date(`${value}T00:00:00.000Z`)
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
  }
  if (!isValidDate(range.from) || !isValidDate(range.to)) {
    throw new Error('Billing range must use valid YYYY-MM-DD dates')
  }
  if (range.from > range.to) throw new Error('Billing start date must not follow end date')
}

export function resolveRowCostUsd(
  row: Pick<
    UsageEventRow,
    | 'input_tokens'
    | 'output_tokens'
    | 'cache_read_tokens'
    | 'cache_creation_tokens'
    | 'total_cost_usd'
  >,
  fallbackPrice?: Prices
): { costUsd: number; unpriced: boolean } {
  if (typeof row.total_cost_usd === 'number' && Number.isFinite(row.total_cost_usd)) {
    return { costUsd: row.total_cost_usd, unpriced: false }
  }
  if (
    !fallbackPrice ||
    (!Number.isFinite(fallbackPrice.inputPerM) && !Number.isFinite(fallbackPrice.outputPerM))
  ) {
    return { costUsd: 0, unpriced: true }
  }
  const input = Math.max(0, row.input_tokens || 0)
  const output = Math.max(0, row.output_tokens || 0)
  const read = Math.max(0, row.cache_read_tokens || 0)
  const write = Math.max(0, row.cache_creation_tokens || 0)
  const inputPrice = fallbackPrice.inputPerM ?? 0
  const outputPrice = fallbackPrice.outputPerM ?? 0
  return {
    costUsd:
      (input * inputPrice +
        output * outputPrice +
        read * inputPrice * 0.1 +
        write * inputPrice * 1.25) /
      1_000_000,
    unpriced: false
  }
}

export function buildBillingStatement(
  rows: BillingUsageRow[],
  range: { from: string; to: string },
  priceTable: Record<string, Prices>,
  filter?: { modelIds?: string[]; projectIds?: string[]; projectNames?: Record<string, string> }
): BillingStatement {
  assertBillingDateRange(range)
  const items = new Map<string, BillingLineItem>()
  const byProject: BillingStatement['byProject'] = {}
  const byModel: BillingStatement['byModel'] = {}
  let totalCostUsd = 0
  let unpricedRequests = 0
  let totalRequests = 0
  for (const row of rows) {
    const day = new Date(row.created_at).toISOString().slice(0, 10)
    const projectId = row.project_id || 'unassigned'
    const projectName = filter?.projectNames?.[projectId] || projectId
    const modelId = row.model_id || 'unknown'
    const modelName = row.model_name?.trim() || modelId
    if (day < range.from || day > range.to) continue
    if (filter?.modelIds && !filter.modelIds.includes(modelId)) continue
    if (filter?.projectIds && !filter.projectIds.includes(projectId)) continue
    const { costUsd, unpriced } = resolveRowCostUsd(row, priceTable[modelId])
    const key = [day, projectId, row.source_kind || 'unknown', modelId].join('\0')
    const item = items.get(key) ?? {
      day,
      projectId,
      projectName,
      agentSource: row.source_kind || 'unknown',
      modelId,
      modelName,
      requests: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0,
      unpricedRequests: 0
    }
    item.requests++
    item.inputTokens += row.input_tokens || 0
    item.outputTokens += row.output_tokens || 0
    item.cacheReadTokens += row.cache_read_tokens || 0
    item.cacheWriteTokens += row.cache_creation_tokens || 0
    item.costUsd += costUsd
    if (unpriced) item.unpricedRequests++
    items.set(key, item)
    totalRequests++
    totalCostUsd += costUsd
    if (unpriced) unpricedRequests++
    byProject[projectId] ??= { costUsd: 0, requests: 0 }
    byProject[projectId].costUsd += costUsd
    byProject[projectId].requests++
    byModel[modelId] ??= { costUsd: 0, requests: 0, tokens: 0 }
    byModel[modelId].costUsd += costUsd
    byModel[modelId].requests++
    byModel[modelId].tokens += (row.input_tokens || 0) + (row.output_tokens || 0)
  }
  return {
    ...range,
    generatedAt: Date.now(),
    currency: 'USD',
    totalCostUsd,
    totalRequests,
    unpricedRequests,
    items: [...items.values()].sort((a, b) => a.day.localeCompare(b.day)),
    byProject,
    byModel
  }
}

function csvCell(value: unknown): string {
  let text = String(value ?? '')
  if (/^[\s]*[=+@-]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

export function renderBillingCsv(statement: BillingStatement): string {
  const header = [
    'day',
    'projectId',
    'projectName',
    'agentSource',
    'modelId',
    'modelName',
    'requests',
    'inputTokens',
    'outputTokens',
    'cacheReadTokens',
    'cacheWriteTokens',
    'costUsd',
    'unpricedRequests'
  ]
  const rows = statement.items.map((item) =>
    header.map((key) => csvCell(item[key as keyof BillingLineItem])).join(',')
  )
  return `\uFEFF${[header.join(','), ...rows].join('\r\n')}`
}

function htmlEscape(value: unknown): string {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!
  )
}

export function renderBillingHtml(statement: BillingStatement): string {
  const rows = statement.items
    .map(
      (item) =>
        `<tr>${[item.day, item.projectName, item.agentSource, item.modelName, item.requests, item.inputTokens, item.outputTokens, item.costUsd.toFixed(6)].map((v) => `<td>${htmlEscape(v)}</td>`).join('')}</tr>`
    )
    .join('')
  return `<!doctype html><meta charset="utf-8"><title>Usage statement</title><style>body{font:14px system-ui;margin:2rem}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:.4rem;text-align:left}@media print{button{display:none}}</style><h1>Usage statement</h1><p>${htmlEscape(statement.from)} – ${htmlEscape(statement.to)} · USD ${statement.totalCostUsd.toFixed(6)} · ${statement.totalRequests} requests</p><table><thead><tr><th>Day</th><th>Project</th><th>Source</th><th>Model</th><th>Requests</th><th>Input</th><th>Output</th><th>Cost USD</th></tr></thead><tbody>${rows}</tbody></table>`
}
