import { randomUUID } from 'node:crypto'
import type {
  AcpPermissionDecision,
  AcpSessionEvent,
  AcpSessionStatus
} from '../../../shared/acp/contracts'
import type {
  RemoteAgentExecutionState,
  RemoteAgentProfileSummary,
  RemoteAgentSessionSummary,
  RemoteAgentSnapshotEntry
} from '../../../shared/remote-agent-protocol'
import type { AcpShareableSessionInfo } from '../../acp/acp-session-manager'
import type { AgentProvider } from './agent-provider'
import {
  RemoteAgentError,
  type AgentProviderAttachment,
  type AgentProviderContext,
  type AgentProviderStreamEvent,
  type AgentResolveApprovalInput
} from './agent-session-types'

export interface ExternalAcpManagerLike {
  listShareableSessions(workspaceId?: string): AcpShareableSessionInfo[]
  onSessionEvent(observer: (sessionId: string, event: AcpSessionEvent) => void): () => void
  prompt(id: string, prompt: string): Promise<{ success: boolean }>
  cancel(id: string): Promise<{ success: boolean }>
  respond(id: string, requestId: string, decision: AcpPermissionDecision): { success: boolean }
}

export interface ExternalAcpProviderOptions {
  nodeId: string
  manager: ExternalAcpManagerLike
  enabled?: () => boolean
  listRegisteredProfiles?: () => Array<{ id: string; name: string; description?: string }>
  resolveWorkspaceLabel?: (workspaceId: string) => string
}

function mapExternalStatus(status: AcpSessionStatus): RemoteAgentExecutionState {
  switch (status) {
    case 'starting':
      return 'starting'
    case 'ready':
    case 'hibernated':
      return 'idle'
    case 'running':
      return 'running'
    case 'waiting_permission':
      return 'waiting_approval'
    case 'cancelling':
      return 'cancelling'
    case 'closed':
    case 'disconnected':
      return 'exited'
    default:
      return 'unknown'
  }
}

export class ExternalAcpAgentProvider implements AgentProvider {
  readonly kind = 'external-acp' as const
  private readonly nodeId: string
  private readonly manager: ExternalAcpManagerLike
  private readonly enabled: () => boolean
  private readonly listRegisteredProfiles: () => Array<{
    id: string
    name: string
    description?: string
  }>
  private readonly resolveWorkspaceLabel: (workspaceId: string) => string
  private readonly epochs = new Map<string, string>()
  private readonly historyBuffers = new Map<string, RemoteAgentSnapshotEntry[]>()
  private readonly seqCounters = new Map<string, number>()

  constructor(options: ExternalAcpProviderOptions) {
    this.nodeId = options.nodeId
    this.manager = options.manager
    this.enabled = options.enabled ?? (() => true)
    this.listRegisteredProfiles = options.listRegisteredProfiles ?? (() => [])
    this.resolveWorkspaceLabel = options.resolveWorkspaceLabel ?? ((ws) => ws)
  }

  private getEpoch(sessionId: string): string {
    let ep = this.epochs.get(sessionId)
    if (!ep) {
      ep = `ext-acp-${randomUUID().slice(0, 8)}`
      this.epochs.set(sessionId, ep)
    }
    return ep
  }

  private nextSeq(sessionId: string): number {
    const next = (this.seqCounters.get(sessionId) ?? 0) + 1
    this.seqCounters.set(sessionId, next)
    return next
  }

  listProfiles(): RemoteAgentProfileSummary[] {
    if (!this.enabled()) return []
    return this.listRegisteredProfiles().map((profile) => ({
      profileId: `external-acp:${profile.id}`,
      provider: 'external-acp',
      name: `${profile.name} (External ACP)`,
      ...(profile.description ? { description: profile.description } : {}),
      capabilities: ['session.read', 'session.prompt', 'session.cancel', 'approval.resolve'],
      supportsConcurrentRuns: false
    }))
  }

  listSessions(
    _ctx: AgentProviderContext,
    filter?: { workspaceId?: string }
  ): RemoteAgentSessionSummary[] {
    if (!this.enabled()) return []
    return this.manager.listShareableSessions(filter?.workspaceId).map((info) => {
      const iso = new Date(info.lastActivityAt || Date.now()).toISOString()
      return {
        sessionId: info.id,
        nodeId: this.nodeId,
        workspaceId: info.workspaceId,
        workspaceLabel: this.resolveWorkspaceLabel(info.workspaceId),
        provider: 'external-acp',
        agentName: info.agentId,
        title: `${info.agentId} · External ACP`,
        state: mapExternalStatus(info.status),
        stateSource: 'acp',
        capabilities: ['session.read', 'session.prompt', 'session.cancel', 'approval.resolve'],
        pendingApprovalCount: info.pendingPermissionCount,
        epoch: this.getEpoch(info.id),
        revision: this.seqCounters.get(info.id) ?? 1,
        createdAt: iso,
        updatedAt: iso
      }
    })
  }

