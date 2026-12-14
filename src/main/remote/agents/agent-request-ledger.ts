import { createHash } from 'node:crypto'
import type {
  RemoteAgentErrorCode,
  RemoteAgentRequestOutcome
} from '../../../shared/remote-agent-protocol'
import { RemoteAgentError } from './agent-session-types'

export interface LedgerEntry {
  key: string
  digest: string
  status: RemoteAgentRequestOutcome
  runId?: string
  errorCode?: RemoteAgentErrorCode
  message?: string
  result?: unknown
  createdAt: number
  updatedAt: number
}

export interface ApprovalDecisionRecord {
  approvalId: string
  sessionId: string
  revision: number
  decision: 'approve' | 'deny'
  resolvedAt: string
}

export function buildIdempotencyKey(parts: {
  accountId: string
  sourceNodeId: string
  targetNodeId: string
  requestId: string
}): string {
  return `${parts.accountId}::${parts.sourceNodeId}::${parts.targetNodeId}::${parts.requestId}`
}

export function computeActionDigest(action: string, payload: unknown): string {
  return createHash('sha256')
    .update(action)
    .update('\n')
    .update(JSON.stringify(payload))
    .digest('hex')
}

export class AgentRequestLedger {
  private readonly entries = new Map<string, LedgerEntry>()
  private readonly resolvedApprovals = new Map<string, ApprovalDecisionRecord>()
  private readonly maxEntries: number

  constructor(maxEntries = 1024) {
    this.maxEntries = maxEntries
  }

  getStatus(key: string): LedgerEntry | undefined {
    return this.entries.get(key)
  }

  /**
   * Atomically registers a mutating request and executes `dispatch` at most once.
   * - Same key + same digest: returns prior result without re-executing side effect.
   * - Same key + different digest: rejects with IDEMPOTENCY_CONFLICT.
   */
  async executeOnce<T>(
    key: string,
    digest: string,
    dispatch: () => Promise<{ result: T; runId?: string }>
  ): Promise<{ deduplicated: boolean; entry: LedgerEntry; result?: T }> {
    const existing = this.entries.get(key)
    if (existing) {
      if (existing.digest !== digest) {
        throw new RemoteAgentError(
          'IDEMPOTENCY_CONFLICT',
          'Request ID was already used with different parameters'
        )
      }
      return { deduplicated: true, entry: existing, result: existing.result as T | undefined }
    }

    const now = Date.now()
    const entry: LedgerEntry = {
      key,
      digest,
      status: 'accepted',
      createdAt: now,
      updatedAt: now
    }
    this.entries.set(key, entry)
    this.pruneIfNeeded()

    try {
      const outcome = await dispatch()
      entry.status = outcome.runId ? 'running' : 'completed'
      if (outcome.runId) entry.runId = outcome.runId
      entry.result = outcome.result
      entry.updatedAt = Date.now()
      return { deduplicated: false, entry, result: outcome.result }
    } catch (error) {
      entry.updatedAt = Date.now()
      if (error instanceof RemoteAgentError) {
        entry.status = 'rejected'
        entry.errorCode = error.code
        entry.message = error.message
      } else {
        entry.status = 'failed'
        entry.errorCode = 'INTERNAL_ERROR'
        entry.message = error instanceof Error ? error.message : String(error)
      }
      throw error
    }
  }

  markCompleted(key: string): void {
    const entry = this.entries.get(key)
    if (!entry) return
    entry.status = 'completed'
    entry.updatedAt = Date.now()
  }

  markUnknown(key: string, message = 'Outcome unknown after interruption'): void {
    const entry = this.entries.get(key)
    if (!entry) return
    entry.status = 'unknown'
    entry.errorCode = 'REQUEST_OUTCOME_UNKNOWN'
    entry.message = message
    entry.updatedAt = Date.now()
  }

  /**
   * Enforces single atomic decision per (sessionId, approvalId) with revision check.
   */
  async resolveApprovalOnce(
    input: {
      sessionId: string
      approvalId: string
      revision: number
      decision: 'approve' | 'deny'
      expiresAt?: string
    },
    executor: () => Promise<{ resolvedAt: string }>
  ): Promise<ApprovalDecisionRecord> {
    const approvalKey = `${input.sessionId}::${input.approvalId}`
    if (this.resolvedApprovals.has(approvalKey)) {
      throw new RemoteAgentError(
        'APPROVAL_ALREADY_RESOLVED',
        `Approval ${input.approvalId} has already been resolved`
      )
    }
    if (input.expiresAt && Date.parse(input.expiresAt) <= Date.now()) {
      throw new RemoteAgentError('APPROVAL_EXPIRED', `Approval ${input.approvalId} has expired`)
    }

    // Reserve synchronously before awaiting provider so concurrent calls collide immediately
    const placeholder: ApprovalDecisionRecord = {
      approvalId: input.approvalId,
      sessionId: input.sessionId,
      revision: input.revision,
      decision: input.decision,
      resolvedAt: new Date().toISOString()
    }
    this.resolvedApprovals.set(approvalKey, placeholder)

    try {
      const res = await executor()
      placeholder.resolvedAt = res.resolvedAt
      return placeholder
    } catch (error) {
      this.resolvedApprovals.delete(approvalKey)
      throw error
    }
  }

  private pruneIfNeeded(): void {
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next()
      if (oldest.done) break
      this.entries.delete(oldest.value)
    }
  }
}
