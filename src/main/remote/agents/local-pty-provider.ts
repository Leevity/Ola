import { randomUUID } from 'node:crypto'
import type {
  RemoteAgentAction,
  RemoteAgentProfileSummary,
  RemoteAgentSessionSummary,
  RemoteAgentSnapshotEntry
} from '../../../shared/remote-agent-protocol'
import type { AgentProvider } from './agent-provider'
import {
  RemoteAgentError,
  type AgentCreateSessionInput,
  type AgentProviderAttachment,
  type AgentProviderContext,
  type AgentProviderStreamEvent
} from './agent-session-types'

export interface MonotonicTerminalChunk {
  seq: number
  data: string
}

export interface MonotonicTerminalRecord {
  id: string
  workspaceId: string
  title: string
  shell: string
  cwd: string
  cols: number
  rows: number
  createdAt: number
  exitCode?: number
  nextSeq: number
  firstAvailableSeq: number
  buffer: MonotonicTerminalChunk[]
}

export interface LocalPtyManagerLike {
  list(workspaceId?: string): MonotonicTerminalRecord[]
  get(id: string): MonotonicTerminalRecord | undefined
  create?(input: {
    workspaceId?: string
    cwd?: string
    title?: string
    cols?: number
    rows?: number
  }): Omit<MonotonicTerminalRecord, 'buffer'>
  input(id: string, data: string): { success: true } | { success: false; error: string }
  resize(
    id: string,
    cols: number,
    rows: number
  ): { success: true } | { success: false; error: string }
  onOutput(listener: (event: { id: string; seq: number; data: string }) => void): () => void
  onExit(listener: (event: { id: string; exitCode: number; signal?: number }) => void): () => void
}

export interface LocalPtyProviderOptions {
  nodeId: string
  manager: LocalPtyManagerLike
  /** By default local terminals are NOT shared unless explicitly permitted. */
  isTerminalShared: (terminal: MonotonicTerminalRecord) => boolean
  isWriteEnabled?: () => boolean
  resolveWorkspaceLabel?: (workspaceId: string) => string
}

export class LocalPtyAgentProvider implements AgentProvider {
  readonly kind = 'local-pty' as const
  private readonly nodeId: string
  private readonly manager: LocalPtyManagerLike
  private readonly isTerminalShared: (terminal: MonotonicTerminalRecord) => boolean
  private readonly isWriteEnabled: () => boolean
  private readonly resolveWorkspaceLabel: (workspaceId: string) => string
  private readonly epochs = new Map<string, string>()

  constructor(options: LocalPtyProviderOptions) {
    this.nodeId = options.nodeId
    this.manager = options.manager
    this.isTerminalShared = options.isTerminalShared
    this.isWriteEnabled = options.isWriteEnabled ?? (() => false)
    this.resolveWorkspaceLabel = options.resolveWorkspaceLabel ?? ((ws) => ws)
  }

  private getEpoch(terminalId: string): string {
    let ep = this.epochs.get(terminalId)
    if (!ep) {
      ep = `pty-ep-${randomUUID().slice(0, 8)}`
      this.epochs.set(terminalId, ep)
    }
    return ep
  }

  private toSummary(terminal: MonotonicTerminalRecord): RemoteAgentSessionSummary {
    const exited = terminal.exitCode !== undefined
    const capabilities: RemoteAgentAction[] = ['terminal.read']
    if (!exited && this.isWriteEnabled()) {
      capabilities.push('terminal.input', 'terminal.resize')
    }
    const iso = new Date(terminal.createdAt || Date.now()).toISOString()
    return {
      sessionId: terminal.id,
      nodeId: this.nodeId,
      workspaceId: terminal.workspaceId,
      workspaceLabel: this.resolveWorkspaceLabel(terminal.workspaceId),
      provider: 'local-pty',
      agentName: terminal.shell || 'Terminal',
      title: terminal.title || 'Local Terminal',
      state: exited ? 'exited' : 'running',
      stateSource: 'process',
      capabilities,
      pendingApprovalCount: 0,
      epoch: this.getEpoch(terminal.id),
      revision: Math.max(1, terminal.nextSeq - 1),
      createdAt: iso,
      updatedAt: new Date().toISOString()
    }
  }

  listProfiles(): RemoteAgentProfileSummary[] {
    const caps: RemoteAgentAction[] = ['terminal.read']
    if (this.isWriteEnabled()) {
      caps.push('terminal.input', 'terminal.resize')
    }
    return [
      {
        profileId: 'local-pty-default',
        provider: 'local-pty',
        name: 'Local Terminal (PTY)',
        description: 'Desktop shell terminal session',
        capabilities: caps,
        supportsConcurrentRuns: false
      }
    ]
  }

  listSessions(
    _ctx: AgentProviderContext,
    filter?: { workspaceId?: string }
  ): RemoteAgentSessionSummary[] {
    return this.manager
      .list(filter?.workspaceId)
      .filter((term) => this.isTerminalShared(term))
      .map((term) => this.toSummary(term))
  }

  getSession(
    _ctx: AgentProviderContext,
    providerSessionId: string
  ): RemoteAgentSessionSummary | undefined {
    const term = this.manager.get(providerSessionId)
    if (!term || !this.isTerminalShared(term)) return undefined
    return this.toSummary(term)
  }

