import {
  DEFAULT_MAX_SUBSCRIPTIONS,
  MAX_REMOTE_AGENT_FRAME_BYTES,
  OLA_REMOTE_RPC_VERSION,
  REMOTE_AGENT_FEATURES,
  createRemoteAgentError,
  parseRemoteAgentRpc,
  type RemoteAgentRpcMessage,
  type RemoteAgentWorkspaceSummary
} from '../../../shared/remote-agent-protocol'
import type { AgentAuthorizationService, ActiveAgentGrant } from './agent-authorization'
import {
  AgentRequestLedger,
  buildIdempotencyKey,
  computeActionDigest
} from './agent-request-ledger'
import { AgentHistoryProvider } from './agent-history-provider'
import type { AgentSessionRegistry } from './agent-session-registry'
import { RemoteAgentError, type AgentProviderContext } from './agent-session-types'
import { attachStreamWithReplay, type ManagedStreamHandle } from './agent-stream-broker'
import { AgentSubscriptionRegistry } from './agent-subscriptions'
import { RemoteAgentAuditLog } from './agent-audit'
import { AgentTaskRouter, AgentTaskRoutingError } from './agent-task-routing'
import type { AgentTaskScheduler } from './agent-task-scheduler'
import { TerminalInputLeaseManager } from './terminal-input-lease'

export interface AgentWorkspaceResolver {
  listAuthorizedWorkspaces: (
    grant: ActiveAgentGrant
  ) => Promise<RemoteAgentWorkspaceSummary[]> | RemoteAgentWorkspaceSummary[]
  resolveWorkspaceRoot: (
    grant: ActiveAgentGrant,
    workspaceId: string
  ) => Promise<string | undefined> | string | undefined
}

export interface AgentRpcGatewayOptions {
  registry: AgentSessionRegistry
  authorization: AgentAuthorizationService
  subscriptions?: AgentSubscriptionRegistry
  ledger?: AgentRequestLedger
  history?: AgentHistoryProvider
  taskScheduler?: AgentTaskScheduler
  taskRouter?: AgentTaskRouter
  audit?: RemoteAgentAuditLog
  leases?: TerminalInputLeaseManager
  workspaces: AgentWorkspaceResolver
  send: (connectionId: string, message: RemoteAgentRpcMessage) => void
  onStateChanged?: () => void
}

export class AgentRpcGateway {
  readonly subscriptions: AgentSubscriptionRegistry
  readonly ledger: AgentRequestLedger
  readonly history: AgentHistoryProvider
  readonly leases: TerminalInputLeaseManager
  readonly audit: RemoteAgentAuditLog
  private readonly taskScheduler?: AgentTaskScheduler
  private readonly taskRouter?: AgentTaskRouter
  private readonly registry: AgentSessionRegistry
  private readonly authorization: AgentAuthorizationService
  private readonly workspaces: AgentWorkspaceResolver
  private readonly send: (connectionId: string, message: RemoteAgentRpcMessage) => void
  private readonly onStateChanged?: () => void
  private readonly streamHandles = new Map<string, ManagedStreamHandle>()

  constructor(options: AgentRpcGatewayOptions) {
    this.registry = options.registry
    this.authorization = options.authorization
    this.subscriptions = options.subscriptions ?? new AgentSubscriptionRegistry()
    this.ledger = options.ledger ?? new AgentRequestLedger()
    this.history = options.history ?? new AgentHistoryProvider(options.registry)
    this.taskScheduler = options.taskScheduler
    this.taskRouter = options.taskRouter
    this.audit = options.audit ?? new RemoteAgentAuditLog()
    this.leases = options.leases ?? new TerminalInputLeaseManager()
    this.workspaces = options.workspaces
    this.send = options.send
    this.onStateChanged = options.onStateChanged
  }

  private assertTerminalWriteLease(connectionId: string, sessionId: string, leaseId: string): void {
    if (this.leases.isManaged(sessionId, leaseId)) {
      this.leases.assertWriteLease(connectionId, sessionId, leaseId)
      return
    }
    this.subscriptions.assertTerminalLease(connectionId, sessionId, leaseId)
  }

