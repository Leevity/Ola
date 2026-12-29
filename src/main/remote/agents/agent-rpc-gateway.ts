import {
  DEFAULT_MAX_SUBSCRIPTIONS,
  MAX_REMOTE_AGENT_FRAME_BYTES,
  OLA_REMOTE_RPC_VERSION,
  REMOTE_AGENT_FEATURES,
  createRemoteAgentError,
  parseRemoteAgentRpc,
  type RemoteAgentErrorCode,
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
import type { AgentNotificationPublisher } from './agent-notification-publisher'
import { AgentTaskRouter, AgentTaskRoutingError } from './agent-task-routing'
import type { AgentTaskScheduler } from './agent-task-scheduler'
import { TerminalInputLeaseManager } from './terminal-input-lease'
import type { EdgeOrchestrator } from '../../orchestrator/orchestrator'
import type { ArtifactCollector } from '../../external-runners/artifact-collector'
import type { ExternalRunnerDescriptor } from '../../external-runners/external-cli-runner'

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
  notificationPublisher?: Pick<AgentNotificationPublisher, 'publish'>
  orchestrator?: EdgeOrchestrator
  artifacts?: ArtifactCollector
  externalRunners?: readonly ExternalRunnerDescriptor[]
  workspaces: AgentWorkspaceResolver
  send: (connectionId: string, message: RemoteAgentRpcMessage) => void
  ensureVerificationKey?: () => Promise<void>
  onNotificationAck?: (
    notificationId: string,
    grant: ActiveAgentGrant,
    acknowledgedAt: string
  ) => void | Promise<void>
  onRunTraceEvent?: (event: {
    runId: string
    sessionId?: string
    action: string
    status: 'started' | 'completed' | 'failed' | 'cancelled'
    requestId?: string
    errorCode?: string
  }) => void
  onStateChanged?: () => void
}

