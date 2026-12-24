import { ClientApp, ndJsonStream } from '@agentclientprotocol/sdk'
import { BrowserWindow, type IpcMainInvokeEvent, app } from 'electron'
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { Readable, Writable } from 'node:stream'
import type {
  AcpCreateSessionInput,
  AcpPermissionDecision,
  AcpPermissionRequest,
  AcpSessionEvent,
  AcpSessionStatus
} from '../../shared/acp/contracts'
import {
  type AcpDialectId,
  normalizeAcpToolCall,
  normalizeAcpUsage
} from '../../shared/acp/dialects'
import { IPC } from '../../shared/ipc/contract'
import { getProject } from '../db/projects-dao'
import { addUsageEvent } from '../db/usage-events-dao'
import { emitUsageSessionRecorded } from '../db/usage-session-notify'
import { getAcpMcpServerConfigs } from '../ipc/mcp-handlers'
import { buildShellEnvironment } from '../ipc/shell-environment'
import {
  resolveMainProviderModel,
  resolveMainProviderSecret
} from '../providers/provider-main-store'
import {
  getRegisteredWindowWorkspace,
  safeSendMessagePackToWindow,
  safeSendMessagePackToWorkspaceWindows
} from '../window-ipc'
import {
  acpUsageDelta,
  buildExternalAcpUsageEvent,
  mergeAcpUsageSnapshot
} from './acp-usage-recorder'
import { readAgentScanCache } from './agent-scanner'
import { loadAgentCatalog } from './catalog-loader'
import { materializeAcpMcpConfig, removeAcpMcpConfig } from './mcp-config-file'
import { sanitizeNdjson } from './ndjson-sanitizer'
import { killProcessTree } from './process-tree'

const DEFAULT_MAX_CONCURRENT_SESSIONS = 4
const DEFAULT_IDLE_TIMEOUT_MS = 15 * 60_000
const DEFAULT_IDLE_SWEEP_INTERVAL_MS = 60_000

export interface AcpSessionManagerOptions {
  maxConcurrentSessions?: number
  idleTimeoutMs?: number
  idleSweepIntervalMs?: number
}

interface Deferred<T> {
  promise: Promise<T>
  resolve(value: T): void
  reject(error: Error): void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

interface ManagedSession {
  id: string
  acpSessionId: string
  cwd: string
  agentId: string
  dialectId: AcpDialectId
  input: AcpCreateSessionInput
  child: ChildProcessWithoutNullStreams
  connection: ReturnType<ClientApp['connect']>
  owner: BrowserWindow
  status: AcpSessionStatus
  lastActivityAt: number
  pending: Map<string, Deferred<AcpPermissionDecision>>
  permissionRequests: Map<string, string>
  mcpConfigPath?: string
  workspaceId: string
  projectId?: string
  providerId?: string
  modelId?: string
  latestUsage?: ReturnType<typeof normalizeAcpUsage>
  latestContextTokens?: number
  latestCostUsd?: number
  persistedUsage?: ReturnType<typeof normalizeAcpUsage>
  persistedCostUsd?: number
}

interface HibernatedSessionRecord {
  id: string
  input: AcpCreateSessionInput
  acpSessionId: string
  owner: BrowserWindow
  hibernatedAt: number
}

function textContent(content: unknown): string {
  if (!content || typeof content !== 'object') return ''
  const item = content as { type?: string; text?: string }
  return item.type === 'text' && typeof item.text === 'string' ? item.text : ''
}

export interface AcpShareableSessionInfo {
  id: string
  agentId: string
  workspaceId: string
  projectId?: string
  ticketId?: string
  cwd: string
  status: AcpSessionStatus
  lastActivityAt: number
  pendingPermissionCount: number
  hibernated: boolean
}

export class AcpSessionManager {
  private readonly sessions = new Map<string, ManagedSession>()
  private readonly hibernated = new Map<string, HibernatedSessionRecord>()
  private readonly ticketBindings = new Map<string, string>()
  private readonly logs = new Map<string, string[]>()
  private readonly watchedWindows = new WeakSet<BrowserWindow>()
  private readonly observers = new Set<(sessionId: string, event: AcpSessionEvent) => void>()
  private readonly maxConcurrentSessions: number
  private readonly idleTimeoutMs: number
  private sweepTimer: ReturnType<typeof setInterval> | null = null
  private readonly onProcessExit: () => void

