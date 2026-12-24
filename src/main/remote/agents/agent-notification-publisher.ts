export const ALLOWED_AGENT_NOTIFICATION_EVENTS = [
  'approval.pending',
  'run.completed',
  'run.failed',
  'task.completed',
  'task.failed'
] as const

export type AgentNotificationEventType = (typeof ALLOWED_AGENT_NOTIFICATION_EVENTS)[number]

const ALLOWED_EVENT_SET = new Set<string>(ALLOWED_AGENT_NOTIFICATION_EVENTS)
const REMOTE_IDENTIFIER_PATTERN = /^[A-Za-z0-9_-]{1,128}$/

export interface AgentNotificationInput {
  notificationId?: string
  nodeId?: string
  sessionId?: string
  taskId?: string
  approvalId?: string
  eventType: AgentNotificationEventType
  expiresAt?: string
}

/**
 * Strictly redacted notification payload matching Ola-admin
 * `POST /api/mesh/v1/agent-notifications` (DisallowUnknownFields).
 * Never carries prompts, outputs, file paths, or arbitrary metadata.
 */
export interface AgentNotificationPayload {
  notificationId?: string
  nodeId: string
  sessionId?: string
  taskId?: string
  approvalId?: string
  eventType: AgentNotificationEventType
  expiresAt?: string
}

export type AgentNotificationTransportResult =
  | boolean
  | {
      ok: boolean
      retryable?: boolean
      status?: number
    }

export type AgentNotificationTransport = (
  payload: AgentNotificationPayload
) => Promise<AgentNotificationTransportResult>

export interface AgentNotificationPublisherLogger {
  warn: (message: string) => void
}

export interface AgentNotificationPublisherOptions {
  nodeId?: string
  getNodeId?: () => string
  publish: AgentNotificationTransport
  dedupWindowMs?: number
  maxRetries?: number
  baseRetryDelayMs?: number
  now?: () => number
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  logger?: AgentNotificationPublisherLogger
}

export interface AgentNotificationPublishOutcome {
  published: boolean
  deduplicated?: boolean
  skippedReason?:
    | 'invalid_event_type'
    | 'invalid_node_id'
    | 'missing_approval_id'
    | 'disposed'
    | 'non_retryable_failure'
  attempts: number
}

function normalizeOptionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve()
      return
    }
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    if (typeof timer === 'object' && 'unref' in timer && typeof timer.unref === 'function') {
      timer.unref()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Projects any candidate input down to the strict whitelist accepted by
 * `/api/mesh/v1/agent-notifications`. Extra fields (prompts, outputs, paths)
 * are always stripped.
 */
export function buildRedactedAgentNotificationPayload(
  input: AgentNotificationInput & Record<string, unknown>,
  resolvedNodeId: string
):
  | { ok: true; payload: AgentNotificationPayload }
  | {
      ok: false
      reason: 'invalid_event_type' | 'invalid_node_id' | 'missing_approval_id'
    } {
  const eventType = normalizeOptionalString(input.eventType)
  if (!eventType || !ALLOWED_EVENT_SET.has(eventType)) {
    return { ok: false, reason: 'invalid_event_type' }
  }

  const nodeId = normalizeOptionalString(input.nodeId) ?? normalizeOptionalString(resolvedNodeId)
  if (!nodeId || !REMOTE_IDENTIFIER_PATTERN.test(nodeId)) {
    return { ok: false, reason: 'invalid_node_id' }
  }

  const notificationId = normalizeOptionalString(input.notificationId)
  const sessionId = normalizeOptionalString(input.sessionId)
  const taskId = normalizeOptionalString(input.taskId)
  const approvalId = normalizeOptionalString(input.approvalId)
  const expiresAt = normalizeOptionalString(input.expiresAt)

  if (eventType === 'approval.pending' && !approvalId) {
    return { ok: false, reason: 'missing_approval_id' }
  }

  const payload: AgentNotificationPayload = {
    nodeId,
    eventType: eventType as AgentNotificationEventType
  }
  if (notificationId) payload.notificationId = notificationId
  if (sessionId) payload.sessionId = sessionId
  if (taskId) payload.taskId = taskId
  if (approvalId) payload.approvalId = approvalId
  if (expiresAt) payload.expiresAt = expiresAt

  return { ok: true, payload }
}

export function buildAgentNotificationDedupKey(
  payload: Pick<AgentNotificationPayload, 'eventType' | 'sessionId' | 'taskId' | 'approvalId'>
): string {
  return [
    payload.eventType,
    payload.sessionId ?? '',
    payload.taskId ?? '',
    payload.approvalId ?? ''
  ].join('\0')
}

function normalizeTransportResult(result: AgentNotificationTransportResult): {
  ok: boolean
  retryable: boolean
} {
  if (typeof result === 'boolean') {
    return { ok: result, retryable: !result }
  }
  return {
    ok: Boolean(result?.ok),
    retryable: result?.ok ? false : result?.retryable !== false
  }
}

export class AgentNotificationPublisher {
  private readonly resolveNodeId: () => string
  private readonly transport: AgentNotificationTransport
  private readonly dedupWindowMs: number
  private readonly maxRetries: number
  private readonly baseRetryDelayMs: number
  private readonly now: () => number
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>
  private readonly logger: AgentNotificationPublisherLogger

  private readonly dedupEntries = new Map<string, number>()
  private readonly abortController = new AbortController()
  private disposed = false

  constructor(options: AgentNotificationPublisherOptions) {
    this.resolveNodeId = options.getNodeId ?? (() => options.nodeId ?? 'node-desktop-local')
    this.transport = options.publish
    this.dedupWindowMs = Math.max(0, options.dedupWindowMs ?? 60_000)
    this.maxRetries = Math.max(0, Math.floor(options.maxRetries ?? 3))
    this.baseRetryDelayMs = Math.max(0, options.baseRetryDelayMs ?? 1_000)
    this.now = options.now ?? (() => Date.now())
    this.sleep = options.sleep ?? defaultSleep
    this.logger = options.logger ?? {
      warn: (message: string) => console.warn(message)
    }
  }

  /**
   * Fire-and-forget entry point for gateway and scheduler hooks.
   * Never throws and never blocks Agent execution.
   */
  publish(input: AgentNotificationInput): void {
    void this.publishAsync(input).catch(() => undefined)
  }

  async publishAsync(input: AgentNotificationInput): Promise<AgentNotificationPublishOutcome> {
    if (this.disposed) {
      return { published: false, skippedReason: 'disposed', attempts: 0 }
    }

    const built = buildRedactedAgentNotificationPayload(
      input as AgentNotificationInput & Record<string, unknown>,
      this.resolveNodeId()
    )
    if (!built.ok) {
      return { published: false, skippedReason: built.reason, attempts: 0 }
    }

    const { payload } = built
    const timestamp = this.now()
    this.pruneExpiredDedupEntries(timestamp)

    const dedupKey = buildAgentNotificationDedupKey(payload)
    const previousTs = this.dedupEntries.get(dedupKey)
    if (previousTs !== undefined && timestamp - previousTs < this.dedupWindowMs) {
      return { published: false, deduplicated: true, attempts: 0 }
    }

    this.dedupEntries.set(dedupKey, timestamp)

    const maxAttempts = 1 + this.maxRetries
    let attempts = 0
    let lastErrorSummary = 'unknown error'

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (this.disposed || this.abortController.signal.aborted) {
        this.dedupEntries.delete(dedupKey)
        return { published: false, skippedReason: 'disposed', attempts }
      }

      if (attempt > 0) {
        const delayMs = this.baseRetryDelayMs * 2 ** (attempt - 1)
        await this.sleep(delayMs, this.abortController.signal)
        if (this.disposed || this.abortController.signal.aborted) {
          this.dedupEntries.delete(dedupKey)
          return { published: false, skippedReason: 'disposed', attempts }
        }
      }

      attempts += 1
      try {
        const outcome = normalizeTransportResult(await this.transport(payload))
        if (outcome.ok) {
          return { published: true, attempts }
        }
        if (!outcome.retryable) {
          this.dedupEntries.delete(dedupKey)
          return {
            published: false,
            skippedReason: 'non_retryable_failure',
            attempts
          }
        }
        lastErrorSummary = 'transport returned false'
      } catch (error) {
        lastErrorSummary = error instanceof Error ? error.message : String(error)
      }
    }

    this.dedupEntries.delete(dedupKey)
    this.logger.warn(
      `[AgentNotificationPublisher] Failed to publish ${payload.eventType} for ${payload.nodeId} after ${attempts} attempts: ${lastErrorSummary}`
    )
    return { published: false, attempts }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.abortController.abort()
    this.dedupEntries.clear()
  }

  private pruneExpiredDedupEntries(currentMs: number): void {
    for (const [key, recordedMs] of this.dedupEntries.entries()) {
      if (currentMs - recordedMs >= this.dedupWindowMs) {
        this.dedupEntries.delete(key)
      }
    }
  }
}
