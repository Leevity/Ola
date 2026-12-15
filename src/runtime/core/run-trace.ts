/**
 * A17 — Runtime-native Run Trace diagnostic recorder.
 *
 * Architectural boundary: pure TypeScript module inside src/runtime/core with
 * ZERO Electron, Main-process, or Renderer imports. Links directly to T24
 * cross-node audit records via `runId` / `requestId`.
 */

export type RunTraceSpanKind = 'turn' | 'llm' | 'tool' | 'approval' | 'remote_rpc'
export type RunTraceStatus = 'running' | 'ok' | 'error' | 'cancelled'
export type RunTraceScalar = string | number | boolean

export interface RunTraceSpan {
  spanId: string
  runId: string
  requestId?: string
  parentSpanId?: string
  kind: RunTraceSpanKind
  name: string
  status: RunTraceStatus
  startedAt: string
  endedAt?: string
  durationMs?: number
  metadata?: Record<string, RunTraceScalar>
}

export interface RunTraceRecord {
  runId: string
  sessionId?: string
  requestId?: string
  status: RunTraceStatus
  startedAt: string
  endedAt?: string
  durationMs?: number
  spans: RunTraceSpan[]
}

const SENSITIVE_VALUE_RE =
  /(?:api[_-]?key|authorization|bearer|password|passphrase|private[_-]?key|secret|token)\s*[:=]\s*[^\s,;]+/gi
const SECRET_PREFIX_RE = /\b(?:sk|pk|ghp|gho|xoxb|xoxp|AKIA)[A-Za-z0-9_-]{8,}\b/g
const SENSITIVE_KEY_RE = /(?:key|token|secret|password|authorization|cookie|credential)/i

