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
  type AgentProviderAttachment,
  type AgentProviderContext,
  type AgentProviderStreamEvent
} from './agent-session-types'

export interface SshPtyChunk {
  seq: number
  data: string
  rawBase64?: string
  startOffset?: number
  endOffset?: number
}

/**
 * Redacted SSH PTY session metadata exposed to the remote agent layer.
 * Credentials (private keys, passwords, passphrases, auth tokens) MUST never
 * exist on this object or leave the desktop Main process.
 */
export interface SshPtySessionRecord {
  id: string
  connectionId: string
  workspaceId: string
  title: string
  hostLabel: string
  cols: number
  rows: number
  createdAt: number
  exitCode?: number
  nextSeq: number
  firstAvailableSeq: number
  buffer: SshPtyChunk[]
}

export interface SshPtyManagerLike {
  list(workspaceId?: string): SshPtySessionRecord[]
  get(id: string): SshPtySessionRecord | undefined
  input(id: string, data: string): { success: true } | { success: false; error: string }
  resize(
    id: string,
    cols: number,
    rows: number
  ): { success: true } | { success: false; error: string }
  onOutput(
    listener: (event: {
      id: string
      seq: number
      data: string
      rawBase64?: string
      startOffset?: number
      endOffset?: number
    }) => void
  ): () => void
  onExit(listener: (event: { id: string; exitCode: number }) => void): () => void
}

export interface SshPtyProviderOptions {
  nodeId: string
  manager: SshPtyManagerLike
  /** Explicit desktop opt-in gate; defaults to false. */
  isSshSharingEnabled: () => boolean
  /** Workspace authorization check (enforced on list, attach, input, resize). */
  isWorkspaceAuthorized: (workspaceId: string) => boolean
  /** SSH sessions default to read-only unless explicitly opted into write mode. */
  isWriteEnabled?: () => boolean
  resolveWorkspaceLabel?: (workspaceId: string) => string
}

export class SshPtyAgentProvider implements AgentProvider {
  readonly kind = 'ssh-pty' as const
  private readonly nodeId: string
  private readonly manager: SshPtyManagerLike
  private readonly isSshSharingEnabled: () => boolean
  private readonly isWorkspaceAuthorized: (workspaceId: string) => boolean
  private readonly isWriteEnabled: () => boolean
  private readonly resolveWorkspaceLabel: (workspaceId: string) => string
  private readonly epochs = new Map<string, string>()
  private readonly activeAttachments = new Map<
    string,
    Set<{ workspaceId: string; disconnect: () => void }>
  >()

  constructor(options: SshPtyProviderOptions) {
    this.nodeId = options.nodeId
    this.manager = options.manager
    this.isSshSharingEnabled = options.isSshSharingEnabled
    this.isWorkspaceAuthorized = options.isWorkspaceAuthorized
    this.isWriteEnabled = options.isWriteEnabled ?? (() => false)
    this.resolveWorkspaceLabel = options.resolveWorkspaceLabel ?? ((ws) => ws)
  }

  /**
   * Called when a workspace is revoked (mirrors ssh-workspace-revocation.ts):
   * immediately disconnects all remote attachments bound to that workspace.
   */
  revokeWorkspace(workspaceId: string): number {
    let disconnected = 0
    for (const [sessionId, entries] of this.activeAttachments.entries()) {
      for (const entry of [...entries]) {
        if (entry.workspaceId === workspaceId) {
          entry.disconnect()
          entries.delete(entry)
          disconnected++
        }
      }
      if (entries.size === 0) {
        this.activeAttachments.delete(sessionId)
      }
    }
    return disconnected
  }

  private getEpoch(sessionId: string): string {
    let ep = this.epochs.get(sessionId)
    if (!ep) {
      ep = `ssh-ep-${randomUUID().slice(0, 8)}`
      this.epochs.set(sessionId, ep)
    }
    return ep
  }

