import { randomUUID } from 'node:crypto'
import type {
  RemoteAgentAction,
  RemoteAgentApprovalItem,
  RemoteAgentExecutionState,
  RemoteAgentProfileSummary,
  RemoteAgentSessionSummary,
  RemoteAgentSnapshotEntry
} from '../../../shared/remote-agent-protocol'
import type { AcpAdapter } from '../rpc-dispatcher'
import type { AgentProvider } from './agent-provider'
import {
  RemoteAgentError,
  type AgentProviderAttachment,
  type AgentProviderContext,
  type AgentProviderStreamEvent,
  type AgentResolveApprovalInput
} from './agent-session-types'

export interface OlaRuntimeProviderOptions {
  nodeId?: string
  getNodeId?: () => string
  acpAdapter: AcpAdapter
  resolveWorkspaceLabel?: (workspaceId: string) => string
  isSessionShared?: (sessionId: string) => boolean
}

function mapAcpStatusToExecution(status: string): RemoteAgentExecutionState {
  switch (status) {
    case 'working':
      return 'running'
    case 'waiting_approval':
      return 'waiting_approval'
    case 'error':
      return 'failed'
    default:
      return 'idle'
  }
}

export class OlaRuntimeAgentProvider implements AgentProvider {
  readonly kind = 'ola-runtime' as const
  private readonly resolveNodeId: () => string
  private readonly acpAdapter: AcpAdapter
  private readonly resolveWorkspaceLabel: (workspaceId: string) => string
  private readonly isSessionShared?: (sessionId: string) => boolean
  private readonly epochs = new Map<string, string>()

  constructor(options: OlaRuntimeProviderOptions) {
    this.resolveNodeId = options.getNodeId ?? (() => options.nodeId ?? 'node-desktop-local')
    this.acpAdapter = options.acpAdapter
    this.resolveWorkspaceLabel = options.resolveWorkspaceLabel ?? ((ws) => ws)
    this.isSessionShared = options.isSessionShared
  }

  private getEpoch(sessionId: string): string {
    let epoch = this.epochs.get(sessionId)
    if (!epoch) {
      epoch = `ola-ep-${randomUUID().slice(0, 8)}`
      this.epochs.set(sessionId, epoch)
    }
    return epoch
  }

  listProfiles(): RemoteAgentProfileSummary[] {
    return [
      {
        profileId: 'ola-runtime-default',
        provider: 'ola-runtime',
        name: 'Ola Built-in Agent',
        description: 'Built-in Ola runtime session (unattended approval disabled)',
        capabilities: ['session.read', 'session.prompt', 'session.cancel', 'approval.resolve'],
        supportsConcurrentRuns: false
      }
    ]
  }

  async listSessions(_ctx: AgentProviderContext): Promise<RemoteAgentSessionSummary[]> {
    const rawSessions = (await this.acpAdapter.listSessions?.()) ?? []
    const out: RemoteAgentSessionSummary[] = []
    for (const item of rawSessions) {
      if (this.isSessionShared && !this.isSessionShared(item.sessionId)) continue
      const workspaceId = 'local-personal'
      const updatedIso = new Date(item.updatedAt || Date.now()).toISOString()
      const capabilities: RemoteAgentAction[] = [
        'session.read',
        'session.prompt',
        'session.cancel',
        'approval.resolve'
      ]
      out.push({
        sessionId: item.sessionId,
        nodeId: this.resolveNodeId(),
        workspaceId,
        workspaceLabel: this.resolveWorkspaceLabel(workspaceId),
        provider: 'ola-runtime',
        agentName: 'Ola Agent',
        title: item.title || 'Ola Session',
        state: mapAcpStatusToExecution(item.status),
        stateSource: 'runtime',
        capabilities,
        pendingApprovalCount: item.status === 'waiting_approval' ? 1 : 0,
        epoch: this.getEpoch(item.sessionId),
        revision: Math.max(1, item.messageCount),
        createdAt: updatedIso,
        updatedAt: updatedIso,
        conversationMode: 'acp'
      })
    }
    return out
  }

  async getSession(
    ctx: AgentProviderContext,
    providerSessionId: string
  ): Promise<RemoteAgentSessionSummary | undefined> {
    const list = await this.listSessions(ctx)
    return list.find((s) => s.sessionId === providerSessionId)
  }

