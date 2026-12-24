/**
 * WP-4.2: Context Window Budget Allocation & Governance.
 * Frozen ratios from plan v1.3:
 *   - system + tools <= 20%
 *   - memory <= 15%
 *   - handoff + summary <= 15%
 *   - recent conversation <= 35%
 *   - output reserve >= 15%
 *   - heavy tool output offload threshold = 8,000 tokens
 */

export const CONTEXT_BUDGET_RATIOS = Object.freeze({
  systemAndToolsMax: 0.2,
  memoryMax: 0.15,
  handoffAndSummaryMax: 0.15,
  recentConversationMax: 0.35,
  outputReserveMin: 0.15
})

export const HEAVY_TOOL_OUTPUT_TOKEN_THRESHOLD = 8_000

export interface ContextBudgetAllocation {
  contextWindowTokens: number
  systemAndToolsMaxTokens: number
  memoryMaxTokens: number
  handoffAndSummaryMaxTokens: number
  recentConversationMaxTokens: number
  outputReserveMinTokens: number
}

export interface ContextBudgetUsage {
  systemAndToolsTokens: number
  memoryTokens: number
  handoffAndSummaryTokens: number
  recentConversationTokens: number
  reservedOutputTokens: number
}

export interface ContextBudgetAudit {
  withinBudget: boolean
  totalUsedTokens: number
  overBudgetBuckets: Array<
    'systemAndTools' | 'memory' | 'handoffAndSummary' | 'recentConversation' | 'outputReserve'
  >
  shouldCompact: boolean
}

export function allocateContextBudget(contextWindowTokens: number): ContextBudgetAllocation {
  const safeWindow = Math.max(4_096, Math.floor(contextWindowTokens))
  return {
    contextWindowTokens: safeWindow,
    systemAndToolsMaxTokens: Math.floor(safeWindow * CONTEXT_BUDGET_RATIOS.systemAndToolsMax),
    memoryMaxTokens: Math.floor(safeWindow * CONTEXT_BUDGET_RATIOS.memoryMax),
    handoffAndSummaryMaxTokens: Math.floor(safeWindow * CONTEXT_BUDGET_RATIOS.handoffAndSummaryMax),
    recentConversationMaxTokens: Math.floor(
      safeWindow * CONTEXT_BUDGET_RATIOS.recentConversationMax
    ),
    outputReserveMinTokens: Math.ceil(safeWindow * CONTEXT_BUDGET_RATIOS.outputReserveMin)
  }
}

export function auditContextBudget(
  allocation: ContextBudgetAllocation,
  usage: ContextBudgetUsage
): ContextBudgetAudit {
  const overBudgetBuckets: ContextBudgetAudit['overBudgetBuckets'] = []
  if (usage.systemAndToolsTokens > allocation.systemAndToolsMaxTokens) {
    overBudgetBuckets.push('systemAndTools')
  }
  if (usage.memoryTokens > allocation.memoryMaxTokens) {
    overBudgetBuckets.push('memory')
  }
  if (usage.handoffAndSummaryTokens > allocation.handoffAndSummaryMaxTokens) {
    overBudgetBuckets.push('handoffAndSummary')
  }
  if (usage.recentConversationTokens > allocation.recentConversationMaxTokens) {
    overBudgetBuckets.push('recentConversation')
  }
  if (usage.reservedOutputTokens < allocation.outputReserveMinTokens) {
    overBudgetBuckets.push('outputReserve')
  }

  const totalUsedTokens =
    usage.systemAndToolsTokens +
    usage.memoryTokens +
    usage.handoffAndSummaryTokens +
    usage.recentConversationTokens

  const maxInputTokens = allocation.contextWindowTokens - allocation.outputReserveMinTokens
  const shouldCompact =
    totalUsedTokens > maxInputTokens || overBudgetBuckets.includes('recentConversation')

  return {
    withinBudget: overBudgetBuckets.length === 0 && totalUsedTokens <= maxInputTokens,
    totalUsedTokens,
    overBudgetBuckets,
    shouldCompact
  }
}