  closeConnection(connectionId: string): void {
    const subs = this.subscriptions.listForConnection(connectionId)
    for (const sub of subs) {
      this.streamHandles.get(sub.subscriptionId)?.stop()
      this.streamHandles.delete(sub.subscriptionId)
    }
    this.subscriptions.removeConnection(connectionId)
    this.leases.releaseConnection(connectionId)
    this.authorization.revokeConnection(connectionId)
    this.onStateChanged?.()
  }

  revokeAll(): void {
    for (const handle of this.streamHandles.values()) {
      handle.stop()
    }
    this.streamHandles.clear()
    this.subscriptions.clearAll()
    this.authorization.revokeAll()
    this.onStateChanged?.()
  }

  private buildProviderContext(grant: ActiveAgentGrant): AgentProviderContext {
    return {
      accountId: grant.accountId,
      sourceNodeId: grant.sourceNodeId,
      targetNodeId: grant.targetNodeId,
      connectionId: grant.connectionId,
      grantId: grant.grantId,
      ...(grant.scope.workspaceId ? { workspaceId: grant.scope.workspaceId } : {}),
      ...(grant.scope.sessionId ? { sessionId: grant.scope.sessionId } : {}),
      allowedActions: new Set(grant.scope.actions)
    }
  }

  async dispatch(connectionId: string, rawMessage: unknown): Promise<void> {
    const parsed = parseRemoteAgentRpc(rawMessage)
    if (!parsed.ok) {
      this.send(
        connectionId,
        createRemoteAgentError(parsed.code, parsed.message, {
          requestId: parsed.requestId,
          retryable: parsed.retryable
        })
      )
      return
    }

    const msg = parsed.message
    const requestId = 'requestId' in msg ? msg.requestId : undefined

    try {
      switch (msg.kind) {
        case 'agent.hello': {
          const grant = this.authorization.bindTicket(connectionId, msg.ticket)
          const negotiatedFeatures = msg.features.filter((f) =>
            (REMOTE_AGENT_FEATURES as readonly string[]).includes(f)
          )
          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.ready',
            requestId: msg.requestId,
            connectionEpoch: grant.connectionEpoch,
            grantId: grant.grantId,
            expiresAt: new Date(grant.expiresAtMs).toISOString(),
            features: negotiatedFeatures,
            permissions: [...grant.scope.actions],
            limits: {
              maxSubscriptions: DEFAULT_MAX_SUBSCRIPTIONS,
              maxFrameBytes: MAX_REMOTE_AGENT_FRAME_BYTES
            }
          })
          this.onStateChanged?.()
          return
        }

        case 'agent.grant.bind': {
          const grant = this.authorization.bindTicket(connectionId, msg.ticket)
          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.grant.bind.ok',
            requestId: msg.requestId,
            grantId: grant.grantId,
            expiresAt: new Date(grant.expiresAtMs).toISOString(),
            permissions: [...grant.scope.actions]
          })
          this.onStateChanged?.()
          return
        }

        case 'agent.workspace.list': {
          const grant = this.authorization.authorize(connectionId, msg.grantId, 'session.read', {
            workspaceId: msg.workspaceId
          })
          const items = await this.workspaces.listAuthorizedWorkspaces(grant)
          const filtered = msg.workspaceId
            ? items.filter((w) => w.workspaceId === msg.workspaceId)
            : items
          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.workspace.list.ok',
            requestId: msg.requestId,
            items: filtered
          })
          return
        }

        case 'agent.profile.list': {
          const grant = this.authorization.authorize(connectionId, msg.grantId, 'session.read', {
            workspaceId: msg.workspaceId
          })
          const { items } = await this.registry.listProfiles(
            this.buildProviderContext(grant),
            msg.workspaceId
          )
          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.profile.list.ok',
            requestId: msg.requestId,
            items
          })
          return
        }

        case 'agent.session.list': {
          const grant = this.authorization.authorize(connectionId, msg.grantId, 'session.read', {
            workspaceId: msg.workspaceId
          })
          const { items } = await this.registry.listSessions(
            this.buildProviderContext(grant),
            msg.workspaceId ? { workspaceId: msg.workspaceId } : undefined
          )
          const limit = msg.limit ?? 50
          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.session.list.ok',
            requestId: msg.requestId,
            items: items.slice(0, limit)
          })
          return
        }

        case 'agent.session.create': {
          const grant = this.authorization.authorize(connectionId, msg.grantId, 'session.create', {
            workspaceId: msg.workspaceId
          })
          const rootPath = await this.workspaces.resolveWorkspaceRoot(grant, msg.workspaceId)
          if (!rootPath) {
            throw new RemoteAgentError(
              'WORKSPACE_FORBIDDEN',
              `Workspace ${msg.workspaceId} is not authorized on this desktop`
            )
          }
          const key = buildIdempotencyKey({
            accountId: grant.accountId,
            sourceNodeId: grant.sourceNodeId,
            targetNodeId: grant.targetNodeId,
            requestId: msg.requestId
          })
          const digest = computeActionDigest('agent.session.create', {
            workspaceId: msg.workspaceId,
            profileId: msg.profileId,
            title: msg.title,
            initialPrompt: msg.initialPrompt
          })
          const { result: summary } = await this.ledger.executeOnce(key, digest, async () => {
            const created = await this.registry.createSession(this.buildProviderContext(grant), {
              workspaceId: msg.workspaceId,
              workspaceRootPath: rootPath,
              profileId: msg.profileId,
              title: msg.title,
              initialPrompt: msg.initialPrompt
            })
            return { result: created }
          })
          if (!summary) {
            throw new RemoteAgentError(
              'REQUEST_OUTCOME_UNKNOWN',
              'Session creation outcome unknown'
            )
          }
          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.session.create.ok',
            requestId: msg.requestId,
            summary
          })
          return
        }

        case 'agent.session.attach': {
          const grant = this.authorization.authorize(connectionId, msg.grantId, 'session.read', {
            sessionId: msg.sessionId
          })
          const ctx = this.buildProviderContext(grant)
          const summary = await this.registry.getSession(ctx, msg.sessionId)
          if (!summary) {
            throw new RemoteAgentError('SESSION_NOT_FOUND', `Session not found: ${msg.sessionId}`)
          }
          // Re-verify workspace & provider flags on the resolved session
          this.authorization.authorize(
            connectionId,
            msg.grantId,
            summary.provider === 'local-pty' ? 'terminal.read' : 'session.read',
            {
              workspaceId: summary.workspaceId,
              sessionId: summary.sessionId,
              provider: summary.provider
            }
          )

          const attachment = await this.registry.attach(ctx, msg.sessionId)
          const wantsTerminalLease =
            summary.provider === 'local-pty' && grant.scope.actions.includes('terminal.input')

          let handle: ManagedStreamHandle | undefined
          const subRecord = this.subscriptions.add({
            connectionId,
            grantId: grant.grantId,
            sessionId: summary.sessionId,
            streamId: attachment.streamId,
            epoch: attachment.epoch,
            requestTerminalLease: wantsTerminalLease,
            cleanup: () => {
              handle?.stop()
            }
          })

          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.session.attach.ok',
            requestId: msg.requestId,
            subscriptionId: subRecord.subscriptionId,
            sessionId: summary.sessionId,
            epoch: attachment.epoch,
            ...(subRecord.leaseId ? { leaseId: subRecord.leaseId } : {}),
            summary
          })

          const matchingCursor = msg.cursors?.find((c) => c.streamId === attachment.streamId)
          handle = await attachStreamWithReplay({
            connectionId,
            subscriptionId: subRecord.subscriptionId,
            attachment,
            requestedCursor: matchingCursor,
            send: this.send
          })
          this.streamHandles.set(subRecord.subscriptionId, handle)
          this.onStateChanged?.()
          return
        }

        case 'agent.session.detach': {
          this.authorization.authorize(connectionId, msg.grantId, 'session.read')
          this.streamHandles.get(msg.subscriptionId)?.stop()
          this.streamHandles.delete(msg.subscriptionId)
          this.subscriptions.remove(connectionId, msg.subscriptionId)
          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.session.detach.ok',
            requestId: msg.requestId,
            subscriptionId: msg.subscriptionId
          })
          this.onStateChanged?.()
          return
        }

        case 'agent.prompt': {
          const grant = this.authorization.authorize(connectionId, msg.grantId, 'session.prompt', {
            workspaceId: msg.workspaceId,
            sessionId: msg.sessionId
          })
          const ctx = this.buildProviderContext(grant)
          const summary = await this.registry.getSession(ctx, msg.sessionId)
          if (!summary) {
            throw new RemoteAgentError('SESSION_NOT_FOUND', `Session not found: ${msg.sessionId}`)
          }
          if (summary.workspaceId !== msg.workspaceId) {
            throw new RemoteAgentError('WORKSPACE_FORBIDDEN', 'Workspace mismatch for session')
          }
          if (summary.epoch !== msg.expectedEpoch) {
            throw new RemoteAgentError(
              'EPOCH_MISMATCH',
              'Session epoch has changed; re-attach required'
            )
          }
          const key = buildIdempotencyKey({
            accountId: grant.accountId,
            sourceNodeId: grant.sourceNodeId,
            targetNodeId: grant.targetNodeId,
            requestId: msg.requestId
          })
          const digest = computeActionDigest('agent.prompt', {
            workspaceId: msg.workspaceId,
            sessionId: msg.sessionId,
            text: msg.text
          })
          const { entry } = await this.ledger.executeOnce(key, digest, async () => {
            const res = await this.registry.prompt(ctx, msg.sessionId, msg.text, {
              requestId: msg.requestId
            })
            return { result: res, runId: res.runId }
          })
          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.request.accepted',
            requestId: msg.requestId,
            sessionId: msg.sessionId,
            ...(entry.runId ? { runId: entry.runId } : {}),
            acceptedAt: new Date(entry.createdAt).toISOString()
          })
          return
        }

        case 'agent.cancel': {
          const grant = this.authorization.authorize(connectionId, msg.grantId, 'session.cancel', {
            workspaceId: msg.workspaceId,
            sessionId: msg.sessionId
          })
          const ctx = this.buildProviderContext(grant)
          const summary = await this.registry.getSession(ctx, msg.sessionId)
          if (!summary) {
            throw new RemoteAgentError('SESSION_NOT_FOUND', `Session not found: ${msg.sessionId}`)
          }
          if (summary.epoch !== msg.expectedEpoch) {
            throw new RemoteAgentError('EPOCH_MISMATCH', 'Session epoch mismatch')
          }
          const key = buildIdempotencyKey({
            accountId: grant.accountId,
            sourceNodeId: grant.sourceNodeId,
            targetNodeId: grant.targetNodeId,
            requestId: msg.requestId
          })
          const digest = computeActionDigest('agent.cancel', {
            sessionId: msg.sessionId,
            runId: msg.runId
          })
          const { entry } = await this.ledger.executeOnce(key, digest, async () => {
            await this.registry.cancel(ctx, msg.sessionId, msg.runId)
            return { result: { cancelled: true } }
          })
          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.request.accepted',
            requestId: msg.requestId,
            sessionId: msg.sessionId,
            ...(msg.runId ? { runId: msg.runId } : {}),
            acceptedAt: new Date(entry.createdAt).toISOString()
          })
          return
        }

        case 'agent.approval.list': {
          const grant = this.authorization.authorize(connectionId, msg.grantId, 'session.read', {
            sessionId: msg.sessionId
          })
          const items = await this.registry.listApprovals(
            this.buildProviderContext(grant),
            msg.sessionId
          )
          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.approval.list.ok',
            requestId: msg.requestId,
            items
          })
          return
        }

        case 'agent.approval.resolve': {
          const grant = this.authorization.authorize(
            connectionId,
            msg.grantId,
            'approval.resolve',
            {
              workspaceId: msg.workspaceId,
              sessionId: msg.sessionId
            }
          )
          const ctx = this.buildProviderContext(grant)
          const summary = await this.registry.getSession(ctx, msg.sessionId)
          if (!summary) {
            throw new RemoteAgentError('SESSION_NOT_FOUND', `Session not found: ${msg.sessionId}`)
          }
          if (summary.epoch !== msg.expectedEpoch) {
            throw new RemoteAgentError('EPOCH_MISMATCH', 'Session epoch mismatch')
          }
          const resolved = await this.ledger.resolveApprovalOnce(
            {
              sessionId: msg.sessionId,
              approvalId: msg.approvalId,
              revision: msg.revision,
              decision: msg.decision
            },
            () =>
              this.registry.resolveApproval(ctx, {
                sessionId: msg.sessionId,
                approvalId: msg.approvalId,
                runId: msg.runId,
                decision: msg.decision,
                revision: msg.revision
              })
          )
          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.approval.resolve.ok',
            requestId: msg.requestId,
            approvalId: msg.approvalId,
            runId: msg.runId,
            decision: msg.decision,
            revision: msg.revision,
            resolvedAt: resolved.resolvedAt
          })
          return
        }

        case 'agent.terminal.input': {
          const grant = this.authorization.authorize(connectionId, msg.grantId, 'terminal.input', {
            workspaceId: msg.workspaceId,
            sessionId: msg.sessionId
          })
          this.assertTerminalWriteLease(connectionId, msg.sessionId, msg.leaseId)
          const ctx = this.buildProviderContext(grant)
          const summary = await this.registry.getSession(ctx, msg.sessionId)
          if (!summary) {
            throw new RemoteAgentError('SESSION_NOT_FOUND', `Session not found: ${msg.sessionId}`)
          }
          if (summary.epoch !== msg.expectedEpoch) {
            throw new RemoteAgentError('EPOCH_MISMATCH', 'Session epoch mismatch')
          }
          const key = buildIdempotencyKey({
            accountId: grant.accountId,
            sourceNodeId: grant.sourceNodeId,
            targetNodeId: grant.targetNodeId,
            requestId: msg.requestId
          })
          const digest = computeActionDigest('agent.terminal.input', {
            sessionId: msg.sessionId,
            data: msg.data
          })
          const { result } = await this.ledger.executeOnce(key, digest, async () => {
            const res = await this.registry.terminalInput(ctx, msg.sessionId, msg.data)
            return { result: res }
          })
          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.terminal.input.ok',
            requestId: msg.requestId,
            acceptedBytes: result?.acceptedBytes ?? Buffer.byteLength(msg.data, 'utf8')
          })
          return
        }

        case 'agent.terminal.resize': {
          const grant = this.authorization.authorize(connectionId, msg.grantId, 'terminal.resize', {
            workspaceId: msg.workspaceId,
            sessionId: msg.sessionId
          })
          this.assertTerminalWriteLease(connectionId, msg.sessionId, msg.leaseId)
          const ctx = this.buildProviderContext(grant)
          await this.registry.terminalResize(ctx, msg.sessionId, msg.cols, msg.rows)
          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.terminal.resize.ok',
            requestId: msg.requestId,
            cols: msg.cols,
            rows: msg.rows
          })
          return
        }

        case 'agent.stream.ack': {
          this.authorization.authorize(connectionId, msg.grantId, 'session.read')
          const sub = this.subscriptions.get(connectionId, msg.subscriptionId)
          if (sub) {
            sub.lastAckedSeq = Math.max(sub.lastAckedSeq, msg.cursor.seq)
            this.streamHandles.get(msg.subscriptionId)?.ack(msg.cursor)
          }
          return
        }

        case 'agent.request.status': {
          const grant = this.authorization.authorize(connectionId, msg.grantId, 'session.read')
          const key = buildIdempotencyKey({
            accountId: grant.accountId,
            sourceNodeId: grant.sourceNodeId,
            targetNodeId: grant.targetNodeId,
            requestId: msg.originalRequestId
          })
          const entry = this.ledger.getStatus(key)
          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.request.status.ok',
            requestId: msg.requestId,
            originalRequestId: msg.originalRequestId,
            status: entry?.status ?? 'unknown',
            ...(entry?.runId ? { runId: entry.runId } : {}),
            ...(entry?.errorCode ? { errorCode: entry.errorCode } : {}),
            ...(entry?.message ? { message: entry.message } : {})
          })
          return
        }

        case 'agent.session.resume': {
          const grant = this.authorization.authorize(connectionId, msg.grantId, 'session.resume', {
            workspaceId: msg.workspaceId,
            sessionId: msg.sessionId
          })
          const resumed = await this.history.resumeSession(
            this.buildProviderContext(grant),
            msg.workspaceId,
            msg.sessionId
          )
          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.session.resume.ok',
            requestId: msg.requestId,
            sessionId: resumed.sessionId,
            restored: resumed.restored,
            ...(resumed.summary ? { summary: resumed.summary } : {})
          })
          return
        }

        case 'agent.history.page': {
          const grant = this.authorization.authorize(connectionId, msg.grantId, 'history.read', {
            sessionId: msg.sessionId
          })
          const page = await this.history.getHistoryPage(
            this.buildProviderContext(grant),
            msg.sessionId,
            { beforeCursor: msg.beforeCursor, limit: msg.limit }
          )
          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.history.page.ok',
            requestId: msg.requestId,
            sessionId: page.sessionId,
            items: page.items,
            ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
            hasMore: page.hasMore,
            truncated: page.truncated,
            source: page.source
          })
          return
        }

        case 'agent.task.submit': {
          const grant = this.authorization.authorize(connectionId, msg.grantId, 'task.submit', {
            workspaceId: msg.workspaceId
          })
          if (!this.taskScheduler) {
            throw new RemoteAgentError(
              'PROVIDER_UNAVAILABLE',
              'Background task scheduler is not enabled on this desktop'
            )
          }
          const task = this.taskScheduler.submit({
            requestId: msg.requestId,
            accountId: grant.accountId,
            sourceNodeId: grant.sourceNodeId,
            nodeId: grant.targetNodeId,
            workspaceId: msg.workspaceId,
            profileId: msg.profileId,
            prompt: msg.prompt,
            priority: msg.priority,
            sessionId: msg.sessionId
          })
          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.task.submit.ok',
            requestId: msg.requestId,
            task
          })
          return
        }

        case 'agent.task.list': {
          this.authorization.authorize(connectionId, msg.grantId, 'session.read', {
            workspaceId: msg.workspaceId
          })
          const items = this.taskScheduler
            ? this.taskScheduler.list({
                workspaceId: msg.workspaceId,
                states: msg.states,
                limit: msg.limit
              })
            : []
          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.task.list.ok',
            requestId: msg.requestId,
            items
          })
          return
        }

        case 'agent.task.cancel': {
          this.authorization.authorize(connectionId, msg.grantId, 'task.cancel')
          if (!this.taskScheduler) {
            throw new RemoteAgentError(
              'PROVIDER_UNAVAILABLE',
              'Background task scheduler is not enabled on this desktop'
            )
          }
          const cancelled = await this.taskScheduler.cancel(msg.taskId)
          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.task.cancel.ok',
            requestId: msg.requestId,
            taskId: cancelled.taskId,
            state: cancelled.state
          })
          return
        }

        case 'agent.lease.acquire': {
          const requiredAction = msg.mode === 'read-write' ? 'terminal.input' : 'terminal.read'
          const grant = this.authorization.authorize(connectionId, msg.grantId, requiredAction, {
            workspaceId: msg.workspaceId,
            sessionId: msg.sessionId
          })
          const summary = await this.registry.getSession(
            this.buildProviderContext(grant),
            msg.sessionId
          )
          if (!summary) {
            throw new RemoteAgentError('SESSION_NOT_FOUND', `Session not found: ${msg.sessionId}`)
          }
          if (summary.workspaceId !== msg.workspaceId) {
            throw new RemoteAgentError('WORKSPACE_FORBIDDEN', 'Workspace mismatch for lease')
          }
          const lease = this.leases.acquire(connectionId, msg.sessionId, msg.mode)
          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.lease.acquire.ok',
            requestId: msg.requestId,
            lease
          })
          return
        }

        case 'agent.lease.release': {
          this.authorization.authorize(connectionId, msg.grantId, 'terminal.read', {
            sessionId: msg.sessionId
          })
          const ok = this.leases.release(connectionId, msg.sessionId, msg.leaseId)
          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.lease.release.ok',
            requestId: msg.requestId,
            leaseId: msg.leaseId,
            ok
          })
          return
        }

        case 'agent.task.route': {
          const grant = this.authorization.authorize(connectionId, msg.grantId, 'task.route', {
            workspaceId: msg.workspaceId
          })
          if (!this.taskRouter) {
            throw new RemoteAgentError(
              'PROVIDER_UNAVAILABLE',
              'Cross-node task router is not enabled on this desktop'
            )
          }
          const routed = this.taskRouter.routeTask({
            taskId: `task-${msg.requestId}`,
            workspaceId: msg.workspaceId,
            profileId: msg.profileId,
            promptPreview: msg.prompt,
            targetNodeId: msg.targetNodeId ?? grant.targetNodeId,
            routingPolicy: msg.routingPolicy,
            priority: msg.priority
          })
          this.audit.record({
            requestId: msg.requestId,
            actorDeviceId: grant.sourceNodeId,
            targetDeviceId: routed.assignedNodeId,
            taskId: routed.task.taskId,
            action: 'agent.task.route',
            decision: 'allowed',
            summary: `Routed task to ${routed.assignedNodeId} (${routed.routingPolicy})`
          })
          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.task.route.ok',
            requestId: msg.requestId,
            task: routed.task,
            assignedNodeId: routed.assignedNodeId,
            ownershipVersion: routed.ownershipVersion
          })
          return
        }

        case 'agent.task.reassign': {
          const grant = this.authorization.authorize(connectionId, msg.grantId, 'task.reassign')
          if (!this.taskRouter) {
            throw new RemoteAgentError(
              'PROVIDER_UNAVAILABLE',
              'Cross-node task router is not enabled on this desktop'
            )
          }
          const reassigned = this.taskRouter.reassignTask({
            taskId: msg.taskId,
            fromNodeId: msg.fromNodeId,
            toNodeId: msg.toNodeId,
            expectedOwnershipVersion: msg.expectedOwnershipVersion,
            confirmed: msg.confirmed
          })
          this.audit.record({
            requestId: msg.requestId,
            actorDeviceId: grant.sourceNodeId,
            targetDeviceId: reassigned.assignedNodeId,
            taskId: reassigned.task.taskId,
            action: 'agent.task.reassign',
            decision: 'allowed',
            summary: `Reassigned task from ${msg.fromNodeId} to ${reassigned.assignedNodeId} (v${reassigned.ownershipVersion})`
          })
          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.task.reassign.ok',
            requestId: msg.requestId,
            taskId: reassigned.task.taskId,
            fromNodeId: msg.fromNodeId,
            toNodeId: reassigned.assignedNodeId,
            ownershipVersion: reassigned.ownershipVersion,
            reassignedAt: reassigned.reassignedAt ?? new Date().toISOString()
          })
          return
        }

        case 'agent.audit.query': {
          this.authorization.authorize(connectionId, msg.grantId, 'audit.read', {
            sessionId: msg.sessionId
          })
          const page = this.audit.query({
            nodeId: msg.nodeId,
            sessionId: msg.sessionId,
            action: msg.action,
            since: msg.since,
            limit: msg.limit
          })
          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.audit.query.ok',
            requestId: msg.requestId,
            items: page.items,
            hasMore: page.hasMore
          })
          return
        }

        case 'agent.notification.ack': {
          const grant = this.authorization.authorize(
            connectionId,
            msg.grantId,
            'notification.ack'
          )
          const acknowledgedAt = new Date().toISOString()
          this.audit.record({
            requestId: msg.requestId,
            actorDeviceId: grant.sourceNodeId,
            targetDeviceId: grant.targetNodeId,
            action: 'agent.notification.ack',
            decision: 'allowed',
            summary: `Acknowledged notification ${msg.notificationId}`
          })
          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.notification.ack.ok',
            requestId: msg.requestId,
            notificationId: msg.notificationId,
            acknowledgedAt
          })
          return
        }

        default: {
          this.send(
            connectionId,
            createRemoteAgentError(
              'PROTOCOL_UNSUPPORTED',
              `Unsupported agent RPC kind: ${msg.kind}`,
              {
                requestId
              }
            )
          )
        }
      }
    } catch (error) {
      if (error instanceof AgentTaskRoutingError) {
        this.send(
          connectionId,
          createRemoteAgentError(error.code, error.message, {
            requestId,
            retryable: false
          })
        )
        return
      }
      if (error instanceof RemoteAgentError) {
        this.send(
          connectionId,
          createRemoteAgentError(error.code, error.message, {
            requestId,
            retryable: error.retryable
          })
        )
        return
      }
      this.send(
        connectionId,
        createRemoteAgentError(
          'INTERNAL_ERROR',
          error instanceof Error ? error.message : String(error),
          { requestId }
        )
      )
    }
  }
}