  async attach(
    ctx: AgentProviderContext,
    providerSessionId: string
  ): Promise<AgentProviderAttachment> {
    const summary = await this.getSession(ctx, providerSessionId)
    if (!summary) {
      throw new RemoteAgentError('SESSION_NOT_FOUND', `Session not found: ${providerSessionId}`)
    }
    const epoch = summary.epoch
    const listeners = new Set<(event: AgentProviderStreamEvent) => void>()
    let seqCounter = summary.revision

    const unsub = this.acpAdapter.onUpdate((update) => {
      if (update.sessionId !== providerSessionId) return
      seqCounter = Math.max(seqCounter + 1, update.seq)
      const now = new Date().toISOString()
      if (update.text) {
        const event: AgentProviderStreamEvent = {
          streamId: 'main',
          epoch,
          seq: seqCounter,
          timestamp: now,
          eventType: 'message.delta',
          payload: {
            messageId: `msg-${providerSessionId}-${seqCounter}`,
            text: update.text
          }
        }
        listeners.forEach((l) => l(event))
      }
      if (update.pendingApproval) {
        const approvalEvent: AgentProviderStreamEvent = {
          streamId: 'main',
          epoch,
          seq: seqCounter + 1,
          timestamp: now,
          eventType: 'approval.pending',
          payload: {
            approvalId: update.pendingApproval.requestId,
            runId: update.pendingApproval.requestId.split('::')[0] || 'run-current',
            revision: 1,
            risk: 'medium',
            scope: summary.workspaceId,
            expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
            allowedActions: ['approve', 'deny']
          }
        }
        seqCounter += 1
        listeners.forEach((l) => l(approvalEvent))
      }
    })

    return {
      sessionId: providerSessionId,
      streamId: 'main',
      epoch,
      getSnapshot: async () => {
        const snap = await this.acpAdapter.getSnapshot(providerSessionId)
        const entries: RemoteAgentSnapshotEntry[] = snap.entries.map((entry, idx) => ({
          id: entry.id,
          role: entry.role,
          text: entry.text,
          timestamp: new Date(entry.timestamp || Date.now()).toISOString(),
          seq: idx + 1
        }))
        const pendingApprovals: RemoteAgentApprovalItem[] = snap.pendingApproval
          ? [
              {
                approvalId: snap.pendingApproval.requestId,
                sessionId: providerSessionId,
                runId: snap.pendingApproval.requestId.split('::')[0] || 'run-current',
                revision: 1,
                risk: 'medium',
                scope: summary.workspaceId,
                toolName: snap.pendingApproval.toolName,
                summary: snap.pendingApproval.summary,
                expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
                allowedActions: ['approve', 'deny']
              }
            ]
          : []
        const latestSummary: RemoteAgentSessionSummary = {
          ...summary,
          title: snap.title || summary.title,
          state: mapAcpStatusToExecution(snap.status),
          pendingApprovalCount: pendingApprovals.length,
          updatedAt: new Date().toISOString()
        }
        return {
          streamId: 'main',
          epoch,
          highWaterSeq: Math.max(snap.seq, entries.length),
          firstAvailableSeq: 1,
          summary: latestSummary,
          entries,
          pendingApprovals
        }
      },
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
    const snap = await this.acpAdapter.getSnapshot(providerSessionId)
    if (snap.status === 'working' || snap.status === 'waiting_approval') {
      throw new RemoteAgentError('SESSION_BUSY', 'Built-in Ola session is currently busy')
    }
    await this.acpAdapter.prompt(providerSessionId, text)
    return {}
  }

  async cancel(_ctx: AgentProviderContext, providerSessionId: string): Promise<void> {
    await this.acpAdapter.cancel(providerSessionId)
  }

  async listApprovals(
    _ctx: AgentProviderContext,
    providerSessionId?: string
  ): Promise<RemoteAgentApprovalItem[]> {
    if (!providerSessionId) return []
    const snap = await this.acpAdapter.getSnapshot(providerSessionId)
    if (!snap.pendingApproval) return []
    return [
      {
        approvalId: snap.pendingApproval.requestId,
        sessionId: providerSessionId,
        runId: snap.pendingApproval.requestId.split('::')[0] || 'run-current',
        revision: 1,
        risk: 'medium',
        scope: 'local-personal',
        toolName: snap.pendingApproval.toolName,
        summary: snap.pendingApproval.summary,
        expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
        allowedActions: ['approve', 'deny']
      }
    ]
  }

  async resolveApproval(
    _ctx: AgentProviderContext,
    input: AgentResolveApprovalInput
  ): Promise<{ resolvedAt: string }> {
    await this.acpAdapter.respond(input.approvalId, input.decision === 'approve')
    return { resolvedAt: new Date().toISOString() }
  }
}
