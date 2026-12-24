import { execFile } from 'node:child_process'
import { createHash, createPrivateKey, randomUUID, sign } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import WebSocket from 'ws'
import { createSmartDeviceBridge } from './device-bridge'
import {
  createLocalWorkspaceAdapter,
  RemoteRpcDispatcher,
  trimSnapshotEntries,
  type AcpAdapter,
  type AcpUpdateEvent
} from '../../main/remote/rpc-dispatcher'
import { createDesktopAgentGateway } from '../../main/remote/agents/create-desktop-agent-gateway'
import { TerminalSessionManager } from '../../main/terminal/terminal-session-manager'
import { signalingUrlForApi } from '../../shared/remote-control'
import {
  REMOTE_HOST_CAPABILITIES,
  type RemoteAcpApproval,
  type RemoteAcpSessionSummary,
  type RemoteAcpSnapshot,
  type RemoteTerminalSummary
} from '../../shared/remote-terminal-protocol'
import type { RuntimeTextMessage } from '../../shared/runtime/contracts'
import { createAgentExecutor } from '../core/agent'
import { ProtocolAdapter } from '../providers/protocol-adapter'
import { LocalModelTransport } from '../providers/transport'
import { createLocalCreateFileTool } from '../tools/local-create-file'
import { createLocalFindFilesTool, createLocalGlobFilesTool } from '../tools/local-find-files'
import { createLocalGitStatusTool } from '../tools/local-git-status'
import { createLocalListDirectoryTool } from '../tools/local-list-directory'
import { createLocalReadFileTool } from '../tools/local-read-file'
import { createLocalShellCommandTool } from '../tools/local-shell-command'
import { createLocalWriteFileTool } from '../tools/local-write-file'
import { ToolExecutor } from '../tools/tool-executor'
import {
  ensureCliIdentity,
  ManagedGatewayResolver,
  normalizeServerUrl,
  readCliAuthState,
  writeCliAuthState
} from './cli-auth'

interface CliAcpSessionState {
  sessionId: string
  title: string
  status: RemoteAcpSnapshot['status']
  seq: number
  updatedAt: number
  entries: RemoteAcpSnapshot['entries']
  history: RuntimeTextMessage[]
  pendingApproval: RemoteAcpApproval | null
  abortController: AbortController | null
}

type PersistedCliAcpSession = {
  sessionId: string
  title: string
  updatedAt: number
  entries: RemoteAcpSnapshot['entries']
  history: RuntimeTextMessage[]
}

const CLI_ACP_SESSIONS_FILE = 'cli-acp-sessions.json'
const execFileAsync = promisify(execFile)

function extractDbMessageEntries(
  rawContent: string,
  rawRole: string,
  id: string,
  timestamp: number
): RemoteAcpSnapshot['entries'] {
  if (rawRole === 'system') return []
  const trimmed = rawContent.trim()
  if (!trimmed) return []
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (typeof parsed === 'string') {
      const clean = parsed.trim()
      if (!clean || clean.startsWith('<system-reminder>')) return []
      return [{ id, role: rawRole === 'user' ? 'user' : 'assistant', text: clean, timestamp }]
    }
    if (Array.isArray(parsed)) {
      const textParts: string[] = []
      const toolEntries: RemoteAcpSnapshot['entries'] = []
      for (const item of parsed) {
        if (!item || typeof item !== 'object') {
          if (typeof item === 'string' && item.trim()) textParts.push(item.trim())
          continue
        }
        const rec = item as Record<string, unknown>
        if (rec.type === 'thinking' || rec.type === 'tool_result') continue
        if (rec.type === 'tool_use' && typeof rec.name === 'string') {
          toolEntries.push({
            id: `${id}-tool-${toolEntries.length}`,
            role: 'tool',
            text: `[tool] ${rec.name}`,
            timestamp
          })
          continue
        }
        if (typeof rec.text === 'string' && rec.text.trim()) {
          textParts.push(rec.text.trim())
        } else if (typeof rec.content === 'string' && rec.content.trim()) {
          textParts.push(rec.content.trim())
        }
      }
      const out = [...toolEntries]
      if (textParts.length > 0) {
        out.push({
          id,
          role: rawRole === 'user' ? 'user' : 'assistant',
          text: textParts.join('\n\n'),
          timestamp
        })
      }
      return out
    }
    if (parsed && typeof parsed === 'object') {
      const rec = parsed as Record<string, unknown>
      if (typeof rec.text === 'string' && rec.text.trim()) {
        return [
          { id, role: rawRole === 'user' ? 'user' : 'assistant', text: rec.text.trim(), timestamp }
        ]
      }
    }
  } catch {
    // Plain markdown/text string
  }
  if (trimmed.startsWith('<system-reminder>')) return []
  return [{ id, role: rawRole === 'user' ? 'user' : 'assistant', text: trimmed, timestamp }]
}

function sqlStringLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

function deriveSessionTitle(text: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim()
  if (!normalized) return 'Ola CLI Agent'
  return normalized.length > 36 ? `${normalized.slice(0, 33)}...` : normalized
}

function summarizeSessionPreview(entries: RemoteAcpSnapshot['entries']): string | undefined {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i]
    if (entry.role === 'tool') continue
    const normalized = entry.text.replace(/\s+/g, ' ').trim()
    if (!normalized) continue
    return normalized.length > 80 ? `${normalized.slice(0, 77)}...` : normalized
  }
  return undefined
}

function createCliAcpAdapter(dataDirectory: string, cwd: string): AcpAdapter {
  const sessions = new Map<string, CliAcpSessionState>()
  const sessionsFilePath = join(dataDirectory, CLI_ACP_SESSIONS_FILE)
  const pendingApprovals = new Map<
    string,
    { sessionId: string; resolve: (decision: { approved: boolean; reason?: string }) => void }
  >()
  const updateListeners = new Set<(update: AcpUpdateEvent) => void>()

  try {
    const raw = readFileSync(sessionsFilePath, 'utf8')
    const parsed = JSON.parse(raw) as PersistedCliAcpSession[]
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (!item || typeof item.sessionId !== 'string' || !item.sessionId.trim()) continue
        const entries = Array.isArray(item.entries) ? item.entries.slice(-200) : []
        const history = Array.isArray(item.history) ? item.history.slice(-60) : []
        sessions.set(item.sessionId, {
          sessionId: item.sessionId,
          title: typeof item.title === 'string' && item.title.trim() ? item.title : 'Ola CLI Agent',
          status: 'idle',
          seq: entries.length,
          updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : Date.now(),
          entries,
          history,
          pendingApproval: null,
          abortController: null
        })
      }
    }
  } catch {
    // No persisted sessions yet or malformed file; start cleanly.
  }

  const persistSessions = (): void => {
    try {
      mkdirSync(dataDirectory, { recursive: true })
      const payload: PersistedCliAcpSession[] = [...sessions.values()]
        .filter((s) => s.entries.length > 0 || s.sessionId === 'default')
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 50)
        .map((s) => ({
          sessionId: s.sessionId,
          title: s.title,
          updatedAt: s.updatedAt,
          entries: s.entries.slice(-200),
          history: s.history.slice(-60)
        }))
      const tmpPath = `${sessionsFilePath}.${randomUUID()}.tmp`
      writeFileSync(tmpPath, JSON.stringify(payload), 'utf8')
      renameSync(tmpPath, sessionsFilePath)
    } catch {
      // Persistence failure should not interrupt live remote execution.
    }
  }

  const getOrCreateSession = (sessionId = 'default'): CliAcpSessionState => {
    const existing = sessions.get(sessionId)
    if (existing) return existing
    const created: CliAcpSessionState = {
      sessionId,
      title: sessionId === 'default' ? 'Ola CLI Agent' : `Session ${sessionId.slice(0, 8)}`,
      status: 'idle',
      seq: 0,
      updatedAt: Date.now(),
      entries: [],
      history: [],
      pendingApproval: null,
      abortController: null
    }
    sessions.set(sessionId, created)
    return created
  }

  const emitUpdate = (state: CliAcpSessionState, text: string): void => {
    state.seq += 1
    state.updatedAt = Date.now()
    const update: AcpUpdateEvent = {
      sessionId: state.sessionId,
      seq: state.seq,
      text,
      status: state.status,
      pendingApproval: state.pendingApproval
    }
    updateListeners.forEach((listener) => listener(update))
  }

  const pushEntry = (
    state: CliAcpSessionState,
    role: RemoteAcpSnapshot['entries'][number]['role'],
    text: string
  ): void => {
    const now = Date.now()
    state.updatedAt = now
    state.entries.push({
      id: randomUUID(),
      role,
      text,
      timestamp: now
    })
    if (state.entries.length > 200) {
      state.entries.splice(0, state.entries.length - 200)
    }
  }

  const resolveTransport = async (
    sessionId: string
  ): Promise<{ transport: LocalModelTransport; workspaceId: string; modelId: string }> => {
    const deepseekKey = process.env.DEEPSEEK_API_KEY?.trim()
    const usingDeepSeek =
      !process.env.OLA_BASE_URL?.trim() &&
      !process.env.OPENAI_BASE_URL?.trim() &&
      Boolean(deepseekKey)
    const explicitBaseUrl =
      process.env.OLA_BASE_URL?.trim() ??
      process.env.OPENAI_BASE_URL?.trim() ??
      (deepseekKey ? 'https://api.deepseek.com/v1' : undefined)
    const explicitModel =
      process.env.OLA_MODEL?.trim() ??
      process.env.OPENAI_MODEL?.trim() ??
      (deepseekKey ? process.env.DEEPSEEK_MODEL?.trim() || 'deepseek-chat' : undefined)
    const explicitKey = usingDeepSeek
      ? deepseekKey
      : (process.env.OLA_API_KEY?.trim() ?? process.env.OPENAI_API_KEY?.trim() ?? deepseekKey)

    if (explicitBaseUrl && explicitModel) {
      return {
        workspaceId: 'local-personal',
        modelId: explicitModel,
        transport: new LocalModelTransport(async () => ({
          baseUrl: explicitBaseUrl,
          model: explicitModel,
          apiKey: explicitKey,
          protocol: 'openai-chat'
        }))
      }
    }

    const authState = await readCliAuthState(dataDirectory)
    if (!authState) {
      throw new Error('No Ola CLI credentials found. Run `ola login` or set DEEPSEEK_API_KEY.')
    }
    const workspaceId = authState.defaultWorkspaceId ?? 'local-personal'
    const resourceId = authState.defaultModelResourceId
    const modelName = authState.defaultModelName ?? resourceId ?? ''
    if (!resourceId && !modelName) {
      throw new Error('No model selected. Run `ola model use <id>` or set DEEPSEEK_API_KEY.')
    }
    const resolver = new ManagedGatewayResolver(authState)
    return {
      workspaceId,
      modelId: modelName,
      transport: new LocalModelTransport(async () =>
        resolver.resolveTarget({
          workspaceId,
          resourceId,
          modelName,
          sessionId
        })
      )
    }
  }

  const runPrompt = async (state: CliAcpSessionState, text: string): Promise<void> => {
    state.abortController?.abort()
    const abortController = new AbortController()
    state.abortController = abortController
    state.status = 'working'
    state.pendingApproval = null
    if (state.title === 'Ola CLI Agent' || state.title.startsWith('Session ')) {
      state.title = deriveSessionTitle(text)
    }
    pushEntry(state, 'user', text)
    persistSessions()
    emitUpdate(state, '')

    try {
      const { transport, workspaceId, modelId } = await resolveTransport(state.sessionId)
      const adapter = new ProtocolAdapter(transport)
      const definitions = [
        createLocalReadFileTool(cwd),
        createLocalListDirectoryTool(cwd),
        createLocalFindFilesTool(cwd),
        createLocalGlobFilesTool(cwd),
        createLocalGitStatusTool(cwd),
        createLocalCreateFileTool(cwd),
        createLocalWriteFileTool(cwd),
        createLocalShellCommandTool(cwd)
      ]
      const tools = new ToolExecutor(definitions, async (tool, input, context, call) => {
        if (tool.effect === 'read') return true
        if (!context.requestInteraction) return false
        const response = (await context.requestInteraction({
          interactionId: `tool-approval:${call.id}`,
          kind: 'tool-approval',
          payload: { id: call.id, name: tool.name, input },
          version: '1'
        })) as { approved?: boolean } | undefined
        return response?.approved === true
      })
      const executor = createAgentExecutor(adapter, tools)
      const runId = randomUUID()
      let assistantText = ''

      await executor(
        {
          runId,
          requestId: runId,
          traceId: runId,
          taskId: runId,
          workspaceId,
          sessionId: state.sessionId,
          environmentId: 'local',
          prompt: text,
          history: [...state.history],
          unattended: false,
          modelSource: { kind: 'local', providerId: 'ola-cli', modelId }
        },
        {
          signal: abortController.signal,
          emit: async (type, payload) => {
            const data =
              payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
            if (type === 'message.delta' && typeof data.text === 'string') {
              assistantText += data.text
              state.status = 'working'
              emitUpdate(state, data.text)
            } else if (type === 'tool.generated' && typeof data.name === 'string') {
              pushEntry(state, 'tool', `[tool] ${data.name}`)
              emitUpdate(state, `\n[tool] ${data.name}\n`)
            }
          },
          requestInteraction: async (interaction) => {
            const payload =
              interaction.payload && typeof interaction.payload === 'object'
                ? (interaction.payload as Record<string, unknown>)
                : {}
            const toolName = typeof payload.name === 'string' ? payload.name : interaction.kind
            let summary = toolName
            if (payload.input && typeof payload.input === 'object') {
              try {
                const json = JSON.stringify(payload.input)
                summary = json.length > 240 ? `${json.slice(0, 237)}...` : json
              } catch {
                summary = toolName
              }
            }
            const requestId = interaction.interactionId || randomUUID()
            state.status = 'waiting_approval'
            state.pendingApproval = { requestId, toolName, summary }
            pushEntry(state, 'approval', `${toolName}: ${summary}`)
            emitUpdate(state, `\n[approval required] ${toolName}: ${summary}\n`)
            return await new Promise<{ approved: boolean; reason?: string }>((resolve) => {
              const onAbort = (): void => {
                pendingApprovals.delete(requestId)
                resolve({ approved: false, reason: 'Cancelled' })
              }
              abortController.signal.addEventListener('abort', onAbort, { once: true })
              pendingApprovals.set(requestId, {
                sessionId: state.sessionId,
                resolve: (decision) => {
                  abortController.signal.removeEventListener('abort', onAbort)
                  resolve(decision)
                }
              })
            })
          }
        }
      )

      state.history.push({ role: 'user', text })
      if (assistantText) {
        state.history.push({ role: 'assistant', text: assistantText, toolCalls: [] })
        pushEntry(state, 'assistant', assistantText)
      }
      state.pendingApproval = null
      state.status = 'idle'
      persistSessions()
      emitUpdate(state, '')
    } catch (error) {
      state.pendingApproval = null
      if (abortController.signal.aborted) {
        state.status = 'idle'
        persistSessions()
        emitUpdate(state, '\n[cancelled]\n')
      } else {
        const message = error instanceof Error ? error.message : String(error)
        state.status = 'error'
        pushEntry(state, 'assistant', `[error] ${message}`)
        persistSessions()
        emitUpdate(state, `\n[error] ${message}\n`)
      }
    } finally {
      if (state.abortController === abortController) {
        state.abortController = null
      }
    }
  }

  const dbPath = join(dataDirectory, 'data.db')

  const queryLocalDbJson = async <T>(sql: string): Promise<T[]> => {
    if (!existsSync(dbPath)) return []
    try {
      const { stdout } = await execFileAsync('sqlite3', ['-json', '-readonly', dbPath, sql], {
        maxBuffer: 32 * 1024 * 1024
      })
      const trimmed = stdout.trim()
      if (!trimmed) return []
      const parsed = JSON.parse(trimmed)
      return Array.isArray(parsed) ? (parsed as T[]) : []
    } catch {
      return []
    }
  }

  const hydrateCliSessionFromDb = async (state: CliAcpSessionState): Promise<void> => {
    if (state.sessionId === 'default' || state.entries.length > 0) return
    const rows = await queryLocalDbJson<{
      id: string
      role: string
      content: string
      created_at: number
    }>(
      `SELECT id, role, content, created_at FROM messages WHERE session_id = ${sqlStringLiteral(state.sessionId)} ORDER BY sort_order ASC LIMIT 200`
    )
    if (rows.length === 0) return
    for (const row of rows) {
      const parsedEntries = extractDbMessageEntries(
        row.content || '',
        row.role || 'assistant',
        row.id || randomUUID(),
        Number(row.created_at) || Date.now()
      )
      for (const entry of parsedEntries) {
        state.entries.push(entry)
        if (entry.role === 'user') {
          state.history.push({ role: 'user', text: entry.text })
        } else if (entry.role === 'assistant') {
          state.history.push({ role: 'assistant', text: entry.text, toolCalls: [] })
        }
      }
    }
    if (state.entries.length > 200) {
      state.entries.splice(0, state.entries.length - 200)
    }
    state.history = state.history.slice(-60)
    state.seq = state.entries.length
    const lastTs = state.entries[state.entries.length - 1]?.timestamp
    if (lastTs) state.updatedAt = lastTs
  }

  return {
    listSessions: async (): Promise<RemoteAcpSessionSummary[]> => {
      const merged = new Map<string, RemoteAcpSessionSummary>()
      for (const s of sessions.values()) {
        merged.set(s.sessionId, {
          sessionId: s.sessionId,
          title: s.title,
          status: s.status,
          updatedAt: s.updatedAt,
          messageCount: s.entries.length,
          preview: summarizeSessionPreview(s.entries),
          workingFolder: cwd
        })
      }
      const dbRows = await queryLocalDbJson<{
        id: string
        title: string
        updated_at: number
        working_folder: string | null
        msg_count: number
      }>(
        `SELECT s.id, s.title, s.updated_at, s.working_folder, (SELECT COUNT(1) FROM messages m WHERE m.session_id = s.id AND m.role IN ('user','assistant')) AS msg_count FROM sessions s ORDER BY s.updated_at DESC LIMIT 40`
      )
      for (const row of dbRows) {
        if (!row.id) continue
        const existing = merged.get(row.id)
        const count = Number(row.msg_count) || 0
        if (!existing && count > 0) {
          merged.set(row.id, {
            sessionId: row.id,
            title: row.title || '历史对话',
            status: 'idle',
            updatedAt: Number(row.updated_at) || Date.now(),
            messageCount: count,
            workingFolder: row.working_folder
          })
        }
      }
      if (merged.size === 0) {
        const def = getOrCreateSession('default')
        merged.set(def.sessionId, {
          sessionId: def.sessionId,
          title: def.title,
          status: def.status,
          updatedAt: def.updatedAt,
          messageCount: 0,
          workingFolder: cwd
        })
      }
      return [...merged.values()].sort((a, b) => b.updatedAt - a.updatedAt)
    },
    getSnapshot: async (sessionId) => {
      const state = getOrCreateSession(sessionId || 'default')
      await hydrateCliSessionFromDb(state)
      return {
        sessionId: state.sessionId,
        title: state.title,
        status: state.status,
        seq: state.seq,
        entries: trimSnapshotEntries(state.entries),
        pendingApproval: state.pendingApproval
      }
    },
    prompt: async (sessionId, text) => {
      const state = getOrCreateSession(sessionId || 'default')
      await hydrateCliSessionFromDb(state)
      void runPrompt(state, text)
      return { sessionId: state.sessionId }
    },
    cancel: (sessionId) => {
      const state = sessions.get(sessionId || 'default')
      state?.abortController?.abort()
    },
    respond: (requestId, approved) => {
      const waiter = pendingApprovals.get(requestId)
      if (!waiter) throw new Error(`Approval request not found: ${requestId}`)
      pendingApprovals.delete(requestId)
      const state = sessions.get(waiter.sessionId)
      if (state) {
        state.pendingApproval = null
        state.status = 'working'
        emitUpdate(state, '')
      }
      waiter.resolve({ approved, reason: approved ? undefined : 'Denied by remote user' })
    },
    onUpdate: (listener) => {
      updateListeners.add(listener)
      return () => updateListeners.delete(listener)
    }
  }
}

