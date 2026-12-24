import type {
  RemoteAgentTaskState,
  RemoteAgentTaskSummary
} from '../../../shared/remote-agent-protocol'
import type { AgentNotificationPublisher } from './agent-notification-publisher'
import type { AgentSessionRegistry } from './agent-session-registry'
import type { AgentProviderContext } from './agent-session-types'
import { toTaskSummary, type AgentTaskRecord } from './agent-task-repository'
import type { AgentTaskQueue, SubmitAgentTaskInput } from './agent-task-queue'

export interface AgentTaskExecutor {
  executeTask: (
    task: AgentTaskRecord,
    signal: AbortSignal
  ) => Promise<{ sessionId?: string; runId?: string }>
  cancelTask?: (task: AgentTaskRecord) => Promise<void>
}

export interface AgentTaskSchedulerOptions {
  queue: AgentTaskQueue
  executor: AgentTaskExecutor
  maxConcurrentTasks?: number
  onTaskUpdated?: (summary: RemoteAgentTaskSummary) => void
  notificationPublisher?: Pick<AgentNotificationPublisher, 'publish'>
}

/**
 * Default headless Main-process executor backed directly by AgentSessionRegistry
 * (no renderer window lifecycle dependency).
 */
export function createRegistryTaskExecutor(options: {
  registry: AgentSessionRegistry
  resolveWorkspaceRoot: (workspaceId: string) => Promise<string | undefined> | string | undefined
}): AgentTaskExecutor {
  return {
    async executeTask(task) {
      const ctx: AgentProviderContext = {
        accountId: task.accountId,
        sourceNodeId: task.sourceNodeId,
        targetNodeId: task.nodeId,
        connectionId: `task-scheduler:${task.taskId}`,
        grantId: `task-scheduler:${task.taskId}`,
        workspaceId: task.workspaceId,
        ...(task.sessionId ? { sessionId: task.sessionId } : {}),
        allowedActions: new Set([
          'session.read',
          'session.create',
          'session.prompt',
          'session.cancel'
        ])
      }

      let sessionId = task.sessionId
      if (!sessionId) {
        const rootPath = await options.resolveWorkspaceRoot(task.workspaceId)
        const created = await options.registry.createSession(ctx, {
          workspaceId: task.workspaceId,
          workspaceRootPath: rootPath ?? '',
          profileId: task.profileId,
          title: task.promptPreview.slice(0, 80)
        })
        sessionId = created.sessionId
      }

      const result = await options.registry.prompt(ctx, sessionId, task.prompt, {
        requestId: task.requestId
      })
      return { sessionId, runId: result.runId }
    },

    async cancelTask(task) {
      if (!task.sessionId) return
      const ctx: AgentProviderContext = {
        accountId: task.accountId,
        sourceNodeId: task.sourceNodeId,
        targetNodeId: task.nodeId,
        connectionId: `task-scheduler:${task.taskId}`,
        grantId: `task-scheduler:${task.taskId}`,
        workspaceId: task.workspaceId,
        sessionId: task.sessionId,
        allowedActions: new Set(['session.cancel'])
      }
      await options.registry.cancel(ctx, task.sessionId, task.runId)
    }
  }
}

export class AgentTaskScheduler {
  private readonly queue: AgentTaskQueue
  private readonly executor: AgentTaskExecutor
  private readonly maxConcurrentTasks: number
  private readonly onTaskUpdated?: (summary: RemoteAgentTaskSummary) => void
  private readonly notificationPublisher?: Pick<AgentNotificationPublisher, 'publish'>

  private readonly activeTasks = new Map<
    string,
    { workspaceId: string; controller: AbortController }
  >()
  private readonly activeWorkspaces = new Set<string>()
  private pumping = false

  constructor(options: AgentTaskSchedulerOptions) {
    this.queue = options.queue
    this.executor = options.executor
    this.maxConcurrentTasks = Math.max(1, options.maxConcurrentTasks ?? 3)
    this.onTaskUpdated = options.onTaskUpdated
    this.notificationPublisher = options.notificationPublisher
  }

