import path from 'node:path'
import {
  AgentAuthorizationService,
  createEd25519TicketVerifier,
  type AgentFeatureFlags,
  type TicketVerifier
} from './agent-authorization'
import { RemoteAgentAuditLog } from './agent-audit'
import {
  AgentNotificationPublisher,
  type AgentNotificationTransport
} from './agent-notification-publisher'
import { AgentRpcGateway, type AgentWorkspaceResolver } from './agent-rpc-gateway'
import { AgentSessionRegistry } from './agent-session-registry'
import { AgentTaskQueue } from './agent-task-queue'
import { InMemoryAgentTaskRepository } from './agent-task-repository'
import { AgentTaskRouter, type RoutableNodeDescriptor } from './agent-task-routing'
import { AgentTaskScheduler, createRegistryTaskExecutor } from './agent-task-scheduler'
import { OlaRuntimeAgentProvider } from './ola-runtime-provider'
import { TerminalInputLeaseManager } from './terminal-input-lease'
import type { AcpAdapter } from '../rpc-dispatcher'
import type { RemoteAgentRpcMessage } from '../../../shared/remote-agent-protocol'
import type { RemoteWorkspaceProject } from '../../../shared/remote-terminal-protocol'
import { isRemoteControlAllowed, subscribeRemoteControlRevoked } from '../authorization-state'
import { onRemoteAccountCleared } from '../account-lifecycle'
import { getGlobalRunTraceStore } from '../../../runtime/core/run-trace'
import { TaskTicketStore } from '../../domain/task-ticket-store'
import { HandoffStore } from '../../orchestrator/handoff-store'
import { EdgeOrchestrator } from '../../orchestrator/orchestrator'
import { olaDataRoot } from '../../lib/ola-data-root'

export interface CreateDesktopAgentGatewayOptions {
  nodeId?: string
  getNodeId?: () => string
  dataDir?: string
  acpAdapter: AcpAdapter
  getProjects: () => Promise<RemoteWorkspaceProject[]> | RemoteWorkspaceProject[]
  send: (connectionId: string, message: RemoteAgentRpcMessage) => void
  getControlPlanePublicKey?: () => string | null
  ensureVerificationKey?: () => Promise<void>
  verifier?: TicketVerifier
  getFlags?: () => AgentFeatureFlags
  isRemoteAllowed?: () => boolean
  resolveNodes?: () => RoutableNodeDescriptor[]
  onNotificationAck?: (
    notificationId: string,
    grantId: string,
    acknowledgedAt: string
  ) => void | Promise<void>
  publishNotification?: AgentNotificationTransport
  notificationPublisher?: AgentNotificationPublisher
  orchestrator?: EdgeOrchestrator
  onStateChanged?: () => void
}

export interface DesktopAgentGatewayBundle {
  gateway: AgentRpcGateway
  registry: AgentSessionRegistry
  authorization: AgentAuthorizationService
  taskScheduler: AgentTaskScheduler
  taskRouter: AgentTaskRouter
  audit: RemoteAgentAuditLog
  leases: TerminalInputLeaseManager
  orchestrator: EdgeOrchestrator
  ticketStore: TaskTicketStore
  handoffStore: HandoffStore
  notificationPublisher?: AgentNotificationPublisher
  dispose: () => void
}

/**
 * Assembles the Main-process Remote Agent Hub gateway (`ola-remote-rpc/v1`)
 * with real provider registry, Ed25519 capability verification, task queue &
 * cross-node router, edge orchestrator, audit log, Run Trace instrumentation,
 * and lifecycle revocation hooks (logout + local remote-access revocation).
 */
