import crypto from 'node:crypto'
import type {
  RemoteAgentAuditDecision,
  RemoteAgentAuditEntry
} from '../../../shared/remote-agent-protocol'

const SENSITIVE_PATTERN =
  /(?:api[_-]?key|authorization|bearer|password|passphrase|private[_-]?key|secret|token)\s*[:=]\s*[^\s,;]+/gi
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi
const SECRET_PREFIX_PATTERN = /\b(?:sk|pk|ghp|gho|xoxb|xoxp|AKIA)[A-Za-z0-9_-]{8,}\b/g

export const DEFAULT_AUDIT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
export const DEFAULT_MAX_AUDIT_ENTRIES = 2000

export interface RecordRemoteAgentAuditInput {
  requestId: string
  actorDeviceId: string
  targetDeviceId: string
  sessionId?: string
  taskId?: string
  runId?: string
  action: string
  decision: RemoteAgentAuditDecision
  summary: string
  timestamp?: string
}

export interface QueryRemoteAgentAuditFilter {
  nodeId?: string
  sessionId?: string
  action?: string
  since?: string
  limit?: number
}

/**
 * Redacts potential secrets/tokens and bounds audit summary text to 160 chars.
 * Never retains raw terminal streams, full tool arguments, or file bodies.
 */
export function redactAuditSummary(raw: string): string {
  const cleaned = raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(SENSITIVE_PATTERN, '[REDACTED]')
    .replace(BEARER_PATTERN, 'Bearer [REDACTED]')
    .replace(SECRET_PREFIX_PATTERN, '[REDACTED]')
    .trim()
  if (cleaned.length <= 160) return cleaned
  return `${cleaned.slice(0, 157)}...`
}

/**
 * Local Main-process audit log for remote agent RPC actions (T24).
 * Enforces strict redaction, bounded ring storage, 30-day retention, and
 * privacy-center clear. Links to Run Trace via `runId` / `requestId`.
 */
export class RemoteAgentAuditLog {
  private entries: RemoteAgentAuditEntry[] = []
  private readonly maxEntries: number
  private readonly retentionMs: number
  private readonly now: () => number

  constructor(options?: { maxEntries?: number; retentionMs?: number; now?: () => number }) {
    this.maxEntries = Math.max(10, options?.maxEntries ?? DEFAULT_MAX_AUDIT_ENTRIES)
    this.retentionMs = Math.max(60_000, options?.retentionMs ?? DEFAULT_AUDIT_RETENTION_MS)
    this.now = options?.now ?? (() => Date.now())
  }

  record(input: RecordRemoteAgentAuditInput): RemoteAgentAuditEntry {
    this.pruneExpired()
    const entry: RemoteAgentAuditEntry = {
      entryId: `aud-${crypto.randomUUID().slice(0, 12)}`,
      requestId: input.requestId,
      actorDeviceId: input.actorDeviceId,
      targetDeviceId: input.targetDeviceId,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(input.taskId ? { taskId: input.taskId } : {}),
      ...(input.runId ? { runId: input.runId } : {}),
      action: input.action,
      decision: input.decision,
      summary: redactAuditSummary(input.summary),
      timestamp: input.timestamp ?? new Date(this.now()).toISOString()
    }
    this.entries.push(entry)
    if (this.entries.length > this.maxEntries) {
      this.entries = this.entries.slice(this.entries.length - this.maxEntries)
    }
    return { ...entry }
  }

  query(filter?: QueryRemoteAgentAuditFilter): { items: RemoteAgentAuditEntry[]; hasMore: boolean } {
    this.pruneExpired()
    const sinceMs = filter?.since ? Date.parse(filter.since) : NaN
    const limit = Math.min(200, Math.max(1, filter?.limit ?? 50))

    const filtered = this.entries
      .filter((entry) => {
        if (
          filter?.nodeId &&
          entry.targetDeviceId !== filter.nodeId &&
          entry.actorDeviceId !== filter.nodeId
        ) {
          return false
        }
        if (filter?.sessionId && entry.sessionId !== filter.sessionId) return false
        if (filter?.action && entry.action !== filter.action) return false
        if (Number.isFinite(sinceMs) && Date.parse(entry.timestamp) < sinceMs) return false
        return true
      })
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp))

    const hasMore = filtered.length > limit
    return {
      items: filtered.slice(0, limit).map((e) => ({ ...e })),
      hasMore
    }
  }

  pruneExpired(): number {
    const cutoff = this.now() - this.retentionMs
    const before = this.entries.length
    this.entries = this.entries.filter((entry) => {
      const ts = Date.parse(entry.timestamp)
      return !Number.isFinite(ts) || ts >= cutoff
    })
    return before - this.entries.length
  }

  clear(): number {
    const count = this.entries.length
    this.entries = []
    return count
  }

  get size(): number {
    return this.entries.length
  }
}
