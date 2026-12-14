import { execFile } from 'node:child_process'
import { open, readdir, realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import {
  OLA_REMOTE_RPC_VERSION,
  type RemoteAcpApproval,
  type RemoteAcpSessionSummary,
  type RemoteAcpSnapshot,
  type RemoteRpcMessage,
  type RemoteSmartDeviceInvokeResult,
  type RemoteSmartDeviceSummary,
  type RemoteTerminalSummary,
  type RemoteWorkspaceFileEntry,
  type RemoteWorkspaceGitStatus,
  type RemoteWorkspaceProject
} from '../../shared/remote-terminal-protocol'
import type { AgentRpcGateway } from './agents/agent-rpc-gateway'

const execFileAsync = promisify(execFile)
const MAX_WORKSPACE_FILE_BYTES = 64 * 1024
const MAX_WORKSPACE_DIR_ENTRIES = 200

export interface TerminalSnapshotWithBuffer {
  terminal: RemoteTerminalSummary
  buffer: Array<{ seq: number; data: string }>
}

export interface TerminalAdapter {
  list: () => Promise<RemoteTerminalSummary[]> | RemoteTerminalSummary[]
  create?: (args: {
    workspaceId?: string
    cwd?: string
    title?: string
    cols?: number
    rows?: number
  }) => Promise<RemoteTerminalSummary> | RemoteTerminalSummary
  getSnapshot: (
    terminalId: string
  ) => Promise<TerminalSnapshotWithBuffer | undefined> | TerminalSnapshotWithBuffer | undefined
  input: (
    terminalId: string,
    data: string
  ) => Promise<{ success?: boolean; error?: string }> | { success?: boolean; error?: string }
  resize: (
    terminalId: string,
    cols: number,
    rows: number
  ) => Promise<{ success?: boolean; error?: string }> | { success?: boolean; error?: string }
  onOutput: (listener: (event: { id: string; seq: number; data: string }) => void) => () => void
  onExit: (listener: (event: { id: string; exitCode: number }) => void) => () => void
}

export interface AcpUpdateEvent {
  sessionId: string
  seq: number
  text: string
  status: RemoteAcpSnapshot['status']
  pendingApproval?: RemoteAcpApproval | null
}

export interface AcpAdapter {
  listSessions?: () => Promise<RemoteAcpSessionSummary[]> | RemoteAcpSessionSummary[]
  getSnapshot: (
    sessionId?: string,
    lastSeq?: number
  ) => Promise<RemoteAcpSnapshot> | RemoteAcpSnapshot
  prompt: (
    sessionId: string,
    text: string
  ) => Promise<{ sessionId: string }> | { sessionId: string }
  cancel: (sessionId: string) => Promise<void> | void
  respond: (requestId: string, approved: boolean) => Promise<void> | void
  onUpdate: (listener: (update: AcpUpdateEvent) => void) => () => void
}

export interface WorkspaceAdapter {
  listProjects: () => Promise<RemoteWorkspaceProject[]> | RemoteWorkspaceProject[]
  readFiles: (requestedPath: string) => Promise<{
    path: string
    kindType: 'dir' | 'file'
    entries?: RemoteWorkspaceFileEntry[]
    content?: string
    truncated?: boolean
  }>
  gitStatus: (projectId: string) => Promise<RemoteWorkspaceGitStatus>
}

export interface SmartDeviceAdapter {
  list: () => Promise<RemoteSmartDeviceSummary[]> | RemoteSmartDeviceSummary[]
  describe: (
    targetId: string
  ) => Promise<RemoteSmartDeviceSummary | undefined> | RemoteSmartDeviceSummary | undefined
  getState: (
    targetId: string
  ) => Promise<Record<string, unknown> | undefined> | Record<string, unknown> | undefined
  invoke: (
    targetId: string,
    action: string,
    params?: Record<string, unknown>
  ) => Promise<RemoteSmartDeviceInvokeResult> | RemoteSmartDeviceInvokeResult
}

export interface RemoteRpcDispatcherOptions {
  terminal: TerminalAdapter
  acp: AcpAdapter
  workspace: WorkspaceAdapter
  devices?: SmartDeviceAdapter
  agentGateway?: AgentRpcGateway
  send: (sessionId: string, message: RemoteRpcMessage) => void
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null
}

const MAX_SNAPSHOT_ENTRIES = 40
const MAX_SNAPSHOT_ENTRY_CHARS = 3000
const MAX_SNAPSHOT_TOTAL_CHARS = 28_000

export function trimSnapshotEntries(
  entries: RemoteAcpSnapshot['entries']
): RemoteAcpSnapshot['entries'] {
  const recent = entries.slice(-MAX_SNAPSHOT_ENTRIES)
  const kept: RemoteAcpSnapshot['entries'] = []
  let remainingBudget = MAX_SNAPSHOT_TOTAL_CHARS
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    const entry = recent[i]
    const clippedText =
      entry.text.length > MAX_SNAPSHOT_ENTRY_CHARS
        ? `${entry.text.slice(0, MAX_SNAPSHOT_ENTRY_CHARS - 3)}...`
        : entry.text
    if (kept.length > 0 && clippedText.length > remainingBudget) break
    remainingBudget -= clippedText.length
    kept.push(clippedText === entry.text ? entry : { ...entry, text: clippedText })
  }
  kept.reverse()
  return kept
}

