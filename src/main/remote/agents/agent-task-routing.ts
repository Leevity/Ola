import type {
  RemoteAgentErrorCode,
  RemoteAgentRoutingPolicy,
  RemoteAgentTaskSummary
} from '../../../shared/remote-agent-protocol'
import { redactAuditSummary } from './agent-audit'

export interface RoutableNodeDescriptor {
  nodeId: string
  online: boolean
  capabilities: string[]
  activeTaskCount: number
  workspaceIds?: string[]
}

export interface RoutedTaskEntry {
  task: RemoteAgentTaskSummary
  assignedNodeId: string
  routingPolicy: RemoteAgentRoutingPolicy
  ownershipVersion: number
  reassignedFrom?: string
  reassignedAt?: string
}

export interface RouteTaskRequest {
  taskId: string
  workspaceId: string
  profileId: string
  promptPreview: string
  targetNodeId?: string
  routingPolicy?: RemoteAgentRoutingPolicy
  priority?: number
}

export interface ReassignTaskRequest {
  taskId: string
  fromNodeId: string
  toNodeId: string
  expectedOwnershipVersion: number
  confirmed: boolean
}

export class AgentTaskRoutingError extends Error {
  readonly code: RemoteAgentErrorCode

  constructor(code: RemoteAgentErrorCode, message: string) {
    super(message)
    this.name = 'AgentTaskRoutingError'
    this.code = code
  }
}

/**
 * Coordinates cross-node task routing with pinned-node default, offline
 * non-auto-migration, and atomic CAS ownership reassignment (zero double-run).
 */
export class AgentTaskRouter {
  private readonly entries = new Map<string, RoutedTaskEntry>()
  private readonly resolveNodes: () => RoutableNodeDescriptor[]
  private readonly onOwnershipRevoked?: (taskId: string, previousNodeId: string) => void

  constructor(options: {
    resolveNodes: () => RoutableNodeDescriptor[]
    onOwnershipRevoked?: (taskId: string, previousNodeId: string) => void
  }) {
    this.resolveNodes = options.resolveNodes
    this.onOwnershipRevoked = options.onOwnershipRevoked
  }

  routeTask(input: RouteTaskRequest): RoutedTaskEntry {
    const existing = this.entries.get(input.taskId)
    if (existing) {
      return { ...existing, task: { ...existing.task } }
    }

    const policy: RemoteAgentRoutingPolicy = input.routingPolicy ?? 'pinned'
    const nodes = this.resolveNodes()

    let chosen: RoutableNodeDescriptor | undefined
    if (policy === 'pinned') {
      if (!input.targetNodeId) {
        throw new AgentTaskRoutingError('INVALID_REQUEST', 'Pinned routing requires targetNodeId')
      }
      const target = nodes.find((n) => n.nodeId === input.targetNodeId)
      if (!target) {
        throw new AgentTaskRoutingError(
          'NODE_INELIGIBLE',
          `Target node ${input.targetNodeId} is not registered`
        )
      }
      if (!target.online) {
        // Offline nodes never auto-migrate.
        throw new AgentTaskRoutingError(
          'NODE_OFFLINE',
          `Pinned target node ${target.nodeId} is offline; explicit reassignment required`
        )
      }
      if (!this.isNodeEligible(target, input.workspaceId)) {
        throw new AgentTaskRoutingError(
          'NODE_INELIGIBLE',
          `Node ${target.nodeId} does not support task.execute or workspace ${input.workspaceId}`
        )
      }
      chosen = target
    } else {
      const eligible = nodes
        .filter((n) => n.online && this.isNodeEligible(n, input.workspaceId))
        .sort((a, b) => {
          if (a.activeTaskCount !== b.activeTaskCount) {
            return a.activeTaskCount - b.activeTaskCount
          }
          return a.nodeId.localeCompare(b.nodeId)
        })
      chosen = eligible[0]
      if (!chosen) {
        throw new AgentTaskRoutingError(
          'NODE_INELIGIBLE',
          'No online eligible node available for task routing'
        )
      }
    }

    const now = new Date().toISOString()
    const entry: RoutedTaskEntry = {
      assignedNodeId: chosen.nodeId,
      routingPolicy: policy,
      ownershipVersion: 1,
      task: {
        taskId: input.taskId,
        nodeId: chosen.nodeId,
        workspaceId: input.workspaceId,
        profileId: input.profileId,
        promptPreview: redactAuditSummary(input.promptPreview),
        state: 'queued',
        priority: input.priority ?? 0,
        createdAt: now,
        updatedAt: now
      }
    }
    this.entries.set(input.taskId, entry)
    return { ...entry, task: { ...entry.task } }
  }