  constructor(options: AcpSessionManagerOptions = {}) {
    this.maxConcurrentSessions = Math.max(
      1,
      options.maxConcurrentSessions ?? DEFAULT_MAX_CONCURRENT_SESSIONS
    )
    this.idleTimeoutMs = Math.max(100, options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS)
    const sweepIntervalMs = options.idleSweepIntervalMs ?? DEFAULT_IDLE_SWEEP_INTERVAL_MS
    if (sweepIntervalMs > 0) {
      this.sweepTimer = setInterval(() => {
        void this.sweepIdleSessions()
      }, sweepIntervalMs)
      this.sweepTimer.unref()
    }
    this.onProcessExit = () => {
      this.disposeAllSync()
    }
    process.once('exit', this.onProcessExit)
  }

  setSessionTicketId(sessionId: string, ticketId: string | null | undefined): void {
    if (ticketId && ticketId.trim()) {
      this.ticketBindings.set(sessionId, ticketId.trim())
    } else {
      this.ticketBindings.delete(sessionId)
    }
  }

  getSessionTicketId(sessionId: string): string | undefined {
    return this.ticketBindings.get(sessionId)
  }

  private emitToWindow(owner: BrowserWindow, event: AcpSessionEvent): void {
    safeSendMessagePackToWindow(owner, IPC.ACP_EVENT, event)
  }

  private emit(session: ManagedSession, event: AcpSessionEvent): void {
    this.emitToWindow(session.owner, event)
    for (const observer of this.observers) {
      try {
        observer(session.id, event)
      } catch {
        // Keep desktop window event delivery isolated from remote observers.
      }
    }
  }

  onSessionEvent(observer: (sessionId: string, event: AcpSessionEvent) => void): () => void {
    this.observers.add(observer)
    return () => this.observers.delete(observer)
  }

  listShareableSessions(workspaceId?: string): AcpShareableSessionInfo[] {
    const out: AcpShareableSessionInfo[] = []
    for (const session of this.sessions.values()) {
      if (session.owner.isDestroyed()) continue
      if (workspaceId && session.workspaceId !== workspaceId) continue
      const ticketId = this.ticketBindings.get(session.id)
      out.push({
        id: session.id,
        agentId: session.agentId,
        workspaceId: session.workspaceId,
        ...(session.projectId ? { projectId: session.projectId } : {}),
        ...(ticketId ? { ticketId } : {}),
        cwd: session.cwd,
        status: session.status,
        lastActivityAt: session.lastActivityAt,
        pendingPermissionCount: session.pending.size,
        hibernated: false
      })
    }
    for (const record of this.hibernated.values()) {
      if (record.owner.isDestroyed()) continue
      if (workspaceId && record.input.workspaceId !== workspaceId) continue
      const ticketId = this.ticketBindings.get(record.id)
      out.push({
        id: record.id,
        agentId: record.input.agentId,
        workspaceId: record.input.workspaceId,
        ...(record.input.projectId ? { projectId: record.input.projectId } : {}),
        ...(ticketId ? { ticketId } : {}),
        cwd: record.input.cwd,
        status: 'hibernated',
        lastActivityAt: record.hibernatedAt,
        pendingPermissionCount: 0,
        hibernated: true
      })
    }
    return out.sort((a, b) => b.lastActivityAt - a.lastActivityAt)
  }

  private setStatus(session: ManagedSession, status: AcpSessionStatus, reason?: string): void {
    session.status = status
    session.lastActivityAt = Date.now()
    this.emit(session, {
      type: 'acp:status',
      sessionId: session.id,
      status,
      ...(reason ? { reason } : {})
    })
  }

  private attachWindowCleanup(owner: BrowserWindow): void {
    if (this.watchedWindows.has(owner) || typeof owner.once !== 'function') return
    this.watchedWindows.add(owner)
    owner.once('closed', () => {
      void this.closeSessionsForWindow(owner)
    })
  }

  private async closeSessionsForWindow(owner: BrowserWindow): Promise<void> {
    const activeIds = [...this.sessions.values()]
      .filter((session) => session.owner === owner)
      .map((session) => session.id)
    const hibernatedIds = [...this.hibernated.values()]
      .filter((record) => record.owner === owner)
      .map((record) => record.id)
    await Promise.allSettled([...activeIds, ...hibernatedIds].map((id) => this.close(id)))
  }

