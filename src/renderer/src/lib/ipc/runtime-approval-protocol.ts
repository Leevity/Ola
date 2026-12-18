import type { ToolCallState } from '../agent/types'
import { summarizeToolInputForHistory } from '../tools/tool-input-sanitizer'

export interface RuntimeApprovalRequest {
  runId?: string
  sessionId?: string
  penetratesAutoApprove?: boolean
  reason?: string
  toolCall: ToolCallState
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

export function normalizeRuntimeApprovalRequest(rawValue: unknown): RuntimeApprovalRequest | null {
  const value = record(rawValue)
  const toolCall = record(value.toolCall)
  const id = typeof toolCall.id === 'string' ? toolCall.id : ''
  const name = typeof toolCall.name === 'string' ? toolCall.name : ''
  if (!id || !name) return null

  const rawInput = record(toolCall.input)
  const penetratesAutoApprove =
    toolCall.penetratesAutoApprove === true || value.penetratesAutoApprove === true
  const reason =
    typeof toolCall.reason === 'string' && toolCall.reason.trim()
      ? toolCall.reason.trim()
      : typeof value.reason === 'string' && value.reason.trim()
        ? value.reason.trim()
        : typeof rawInput.approvalReason === 'string' && rawInput.approvalReason.trim()
          ? rawInput.approvalReason.trim()
          : undefined

  return {
    runId: typeof value.runId === 'string' ? value.runId : undefined,
    sessionId: typeof value.sessionId === 'string' ? value.sessionId : undefined,
    ...(penetratesAutoApprove ? { penetratesAutoApprove: true } : {}),
    ...(reason ? { reason } : {}),
    toolCall: {
      id,
      name,
      input: summarizeToolInputForHistory(name, rawInput),
      status: 'pending_approval',
      requiresApproval: true,
      ...(reason ? { approvalReason: reason } : {}),
      ...(penetratesAutoApprove ? { penetratesAutoApprove: true } : {}),
      startedAt: Number(toolCall.startedAt ?? Date.now())
    }
  }
}