  private isSessionAllowed(session: SshPtySessionRecord): boolean {
    return this.isSshSharingEnabled() && this.isWorkspaceAuthorized(session.workspaceId)
  }

  private toSummary(session: SshPtySessionRecord): RemoteAgentSessionSummary {
    const exited = session.exitCode !== undefined
    const capabilities: RemoteAgentAction[] = ['terminal.read']
    if (!exited && this.isWriteEnabled()) {
      capabilities.push('terminal.input', 'terminal.resize')
    }
    const iso = new Date(session.createdAt || Date.now()).toISOString()
    return {
      sessionId: session.id,
      nodeId: this.nodeId,
      workspaceId: session.workspaceId,
      workspaceLabel: this.resolveWorkspaceLabel(session.workspaceId),
      provider: 'ssh-pty',
      agentName: session.hostLabel || 'SSH Host',
      title: session.title || `SSH · ${session.hostLabel}`,
      state: exited ? 'exited' : 'running',
      stateSource: 'process',
      capabilities,
      pendingApprovalCount: 0,
      epoch: this.getEpoch(session.id),
      revision: Math.max(1, session.nextSeq - 1),
      createdAt: iso,
      updatedAt: new Date().toISOString()
    }
  }

  listProfiles(): RemoteAgentProfileSummary[] {
    if (!this.isSshSharingEnabled()) return []
    const capabilities: RemoteAgentAction[] = ['terminal.read']
    if (this.isWriteEnabled()) {
      capabilities.push('terminal.input', 'terminal.resize')
    }
    return [
      {
        profileId: 'ssh-pty-managed',
        provider: 'ssh-pty',
        name: 'Managed SSH Terminal',
        description: 'Desktop-managed SSH PTY (credentials stay on desktop)',
        capabilities,
        supportsConcurrentRuns: false
      }
    ]
  }

  listSessions(
    _ctx: AgentProviderContext,
    filter?: { workspaceId?: string }
  ): RemoteAgentSessionSummary[] {
    if (!this.isSshSharingEnabled()) return []
    return this.manager
      .list(filter?.workspaceId)
      .filter((s) => this.isWorkspaceAuthorized(s.workspaceId))
      .map((s) => this.toSummary(s))
  }

  getSession(
    _ctx: AgentProviderContext,
    providerSessionId: string
  ): RemoteAgentSessionSummary | undefined {
    const session = this.manager.get(providerSessionId)
    if (!session || !this.isSessionAllowed(session)) return undefined
    return this.toSummary(session)
  }