  private async ensureCapacity(): Promise<void> {
    if (this.sessions.size < this.maxConcurrentSessions) return
    const idleCandidate = [...this.sessions.values()]
      .filter((session) => session.status === 'ready')
      .sort((a, b) => a.lastActivityAt - b.lastActivityAt)[0]
    if (!idleCandidate) {
      throw new Error('Maximum concurrent ACP sessions reached')
    }
    await this.hibernate(idleCandidate.id, 'capacity_evicted')
  }

  private async spawnAndInitializeSession(
    id: string,
    input: AcpCreateSessionInput,
    owner: BrowserWindow
  ): Promise<void> {
    if (!input || typeof input.cwd !== 'string' || !isAbsolute(input.cwd)) {
      throw new Error('ACP working directory must be an absolute path')
    }
    const canonicalCwd = await realpath(input.cwd)
    if (!(await stat(canonicalCwd)).isDirectory()) {
      throw new Error('ACP working directory must be a folder')
    }
    const entry = loadAgentCatalog().find(
      (candidate) => candidate.id === input.agentId && candidate.acp
    )
    if (!entry?.acp) throw new Error('Agent does not support ACP')
    const scan = await readAgentScanCache()
    const detected = scan?.entries[entry.id]
    if (!detected?.found || !detected.executablePath) {
      throw new Error('Agent executable is unavailable')
    }
    if (detected.acpAvailable === false) {
      throw new Error('Installed agent version does not support ACP')
    }
    if (!owner || owner.isDestroyed()) throw new Error('ACP owner window is unavailable')
    if (!input.workspaceId || getRegisteredWindowWorkspace(owner) !== input.workspaceId) {
      throw new Error('ACP workspace is not registered to the requesting window')
    }
    if (input.projectId && !(await getProject(input.projectId, input.workspaceId))) {
      throw new Error('ACP project is not available in the selected workspace')
    }

    await this.ensureCapacity()

    const command = entry.acp.mode === 'native' ? detected.executablePath : 'npx'
    const args = [...entry.acp.args]
    const env = buildShellEnvironment()
    const mcpServers = await getAcpMcpServerConfigs(input.mcpServerIds ?? [], input.projectId)
    if (input.providerId || input.modelId) {
      if (!input.providerId || !input.modelId || !entry.providerMapping) {
        throw new Error('Selected model cannot be mapped to this external agent')
      }
      const resolved = resolveMainProviderModel(input.providerId, input.modelId)
      if (!resolved) throw new Error('Selected provider model is unavailable')
      const secret = await resolveMainProviderSecret(resolved.provider.id, resolved.provider.apiKey)
      if (!secret) throw new Error('Selected provider credential is unavailable')
      for (const key of entry.providerMapping.apiKeyEnv) env[key] = secret
      if (entry.providerMapping.baseUrlEnv && resolved.provider.baseUrl) {
        env[entry.providerMapping.baseUrlEnv] = resolved.provider.baseUrl
      }
      if (entry.providerMapping.modelEnv) env[entry.providerMapping.modelEnv] = resolved.model.id
    }
    const mcpConfigPath =
      mcpServers.length && entry.capabilities.supportsMcpConfig && entry.capabilities.mcpConfigFlag
        ? await materializeAcpMcpConfig(app.getPath('userData'), id, mcpServers)
        : undefined
    if (mcpConfigPath && entry.capabilities.mcpConfigFlag) {
      args.push(entry.capabilities.mcpConfigFlag, mcpConfigPath)
    }

    const child = spawn(command, args, {
      cwd: canonicalCwd,
      env,
      shell: false,
      detached: process.platform !== 'win32',
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    try {
      await new Promise<void>((resolve, reject) => {
        child.once('spawn', resolve)
        child.once('error', reject)
      })
    } catch (error) {
      await removeAcpMcpConfig(mcpConfigPath)
      throw error
    }

    const logLines: string[] = []
    this.logs.set(id, logLines)
    const log = (line: string): void => {
      logLines.push(line)
      if (logLines.length > 100) logLines.shift()
    }
    child.stderr.on('data', (chunk: Buffer) => log(chunk.toString('utf8').slice(0, 1000)))
    const stream = ndJsonStream(
      Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
      Readable.toWeb(sanitizeNdjson(child.stdout, log)) as ReadableStream<Uint8Array>
    )
    const pending = new Map<string, Deferred<AcpPermissionDecision>>()
    const permissionRequests = new Map<string, string>()
    let managed!: ManagedSession
    const client = new ClientApp({ name: 'Ola' })
    client.onNotification('session/update', ({ params }) => {
      if (!managed || params.sessionId !== managed.acpSessionId) return
      managed.lastActivityAt = Date.now()
      const update = params.update
      if (
        update.sessionUpdate === 'agent_message_chunk' ||
        update.sessionUpdate === 'agent_thought_chunk'
      ) {
        const text = textContent(update.content)
        if (text)
          this.emit(managed, {
            type: 'acp:delta',
            sessionId: managed.id,
            messageId: update.messageId ?? randomUUID(),
            channel: update.sessionUpdate === 'agent_thought_chunk' ? 'thought' : 'text',
            text
          })
      } else if (
        update.sessionUpdate === 'tool_call' ||
        update.sessionUpdate === 'tool_call_update'
      ) {
        const call = update as typeof update & {
          toolCallId: string
          name?: string
          title?: string
          status?: string
          rawInput?: unknown
          locations?: Array<{ path: string }>
        }
        const status =
          call.status === 'completed'
            ? 'completed'
            : call.status === 'failed'
              ? 'failed'
              : 'running'
        this.emit(managed, {
          type: 'acp:tool_call',
          sessionId: managed.id,
          callId: call.toolCallId,
          name: call.name || call.title || 'Tool call',
          category: normalizeAcpToolCall(managed.dialectId, call),
          status,
          ...(typeof call.rawInput === 'string'
            ? { inputSummary: call.rawInput.slice(0, 500) }
            : {}),
          ...(call.locations ? { diffPaths: call.locations.map((location) => location.path) } : {})
        })
      } else if (update.sessionUpdate === 'usage_update') {
        const usageUpdate = update as typeof update & {
          used?: number
          cost?: { amount?: number; currency?: string } | null
        }
        managed.latestUsage = mergeAcpUsageSnapshot(
          managed.latestUsage,
          normalizeAcpUsage(managed.dialectId, update)
        )
        if (typeof usageUpdate.used === 'number' && Number.isFinite(usageUpdate.used)) {
          managed.latestContextTokens = Math.max(0, Math.floor(usageUpdate.used))
        }
        if (
          usageUpdate.cost?.currency === 'USD' &&
          typeof usageUpdate.cost.amount === 'number' &&
          Number.isFinite(usageUpdate.cost.amount)
        ) {
          managed.latestCostUsd = Math.max(0, usageUpdate.cost.amount)
        }
        this.emit(managed, {
          type: 'acp:usage',
          sessionId: managed.id,
          usage: managed.latestUsage
        })
      }
    })
    client.onRequest('session/request_permission', async ({ params }) => {
      if (!managed || params.sessionId !== managed.acpSessionId) {
        return { outcome: { outcome: 'cancelled' } }
      }
      managed.lastActivityAt = Date.now()
      if (input.permissionMode === 'full-access') {
        const allow = params.options.find(
          (option) => option.kind === 'allow_once' || option.kind === 'allow_always'
        )
        if (allow) return { outcome: { outcome: 'selected', optionId: allow.optionId } }
      }
      const requestId = randomUUID()
      const item = deferred<AcpPermissionDecision>()
      pending.set(requestId, item)
      permissionRequests.set(requestId, params.sessionId)
      this.setStatus(managed, 'waiting_permission')
      const request: AcpPermissionRequest = {
        requestId,
        sessionId: managed.id,
        toolName: params.toolCall.name ?? 'tool',
        title: params.toolCall.title ?? params.toolCall.name ?? 'Permission required',
        rawInput:
          params.toolCall.rawInput && typeof params.toolCall.rawInput === 'object'
            ? (params.toolCall.rawInput as Record<string, unknown>)
            : undefined,
        options: params.options.map((option) => ({
          optionId: option.optionId,
          label: option.name,
          kind: option.kind
        }))
      }
      this.emit(managed, { type: 'acp:permission_request', sessionId: managed.id, request })
      const decision = await item.promise
      this.setStatus(managed, 'running')
      const selected = params.options.find((option) => option.kind === decision)
      return selected
        ? { outcome: { outcome: 'selected', optionId: selected.optionId } }
        : { outcome: { outcome: 'cancelled' } }
    })

    const connection = client.connect(stream)
    const session: ManagedSession = {
      id,
      acpSessionId: '',
      cwd: canonicalCwd,
      agentId: entry.id,
      dialectId: entry.acp.dialectId as AcpDialectId,
      input: { ...input, cwd: canonicalCwd },
      child,
      connection,
      owner,
      status: 'starting',
      lastActivityAt: Date.now(),
      pending,
      permissionRequests,
      workspaceId: input.workspaceId,
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.providerId ? { providerId: input.providerId } : {}),
      ...(input.modelId ? { modelId: input.modelId } : {}),
      ...(mcpConfigPath ? { mcpConfigPath } : {})
    }
    managed = session
    this.sessions.set(id, session)
    this.attachWindowCleanup(owner)

    child.once('exit', (code, signal) => {
      for (const item of pending.values()) item.resolve('reject_once')
      pending.clear()
      permissionRequests.clear()
      if (session.status !== 'closed' && session.status !== 'hibernated') {
        this.setStatus(session, 'disconnected', `exit=${code ?? signal ?? 'unknown'}`)
      }
      connection.close()
      void removeAcpMcpConfig(session.mcpConfigPath)
    })

    try {
      await connection.agent.request(
        'initialize',
        {
          protocolVersion: 1,
          clientInfo: { name: 'Ola', version: app.getVersion() },
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }
        },
        { cancellationSignal: AbortSignal.timeout(15_000), stopWaitingOnCancel: true }
      )
      const sessionOptions = {
        cancellationSignal: AbortSignal.timeout(30_000),
        stopWaitingOnCancel: true
      }
      const response =
        input.resumeSessionId && entry.capabilities.supportsResume
          ? await connection.agent.request(
              'session/resume',
              {
                sessionId: input.resumeSessionId,
                cwd: canonicalCwd,
                mcpServers: (mcpConfigPath ? [] : mcpServers) as never
              },
              sessionOptions
            )
          : await connection.agent.request(
              'session/new',
              { cwd: canonicalCwd, mcpServers: (mcpConfigPath ? [] : mcpServers) as never },
              sessionOptions
            )
      session.acpSessionId =
        input.resumeSessionId && entry.capabilities.supportsResume
          ? input.resumeSessionId
          : 'sessionId' in response && typeof response.sessionId === 'string'
            ? response.sessionId
            : ''
      if (!session.acpSessionId) throw new Error('ACP agent returned no session id')
      const mappedMode = input.permissionMode
        ? entry.acp.permissionModes?.[input.permissionMode]
        : undefined
      if (mappedMode) {
        try {
          await connection.agent.request(
            'session/set_mode',
            { sessionId: session.acpSessionId, modeId: mappedMode },
            { cancellationSignal: AbortSignal.timeout(10_000), stopWaitingOnCancel: true }
          )
        } catch (modeError) {
          log(
            `session/set_mode(${mappedMode}) skipped: ${modeError instanceof Error ? modeError.message : String(modeError)}`
          )
        }
      }
      this.setStatus(session, 'ready')
    } catch (error) {
      await this.close(id)
      throw error
    }
  }

