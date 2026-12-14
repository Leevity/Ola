import { randomUUID } from 'crypto'
import type {
  RemoteAgentTaskState,
  RemoteAgentTaskSummary
} from '../../../shared/remote-agent-protocol'
import { RemoteAgentError } from './agent-session-types'
import {
  toTaskSummary,
  type AgentTaskListFilter,
  type AgentTaskRecord,
  type AgentTaskRepository
} from './agent-task-repository'

export interface SubmitAgentTaskInput {
  requestId: string
  accountId: string
  sourceNodeId: string
  nodeId: string
  workspaceId: string
  profileId: string
  prompt: string
  priority?: number
  sessionId?: string
}

const TERMINAL_STATES = new Set<RemoteAgentTaskState>([
  'completed',
  'failed',
  'cancelled',
  'unknown'
])

export class AgentTaskQueue {
  constructor(private readonly repository: AgentTaskRepository) {}

  recoverOnStartup(): number {
    return this.repository.recoverInterruptedTasks()
  }

  submit(input: SubmitAgentTaskInput): { task: AgentTaskRecord; deduplicated: boolean } {
    const existing = this.repository.getByRequestId(
      input.accountId,
      input.sourceNodeId,
      input.requestId
    )
    if (existing) {
      if (
        existing.workspaceId !== input.workspaceId ||
        existing.profileId !== input.profileId ||
        existing.prompt !== input.prompt
      ) {
        throw new RemoteAgentError(
          'IDEMPOTENCY_CONFLICT',
          `Task requestId ${input.requestId} already bound to different payload`
        )
      }
      return { task: existing, deduplicated: true }
    }

    const now = new Date().toISOString()
    const trimmedPrompt = input.prompt.trim()
    const promptPreview =
      trimmedPrompt.length > 160 ? `${trimmedPrompt.slice(0, 159)}…` : trimmedPrompt

    const record: AgentTaskRecord = {
      taskId: `task-${randomUUID()}`,
      requestId: input.requestId,
      accountId: input.accountId,
      sourceNodeId: input.sourceNodeId,
      nodeId: input.nodeId,
      workspaceId: input.workspaceId,
      profileId: input.profileId,
      prompt: trimmedPrompt,
      promptPreview,
      state: 'queued',
      priority: Math.max(0, Math.min(100, Math.floor(input.priority ?? 0))),
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      createdAt: now,
      updatedAt: now
    }
    this.repository.insert(record)
    return { task: record, deduplicated: false }
  }

  get(taskId: string): AgentTaskRecord | undefined {
    return this.repository.getById(taskId)
  }

  listSummaries(filter?: AgentTaskListFilter): RemoteAgentTaskSummary[] {
    return this.repository.list(filter).map(toTaskSummary)
  }

  pickNextQueued(busyWorkspaces: ReadonlySet<string>): AgentTaskRecord | undefined {
    const queued = this.repository.list({ states: ['queued'], limit: 200 })
    return queued.find((task) => !busyWorkspaces.has(task.workspaceId))
  }

  markRunning(taskId: string, sessionId?: string, runId?: string): AgentTaskRecord | undefined {
    return this.repository.update(taskId, {
      state: 'running',
      ...(sessionId ? { sessionId } : {}),
      ...(runId ? { runId } : {})
    })
  }

  markCompleted(taskId: string): AgentTaskRecord | undefined {
    return this.repository.update(taskId, { state: 'completed' })
  }

  markFailed(taskId: string, errorMessage: string): AgentTaskRecord | undefined {
    return this.repository.update(taskId, { state: 'failed', errorMessage })
  }

  markCancelled(taskId: string): AgentTaskRecord | undefined {
    return this.repository.update(taskId, { state: 'cancelled' })
  }

  requestCancel(taskId: string): { task: AgentTaskRecord; wasRunning: boolean } {
    const existing = this.repository.getById(taskId)
    if (!existing) {
      throw new RemoteAgentError('SESSION_NOT_FOUND', `Task not found: ${taskId}`)
    }
    if (TERMINAL_STATES.has(existing.state)) {
      return { task: existing, wasRunning: false }
    }
    if (existing.state === 'queued') {
      const updated = this.repository.update(taskId, { state: 'cancelled' })!
      return { task: updated, wasRunning: false }
    }
    const updated = this.repository.update(taskId, { state: 'cancelling' })!
    return { task: updated, wasRunning: true }
  }
}