export class RemoteRpcDispatcher {
  private readonly terminal: TerminalAdapter
  private readonly acp: AcpAdapter
  private readonly workspace: WorkspaceAdapter
  private readonly devices?: SmartDeviceAdapter
  private readonly agentGateway?: AgentRpcGateway
  private readonly send: (sessionId: string, message: RemoteRpcMessage) => void
  private readonly attachedTerminals = new Map<string, Set<string>>()
  private readonly attachedAcpSessions = new Map<string, Set<string>>()
  private readonly unsubscribers: Array<() => void> = []

  constructor(options: RemoteRpcDispatcherOptions) {
    this.terminal = options.terminal
    this.acp = options.acp
    this.workspace = options.workspace
    this.devices = options.devices
    this.agentGateway = options.agentGateway
    this.send = options.send

    this.unsubscribers.push(
      this.terminal.onOutput((event) => {
        for (const [remoteSessionId, terminalIds] of this.attachedTerminals.entries()) {
          if (!terminalIds.has(event.id)) continue
          this.send(remoteSessionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'terminal.output',
            terminalId: event.id,
            seq: event.seq,
            data: event.data
          })
        }
      }),
      this.terminal.onExit((event) => {
        for (const [remoteSessionId, terminalIds] of this.attachedTerminals.entries()) {
          if (!terminalIds.has(event.id)) continue
          this.send(remoteSessionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'terminal.exit',
            terminalId: event.id,
            exitCode: event.exitCode
          })
        }
      }),
      this.acp.onUpdate((update) => {
        for (const [remoteSessionId, sessionIds] of this.attachedAcpSessions.entries()) {
          if (sessionIds.size > 0 && !sessionIds.has('*') && !sessionIds.has(update.sessionId)) {
            continue
          }
          this.send(remoteSessionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'acp.update',
            sessionId: update.sessionId,
            seq: update.seq,
            text: update.text,
            status: update.status,
            pendingApproval: update.pendingApproval ?? null
          })
        }
      })
    )
  }

  closeSession(remoteSessionId: string): void {
    this.attachedTerminals.delete(remoteSessionId)
    this.attachedAcpSessions.delete(remoteSessionId)
    this.agentGateway?.closeConnection(remoteSessionId)
  }

  dispose(): void {
    this.attachedTerminals.clear()
    this.attachedAcpSessions.clear()
    this.agentGateway?.revokeAll()
    while (this.unsubscribers.length > 0) {
      this.unsubscribers.pop()?.()
    }
  }

  private emitError(
    remoteSessionId: string,
    code: string,
    message: string,
    requestId?: string
  ): void {
    this.send(remoteSessionId, {
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'rpc.error',
      ...(requestId ? { requestId } : {}),
      code,
      message
    })
  }

  async dispatch(remoteSessionId: string, rawMessage: unknown): Promise<void> {
    if (!isObjectRecord(rawMessage)) {
      this.emitError(remoteSessionId, 'INVALID_RPC', 'RPC payload must be an object')
      return
    }
    if (rawMessage.version !== OLA_REMOTE_RPC_VERSION) {
      this.emitError(
        remoteSessionId,
        'UNSUPPORTED_VERSION',
        `Unsupported RPC version: ${String(rawMessage.version ?? '')}`
      )
      return
    }
    const kind = typeof rawMessage.kind === 'string' ? rawMessage.kind : ''
    const requestId = typeof rawMessage.requestId === 'string' ? rawMessage.requestId : undefined

    if (kind.startsWith('agent.')) {
      if (!this.agentGateway) {
        this.emitError(
          remoteSessionId,
          'NOT_SUPPORTED',
          'Remote agent hub is not enabled on this desktop',
          requestId
        )
        return
      }
      await this.agentGateway.dispatch(remoteSessionId, rawMessage)
      return
    }

    try {
      switch (kind) {
        case 'terminal.list': {
          const terminals = await this.terminal.list()
          this.send(remoteSessionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'terminal.list.ok',
            requestId: requestId ?? 'terminal-list',
            terminals
          })
          return
        }

        case 'terminal.create': {
          if (!this.terminal.create) {
            this.emitError(
              remoteSessionId,
              'NOT_SUPPORTED',
              'Terminal creation is not available on this node',
              requestId
            )
            return
          }
          const created = await this.terminal.create({
            workspaceId:
              typeof rawMessage.workspaceId === 'string' ? rawMessage.workspaceId : undefined,
            cwd: typeof rawMessage.cwd === 'string' ? rawMessage.cwd : undefined,
            title: typeof rawMessage.title === 'string' ? rawMessage.title : undefined,
            cols: typeof rawMessage.cols === 'number' ? rawMessage.cols : undefined,
            rows: typeof rawMessage.rows === 'number' ? rawMessage.rows : undefined
          })
          this.send(remoteSessionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'terminal.create.ok',
            ...(requestId ? { requestId } : {}),
            terminal: created
          })
          return
        }

        case 'terminal.attach': {
          const terminalId = asNonEmptyString(rawMessage.terminalId)
          if (!terminalId) {
            this.emitError(remoteSessionId, 'INVALID_REQUEST', 'terminalId is required', requestId)
            return
          }
          const snapshot = await this.terminal.getSnapshot(terminalId)
          if (!snapshot) {
            this.emitError(
              remoteSessionId,
              'TERMINAL_NOT_FOUND',
              `Terminal not found: ${terminalId}`,
              requestId
            )
            return
          }
          let set = this.attachedTerminals.get(remoteSessionId)
          if (!set) {
            set = new Set()
            this.attachedTerminals.set(remoteSessionId, set)
          }
          set.add(terminalId)

          const lastSeq =
            typeof rawMessage.lastSeq === 'number' && Number.isFinite(rawMessage.lastSeq)
              ? rawMessage.lastSeq
              : 0
          for (const chunk of snapshot.buffer) {
            if (chunk.seq <= lastSeq) continue
            this.send(remoteSessionId, {
              version: OLA_REMOTE_RPC_VERSION,
              kind: 'terminal.output',
              terminalId,
              seq: chunk.seq,
              data: chunk.data
            })
          }
          if (snapshot.terminal.exited) {
            this.send(remoteSessionId, {
              version: OLA_REMOTE_RPC_VERSION,
              kind: 'terminal.exit',
              terminalId,
              exitCode: 0
            })
          }
          return
        }

        case 'terminal.detach': {
          const terminalId = asNonEmptyString(rawMessage.terminalId)
          if (terminalId) {
            this.attachedTerminals.get(remoteSessionId)?.delete(terminalId)
          }
          return
        }

        case 'terminal.input': {
          const terminalId = asNonEmptyString(rawMessage.terminalId)
          if (!terminalId || typeof rawMessage.data !== 'string') {
            this.emitError(
              remoteSessionId,
              'INVALID_REQUEST',
              'terminalId and data are required',
              requestId
            )
            return
          }
          const result = await this.terminal.input(terminalId, rawMessage.data)
          if (result && result.success === false) {
            this.emitError(
              remoteSessionId,
              'TERMINAL_INPUT_FAILED',
              result.error ?? 'Terminal input failed',
              requestId
            )
          }
          return
        }

        case 'terminal.resize': {
          const terminalId = asNonEmptyString(rawMessage.terminalId)
          const cols = typeof rawMessage.cols === 'number' ? rawMessage.cols : NaN
          const rows = typeof rawMessage.rows === 'number' ? rawMessage.rows : NaN
          if (!terminalId || !Number.isFinite(cols) || !Number.isFinite(rows)) {
            this.emitError(
              remoteSessionId,
              'INVALID_REQUEST',
              'terminalId, cols, and rows are required',
              requestId
            )
            return
          }
          const result = await this.terminal.resize(terminalId, cols, rows)
          if (result && result.success === false) {
            this.emitError(
              remoteSessionId,
              'TERMINAL_RESIZE_FAILED',
              result.error ?? 'Terminal resize failed',
              requestId
            )
          }
          return
        }

        case 'acp.attach': {
          const acpSessionId =
            typeof rawMessage.sessionId === 'string' && rawMessage.sessionId.trim()
              ? rawMessage.sessionId.trim()
              : undefined
          let set = this.attachedAcpSessions.get(remoteSessionId)
          if (!set) {
            set = new Set()
            this.attachedAcpSessions.set(remoteSessionId, set)
          }
          set.add(acpSessionId ?? '*')
          const lastSeq =
            typeof rawMessage.lastSeq === 'number' && Number.isFinite(rawMessage.lastSeq)
              ? rawMessage.lastSeq
              : undefined
          const snapshot = await this.acp.getSnapshot(acpSessionId, lastSeq)
          this.send(remoteSessionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'acp.snapshot',
            snapshot
          })
          return
        }

        case 'acp.sessions': {
          const sessions = (await this.acp.listSessions?.()) ?? []
          this.send(remoteSessionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'acp.sessions.ok',
            requestId: requestId ?? 'acp-sessions',
            sessions
          })
          return
        }

        case 'acp.prompt': {
          const acpSessionId =
            typeof rawMessage.sessionId === 'string' && rawMessage.sessionId.trim()
              ? rawMessage.sessionId.trim()
              : 'default'
          let set = this.attachedAcpSessions.get(remoteSessionId)
          if (!set) {
            set = new Set()
            this.attachedAcpSessions.set(remoteSessionId, set)
          }
          set.add(acpSessionId)
          const text = asNonEmptyString(rawMessage.text)
          if (!text) {
            this.emitError(remoteSessionId, 'INVALID_REQUEST', 'Prompt text is required', requestId)
            return
          }
          await this.acp.prompt(acpSessionId, text)
          return
        }

        case 'acp.cancel': {
          const acpSessionId =
            typeof rawMessage.sessionId === 'string' && rawMessage.sessionId.trim()
              ? rawMessage.sessionId.trim()
              : 'default'
          await this.acp.cancel(acpSessionId)
          return
        }

        case 'acp.respond': {
          const approvalRequestId = asNonEmptyString(rawMessage.requestId)
          if (!approvalRequestId || typeof rawMessage.approved !== 'boolean') {
            this.emitError(
              remoteSessionId,
              'INVALID_REQUEST',
              'requestId and approved are required',
              requestId
            )
            return
          }
          await this.acp.respond(approvalRequestId, rawMessage.approved)
          return
        }

        case 'workspace.projects': {
          const projects = await this.workspace.listProjects()
          this.send(remoteSessionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'workspace.projects.ok',
            requestId: requestId ?? 'workspace-projects',
            projects
          })
          return
        }

        case 'workspace.files': {
          const requestedPath = typeof rawMessage.path === 'string' ? rawMessage.path : ''
          const result = await this.workspace.readFiles(requestedPath)
          this.send(remoteSessionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'workspace.files.ok',
            requestId: requestId ?? 'workspace-files',
            path: result.path,
            kindType: result.kindType,
            ...(result.entries ? { entries: result.entries } : {}),
            ...(typeof result.content === 'string' ? { content: result.content } : {}),
            ...(typeof result.truncated === 'boolean' ? { truncated: result.truncated } : {})
          })
          return
        }

        case 'workspace.gitStatus': {
          const projectId =
            typeof rawMessage.projectId === 'string' && rawMessage.projectId.trim()
              ? rawMessage.projectId.trim()
              : 'default'
          const status = await this.workspace.gitStatus(projectId)
          this.send(remoteSessionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'workspace.gitStatus.ok',
            requestId: requestId ?? 'workspace-git-status',
            projectId,
            status
          })
          return
        }

        case 'device.list': {
          const devices = (await this.devices?.list()) ?? []
          this.send(remoteSessionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'device.list.ok',
            requestId: requestId ?? 'device-list',
            devices
          })
          return
        }

        case 'device.describe': {
          const targetId = asNonEmptyString(rawMessage.targetId)
          if (!targetId) {
            this.emitError(remoteSessionId, 'INVALID_REQUEST', 'targetId is required', requestId)
            return
          }
          const device = await this.devices?.describe(targetId)
          if (!device) {
            this.emitError(
              remoteSessionId,
              'DEVICE_NOT_FOUND',
              `Smart device not found: ${targetId}`,
              requestId
            )
            return
          }
          this.send(remoteSessionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'device.describe.ok',
            requestId: requestId ?? 'device-describe',
            device
          })
          return
        }

        case 'device.state': {
          const targetId = asNonEmptyString(rawMessage.targetId)
          if (!targetId) {
            this.emitError(remoteSessionId, 'INVALID_REQUEST', 'targetId is required', requestId)
            return
          }
          const state = await this.devices?.getState(targetId)
          if (!state) {
            this.emitError(
              remoteSessionId,
              'DEVICE_NOT_FOUND',
              `Smart device not found: ${targetId}`,
              requestId
            )
            return
          }
          this.send(remoteSessionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'device.state.ok',
            requestId: requestId ?? 'device-state',
            targetId,
            state
          })
          return
        }

        case 'device.invoke': {
          const targetId = asNonEmptyString(rawMessage.targetId)
          const action = asNonEmptyString(rawMessage.action)
          if (!targetId || !action) {
            this.emitError(
              remoteSessionId,
              'INVALID_REQUEST',
              'targetId and action are required',
              requestId
            )
            return
          }
          if (!this.devices) {
            this.emitError(
              remoteSessionId,
              'NOT_SUPPORTED',
              'Smart device bridge is not enabled on this node',
              requestId
            )
            return
          }
          const params = isObjectRecord(rawMessage.params) ? rawMessage.params : undefined
          const result = await this.devices.invoke(targetId, action, params)
          this.send(remoteSessionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'device.invoke.ok',
            requestId: requestId ?? 'device-invoke',
            result
          })
          return
        }

        default: {
          this.emitError(
            remoteSessionId,
            'UNSUPPORTED_KIND',
            `Unsupported RPC kind: ${kind}`,
            requestId
          )
        }
      }
    } catch (error) {
      this.emitError(
        remoteSessionId,
        'RPC_FAILED',
        error instanceof Error ? error.message : String(error),
        requestId
      )
    }
  }
}