  async create(
    input: AcpCreateSessionInput,
    ipcEvent: IpcMainInvokeEvent
  ): Promise<{ sessionId: string }> {
    const owner = BrowserWindow.fromWebContents(ipcEvent.sender)
    if (!owner || owner.isDestroyed()) throw new Error('ACP owner window is unavailable')
    const id = randomUUID()
    await this.spawnAndInitializeSession(id, input, owner)
    return { sessionId: id }
  }

  private async wakeHibernatedSession(id: string): Promise<ManagedSession> {
    const record = this.hibernated.get(id)
    if (!record) throw new Error('ACP session is unavailable')
    if (record.owner.isDestroyed()) {
      this.hibernated.delete(id)
      throw new Error('ACP owner window is unavailable')
    }
    this.hibernated.delete(id)
    try {
      await this.spawnAndInitializeSession(
        id,
        { ...record.input, resumeSessionId: record.acpSessionId },
        record.owner
      )
      return this.requireSession(id)
    } catch (error) {
      this.hibernated.set(id, record)
      throw error
    }
  }

  async prompt(id: string, prompt: string): Promise<{ success: boolean }> {
    if (!prompt.trim()) throw new Error('Prompt must not be empty')
    const session = this.sessions.has(id)
      ? this.requireSession(id)
      : await this.wakeHibernatedSession(id)
    if (session.status !== 'ready') throw new Error('ACP session is busy')
    const startedAt = Date.now()
    session.lastActivityAt = startedAt
    session.latestUsage = undefined
    session.latestContextTokens = undefined
    session.latestCostUsd = undefined
    this.setStatus(session, 'running')
    try {
      const response = await session.connection.agent.request('session/prompt', {
        sessionId: session.acpSessionId,
        prompt: [{ type: 'text', text: prompt }]
      })
      this.emit(session, { type: 'acp:turn_done', sessionId: id, stopReason: response.stopReason })
      this.setStatus(session, 'ready')
      return { success: true }
    } catch (error) {
      this.setStatus(
        session,
        'disconnected',
        error instanceof Error ? error.message : 'prompt_failed'
      )
      throw error
    } finally {
      await this.persistUsage(session, startedAt).catch((error) =>
        console.warn('[ACP] Failed to persist external agent usage', error)
      )
    }
  }