  start(): number {
    const recovered = this.queue.recoverOnStartup()
    this.pump()
    return recovered
  }

  submit(input: SubmitAgentTaskInput): RemoteAgentTaskSummary {
    const { task, deduplicated } = this.queue.submit(input)
    const summary = toTaskSummary(task)
    if (!deduplicated) {
      this.onTaskUpdated?.(summary)
      this.pump()
    }
    return summary
  }

  list(filter?: {
    workspaceId?: string
    states?: RemoteAgentTaskState[]
    limit?: number
  }): RemoteAgentTaskSummary[] {
    return this.queue.listSummaries(filter)
  }

  get(taskId: string): RemoteAgentTaskSummary | undefined {
    const rec = this.queue.get(taskId)
    return rec ? toTaskSummary(rec) : undefined
  }

  async cancel(taskId: string): Promise<RemoteAgentTaskSummary> {
    const { task, wasRunning } = this.queue.requestCancel(taskId)
    this.onTaskUpdated?.(toTaskSummary(task))

    if (wasRunning) {
      const active = this.activeTasks.get(taskId)
      active?.controller.abort()
      try {
        await this.executor.cancelTask?.(task)
      } catch {
        // Best-effort provider cancel
      }
      const finalized = this.queue.markCancelled(taskId) ?? task
      this.onTaskUpdated?.(toTaskSummary(finalized))
      return toTaskSummary(finalized)
    }

    return toTaskSummary(task)
  }

  get activeCount(): number {
    return this.activeTasks.size
  }

  pump(): void {
    if (this.pumping) return
    this.pumping = true
    try {
      while (this.activeTasks.size < this.maxConcurrentTasks) {
        const next = this.queue.pickNextQueued(this.activeWorkspaces)
        if (!next) break
        this.launch(next)
      }
    } finally {
      this.pumping = false
    }
  }

  private launch(task: AgentTaskRecord): void {
    const controller = new AbortController()
    this.activeTasks.set(task.taskId, { workspaceId: task.workspaceId, controller })
    this.activeWorkspaces.add(task.workspaceId)

    const running = this.queue.markRunning(task.taskId, task.sessionId)
    if (running) {
      this.onTaskUpdated?.(toTaskSummary(running))
    }

    void this.executor
      .executeTask(task, controller.signal)
      .then((outcome) => {
        const latest = this.queue.get(task.taskId)
        if (!latest || latest.state === 'cancelling' || latest.state === 'cancelled') {
          const cancelled = this.queue.markCancelled(task.taskId)
          if (cancelled) this.onTaskUpdated?.(toTaskSummary(cancelled))
          return
        }
        if (outcome.sessionId || outcome.runId) {
          this.queue.markRunning(task.taskId, outcome.sessionId, outcome.runId)
        }
        const completed = this.queue.markCompleted(task.taskId)
        if (completed) {
          this.onTaskUpdated?.(toTaskSummary(completed))
          this.notificationPublisher?.publish({
            eventType: 'task.completed',
            taskId: completed.taskId,
            ...(completed.sessionId ? { sessionId: completed.sessionId } : {})
          })
        }
      })
      .catch((error) => {
        const latest = this.queue.get(task.taskId)
        if (
          controller.signal.aborted ||
          latest?.state === 'cancelling' ||
          latest?.state === 'cancelled'
        ) {
          const cancelled = this.queue.markCancelled(task.taskId)
          if (cancelled) this.onTaskUpdated?.(toTaskSummary(cancelled))
          return
        }
        const message = error instanceof Error ? error.message : String(error)
        const failed = this.queue.markFailed(task.taskId, message)
        if (failed) {
          this.onTaskUpdated?.(toTaskSummary(failed))
          this.notificationPublisher?.publish({
            eventType: 'task.failed',
            taskId: failed.taskId,
            ...(failed.sessionId ? { sessionId: failed.sessionId } : {})
          })
        }
      })
      .finally(() => {
        this.activeTasks.delete(task.taskId)
        this.activeWorkspaces.delete(task.workspaceId)
        this.pump()
      })
  }
}