function containsTraversalSegment(rawPath: string): boolean {
  return rawPath.split(/[\\/]+/).some((segment) => segment === '..')
}

async function resolveSafeWorkspacePath(
  projects: RemoteWorkspaceProject[],
  requestedPath: string
): Promise<string> {
  if (projects.length === 0) {
    throw new Error('No workspace projects are available')
  }
  const trimmed = requestedPath.trim()
  if (containsTraversalSegment(trimmed)) {
    throw new Error('Path traversal is not allowed')
  }
  const canonicalRoots = await Promise.all(
    projects.map(async (project) => {
      try {
        return await realpath(project.rootPath)
      } catch {
        return resolve(project.rootPath)
      }
    })
  )
  const candidate =
    !trimmed || trimmed === '.'
      ? canonicalRoots[0]
      : isAbsolute(trimmed)
        ? resolve(trimmed)
        : resolve(canonicalRoots[0], trimmed)

  const resolvedTarget = await realpath(candidate)
  const allowed = canonicalRoots.some((root) => {
    const rel = relative(root, resolvedTarget)
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
  })
  if (!allowed) {
    throw new Error('Requested path is outside registered workspace roots')
  }
  return resolvedTarget
}

export function createLocalWorkspaceAdapter(
  getProjects: () => Promise<RemoteWorkspaceProject[]> | RemoteWorkspaceProject[]
): WorkspaceAdapter {
  return {
    listProjects: () => getProjects(),
    readFiles: async (requestedPath) => {
      const projects = await getProjects()
      const resolved = await resolveSafeWorkspacePath(projects, requestedPath)
      const info = await stat(resolved)
      if (info.isDirectory()) {
        const dirents = await readdir(resolved, { withFileTypes: true })
        const entries: RemoteWorkspaceFileEntry[] = dirents
          .filter((d) => d.name !== '.git' && d.name !== 'node_modules')
          .sort((a, b) => {
            if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1
            return a.name.localeCompare(b.name)
          })
          .slice(0, MAX_WORKSPACE_DIR_ENTRIES)
          .map((d) => ({
            name: d.name,
            path: resolve(resolved, d.name),
            kind: d.isDirectory() ? 'dir' : 'file'
          }))
        return { path: resolved, kindType: 'dir', entries }
      }
      const handle = await open(resolved, 'r')
      try {
        const toRead = Math.min(info.size, MAX_WORKSPACE_FILE_BYTES)
        const buffer = Buffer.alloc(toRead)
        const { bytesRead } = await handle.read(buffer, 0, toRead, 0)
        return {
          path: resolved,
          kindType: 'file',
          content: buffer.subarray(0, bytesRead).toString('utf8'),
          truncated: info.size > MAX_WORKSPACE_FILE_BYTES
        }
      } finally {
        await handle.close()
      }
    },
    gitStatus: async (projectId) => {
      const projects = await getProjects()
      const project =
        projects.find((item) => item.id === projectId) ??
        (projectId === 'default' ? projects[0] : undefined)
      if (!project) {
        throw new Error(`Project not found: ${projectId}`)
      }
      try {
        const { stdout } = await execFileAsync('git', ['status', '--porcelain=v1', '-b'], {
          cwd: project.rootPath,
          timeout: 5000
        })
        const lines = stdout.split(/\r?\n/).filter((line) => line.length > 0)
        let branch = 'HEAD'
        const files: Array<{ path: string; status: string }> = []
        for (const line of lines) {
          if (line.startsWith('## ')) {
            const rawBranch = line.slice(3).trim()
            branch = rawBranch.split('...')[0] || rawBranch
          } else if (line.length >= 3) {
            files.push({
              status: line.slice(0, 2).trim() || 'M',
              path: line.slice(3).trim()
            })
          }
        }
        return {
          branch,
          dirty: files.length > 0,
          summary:
            files.length === 0
              ? `${branch} · clean`
              : `${branch} · ${files.length} changed file(s)`,
          files: files.slice(0, 200)
        }
      } catch (error) {
        return {
          branch: 'unknown',
          dirty: false,
          summary: error instanceof Error ? error.message : 'Git status unavailable',
          files: []
        }
      }
    }
  }
}