  private async persistUsage(session: ManagedSession, startedAt: number): Promise<void> {
    const usage = session.latestUsage
    if (!usage) return
    const delta = acpUsageDelta(usage, session.persistedUsage)
    const reportedCost = session.latestCostUsd
    const costUsd =
      reportedCost === undefined
        ? undefined
        : session.persistedCostUsd !== undefined && reportedCost >= session.persistedCostUsd
          ? reportedCost - session.persistedCostUsd
          : reportedCost
    if (!Object.values(delta).some((value) => value > 0) && costUsd === undefined) return
    const finishedAt = Date.now()
    await addUsageEvent(
      buildExternalAcpUsageEvent({
        id: randomUUID(),
        workspaceId: session.workspaceId,
        projectId: session.projectId,
        sessionId: session.id,
        agentId: session.agentId,
        providerId: session.providerId,
        modelId: session.modelId,
        startedAt,
        finishedAt,
        contextTokens: session.latestContextTokens,
        usage: delta,
        totalCostUsd: costUsd
      })
    )
    session.persistedUsage = usage
    if (reportedCost !== undefined) session.persistedCostUsd = reportedCost
    // The event is durable at this point, so a status row in this or any other window of the
    // workspace may merge one refresh. Nothing is emitted while the write is still in flight.
    emitUsageSessionRecorded(
      { workspaceId: session.workspaceId, sessionId: session.id },
      safeSendMessagePackToWorkspaceWindows
    )
  }

