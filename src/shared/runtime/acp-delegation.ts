export interface AcpDelegationRecord {
  role: 'research' | 'implement' | 'verify'
  status: 'completed' | 'failed' | 'cancelled' | 'running' | 'queued'
  report?: string
}

export interface AcpDelegationEvidenceResult {
  ok: boolean
  status: 'completed' | 'partial' | 'failed'
  reason?:
    | 'MISSING_IMPLEMENTATION_EVIDENCE'
    | 'MISSING_VERIFICATION_EVIDENCE'
    | 'DELEGATION_FAILED'
    | 'DELEGATION_CANCELLED'
}

const VERIFY_SUBAGENT_RE =
  /\b(verify|verifier|review|reviewer|audit|qa|test|tester|check|validate)\b/i
const VERIFY_DESCRIPTION_RE =
  /(verify|verification|validate|review|audit|regression|test|check|验证|验收|核验|回归|测试|复核)/i
const RESEARCH_SUBAGENT_RE = /\b(explore|research|analyst|search|inspect|read)\b/i
const RESEARCH_DESCRIPTION_RE =
  /(调研|分析|排查|阅读|只读|research|explore|investigate|analyze|inspect)/i

function isDelegationStatus(value: unknown): value is AcpDelegationRecord['status'] {
  return (
    value === 'completed' ||
    value === 'failed' ||
    value === 'cancelled' ||
    value === 'running' ||
    value === 'queued'
  )
}

export function inferAcpDelegationRole(input: unknown): 'research' | 'implement' | 'verify' {
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    const record = input as Record<string, unknown>
    const explicit = record.delegation_role ?? record.delegationRole
    if (explicit === 'research' || explicit === 'verify' || explicit === 'implement') {
      return explicit
    }
    const subagentType = typeof record.subagent_type === 'string' ? record.subagent_type : ''
    if (VERIFY_SUBAGENT_RE.test(subagentType)) {
      return 'verify'
    }
    const description = typeof record.description === 'string' ? record.description : ''
    if (VERIFY_DESCRIPTION_RE.test(description)) {
      return 'verify'
    }
    if (RESEARCH_SUBAGENT_RE.test(subagentType) || RESEARCH_DESCRIPTION_RE.test(description)) {
      return 'research'
    }
  }
  return 'implement'
}

export function extractAcpDelegationRecord(
  call: { name: string; input?: unknown },
  result: { output: unknown; isError?: boolean }
): AcpDelegationRecord | null {
  if (call.name !== 'Task' && call.name !== 'Agent') return null
  let role = inferAcpDelegationRole(call.input)
  const outputText = typeof result.output === 'string' ? result.output : ''
  let status: AcpDelegationRecord['status'] = result.isError
    ? outputText.includes('RUN_CANCELLED')
      ? 'cancelled'
      : 'failed'
    : 'completed'
  let report: string | undefined

  let parsed: Record<string, unknown> | null = null
  if (result.output && typeof result.output === 'object' && !Array.isArray(result.output)) {
    parsed = result.output as Record<string, unknown>
  } else if (typeof result.output === 'string') {
    try {
      const candidate = JSON.parse(result.output) as unknown
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
        parsed = candidate as Record<string, unknown>
      }
    } catch {
      // Non-JSON tool output falls back to result.isError classification above.
    }
  }

  if (parsed) {
    if (
      parsed.delegationRole === 'research' ||
      parsed.delegationRole === 'verify' ||
      parsed.delegationRole === 'implement'
    ) {
      role = parsed.delegationRole
    }
    if (isDelegationStatus(parsed.status)) {
      status = parsed.status
    }
    if (typeof parsed.report === 'string' && parsed.report.trim()) {
      report = parsed.report
    }
  }

  return {
    role,
    status,
    ...(report ? { report } : {})
  }
}

/**
 * Verifies that an ACP coordinator run satisfies post-implementation verification requirements:
 * - Pure Q&A (0 delegations) or research/verify-only delegations succeed unless a delegation failed/cancelled.
 * - Any run containing an `implement` delegation must have a completed `verify` delegation after
 *   the last completed `implement`.
 */
export function evaluateAcpDelegationEvidence(
  records: readonly AcpDelegationRecord[]
): AcpDelegationEvidenceResult {
  if (records.length === 0) {
    return { ok: true, status: 'completed' }
  }
  const lastRecord = records.at(-1)
  if (lastRecord?.status === 'cancelled') {
    return { ok: false, status: 'failed', reason: 'DELEGATION_CANCELLED' }
  }
  if (lastRecord?.status === 'failed') {
    return { ok: false, status: 'failed', reason: 'DELEGATION_FAILED' }
  }

  const hasImplement = records.some((record) => record.role === 'implement')
  if (!hasImplement) {
    if (records.some((record) => record.status === 'cancelled')) {
      return { ok: false, status: 'failed', reason: 'DELEGATION_CANCELLED' }
    }
    if (records.some((record) => record.status === 'failed')) {
      return { ok: false, status: 'failed', reason: 'DELEGATION_FAILED' }
    }
    return { ok: true, status: 'completed' }
  }

  let lastCompletedImplementIndex = -1
  for (let i = records.length - 1; i >= 0; i -= 1) {
    if (records[i].role === 'implement' && records[i].status === 'completed') {
      lastCompletedImplementIndex = i
      break
    }
  }
  if (lastCompletedImplementIndex === -1) {
    if (records.some((record) => record.role === 'implement' && record.status === 'cancelled')) {
      return { ok: false, status: 'failed', reason: 'DELEGATION_CANCELLED' }
    }
    if (records.some((record) => record.role === 'implement' && record.status === 'failed')) {
      return { ok: false, status: 'failed', reason: 'DELEGATION_FAILED' }
    }
    return { ok: false, status: 'partial', reason: 'MISSING_IMPLEMENTATION_EVIDENCE' }
  }

  for (let i = records.length - 1; i > lastCompletedImplementIndex; i -= 1) {
    const record = records[i]
    if (record.role === 'verify' && record.status === 'completed') {
      return { ok: true, status: 'completed' }
    }
  }

  const trailingVerify = records
    .slice(lastCompletedImplementIndex + 1)
    .filter((record) => record.role === 'verify')
  if (trailingVerify.some((record) => record.status === 'cancelled')) {
    return { ok: false, status: 'failed', reason: 'DELEGATION_CANCELLED' }
  }
  if (trailingVerify.some((record) => record.status === 'failed')) {
    return { ok: false, status: 'failed', reason: 'DELEGATION_FAILED' }
  }
  return { ok: false, status: 'partial', reason: 'MISSING_VERIFICATION_EVIDENCE' }
}
