import type { UsageEventRow } from '../db/usage-events-dao'
import type { AcpNormalizedUsage } from '../../shared/acp/contracts'

export interface ExternalAcpUsageInput {
  id: string
  workspaceId: string
  projectId?: string
  sessionId: string
  agentId: string
  providerId?: string
  modelId?: string
  startedAt: number
  finishedAt: number
  contextTokens?: number
  usage: AcpNormalizedUsage
  totalCostUsd?: number
}

export function acpUsageDelta(
  current: AcpNormalizedUsage,
  previous?: AcpNormalizedUsage
): AcpNormalizedUsage {
  const delta = (key: keyof AcpNormalizedUsage): number =>
    previous && current[key] >= previous[key] ? current[key] - previous[key] : current[key]
  return {
    inputTokens: delta('inputTokens'),
    outputTokens: delta('outputTokens'),
    cacheReadTokens: delta('cacheReadTokens'),
    cacheWriteTokens: delta('cacheWriteTokens'),
    reasoningTokens: delta('reasoningTokens')
  }
}

export function mergeAcpUsageSnapshot(
  previous: AcpNormalizedUsage | undefined,
  current: AcpNormalizedUsage
): AcpNormalizedUsage {
  if (!previous) return current
  return {
    inputTokens: Math.max(previous.inputTokens, current.inputTokens),
    outputTokens: Math.max(previous.outputTokens, current.outputTokens),
    cacheReadTokens: Math.max(previous.cacheReadTokens, current.cacheReadTokens),
    cacheWriteTokens: Math.max(previous.cacheWriteTokens, current.cacheWriteTokens),
    reasoningTokens: Math.max(previous.reasoningTokens, current.reasoningTokens)
  }
}

export function buildExternalAcpUsageEvent(
  input: ExternalAcpUsageInput
): Omit<UsageEventRow, 'created_at'> & { created_at: number } {
  return {
    id: input.id,
    workspace_id: input.workspaceId,
    created_at: input.finishedAt,
    request_started_at: input.startedAt,
    request_finished_at: input.finishedAt,
    session_id: input.sessionId,
    message_id: null,
    project_id: input.projectId ?? null,
    source_kind: `external-acp:${input.agentId}`,
    provider_id: input.providerId ?? null,
    provider_name: null,
    provider_type: null,
    provider_builtin_id: null,
    provider_base_url: null,
    model_id: input.modelId ?? null,
    model_name: null,
    model_category: null,
    request_type: 'external-agent',
    input_tokens: input.usage.inputTokens,
    billable_input_tokens: null,
    output_tokens: input.usage.outputTokens,
    cache_creation_tokens: input.usage.cacheWriteTokens,
    cache_read_tokens: input.usage.cacheReadTokens,
    reasoning_tokens: input.usage.reasoningTokens,
    context_tokens: input.contextTokens ?? null,
    input_price: null,
    output_price: null,
    cache_creation_price: null,
    cache_hit_price: null,
    input_cost_usd: null,
    output_cost_usd: null,
    cache_creation_cost_usd: null,
    cache_hit_cost_usd: null,
    total_cost_usd:
      typeof input.totalCostUsd === 'number' && Number.isFinite(input.totalCostUsd)
        ? input.totalCostUsd
        : null,
    ttft_ms: null,
    total_ms: Math.max(0, input.finishedAt - input.startedAt),
    tps: null,
    provider_response_id: null,
    request_debug_json: null,
    usage_raw_json: JSON.stringify(input.usage),
    meta_json: JSON.stringify({
      agentId: input.agentId,
      contextTokens: input.contextTokens ?? null
    })
  }
}