  async attach(
    _ctx: AgentProviderContext,
    providerSessionId: string
  ): Promise<AgentProviderAttachment> {
    if (!this.isSshSharingEnabled()) {
      throw new RemoteAgentError('CAPABILITY_DENIED', 'Remote SSH sharing is disabled on desktop')
    }
    const session = this.manager.get(providerSessionId)
    if (!session) {
      throw new RemoteAgentError('SESSION_NOT_FOUND', `SSH session not found: ${providerSessionId}`)
    }
    if (!this.isWorkspaceAuthorized(session.workspaceId)) {
      throw new RemoteAgentError(
        'WORKSPACE_FORBIDDEN',
        `Workspace ${session.workspaceId} is not authorized for remote SSH`
      )
    }

    const epoch = this.getEpoch(providerSessionId)
    const listeners = new Set<(event: AgentProviderStreamEvent) => void>()
    let disconnected = false

    const unsubOut = this.manager.onOutput((ev) => {
      if (disconnected || ev.id !== providerSessionId) return
      if (!this.isSshSharingEnabled() || !this.isWorkspaceAuthorized(session.workspaceId)) {
        disconnect()
        return
      }
      const event: AgentProviderStreamEvent = ev.rawBase64
        ? {
            streamId: 'stdout',
            epoch,
            seq: ev.seq,
            timestamp: new Date().toISOString(),
            eventType: 'terminal.raw',
            payload: {
              encoding: 'base64',
              startOffset: ev.startOffset ?? 0,
              endOffset: ev.endOffset ?? Buffer.byteLength(ev.data, 'utf8'),
              data: ev.rawBase64
            }
          }
        : {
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
      if (disconnected || ev.id !== providerSessionId) return
      const latest = this.manager.get(providerSessionId)
      const event: AgentProviderStreamEvent = {
        streamId: 'stdout',
        epoch,
        seq: latest ? latest.nextSeq : 1,
        timestamp: new Date().toISOString(),
        eventType: 'terminal.exited',
        payload: { exitCode: ev.exitCode }
      }
      listeners.forEach((l) => l(event))
    })

    const disconnect = (): void => {
      if (disconnected) return
      disconnected = true
      listeners.clear()
      unsubOut()
      unsubExit()
    }

    const tracked = { workspaceId: session.workspaceId, disconnect }
    let set = this.activeAttachments.get(providerSessionId)
    if (!set) {
      set = new Set()
      this.activeAttachments.set(providerSessionId, set)
    }
    set.add(tracked)

    return {
      sessionId: providerSessionId,
      streamId: 'stdout',
      epoch,
      getSnapshot: () => {
        const current = this.manager.get(providerSessionId)
        if (!current || !this.isSessionAllowed(current)) {
          throw new RemoteAgentError(
            'WORKSPACE_FORBIDDEN',
            `SSH session ${providerSessionId} is no longer authorized`
          )
        }
        const entries: RemoteAgentSnapshotEntry[] = current.buffer.map((chunk) => ({
          id: `ssh-${providerSessionId}-${chunk.seq}`,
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
        if (!current || !this.isSessionAllowed(current)) {
          throw new RemoteAgentError(
            'WORKSPACE_FORBIDDEN',
            `SSH session ${providerSessionId} is no longer authorized`
          )
        }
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
          highWaterSeq: Math.max(0, current.nextSeq - 1)
        }
      },
      subscribe: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      detach: () => {
        disconnect()
        this.activeAttachments.get(providerSessionId)?.delete(tracked)
      }
    }
  }

  async terminalInput(
    _ctx: AgentProviderContext,
    providerSessionId: string,
    data: string
  ): Promise<{ acceptedBytes: number }> {
    if (!this.isSshSharingEnabled() || !this.isWriteEnabled()) {
      throw new RemoteAgentError(
        'CAPABILITY_DENIED',
        'Remote SSH terminal input is read-only unless explicitly enabled'
      )
    }
    const current = this.manager.get(providerSessionId)
    if (!current) {
      throw new RemoteAgentError('SESSION_NOT_FOUND', `SSH session not found: ${providerSessionId}`)
    }
    if (!this.isWorkspaceAuthorized(current.workspaceId)) {
      throw new RemoteAgentError('WORKSPACE_FORBIDDEN', 'SSH workspace authorization revoked')
    }
    if (current.exitCode !== undefined) {
      throw new RemoteAgentError('SESSION_EXITED', 'SSH session has already exited')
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
    if (!this.isSshSharingEnabled() || !this.isWriteEnabled()) {
      throw new RemoteAgentError(
        'CAPABILITY_DENIED',
        'Remote SSH terminal resize is read-only unless explicitly enabled'
      )
    }
    const current = this.manager.get(providerSessionId)
    if (!current) {
      throw new RemoteAgentError('SESSION_NOT_FOUND', `SSH session not found: ${providerSessionId}`)
    }
    if (!this.isWorkspaceAuthorized(current.workspaceId)) {
      throw new RemoteAgentError('WORKSPACE_FORBIDDEN', 'SSH workspace authorization revoked')
    }
    if (current.exitCode !== undefined) {
      throw new RemoteAgentError('SESSION_EXITED', 'SSH session has already exited')
    }
    const res = this.manager.resize(providerSessionId, cols, rows)
    if (!res.success) {
      throw new RemoteAgentError('PROVIDER_UNAVAILABLE', res.error)
    }
  }
}