export function createDesktopAgentGateway(
  options: CreateDesktopAgentGatewayOptions
): DesktopAgentGatewayBundle {
  const resolveNodeId = options.getNodeId ?? (() => options.nodeId ?? 'node-desktop-local')
  const registry = new AgentSessionRegistry()
  registry.register(
    new OlaRuntimeAgentProvider({
      getNodeId: resolveNodeId,
      acpAdapter: options.acpAdapter
    })
  )

  const verifier =
    options.verifier ??
    createEd25519TicketVerifier(options.getControlPlanePublicKey ?? (() => null), resolveNodeId)

  const authorization = new AgentAuthorizationService({
    verifier,
    getFlags: options.getFlags,
    isRemoteAllowed: options.isRemoteAllowed ?? isRemoteControlAllowed
  })

  const workspaces: AgentWorkspaceResolver = {
    listAuthorizedWorkspaces: async (grant) => {
      const projects = await options.getProjects()
      return projects
        .filter((p) => !grant.scope.workspaceId || p.id === grant.scope.workspaceId)
        .map((p) => ({
          workspaceId: p.id,
          label: p.name,
          capabilities: [...grant.scope.actions]
        }))
    },
    resolveWorkspaceRoot: async (grant, workspaceId) => {
      if (grant.scope.workspaceId && grant.scope.workspaceId !== workspaceId) {
        return undefined
      }
      const projects = await options.getProjects()
      return projects.find((p) => p.id === workspaceId)?.rootPath
    }
  }

  const ownedNotificationPublisher =
    !options.notificationPublisher && options.publishNotification
      ? new AgentNotificationPublisher({
          getNodeId: resolveNodeId,
          publish: options.publishNotification
        })
      : undefined
  const notificationPublisher = options.notificationPublisher ?? ownedNotificationPublisher

  const taskRepo = new InMemoryAgentTaskRepository()
  const taskQueue = new AgentTaskQueue(taskRepo)
  const taskScheduler = new AgentTaskScheduler({
    queue: taskQueue,
    notificationPublisher,
    executor: createRegistryTaskExecutor({
      registry,
      resolveWorkspaceRoot: async (workspaceId) => {
        const projects = await options.getProjects()
        return projects.find((p) => p.id === workspaceId)?.rootPath
      }
    })
  })

  const taskRouter = new AgentTaskRouter({
    resolveNodes:
      options.resolveNodes ??
      (() => [
        {
          nodeId: resolveNodeId(),
          online: true,
          capabilities: ['task.execute', 'acp.attach', 'terminal.attach', 'agent.discovery'],
          activeTaskCount: taskScheduler.activeCount
        }
      ]),
    onOwnershipRevoked: (taskId, previousNodeId) => {
      if (previousNodeId === resolveNodeId()) {
        void taskScheduler.cancel(taskId).catch(() => undefined)
      }
    }
  })

  const orchestratorDir = path.join(options.dataDir ?? olaDataRoot(), 'orchestrator')
  const ticketStore = new TaskTicketStore(path.join(orchestratorDir, 'task-tickets.json'))
  const handoffStore = new HandoffStore(path.join(orchestratorDir, 'handoff-tickets.json'))
  const orchestrator =
    options.orchestrator ??
    new EdgeOrchestrator({
      nodeId: resolveNodeId(),
      ticketStore,
      handoffStore
    })

  const audit = new RemoteAgentAuditLog()
  const leases = new TerminalInputLeaseManager()
  const runTraceStore = getGlobalRunTraceStore()

  const gateway = new AgentRpcGateway({
    registry,
    authorization,
    taskScheduler,
    taskRouter,
    audit,
    leases,
    orchestrator,
    notificationPublisher,
    workspaces,
    send: options.send,
    ensureVerificationKey: options.ensureVerificationKey,
    onNotificationAck: options.onNotificationAck
      ? (notificationId, grant, acknowledgedAt) =>
          options.onNotificationAck!(notificationId, grant.grantId, acknowledgedAt)
      : undefined,
    onRunTraceEvent: (ev) => {
      if (ev.status === 'started') {
        runTraceStore.startRun({
          runId: ev.runId,
          sessionId: ev.sessionId ?? 'remote-agent',
          requestId: ev.requestId
        })
        const span = runTraceStore.startSpan({
          runId: ev.runId,
          kind: 'remote_rpc',
          name: ev.action,
          requestId: ev.requestId
        })
        runTraceStore.endSpan(ev.runId, span.spanId, 'ok')
      } else if (ev.status === 'completed') {
        runTraceStore.endRun(ev.runId, 'ok')
      } else if (ev.status === 'cancelled') {
        runTraceStore.endRun(ev.runId, 'cancelled')
      } else if (ev.status === 'failed') {
        runTraceStore.endRun(ev.runId, 'error')
      }
    },
    onStateChanged: options.onStateChanged
  })

  const unsubRevoke = subscribeRemoteControlRevoked(() => {
    gateway.revokeAll()
  })
  const unsubAccountCleared = onRemoteAccountCleared(() => {
    gateway.revokeAll()
  })

  return {
    gateway,
    registry,
    authorization,
    taskScheduler,
    taskRouter,
    audit,
    leases,
    orchestrator,
    ticketStore,
    handoffStore,
    notificationPublisher,
    dispose: () => {
      unsubRevoke()
      unsubAccountCleared()
      ownedNotificationPublisher?.dispose()
      gateway.revokeAll()
    }
  }
}
