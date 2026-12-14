import type {
  RedactedAgentSessionSummary,
  RemoteAgentSessionSummary
} from '../../../shared/remote-agent-protocol'
import type { AgentSessionRegistry } from './agent-session-registry'

const SENSITIVE_TEXT_PATTERN =
  /(?:api[_-]?key|authorization|bearer|password|passphrase|private[_-]?key|secret|token)\s*[:=]\s*\S+/gi

export interface AgentDirectoryPublishPayload {
  revision: number
  ttlSeconds: number
  sessions: RedactedAgentSessionSummary[]
  deletedSessionIds: string[]
}

export interface AgentSummaryPublisherOptions {
  nodeId: string
  registry: AgentSessionRegistry
  isEnabled: () => boolean
  upload: (nodeId: string, payload: AgentDirectoryPublishPayload) => Promise<void>
  ttlSeconds?: number
  heartbeatIntervalMs?: number
  debounceMs?: number
}

function sanitizeLabel(input: string, maxLen: number): string {
  const scrubbed = input.replace(SENSITIVE_TEXT_PATTERN, '[redacted]').trim()
  if (!scrubbed) return 'Untitled'
  return scrubbed.length > maxLen ? `${scrubbed.slice(0, maxLen - 1)}…` : scrubbed
}

/**
 * Strictly projects a desktop AgentSessionSummary down to the redacted
 * multi-device directory whitelist. Never leaks prompts, messages, stdout,
 * tool arguments, environment variables, or credentials.
 */
export function redactAgentSessionSummary(
  summary: RemoteAgentSessionSummary,
  nodeIdOverride?: string,
  revisionOverride?: number
): RedactedAgentSessionSummary {
  return {
    nodeId: nodeIdOverride ?? summary.nodeId,
    sessionId: summary.sessionId,
    workspaceId: summary.workspaceId,
    title: sanitizeLabel(summary.title, 160),
    provider: summary.provider,
    agentName: sanitizeLabel(summary.agentName, 80),
    state: summary.state,
    pendingApprovalCount: Math.max(0, Math.floor(summary.pendingApprovalCount || 0)),
    updatedAt: summary.updatedAt,
    revision: revisionOverride ?? summary.revision
  }
}

export class AgentSummaryPublisher {
  private readonly nodeId: string
  private readonly registry: AgentSessionRegistry
  private readonly isEnabled: () => boolean
  private readonly upload: (nodeId: string, payload: AgentDirectoryPublishPayload) => Promise<void>
  private readonly ttlSeconds: number
  private readonly heartbeatIntervalMs: number
  private readonly debounceMs: number

  private revision = 0
  private lastPublishedIds = new Set<string>()
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private debounceTimer: ReturnType<typeof setTimeout> | null = null
  private inFlight = false
  private pendingResync = false

  constructor(options: AgentSummaryPublisherOptions) {
    this.nodeId = options.nodeId
    this.registry = options.registry
    this.isEnabled = options.isEnabled
    this.upload = options.upload
    this.ttlSeconds = Math.max(15, Math.min(300, options.ttlSeconds ?? 90))
    this.heartbeatIntervalMs = Math.max(5_000, options.heartbeatIntervalMs ?? 30_000)
    this.debounceMs = Math.max(100, options.debounceMs ?? 500)
  }

  get currentRevision(): number {
    return this.revision
  }

  start(): void {
    if (this.heartbeatTimer) return
    void this.publishNow()
    this.heartbeatTimer = setInterval(() => {
      void this.publishNow()
    }, this.heartbeatIntervalMs)
  }

  stop(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
  }

  notifyChanged(): void {
    if (!this.isEnabled()) return
    if (this.debounceTimer) clearTimeout(this.debounceTimer)
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null
      void this.publishNow()
    }, this.debounceMs)
  }

  async publishNow(): Promise<{ published: boolean; revision: number; count: number }> {
    if (!this.isEnabled()) {
      return { published: false, revision: this.revision, count: 0 }
    }
    if (this.inFlight) {
      this.pendingResync = true
      return { published: false, revision: this.revision, count: this.lastPublishedIds.size }
    }

    this.inFlight = true
    try {
      const { items } = await this.registry.listSessions({
        accountId: '',
        sourceNodeId: this.nodeId,
        targetNodeId: this.nodeId,
        connectionId: 'directory-publisher',
        grantId: 'directory-publisher',
        allowedActions: new Set(['session.read'])
      })
      const nextRevision = this.revision + 1
      const redacted = items.map((item) =>
        redactAgentSessionSummary(item, this.nodeId, nextRevision)
      )
      const currentIds = new Set(redacted.map((s) => s.sessionId))
      const deletedSessionIds: string[] = []
      for (const prevId of this.lastPublishedIds) {
        if (!currentIds.has(prevId)) {
          deletedSessionIds.push(prevId)
        }
      }

      const payload: AgentDirectoryPublishPayload = {
        revision: nextRevision,
        ttlSeconds: this.ttlSeconds,
        sessions: redacted,
        deletedSessionIds
      }
      await this.upload(this.nodeId, payload)
      this.revision = nextRevision
      this.lastPublishedIds = currentIds
      return { published: true, revision: nextRevision, count: redacted.length }
    } finally {
      this.inFlight = false
      if (this.pendingResync) {
        this.pendingResync = false
        this.notifyChanged()
      }
    }
  }
}