const DENIED_ERROR_CODES = new Set<RemoteAgentErrorCode>([
  'AUTH_REQUIRED',
  'TOKEN_EXPIRED',
  'DEVICE_FORBIDDEN',
  'WORKSPACE_FORBIDDEN',
  'CAPABILITY_DENIED'
])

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
  private readonly notificationPublisher?: Pick<AgentNotificationPublisher, 'publish'>
  private readonly orchestrator?: EdgeOrchestrator
  private readonly artifacts?: ArtifactCollector
  private readonly externalRunners?: readonly ExternalRunnerDescriptor[]
  private readonly workspaces: AgentWorkspaceResolver
  private readonly send: (connectionId: string, message: RemoteAgentRpcMessage) => void
  private readonly ensureVerificationKey?: () => Promise<void>
  private readonly onNotificationAck?: AgentRpcGatewayOptions['onNotificationAck']
  private readonly onRunTraceEvent?: AgentRpcGatewayOptions['onRunTraceEvent']
  private readonly onStateChanged?: () => void
  private readonly streamHandles = new Map<string, ManagedStreamHandle>()
  private readonly activeRunIdsBySession = new Map<string, string>()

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
    this.notificationPublisher = options.notificationPublisher
    this.orchestrator = options.orchestrator
    this.artifacts = options.artifacts
    this.externalRunners = options.externalRunners
    this.workspaces = options.workspaces
    this.send = options.send
    this.ensureVerificationKey = options.ensureVerificationKey
    this.onNotificationAck = options.onNotificationAck
    this.onRunTraceEvent = options.onRunTraceEvent
    this.onStateChanged = options.onStateChanged
  }

  private assertTerminalWriteLease(connectionId: string, sessionId: string, leaseId: string): void {
    if (this.leases.isManaged(sessionId, leaseId)) {
      this.leases.assertWriteLease(connectionId, sessionId, leaseId)
      return
    }
    this.subscriptions.assertTerminalLease(connectionId, sessionId, leaseId)
  }

  private recordAuditAllowed(
    grant: ActiveAgentGrant,
    input: {
      requestId: string
      action: string
      summary: string
      sessionId?: string
      taskId?: string
      runId?: string
    }
  ): void {
    this.audit.record({
      accountId: grant.accountId,
      requestId: input.requestId,
      actorDeviceId: grant.sourceNodeId,
      targetDeviceId: grant.targetNodeId,
      sessionId: input.sessionId,
      taskId: input.taskId,
      runId: input.runId,
      action: input.action,
      decision: 'allowed',
      summary: input.summary
    })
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
    let activeGrant: ActiveAgentGrant | undefined

    try {
      switch (msg.kind) {
        case 'agent.hello': {
          await this.ensureVerificationKey?.()
          const grant = this.authorization.bindTicket(connectionId, msg.ticket)
          activeGrant = grant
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
          await this.ensureVerificationKey?.()
          const grant = this.authorization.bindTicket(connectionId, msg.ticket)
          activeGrant = grant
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
          activeGrant = grant
          const items = await this.workspaces.listAuthorizedWorkspaces(grant)
          const effectiveWorkspaceId = msg.workspaceId ?? grant.scope.workspaceId
          const filtered = effectiveWorkspaceId
            ? items.filter((w) => w.workspaceId === effectiveWorkspaceId)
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
          activeGrant = grant
          const effectiveWorkspaceId = msg.workspaceId ?? grant.scope.workspaceId
          const { items } = await this.registry.listProfiles(
            this.buildProviderContext(grant),
            effectiveWorkspaceId
          )
          const existingIds = new Set(items.map((p) => p.profileId))
          const runnerProfiles = (this.externalRunners ?? [])
            .filter((r) => r.available && !existingIds.has(`runner:${r.id}`))
            .map((r) => ({
              profileId: `runner:${r.id}`,
              provider: 'external-acp' as const,
              name: r.name,
              description: `External CLI runner (${r.protocol}, mode=${r.defaultPermissionMode})`,
              capabilities: [
                'session.read',
                'session.create',
                'session.prompt',
                'session.cancel'
              ] as const
            }))
          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.profile.list.ok',
            requestId: msg.requestId,
            items: [
              ...items,
              ...runnerProfiles.map((p) => ({ ...p, capabilities: [...p.capabilities] }))
            ]
          })
          return
        }

        case 'agent.session.list': {
          const grant = this.authorization.authorize(connectionId, msg.grantId, 'session.read', {
            workspaceId: msg.workspaceId
          })
          activeGrant = grant
          const effectiveWorkspaceId = msg.workspaceId ?? grant.scope.workspaceId
          const { items } = await this.registry.listSessions(
            this.buildProviderContext(grant),
            effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : undefined
          )
          const scopedItems = grant.scope.sessionId
            ? items.filter((item) => item.sessionId === grant.scope.sessionId)
            : items
          const limit = msg.limit ?? 50
          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.session.list.ok',
            requestId: msg.requestId,
            items: scopedItems.slice(0, limit)
          })
          return
        }

        case 'agent.session.create': {
          const grant = this.authorization.authorize(connectionId, msg.grantId, 'session.create', {
            workspaceId: msg.workspaceId
          })
          activeGrant = grant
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
          this.recordAuditAllowed(grant, {
            requestId: msg.requestId,
            sessionId: summary.sessionId,
            action: 'agent.session.create',
            summary: `Created ${summary.provider} session in workspace ${msg.workspaceId}`
          })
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
          activeGrant = grant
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
            send: (connId, outMsg) => {
              if (outMsg.kind === 'agent.event') {
                if (outMsg.eventType === 'run.completed') {
                  this.notificationPublisher?.publish({
                    eventType: 'run.completed',
                    sessionId: outMsg.sessionId
                  })
                } else if (outMsg.eventType === 'run.failed') {
                  this.notificationPublisher?.publish({
                    eventType: 'run.failed',
                    sessionId: outMsg.sessionId
                  })
                } else if (outMsg.eventType === 'approval.pending') {
                  const approvalId =
                    typeof outMsg.payload?.approvalId === 'string'
                      ? outMsg.payload.approvalId.trim()
                      : undefined
                  if (approvalId) {
                    this.notificationPublisher?.publish({
                      eventType: 'approval.pending',
                      sessionId: outMsg.sessionId,
                      approvalId,
                      ...(typeof outMsg.payload?.expiresAt === 'string'
                        ? { expiresAt: outMsg.payload.expiresAt }
                        : {})
                    })
                  }
                }

                const payloadRunId =
                  typeof outMsg.payload?.runId === 'string' && outMsg.payload.runId.trim()
                    ? outMsg.payload.runId.trim()
                    : this.activeRunIdsBySession.get(outMsg.sessionId)
                if (payloadRunId) {
                  if (outMsg.eventType === 'run.completed') {
                    this.activeRunIdsBySession.delete(outMsg.sessionId)
                    this.onRunTraceEvent?.({
                      runId: payloadRunId,
                      sessionId: outMsg.sessionId,
                      action: 'agent.run.completed',
                      status: 'completed'
                    })
                  } else if (outMsg.eventType === 'run.failed') {
                    this.activeRunIdsBySession.delete(outMsg.sessionId)
                    this.onRunTraceEvent?.({
                      runId: payloadRunId,
                      sessionId: outMsg.sessionId,
                      action: 'agent.run.failed',
                      status: 'failed',
                      errorCode:
                        typeof outMsg.payload?.code === 'string' ? outMsg.payload.code : undefined
                    })
                  } else if (outMsg.eventType === 'run.cancelled') {
                    this.activeRunIdsBySession.delete(outMsg.sessionId)
                    this.onRunTraceEvent?.({
                      runId: payloadRunId,
                      sessionId: outMsg.sessionId,
                      action: 'agent.run.cancelled',
                      status: 'cancelled'
                    })
                  }
                }
              }
              this.send(connId, outMsg)
            }
          })
          this.streamHandles.set(subRecord.subscriptionId, handle)
          this.onStateChanged?.()
          return
        }

        case 'agent.session.detach': {
          activeGrant = this.authorization.authorize(connectionId, msg.grantId, 'session.read')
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
          activeGrant = grant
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
          this.recordAuditAllowed(grant, {
            requestId: msg.requestId,
            sessionId: msg.sessionId,
            runId: entry.runId,
            action: 'agent.prompt',
            summary: `Submitted prompt to session ${msg.sessionId}`
          })
          if (entry.runId) {
            this.activeRunIdsBySession.set(msg.sessionId, entry.runId)
            this.onRunTraceEvent?.({
              runId: entry.runId,
              sessionId: msg.sessionId,
              action: 'agent.prompt',
              status: 'started',
              requestId: msg.requestId
            })
          }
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
          activeGrant = grant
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
          const cancelledRunId = msg.runId ?? this.activeRunIdsBySession.get(msg.sessionId)
          if (cancelledRunId) {
            this.activeRunIdsBySession.delete(msg.sessionId)
            this.onRunTraceEvent?.({
              runId: cancelledRunId,
              sessionId: msg.sessionId,
              action: 'agent.cancel',
              status: 'cancelled',
              requestId: msg.requestId
            })
          }
          this.recordAuditAllowed(grant, {
            requestId: msg.requestId,
            sessionId: msg.sessionId,
            runId: cancelledRunId,
            action: 'agent.cancel',
            summary: `Cancelled run on session ${msg.sessionId}`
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
          activeGrant = grant
          const effectiveSessionId = msg.sessionId ?? grant.scope.sessionId
          const items = await this.registry.listApprovals(
            this.buildProviderContext(grant),
            effectiveSessionId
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
          activeGrant = grant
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
          this.recordAuditAllowed(grant, {
            requestId: msg.requestId,
            sessionId: msg.sessionId,
            runId: msg.runId,
            action: 'agent.approval.resolve',
            summary: `Resolved approval ${msg.approvalId} (${msg.decision})`
          })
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
          activeGrant = grant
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
          const acceptedBytes = result?.acceptedBytes ?? Buffer.byteLength(msg.data, 'utf8')
          this.recordAuditAllowed(grant, {
            requestId: msg.requestId,
            sessionId: msg.sessionId,
            action: 'agent.terminal.input',
            summary: `Terminal input (${acceptedBytes} bytes) on ${msg.sessionId}`
          })
          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.terminal.input.ok',
            requestId: msg.requestId,
            acceptedBytes
          })
          return
        }

        case 'agent.terminal.resize': {
          const grant = this.authorization.authorize(connectionId, msg.grantId, 'terminal.resize', {
            workspaceId: msg.workspaceId,
            sessionId: msg.sessionId
          })
          activeGrant = grant
          this.assertTerminalWriteLease(connectionId, msg.sessionId, msg.leaseId)
          const ctx = this.buildProviderContext(grant)
          await this.registry.terminalResize(ctx, msg.sessionId, msg.cols, msg.rows)
          this.recordAuditAllowed(grant, {
            requestId: msg.requestId,
            sessionId: msg.sessionId,
            action: 'agent.terminal.resize',
            summary: `Resized terminal ${msg.sessionId} to ${msg.cols}x${msg.rows}`
          })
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
          activeGrant = this.authorization.authorize(connectionId, msg.grantId, 'session.read')
          const sub = this.subscriptions.get(connectionId, msg.subscriptionId)
          if (sub) {
            sub.lastAckedSeq = Math.max(sub.lastAckedSeq, msg.cursor.seq)
            this.streamHandles.get(msg.subscriptionId)?.ack(msg.cursor)
          }
          return
        }

        case 'agent.request.status': {
          const grant = this.authorization.authorize(connectionId, msg.grantId, 'session.read')
          activeGrant = grant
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
          activeGrant = grant
          const resumed = await this.history.resumeSession(
            this.buildProviderContext(grant),
            msg.workspaceId,
            msg.sessionId
          )
          this.recordAuditAllowed(grant, {
            requestId: msg.requestId,
            sessionId: resumed.sessionId,
            action: 'agent.session.resume',
            summary: `Resumed session ${resumed.sessionId} (restored=${resumed.restored})`
          })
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
          activeGrant = grant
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
          activeGrant = grant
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
          this.recordAuditAllowed(grant, {
            requestId: msg.requestId,
            sessionId: task.sessionId,
            taskId: task.taskId,
            action: 'agent.task.submit',
            summary: `Submitted background task ${task.taskId} in workspace ${msg.workspaceId}`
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
          const grant = this.authorization.authorize(connectionId, msg.grantId, 'session.read', {
            workspaceId: msg.workspaceId
          })
          activeGrant = grant
          const effectiveWorkspaceId = msg.workspaceId ?? grant.scope.workspaceId
          const items = this.taskScheduler
            ? this.taskScheduler.list({
                workspaceId: effectiveWorkspaceId,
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
          const existingTask = this.taskScheduler?.get(msg.taskId)
          const grant = this.authorization.authorize(connectionId, msg.grantId, 'task.cancel', {
            workspaceId: existingTask?.workspaceId
          })
          activeGrant = grant
          if (!this.taskScheduler) {
            throw new RemoteAgentError(
              'PROVIDER_UNAVAILABLE',
              'Background task scheduler is not enabled on this desktop'
            )
          }
          const cancelled = await this.taskScheduler.cancel(msg.taskId)
          this.recordAuditAllowed(grant, {
            requestId: msg.requestId,
            taskId: cancelled.taskId,
            action: 'agent.task.cancel',
            summary: `Cancelled task ${cancelled.taskId}`
          })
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
          activeGrant = grant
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
          activeGrant = this.authorization.authorize(connectionId, msg.grantId, 'terminal.read', {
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
          activeGrant = grant
          if (!this.taskRouter) {
            throw new RemoteAgentError(
              'PROVIDER_UNAVAILABLE',
              'Cross-node task router is not enabled on this desktop'
            )
          }
          const key = buildIdempotencyKey({
            accountId: grant.accountId,
            sourceNodeId: grant.sourceNodeId,
            targetNodeId: grant.targetNodeId,
            requestId: msg.requestId
          })
          const digest = computeActionDigest('agent.task.route', {
            workspaceId: msg.workspaceId,
            profileId: msg.profileId,
            prompt: msg.prompt,
            targetNodeId: msg.targetNodeId ?? grant.targetNodeId,
            routingPolicy: msg.routingPolicy,
            priority: msg.priority
          })
          const { result: routed, deduplicated } = await this.ledger.executeOnce(
            key,
            digest,
            async () => {
              const next = this.taskRouter!.routeTask({
                taskId: `task-${msg.requestId}`,
                workspaceId: msg.workspaceId,
                profileId: msg.profileId,
                promptPreview: msg.prompt,
                targetNodeId: msg.targetNodeId ?? grant.targetNodeId,
                routingPolicy: msg.routingPolicy,
                priority: msg.priority
              })
              if (next.assignedNodeId === grant.targetNodeId && this.taskScheduler) {
                this.taskScheduler.submit({
                  requestId: msg.requestId,
                  accountId: grant.accountId,
                  sourceNodeId: grant.sourceNodeId,
                  nodeId: next.assignedNodeId,
                  workspaceId: msg.workspaceId,
                  profileId: msg.profileId,
                  prompt: msg.prompt,
                  priority: msg.priority
                })
              }
              return { result: next }
            }
          )
          if (!routed) {
            throw new RemoteAgentError('REQUEST_OUTCOME_UNKNOWN', 'Task route outcome unknown')
          }
          if (!deduplicated) {
            this.audit.record({
              accountId: grant.accountId,
              requestId: msg.requestId,
              actorDeviceId: grant.sourceNodeId,
              targetDeviceId: routed.assignedNodeId,
              taskId: routed.task.taskId,
              action: 'agent.task.route',
              decision: 'allowed',
              summary: `Routed task to ${routed.assignedNodeId} (${routed.routingPolicy})`
            })
          }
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
          if (!this.taskRouter) {
            this.authorization.authorize(connectionId, msg.grantId, 'task.reassign')
            throw new RemoteAgentError(
              'PROVIDER_UNAVAILABLE',
              'Cross-node task router is not enabled on this desktop'
            )
          }
          const existingRouted = this.taskRouter.getEntry(msg.taskId)
          const grant = this.authorization.authorize(connectionId, msg.grantId, 'task.reassign', {
            workspaceId: existingRouted?.task.workspaceId
          })
          activeGrant = grant
          const key = buildIdempotencyKey({
            accountId: grant.accountId,
            sourceNodeId: grant.sourceNodeId,
            targetNodeId: grant.targetNodeId,
            requestId: msg.requestId
          })
          const digest = computeActionDigest('agent.task.reassign', {
            taskId: msg.taskId,
            fromNodeId: msg.fromNodeId,
            toNodeId: msg.toNodeId,
            expectedOwnershipVersion: msg.expectedOwnershipVersion,
            confirmed: msg.confirmed
          })
          const { result: reassigned, deduplicated } = await this.ledger.executeOnce(
            key,
            digest,
            async () => {
              const next = this.taskRouter!.reassignTask({
                taskId: msg.taskId,
                fromNodeId: msg.fromNodeId,
                toNodeId: msg.toNodeId,
                expectedOwnershipVersion: msg.expectedOwnershipVersion,
                confirmed: msg.confirmed
              })
              return { result: next }
            }
          )
          if (!reassigned) {
            throw new RemoteAgentError('REQUEST_OUTCOME_UNKNOWN', 'Task reassign outcome unknown')
          }
          if (!deduplicated) {
            this.audit.record({
              accountId: grant.accountId,
              requestId: msg.requestId,
              actorDeviceId: grant.sourceNodeId,
              targetDeviceId: reassigned.assignedNodeId,
              taskId: reassigned.task.taskId,
              action: 'agent.task.reassign',
              decision: 'allowed',
              summary: `Reassigned task from ${msg.fromNodeId} to ${reassigned.assignedNodeId} (v${reassigned.ownershipVersion})`
            })
          }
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
          const grant = this.authorization.authorize(connectionId, msg.grantId, 'audit.read', {
            sessionId: msg.sessionId
          })
          activeGrant = grant
          const page = this.audit.query({
            accountId: grant.accountId,
            nodeId: msg.nodeId,
            sessionId: msg.sessionId ?? grant.scope.sessionId,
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
          const grant = this.authorization.authorize(connectionId, msg.grantId, 'notification.ack')
          activeGrant = grant
          const acknowledgedAt = new Date().toISOString()
          await this.onNotificationAck?.(msg.notificationId, grant, acknowledgedAt)
          this.recordAuditAllowed(grant, {
            requestId: msg.requestId,
            action: 'agent.notification.ack',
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

        case 'agent.ticket.list': {
          const grant = this.authorization.authorize(connectionId, msg.grantId, 'session.read', {
            workspaceId: msg.workspaceId
          })
          activeGrant = grant
          const effectiveWorkspaceId = msg.workspaceId ?? grant.scope.workspaceId
          const items = this.orchestrator
            ? this.orchestrator
                .listTickets(effectiveWorkspaceId)
                .slice(0, msg.limit ?? 50)
                .map((t) => ({ ...t }))
            : []
          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.ticket.list.ok',
            requestId: msg.requestId,
            items
          })
          return
        }

        case 'agent.ticket.get': {
          activeGrant = this.authorization.authorize(connectionId, msg.grantId, 'session.read')
          const ticket = this.orchestrator?.getTicket(msg.ticketId) ?? null
          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.ticket.get.ok',
            requestId: msg.requestId,
            ticket: ticket ? { ...ticket } : null
          })
          return
        }

        case 'agent.handoff.list': {
          activeGrant = this.authorization.authorize(connectionId, msg.grantId, 'session.read')
          const items = this.orchestrator
            ? this.orchestrator
                .listHandoffs(msg.ticketId)
                .slice(0, msg.limit ?? 50)
                .map((h) => ({ ...h }))
            : []
          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.handoff.list.ok',
            requestId: msg.requestId,
            items
          })
          return
        }

        case 'agent.orchestrator.confirm': {
          const grant = this.authorization.authorize(connectionId, msg.grantId, 'approval.resolve')
          activeGrant = grant
          const res = this.orchestrator
            ? this.orchestrator.confirmStep(msg.approvalId, msg.decision, grant.sourceNodeId)
            : { ok: false }
          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.orchestrator.confirm.ok',
            requestId: msg.requestId,
            approvalId: msg.approvalId,
            ok: res.ok,
            ...(res.ticketId ? { ticketId: res.ticketId } : {}),
            ...(res.stepId ? { stepId: res.stepId } : {})
          })
          return
        }

        case 'agent.artifact.list': {
          const grant = this.authorization.authorize(connectionId, msg.grantId, 'session.read', {
            workspaceId: msg.workspaceId
          })
          activeGrant = grant
          const items = this.artifacts
            ? this.artifacts
                .list({
                  workspaceId: msg.workspaceId ?? grant.scope.workspaceId,
                  ticketId: msg.ticketId,
                  handoffId: msg.handoffId,
                  limit: msg.limit ?? 50
                })
                .map((a) => ({ ...a }))
            : []
          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.artifact.list.ok',
            requestId: msg.requestId,
            items
          })
          return
        }

        case 'agent.artifact.get': {
          activeGrant = this.authorization.authorize(connectionId, msg.grantId, 'session.read')
          const found = this.artifacts?.get(msg.artifactId) ?? null
          this.send(connectionId, {
            version: OLA_REMOTE_RPC_VERSION,
            kind: 'agent.artifact.get.ok',
            requestId: msg.requestId,
            artifact: found ? { ...found.meta } : null,
            ...(found ? { content: found.content } : {})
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
      const errorCode: RemoteAgentErrorCode =
        error instanceof AgentTaskRoutingError || error instanceof RemoteAgentError
          ? error.code
          : 'INTERNAL_ERROR'
      const errorMessage = error instanceof Error ? error.message : String(error)
      const decision = DENIED_ERROR_CODES.has(errorCode) ? 'denied' : 'error'

      const failedSessionId =
        'sessionId' in msg && typeof msg.sessionId === 'string' ? msg.sessionId : undefined
      const failedRunId =
        'runId' in msg && typeof msg.runId === 'string'
          ? msg.runId
          : failedSessionId && msg.kind === 'agent.prompt'
            ? this.activeRunIdsBySession.get(failedSessionId)
            : undefined
      if (failedRunId) {
        if (failedSessionId) this.activeRunIdsBySession.delete(failedSessionId)
        this.onRunTraceEvent?.({
          runId: failedRunId,
          sessionId: failedSessionId,
          action: msg.kind,
          status: 'failed',
          requestId,
          errorCode
        })
      }

      if (requestId) {
        this.audit.record({
          accountId: activeGrant?.accountId,
          requestId,
          actorDeviceId: activeGrant?.sourceNodeId ?? connectionId,
          targetDeviceId: activeGrant?.targetNodeId ?? 'desktop-local',
          sessionId: failedSessionId,
          taskId: 'taskId' in msg && typeof msg.taskId === 'string' ? msg.taskId : undefined,
          runId: failedRunId,
          action: msg.kind,
          decision,
          summary: `${errorCode}: ${errorMessage}`
        })
      }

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
      this.send(connectionId, createRemoteAgentError('INTERNAL_ERROR', errorMessage, { requestId }))
    }
  }
}