export async function runCliDaemon(options: {
  dataDirectory: string
  cliVersion: string
}): Promise<void> {
  const auth = await readCliAuthState(options.dataDirectory)
  if (!auth) {
    throw new Error('Not logged in. Run `ola login` first.')
  }
  const identity = await ensureCliIdentity(options.dataDirectory)
  const platform =
    process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux'
  const baseUrl = normalizeServerUrl(auth.apiBaseUrl)
  const headers = (extra: Record<string, string> = {}): Record<string, string> => ({
    'content-type': 'application/json',
    authorization: `Bearer ${auth.accessToken}`,
    ...extra
  })

  const fetchSignalingToken = async (): Promise<string> => {
    const sigRes = await fetch(
      `${baseUrl}/api/devices/${encodeURIComponent(auth.deviceId)}/signaling-token`,
      { method: 'POST', headers: headers(), body: '{}' }
    )
    if (!sigRes.ok) throw new Error(`Failed to obtain CLI signaling token (${sigRes.status})`)
    const { token } = (await sigRes.json()) as { token: string }
    return token
  }

  const deviceToken = await fetchSignalingToken()
  const registration = {
    deviceId: auth.deviceId,
    platform,
    runtime: 'ola-cli',
    runtimeVersion: options.cliVersion,
    publicKey: identity.publicKey,
    capabilities: REMOTE_HOST_CAPABILITIES.map((id) => ({
      id,
      risk:
        id === 'task.execute' || id === 'terminal.attach'
          ? 'high'
          : id === 'mesh.event.receive'
            ? 'low'
            : 'medium',
      version: '1'
    }))
  }
  const digest = createHash('sha256').update(JSON.stringify(registration)).digest()
  const proof = sign(
    null,
    digest,
    createPrivateKey({ key: identity.privateKey, format: 'pem', type: 'pkcs8' })
  ).toString('base64url')
  const regRes = await fetch(`${baseUrl}/api/mesh/v1/nodes/register`, {
    method: 'POST',
    headers: headers({ 'x-ola-device-token': deviceToken }),
    body: JSON.stringify({ ...registration, proof })
  })
  if (!regRes.ok) throw new Error(`Failed to register CLI Mesh node (${regRes.status})`)
  const regBody = (await regRes.json()) as { node?: { nodeId?: string }; nodeId?: string }
  const nodeId = regBody.node?.nodeId ?? regBody.nodeId ?? auth.nodeId ?? auth.deviceId
  await writeCliAuthState(options.dataDirectory, { ...auth, nodeId })

  const deviceHeartbeat = async (): Promise<void> => {
    await fetch(`${baseUrl}/api/devices/${encodeURIComponent(auth.deviceId)}/heartbeat`, {
      method: 'POST',
      headers: headers(),
      body: '{}'
    }).catch(() => undefined)
  }
  const setRemoteAccessMode = async (mode: 'attended' | 'none'): Promise<void> => {
    try {
      const res = await fetch(
        `${baseUrl}/api/devices/${encodeURIComponent(auth.deviceId)}/remote-access`,
        {
          method: 'PUT',
          headers: headers(),
          body: JSON.stringify({ mode })
        }
      )
      if (!res.ok) {
        const text = await res.text().catch(() => '')
        console.warn(`[ola-cli] failed to set remote-access=${mode} (${res.status}): ${text}`)
      }
    } catch (error) {
      console.warn(
        `[ola-cli] failed to set remote-access=${mode}: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }

  await deviceHeartbeat()
  await setRemoteAccessMode('attended')

  const cwd = process.cwd()
  const terminalSessions = new TerminalSessionManager()
  const activePeers = new Map<string, string>()
  let currentSocket: WebSocket | null = null
  let stopping = false
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null

  const toSummary = (
    record: ReturnType<TerminalSessionManager['list']>[number]
  ): RemoteTerminalSummary => ({
    id: record.id,
    workspaceId: record.workspaceId,
    title: record.title,
    cwd: record.cwd,
    shell: record.shell,
    cols: record.cols,
    rows: record.rows,
    exited: record.exitCode !== undefined
  })

  let cachedControlPlanePublicKey: string | null = null
  let controlPlanePublicKeyInFlight: Promise<string | null> | null = null
  const ensureControlPlanePublicKey = async (): Promise<string | null> => {
    if (cachedControlPlanePublicKey) return cachedControlPlanePublicKey
    if (controlPlanePublicKeyInFlight) return controlPlanePublicKeyInFlight
    const pending = fetch(`${baseUrl}/api/mesh/v1/control-plane-key`, {
      method: 'GET',
      headers: { 'content-type': 'application/json' },
      signal: AbortSignal.timeout(5_000)
    })
      .then(async (res) => {
        if (!res.ok) return cachedControlPlanePublicKey
        const body = (await res.json()) as { publicKey?: unknown }
        if (typeof body.publicKey === 'string' && body.publicKey.trim()) {
          cachedControlPlanePublicKey = body.publicKey.trim()
        }
        return cachedControlPlanePublicKey
      })
      .catch(() => cachedControlPlanePublicKey)
      .finally(() => {
        if (controlPlanePublicKeyInFlight === pending) {
          controlPlanePublicKeyInFlight = null
        }
      })
    controlPlanePublicKeyInFlight = pending
    return pending
  }
  void ensureControlPlanePublicKey()

  const sendRpcFrame = (remoteSessionId: string, frame: unknown): void => {
    const peerId = activePeers.get(remoteSessionId)
    if (!peerId || !currentSocket || currentSocket.readyState !== WebSocket.OPEN) return
    currentSocket.send(
      JSON.stringify({
        type: 'rpc',
        to: peerId,
        sessionId: remoteSessionId,
        payload: frame
      })
    )
  }

  const cliAcpAdapter = createCliAcpAdapter(options.dataDirectory, cwd)
  const getCliProjects = async () => [
    { id: 'default', name: basename(cwd) || 'Workspace', rootPath: cwd }
  ]
  const agentGatewayBundle = createDesktopAgentGateway({
    getNodeId: () => nodeId,
    acpAdapter: cliAcpAdapter,
    getProjects: getCliProjects,
    send: sendRpcFrame,
    getControlPlanePublicKey: () => cachedControlPlanePublicKey,
    ensureVerificationKey: async () => {
      await ensureControlPlanePublicKey()
    },
    isRemoteAllowed: () => !stopping,
    onNotificationAck: async (notificationId) => {
      await fetch(
        `${baseUrl}/api/mesh/v1/agent-notifications/${encodeURIComponent(notificationId)}/ack`,
        {
          method: 'POST',
          headers: headers(),
          body: '{}',
          signal: AbortSignal.timeout(5_000)
        }
      ).catch(() => undefined)
    },
    publishNotification: async (payload) => {
      try {
        const signalingToken = await fetchSignalingToken()
        const res = await fetch(`${baseUrl}/api/mesh/v1/agent-notifications`, {
          method: 'POST',
          headers: headers({ 'x-ola-device-token': signalingToken }),
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(8_000)
        })
        if (res.ok) return { ok: true }
        const retryable = res.status >= 500 || res.status === 429 || res.status === 408
        return { ok: false, retryable, status: res.status }
      } catch {
        return { ok: false, retryable: true }
      }
    }
  })

  const dispatcher = new RemoteRpcDispatcher({
    terminal: {
      list: () => {
        let list = terminalSessions.list()
        if (!list.some((item) => item.exitCode === undefined)) {
          terminalSessions.create({
            workspaceId: 'local-personal',
            cwd,
            title: 'ola-cli'
          })
          list = terminalSessions.list()
        }
        return list.map(toSummary)
      },
      create: (args) => {
        const created = terminalSessions.create({
          workspaceId: args.workspaceId ?? 'local-personal',
          cwd: args.cwd ?? cwd,
          title: args.title ?? 'ola-cli',
          cols: args.cols,
          rows: args.rows
        })
        return {
          id: created.id,
          workspaceId: created.workspaceId,
          title: created.title,
          cwd: created.cwd,
          shell: created.shell,
          cols: created.cols,
          rows: created.rows,
          exited: false
        }
      },
      getSnapshot: (terminalId) => {
        const snap = terminalSessions.get(terminalId)
        if (!snap) return undefined
        return {
          terminal: toSummary(snap),
          buffer: snap.buffer ?? []
        }
      },
      input: (terminalId, data) => terminalSessions.input(terminalId, data),
      resize: (terminalId, cols, rows) => terminalSessions.resize(terminalId, cols, rows),
      onOutput: (listener) => terminalSessions.onOutput(listener),
      onExit: (listener) =>
        terminalSessions.onExit((event) => listener({ id: event.id, exitCode: event.exitCode }))
    },
    acp: cliAcpAdapter,
    workspace: createLocalWorkspaceAdapter(getCliProjects),
    devices: createSmartDeviceBridge(options.dataDirectory),
    agentGateway: agentGatewayBundle.gateway,
    send: (remoteSessionId, frame) => sendRpcFrame(remoteSessionId, frame)
  })

  const signalUrl = process.env.OLA_SIGNAL_URL?.trim() || signalingUrlForApi(baseUrl)
  const connectSignaling = async (): Promise<void> => {
    if (stopping || !signalUrl) return
    try {
      const token = await fetchSignalingToken()
      if (stopping) return
      const ws = new WebSocket(signalUrl, ['ola-remote-v1', `ola-token.${token}`])
      currentSocket = ws

      ws.on('open', () => {
        console.log(`Ola CLI Mesh node online: ${nodeId} (${platform}) · signaling connected`)
      })
      ws.on('message', (raw) => {
        try {
          const message = JSON.parse(String(raw)) as {
            type?: string
            from?: string
            to?: string
            sessionId?: string
            payload?: unknown
          }
          if (message.to && message.to !== auth.deviceId) return
          if (!message.sessionId || !message.from) return
          if (message.type === 'control-open') {
            activePeers.set(message.sessionId, message.from)
            return
          }
          if (message.type === 'rpc') {
            activePeers.set(message.sessionId, message.from)
            void dispatcher.dispatch(message.sessionId, message.payload)
            return
          }
          if (message.type === 'close') {
            activePeers.delete(message.sessionId)
            dispatcher.closeSession(message.sessionId)
          }
        } catch {
          // Ignore malformed signaling messages.
        }
      })
      ws.on('close', () => {
        if (currentSocket === ws) currentSocket = null
        if (!stopping) {
          reconnectTimer = setTimeout(() => void connectSignaling(), 5_000)
        }
      })
      ws.on('error', () => {
        // Close event handles reconnect.
      })
    } catch (error) {
      console.error(
        `[ola-cli] signaling connect failed: ${error instanceof Error ? error.message : String(error)}`
      )
      if (!stopping) {
        reconnectTimer = setTimeout(() => void connectSignaling(), 5_000)
      }
    }
  }

  void connectSignaling()

  const heartbeat = async (): Promise<void> => {
    await Promise.all([
      fetch(`${baseUrl}/api/mesh/v1/nodes/${encodeURIComponent(nodeId)}/heartbeat`, {
        method: 'POST',
        headers: headers(),
        body: '{}'
      }).catch(() => undefined),
      deviceHeartbeat()
    ])
  }
  const timer = setInterval(() => {
    void heartbeat()
  }, 30_000)

  await new Promise<void>((resolveStop) => {
    const shutdown = (): void => {
      if (stopping) return
      stopping = true
      clearInterval(timer)
      if (reconnectTimer) clearTimeout(reconnectTimer)
      currentSocket?.close()
      agentGatewayBundle.dispose()
      dispatcher.dispose()
      terminalSessions.killAll()
      void Promise.race([
        setRemoteAccessMode('none'),
        new Promise<void>((resolve) => setTimeout(resolve, 1500))
      ]).finally(() => resolveStop())
    }
    process.once('SIGINT', shutdown)
    process.once('SIGTERM', shutdown)
  })
}