  /**
   * Explicitly reassigns a task to another eligible online node using atomic
   * CAS on (fromNodeId, expectedOwnershipVersion). Never auto-invoked on offline.
   */
  reassignTask(input: ReassignTaskRequest): RoutedTaskEntry {
    if (input.confirmed !== true) {
      throw new AgentTaskRoutingError(
        'INVALID_REQUEST',
        'Task reassignment requires explicit user confirmation (confirmed: true)'
      )
    }
    if (input.fromNodeId === input.toNodeId) {
      throw new AgentTaskRoutingError('INVALID_REQUEST', 'toNodeId must differ from fromNodeId')
    }

    const current = this.entries.get(input.taskId)
    if (!current) {
      throw new AgentTaskRoutingError('SESSION_NOT_FOUND', `Task ${input.taskId} not found`)
    }
    if (
      current.assignedNodeId !== input.fromNodeId ||
      current.ownershipVersion !== input.expectedOwnershipVersion
    ) {
      throw new AgentTaskRoutingError(
        'TASK_OWNERSHIP_CONFLICT',
        `Ownership conflict for task ${input.taskId}: expected (${input.fromNodeId}, v${input.expectedOwnershipVersion}) but actual is (${current.assignedNodeId}, v${current.ownershipVersion})`
      )
    }
    if (current.task.state === 'completed' || current.task.state === 'cancelled') {
      throw new AgentTaskRoutingError(
        'TASK_OWNERSHIP_CONFLICT',
        `Terminal task ${input.taskId} (${current.task.state}) cannot be reassigned`
      )
    }

    const target = this.resolveNodes().find((n) => n.nodeId === input.toNodeId)
    if (!target) {
      throw new AgentTaskRoutingError(
        'NODE_INELIGIBLE',
        `Target node ${input.toNodeId} is not registered`
      )
    }
    if (!target.online) {
      throw new AgentTaskRoutingError('NODE_OFFLINE', `Target node ${target.nodeId} is offline`)
    }
    if (!this.isNodeEligible(target, current.task.workspaceId)) {
      throw new AgentTaskRoutingError(
        'NODE_INELIGIBLE',
        `Target node ${target.nodeId} is not eligible for workspace ${current.task.workspaceId}`
      )
    }

    const now = new Date().toISOString()
    const previousNodeId = current.assignedNodeId
    const next: RoutedTaskEntry = {
      assignedNodeId: target.nodeId,
      routingPolicy: current.routingPolicy,
      ownershipVersion: current.ownershipVersion + 1,
      reassignedFrom: previousNodeId,
      reassignedAt: now,
      task: {
        ...current.task,
        nodeId: target.nodeId,
        state: 'queued',
        updatedAt: now
      }
    }
    this.entries.set(input.taskId, next)
    // Revoke previous node ownership immediately so the old node cannot double-run.
    this.onOwnershipRevoked?.(input.taskId, previousNodeId)
    return { ...next, task: { ...next.task } }
  }

  /**
   * Verifies that a node still holds the authoritative ownership version before
   * starting execution (prevents stale double-run after reassignment).
   */
  verifyOwnership(taskId: string, nodeId: string, ownershipVersion: number): boolean {
    const current = this.entries.get(taskId)
    if (!current) return false
    return current.assignedNodeId === nodeId && current.ownershipVersion === ownershipVersion
  }

  getEntry(taskId: string): RoutedTaskEntry | undefined {
    const entry = this.entries.get(taskId)
    return entry ? { ...entry, task: { ...entry.task } } : undefined
  }

  listEntries(nodeId?: string): RoutedTaskEntry[] {
    return Array.from(this.entries.values())
      .filter((e) => !nodeId || e.assignedNodeId === nodeId)
      .map((e) => ({ ...e, task: { ...e.task } }))
  }

  private isNodeEligible(node: RoutableNodeDescriptor, workspaceId: string): boolean {
    if (!node.capabilities.includes('task.execute')) return false
    if (node.workspaceIds && node.workspaceIds.length > 0) {
      return node.workspaceIds.includes(workspaceId)
    }
    return true
  }
}