  async cancel(id: string): Promise<{ success: boolean }> {
    const session = this.requireSession(id)
    this.setStatus(session, 'cancelling')
    await session.connection.agent.notify('session/cancel', { sessionId: session.acpSessionId })
    return { success: true }
  }

  respond(id: string, requestId: string, decision: AcpPermissionDecision): { success: boolean } {
    const session = this.requireSession(id)
    session.lastActivityAt = Date.now()
    if (!session.permissionRequests.has(requestId))
      throw new Error('Permission request does not belong to this session')
    const deferred = session.pending.get(requestId)
    if (!deferred) throw new Error('Permission request is no longer pending')
    session.pending.delete(requestId)
    session.permissionRequests.delete(requestId)
    deferred.resolve(decision)
    return { success: true }
  }

  /**
   * Hibernate an idle ACP session by terminating its child process tree while retaining
   * its `acpSessionId` and creation config so a future `prompt()` can transparently cold-resume it.
   */
  async hibernate(id: string, reason = 'idle_timeout'): Promise<{ success: boolean }> {
    const session = this.sessions.get(id)
    if (!session) return { success: true }
    if (session.status !== 'ready') {
      throw new Error('Only idle ACP sessions can be hibernated')
    }
    this.hibernated.set(id, {
      id: session.id,
      input: session.input,
      acpSessionId: session.acpSessionId,
      owner: session.owner,
      hibernatedAt: Date.now()
    })
    this.setStatus(session, 'hibernated', reason)
    await this.teardownManagedProcess(session)
    this.sessions.delete(id)
    this.logs.delete(id)
    return { success: true }
  }

