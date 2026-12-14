/**
 * Session usage contract for the composer status row.
 *
 * Every number here comes from persisted usage events aggregated by the session-scoped
 * read-only query. Nothing is estimated in the renderer: an unknown speed stays unknown,
 * a partly priced session never reports a complete total, and a zero denominator yields
 * no ratio instead of a fabricated 0%.
 */

export interface SessionUsageSummaryRow {
  request_count: number
  /**
   * Input tokens under the existing billing definition: the prompt minus everything served
   * from or written to the prompt cache. A provider whose `input_tokens` already contains its
   * cached part therefore never has that part counted twice.
   */
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_creation_tokens: number
  priced_requests: number
  known_cost_usd: number
  unpriced_requests: number
  latest_tps: number | null
}

export interface SessionUsageSummary {
  requestCount: number
  /** Billable input: cache read and cache write are reported by their own fields. */
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  /** cacheRead / (input + cacheRead); null when the denominator is 0. */
  cacheHitRate: number | null
  /** Speed of the latest finished request that recorded its own trustworthy duration. */
  latestTps: number | null
  /** Sum of priced requests only; null when no request in the session could be priced. */
  knownCostUsd: number | null
  unpricedRequests: number
}

function toCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
}

export function mapSessionUsageRow(
  row: SessionUsageSummaryRow | null | undefined
): SessionUsageSummary {
  const inputTokens = toCount(row?.input_tokens)
  const cacheReadTokens = toCount(row?.cache_read_tokens)
  const denominator = inputTokens + cacheReadTokens
  const pricedRequests = toCount(row?.priced_requests)
  const unpricedRequests = toCount(row?.unpriced_requests)
  const rawCost = row?.known_cost_usd
  const knownCostUsd =
    pricedRequests > 0 && typeof rawCost === 'number' && Number.isFinite(rawCost) ? rawCost : null
  const rawTps = row?.latest_tps

  return {
    requestCount: toCount(row?.request_count),
    inputTokens,
    outputTokens: toCount(row?.output_tokens),
    cacheReadTokens,
    cacheWriteTokens: toCount(row?.cache_creation_tokens),
    cacheHitRate: denominator > 0 ? cacheReadTokens / denominator : null,
    latestTps:
      typeof rawTps === 'number' && Number.isFinite(rawTps) && rawTps > 0 ? rawTps : null,
    knownCostUsd,
    unpricedRequests
  }
}

export function hasRecordedUsage(summary: SessionUsageSummary | null): boolean {
  return Boolean(summary && summary.requestCount > 0)
}

/** State key: a session id alone is not a scope, the workspace is part of the identity. */
export function sessionUsageKey(workspaceId: string, sessionId: string): string {
  return `${workspaceId}\u0000${sessionId}`
}

export interface SessionUsageRequestTracker {
  /** Starts a new request for the key and returns its version. */
  next(key: string): number
  current(key: string): number
}

export function createSessionUsageRequestTracker(): SessionUsageRequestTracker {
  const versions = new Map<string, number>()
  return {
    next(key) {
      const version = (versions.get(key) ?? 0) + 1
      versions.set(key, version)
      return version
    },
    current(key) {
      return versions.get(key) ?? 0
    }
  }
}

/**
 * A response may only paint the pane that is still asking for it: the key must still be
 * the active one and the response must be the newest request for that key.
 */
export function shouldApplySessionUsageResult(input: {
  activeKey: string
  resultKey: string
  activeVersion: number
  resultVersion: number
}): boolean {
  return (
    input.activeKey === input.resultKey && input.activeVersion === input.resultVersion
  )
}