  async createSession(
    _ctx: AgentProviderContext,
    input: AgentCreateSessionInput
  ): Promise<RemoteAgentSessionSummary> {
    if (!this.manager.create) {
      throw new RemoteAgentError('PROVIDER_UNAVAILABLE', 'Local PTY creation is not enabled')
    }
    const created = this.manager.create({
      workspaceId: input.workspaceId,
      cwd: input.workspaceRootPath,
      title: input.title
    })
    const full = this.manager.get(created.id)
    if (!full) {
      throw new RemoteAgentError('INTERNAL_ERROR', 'Created terminal disappeared immediately')
    }
    return this.toSummary(full)
  }

  async attach(
    _ctx: AgentProviderContext,
    providerSessionId: string
  ): Promise<AgentProviderAttachment> {
    const term = this.manager.get(providerSessionId)
    if (!term || !this.isTerminalShared(term)) {
      throw new RemoteAgentError('SESSION_NOT_FOUND', `Terminal not found: ${providerSessionId}`)
    }
    const epoch = this.getEpoch(providerSessionId)
    const listeners = new Set<(event: AgentProviderStreamEvent) => void>()

    const unsubOut = this.manager.onOutput((ev) => {
      if (ev.id !== providerSessionId) return
      const event: AgentProviderStreamEvent = {
        streamId: 'stdout',
        epoch,
        seq: ev.seq,
        timestamp: new Date().toISOString(),
        eventType: 'terminal.output',
        payload: { data: ev.data }
      }
      listeners.forEach((l) => l(event))
    })

    const unsubExit = this.manager.onExit((ev) => {
      if (ev.id !== providerSessionId) return
      const latest = this.manager.get(providerSessionId)
      const exitSeq = latest ? latest.nextSeq : 1
      const event: AgentProviderStreamEvent = {
        streamId: 'stdout',
        epoch,
        seq: exitSeq,
        timestamp: new Date().toISOString(),
        eventType: 'terminal.exited',
        payload: { exitCode: ev.exitCode }
      }
      listeners.forEach((l) => l(event))
    })

    return {
      sessionId: providerSessionId,
      streamId: 'stdout',
      epoch,
      getSnapshot: () => {
        const current = this.manager.get(providerSessionId)
        if (!current) {
          throw new RemoteAgentError(
            'SESSION_NOT_FOUND',
            `Terminal not found: ${providerSessionId}`
          )
        }
        const entries: RemoteAgentSnapshotEntry[] = current.buffer.map((chunk) => ({
          id: `pty-${providerSessionId}-${chunk.seq}`,
          role: 'terminal',
          text: chunk.data,
          timestamp: new Date().toISOString(),
          seq: chunk.seq
        }))
        return {
          streamId: 'stdout',
          epoch,
          highWaterSeq: Math.max(0, current.nextSeq - 1),
          firstAvailableSeq: current.firstAvailableSeq,
          summary: this.toSummary(current),
          entries,
          pendingApprovals: []
        }
      },
      getEventsAfter: (afterSeq) => {
        const current = this.manager.get(providerSessionId)
        if (!current) {
          throw new RemoteAgentError(
            'SESSION_NOT_FOUND',
            `Terminal not found: ${providerSessionId}`
          )
        }
        const highWaterSeq = Math.max(0, current.nextSeq - 1)
        const events: AgentProviderStreamEvent[] = current.buffer
          .filter((c) => c.seq > afterSeq)
          .map((c) => ({
            streamId: 'stdout',
            epoch,
            seq: c.seq,
            timestamp: new Date().toISOString(),
            eventType: 'terminal.output',
            payload: { data: c.data }
          }))
        return {
          events,
          firstAvailableSeq: current.firstAvailableSeq,
          highWaterSeq
        }
      },
      subscribe: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      // Detach ONLY releases listeners; never kills the underlying PTY process.
      detach: () => {
        listeners.clear()
        unsubOut()
        unsubExit()
      }
    }
  }

  async terminalInput(
    _ctx: AgentProviderContext,
    providerSessionId: string,
    data: string
  ): Promise<{ acceptedBytes: number }> {
    if (!this.isWriteEnabled()) {
      throw new RemoteAgentError('CAPABILITY_DENIED', 'Remote terminal write is disabled')
    }
    const current = this.manager.get(providerSessionId)
    if (!current || !this.isTerminalShared(current)) {
      throw new RemoteAgentError('SESSION_NOT_FOUND', `Terminal not found: ${providerSessionId}`)
    }
    if (current.exitCode !== undefined) {
      throw new RemoteAgentError('SESSION_EXITED', 'Terminal has already exited')
    }
    const res = this.manager.input(providerSessionId, data)
    if (!res.success) {
      throw new RemoteAgentError('PROVIDER_UNAVAILABLE', res.error)
    }
    return { acceptedBytes: Buffer.byteLength(data, 'utf8') }
  }

  async terminalResize(
    _ctx: AgentProviderContext,
    providerSessionId: string,
    cols: number,
    rows: number
  ): Promise<void> {
    if (!this.isWriteEnabled()) {
      throw new RemoteAgentError('CAPABILITY_DENIED', 'Remote terminal write is disabled')
    }
    const current = this.manager.get(providerSessionId)
    if (!current || !this.isTerminalShared(current)) {
      throw new RemoteAgentError('SESSION_NOT_FOUND', `Terminal not found: ${providerSessionId}`)
    }
    if (current.exitCode !== undefined) {
      throw new RemoteAgentError('SESSION_EXITED', 'Terminal has already exited')
    }
    const res = this.manager.resize(providerSessionId, cols, rows)
    if (!res.success) {
      throw new RemoteAgentError('PROVIDER_UNAVAILABLE', res.error)
    }
  }
}