  getSession(
    ctx: AgentProviderContext,
    providerSessionId: string
  ): RemoteAgentSessionSummary | undefined {
    return this.listSessions(ctx).find((s) => s.sessionId === providerSessionId)
  }

  async attach(
    ctx: AgentProviderContext,
    providerSessionId: string
  ): Promise<AgentProviderAttachment> {
    const summary = this.getSession(ctx, providerSessionId)
    if (!summary) {
      throw new RemoteAgentError(
        'SESSION_NOT_FOUND',
        `External ACP session not found: ${providerSessionId}`
      )
    }
    const epoch = summary.epoch
    const listeners = new Set<(event: AgentProviderStreamEvent) => void>()

    const unsub = this.manager.onSessionEvent((sid, event) => {
      if (sid !== providerSessionId) return
      const now = new Date().toISOString()
      let converted: AgentProviderStreamEvent | null = null
      if (event.type === 'acp:delta') {
        const seq = this.nextSeq(sid)
        converted = {
          streamId: 'main',
          epoch,
          seq,
          timestamp: now,
          eventType: 'message.delta',
          payload: { messageId: event.messageId, text: event.text }
        }
        const buf = this.historyBuffers.get(sid) ?? []
        buf.push({
          id: `${event.messageId}-${seq}`,
          role: 'assistant',
          text: event.text,
          timestamp: now,
          seq
        })
        if (buf.length > 200) buf.shift()
        this.historyBuffers.set(sid, buf)
      } else if (event.type === 'acp:tool_call') {
        const seq = this.nextSeq(sid)
        converted = {
          streamId: 'main',
          epoch,
          seq,
          timestamp: now,
          eventType:
            event.status === 'completed'
              ? 'tool.completed'
              : event.status === 'failed'
                ? 'tool.failed'
                : 'tool.started',
          payload: {
            toolCallId: event.callId,
            name: event.name,
            status: event.status,
            ...(event.inputSummary ? { summary: event.inputSummary } : {})
          }
        }
      } else if (event.type === 'acp:permission_request') {
        const seq = this.nextSeq(sid)
        converted = {
          streamId: 'main',
          epoch,
          seq,
          timestamp: now,
          eventType: 'approval.pending',
          payload: {
            approvalId: event.request.requestId,
            runId: `acp-run-${sid}`,
            revision: 1,
            risk: 'medium',
            scope: summary.workspaceId,
            expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
            allowedActions: ['approve', 'deny']
          }
        }
      } else if (event.type === 'acp:turn_done') {
        const seq = this.nextSeq(sid)
        converted = {
          streamId: 'main',
          epoch,
          seq,
          timestamp: now,
          eventType: 'run.completed',
          payload: { runId: `acp-run-${sid}`, stopReason: event.stopReason }
        }
      }
      if (converted) {
        listeners.forEach((l) => l(converted!))
      }
    })

    return {
      sessionId: providerSessionId,
      streamId: 'main',
      epoch,
      getSnapshot: () => ({
        streamId: 'main',
        epoch,
        highWaterSeq: this.seqCounters.get(providerSessionId) ?? 0,
        firstAvailableSeq: 1,
        summary: this.getSession(ctx, providerSessionId) ?? summary,
        entries: [...(this.historyBuffers.get(providerSessionId) ?? [])],
        pendingApprovals: []
      }),
      subscribe: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      detach: () => {
        listeners.clear()
        unsub()
      }
    }
  }

  async prompt(
    _ctx: AgentProviderContext,
    providerSessionId: string,
    text: string
  ): Promise<{ runId?: string }> {
    try {
      await this.manager.prompt(providerSessionId, text)
      return { runId: `acp-run-${providerSessionId}` }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      if (msg.includes('busy')) {
        throw new RemoteAgentError('SESSION_BUSY', msg)
      }
      throw new RemoteAgentError('PROVIDER_UNAVAILABLE', msg)
    }
  }

  async cancel(_ctx: AgentProviderContext, providerSessionId: string): Promise<void> {
    await this.manager.cancel(providerSessionId)
  }

  async resolveApproval(
    _ctx: AgentProviderContext,
    input: AgentResolveApprovalInput
  ): Promise<{ resolvedAt: string }> {
    const decision: AcpPermissionDecision =
      input.decision === 'approve' ? 'allow_once' : 'reject_once'
    this.manager.respond(input.sessionId, input.approvalId, decision)
    return { resolvedAt: new Date().toISOString() }
  }
}