  /** Hibernate any idle (`ready`) sessions whose inactivity exceeds `idleTimeoutMs`. */
  async sweepIdleSessions(now = Date.now()): Promise<string[]> {
    const expiredIds = [...this.sessions.values()]
      .filter(
        (session) =>
          session.status === 'ready' && now - session.lastActivityAt >= this.idleTimeoutMs
      )
      .map((session) => session.id)
    const hibernatedIds: string[] = []
    for (const id of expiredIds) {
      try {
        await this.hibernate(id, 'idle_timeout')
        hibernatedIds.push(id)
      } catch {
        // Ignore sessions that transitioned to busy before sweep executed.
      }
    }
    return hibernatedIds
  }

  private async teardownManagedProcess(session: ManagedSession): Promise<void> {
    for (const item of session.pending.values()) item.resolve('reject_once')
    session.pending.clear()
    session.permissionRequests.clear()
    if (session.acpSessionId) {
      await session.connection.agent
        .request(
          'session/close',
          { sessionId: session.acpSessionId },
          { cancellationSignal: AbortSignal.timeout(1_500), stopWaitingOnCancel: true }
        )
        .catch(() => undefined)
    }
    session.connection.close()
    killProcessTree(session.child, 'SIGTERM')
    await removeAcpMcpConfig(session.mcpConfigPath)
    const timer = setTimeout(() => killProcessTree(session.child, 'SIGKILL'), 2_000)
    timer.unref()
  }

  async close(id: string): Promise<{ success: boolean }> {
    const hibernated = this.hibernated.get(id)
    if (hibernated) {
      this.hibernated.delete(id)
      this.emitToWindow(hibernated.owner, {
        type: 'acp:status',
        sessionId: id,
        status: 'closed'
      })
      return { success: true }
    }
    const session = this.sessions.get(id)
    if (!session) return { success: true }
    session.status = 'closed'
    await this.teardownManagedProcess(session)
    this.setStatus(session, 'closed')
    this.sessions.delete(id)
    this.logs.delete(id)
    return { success: true }
  }

  /** Synchronously force-kill all active ACP child process trees (used on process exit). */
  disposeAllSync(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer)
      this.sweepTimer = null
    }
    for (const session of this.sessions.values()) {
      for (const item of session.pending.values()) item.resolve('reject_once')
      session.pending.clear()
      session.permissionRequests.clear()
      try {
        session.connection.close()
      } catch {
        // Ignore already-closed transport during shutdown.
      }
      killProcessTree(session.child, 'SIGKILL', true)
    }
    this.sessions.clear()
    this.hibernated.clear()
    this.logs.clear()
  }

  async disposeAll(): Promise<void> {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer)
      this.sweepTimer = null
    }
    process.off('exit', this.onProcessExit)
    const allIds = [...new Set([...this.sessions.keys(), ...this.hibernated.keys()])]
    await Promise.all(allIds.map((id) => this.close(id)))
  }

  getGovernanceSnapshot(): { activeCount: number; hibernatedCount: number } {
    return {
      activeCount: this.sessions.size,
      hibernatedCount: this.hibernated.size
    }
  }

  private requireSession(id: string): ManagedSession {
    const session = this.sessions.get(id)
    if (!session) throw new Error('ACP session is unavailable')
    if (session.owner.isDestroyed()) throw new Error('ACP owner window is unavailable')
    return session
  }

  assertOwner(id: string, ipcEvent: IpcMainInvokeEvent): void {
    const active = this.sessions.get(id)
    if (active) {
      if (active.owner.isDestroyed()) throw new Error('ACP owner window is unavailable')
      if (active.owner.webContents !== ipcEvent.sender)
        throw new Error('ACP session owner mismatch')
      return
    }
    const hibernated = this.hibernated.get(id)
    if (!hibernated) throw new Error('ACP session is unavailable')
    if (hibernated.owner.isDestroyed()) throw new Error('ACP owner window is unavailable')
    if (hibernated.owner.webContents !== ipcEvent.sender)
      throw new Error('ACP session owner mismatch')
  }
}

export const acpSessionManager = new AcpSessionManager()