export function redactTraceMetadata(
  input?: Record<string, unknown>
): Record<string, RunTraceScalar> | undefined {
  if (!input) return undefined
  const out: Record<string, RunTraceScalar> = {}
  for (const [k, v] of Object.entries(input)) {
    if (SENSITIVE_KEY_RE.test(k)) {
      out[k] = '[REDACTED]'
      continue
    }
    if (typeof v === 'number' || typeof v === 'boolean') {
      out[k] = v
      continue
    }
    if (typeof v === 'string') {
      const cleaned = v
        .replace(/[\r\n\t]+/g, ' ')
        .replace(SENSITIVE_VALUE_RE, '[REDACTED]')
        .replace(SECRET_PREFIX_RE, '[REDACTED]')
        .trim()
      out[k] = cleaned.length > 160 ? `${cleaned.slice(0, 157)}...` : cleaned
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export class RunTraceStore {
  private readonly runs = new Map<string, RunTraceRecord>()
  private readonly runOrder: string[] = []
  private readonly spanStartMs = new Map<string, number>()
  private readonly runStartMs = new Map<string, number>()
  private readonly maxRuns: number
  private readonly maxSpansPerRun: number
  private readonly now: () => number
  private spanSeq = 0

  constructor(options?: { maxRuns?: number; maxSpansPerRun?: number; now?: () => number }) {
    this.maxRuns = Math.max(5, options?.maxRuns ?? 100)
    this.maxSpansPerRun = Math.max(10, options?.maxSpansPerRun ?? 256)
    this.now = options?.now ?? (() => Date.now())
  }

  startRun(input: { runId: string; sessionId?: string; requestId?: string }): RunTraceRecord {
    const existing = this.runs.get(input.runId)
    if (existing) return this.cloneRun(existing)

    const startedMs = this.now()
    const record: RunTraceRecord = {
      runId: input.runId,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(input.requestId ? { requestId: input.requestId } : {}),
      status: 'running',
      startedAt: new Date(startedMs).toISOString(),
      spans: []
    }
    this.runs.set(input.runId, record)
    this.runStartMs.set(input.runId, startedMs)
    this.runOrder.push(input.runId)

    while (this.runOrder.length > this.maxRuns) {
      const oldest = this.runOrder.shift()
      if (oldest) {
        this.runs.delete(oldest)
        this.runStartMs.delete(oldest)
      }
    }
    return this.cloneRun(record)
  }

  startSpan(input: {
    runId: string
    kind: RunTraceSpanKind
    name: string
    requestId?: string
    parentSpanId?: string
    metadata?: Record<string, unknown>
  }): RunTraceSpan {
    let run = this.runs.get(input.runId)
    if (!run) {
      this.startRun({ runId: input.runId, requestId: input.requestId })
      run = this.runs.get(input.runId)!
    }
    const startedMs = this.now()
    const spanId = `sp-${++this.spanSeq}`
    const span: RunTraceSpan = {
      spanId,
      runId: input.runId,
      ...(input.requestId ? { requestId: input.requestId } : {}),
      ...(input.parentSpanId ? { parentSpanId: input.parentSpanId } : {}),
      kind: input.kind,
      name: input.name.slice(0, 120),
      status: 'running',
      startedAt: new Date(startedMs).toISOString(),
      ...(redactTraceMetadata(input.metadata)
        ? { metadata: redactTraceMetadata(input.metadata) }
        : {})
    }
    this.spanStartMs.set(spanId, startedMs)
    run.spans.push(span)
    if (run.spans.length > this.maxSpansPerRun) {
      run.spans.shift()
    }
    return { ...span, ...(span.metadata ? { metadata: { ...span.metadata } } : {}) }
  }

  endSpan(
    runId: string,
    spanId: string,
    status: Exclude<RunTraceStatus, 'running'>,
    metadata?: Record<string, unknown>
  ): RunTraceSpan | undefined {
    const run = this.runs.get(runId)
    if (!run) return undefined
    const span = run.spans.find((s) => s.spanId === spanId)
    if (!span) return undefined

    const endedMs = this.now()
    const startMs = this.spanStartMs.get(spanId) ?? Date.parse(span.startedAt)
    span.status = status
    span.endedAt = new Date(endedMs).toISOString()
    span.durationMs = Math.max(0, endedMs - startMs)
    const redacted = redactTraceMetadata(metadata)
    if (redacted) {
      span.metadata = { ...(span.metadata ?? {}), ...redacted }
    }
    this.spanStartMs.delete(spanId)
    return { ...span, ...(span.metadata ? { metadata: { ...span.metadata } } : {}) }
  }

  endRun(runId: string, status: Exclude<RunTraceStatus, 'running'>): RunTraceRecord | undefined {
    const run = this.runs.get(runId)
    if (!run) return undefined
    const endedMs = this.now()
    const startMs = this.runStartMs.get(runId) ?? Date.parse(run.startedAt)
    run.status = status
    run.endedAt = new Date(endedMs).toISOString()
    run.durationMs = Math.max(0, endedMs - startMs)
    this.runStartMs.delete(runId)
    return this.cloneRun(run)
  }

  getRun(runId: string): RunTraceRecord | undefined {
    const run = this.runs.get(runId)
    return run ? this.cloneRun(run) : undefined
  }

  findByRequestId(requestId: string): RunTraceRecord[] {
    const out: RunTraceRecord[] = []
    for (const run of this.runs.values()) {
      if (run.requestId === requestId || run.spans.some((s) => s.requestId === requestId)) {
        out.push(this.cloneRun(run))
      }
    }
    return out
  }

  listRuns(limit = 50): RunTraceRecord[] {
    const bounded = Math.max(1, Math.min(200, limit))
    return Array.from(this.runs.values())
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, bounded)
      .map((r) => this.cloneRun(r))
  }

  exportRedactedJson(runId?: string): string {
    const payload = runId ? (this.getRun(runId) ?? null) : this.listRuns(this.maxRuns)
    return JSON.stringify(
      {
        schemaVersion: 'ola-run-trace/v1',
        exportedAt: new Date(this.now()).toISOString(),
        data: payload
      },
      null,
      2
    )
  }

  clear(): void {
    this.runs.clear()
    this.runOrder.length = 0
    this.spanStartMs.clear()
    this.runStartMs.clear()
  }

  private cloneRun(run: RunTraceRecord): RunTraceRecord {
    return {
      ...run,
      spans: run.spans.map((s) => ({
        ...s,
        ...(s.metadata ? { metadata: { ...s.metadata } } : {})
      }))
    }
  }
}

let globalRunTraceStore: RunTraceStore | null = null

export function getGlobalRunTraceStore(): RunTraceStore {
  if (!globalRunTraceStore) {
    globalRunTraceStore = new RunTraceStore()
  }
  return globalRunTraceStore
}
