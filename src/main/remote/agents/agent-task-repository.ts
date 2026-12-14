import type {
  RemoteAgentTaskState,
  RemoteAgentTaskSummary
} from '../../../shared/remote-agent-protocol'

export interface AgentTaskRecord extends RemoteAgentTaskSummary {
  requestId: string
  accountId: string
  sourceNodeId: string
  prompt: string
}

export interface AgentTaskListFilter {
  workspaceId?: string
  states?: RemoteAgentTaskState[]
  limit?: number
}

export interface AgentTaskRepository {
  insert(task: AgentTaskRecord): void
  getById(taskId: string): AgentTaskRecord | undefined
  getByRequestId(accountId: string, sourceNodeId: string, requestId: string): AgentTaskRecord | undefined
  update(taskId: string, patch: Partial<AgentTaskRecord>): AgentTaskRecord | undefined
  list(filter?: AgentTaskListFilter): AgentTaskRecord[]
  /**
   * Crash-recovery hook called at Main boot: any task left in `running` or
   * `cancelling` when the process died is marked `unknown` rather than blindly
   * re-executed.
   */
  recoverInterruptedTasks(nowIso?: string): number
}

export function toTaskSummary(record: AgentTaskRecord): RemoteAgentTaskSummary {
  return {
    taskId: record.taskId,
    nodeId: record.nodeId,
    workspaceId: record.workspaceId,
    profileId: record.profileId,
    promptPreview: record.promptPreview,
    state: record.state,
    priority: record.priority,
    ...(record.sessionId ? { sessionId: record.sessionId } : {}),
    ...(record.runId ? { runId: record.runId } : {}),
    ...(record.errorMessage ? { errorMessage: record.errorMessage } : {}),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt
  }
}

export class InMemoryAgentTaskRepository implements AgentTaskRepository {
  private readonly tasks = new Map<string, AgentTaskRecord>()
  private readonly requestIndex = new Map<string, string>()

  insert(task: AgentTaskRecord): void {
    this.tasks.set(task.taskId, { ...task })
    this.requestIndex.set(
      `${task.accountId}::${task.sourceNodeId}::${task.requestId}`,
      task.taskId
    )
  }

  getById(taskId: string): AgentTaskRecord | undefined {
    const found = this.tasks.get(taskId)
    return found ? { ...found } : undefined
  }

  getByRequestId(
    accountId: string,
    sourceNodeId: string,
    requestId: string
  ): AgentTaskRecord | undefined {
    const id = this.requestIndex.get(`${accountId}::${sourceNodeId}::${requestId}`)
    return id ? this.getById(id) : undefined
  }

  update(taskId: string, patch: Partial<AgentTaskRecord>): AgentTaskRecord | undefined {
    const existing = this.tasks.get(taskId)
    if (!existing) return undefined
    const next: AgentTaskRecord = {
      ...existing,
      ...patch,
      taskId: existing.taskId,
      updatedAt: patch.updatedAt ?? new Date().toISOString()
    }
    this.tasks.set(taskId, next)
    return { ...next }
  }

  list(filter?: AgentTaskListFilter): AgentTaskRecord[] {
    const stateSet = filter?.states?.length ? new Set(filter.states) : null
    const items = Array.from(this.tasks.values()).filter((task) => {
      if (filter?.workspaceId && task.workspaceId !== filter.workspaceId) return false
      if (stateSet && !stateSet.has(task.state)) return false
      return true
    })
    items.sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority
      return a.createdAt.localeCompare(b.createdAt)
    })
    const limit = filter?.limit ?? 100
    return items.slice(0, limit).map((t) => ({ ...t }))
  }

  recoverInterruptedTasks(nowIso = new Date().toISOString()): number {
    let recovered = 0
    for (const [id, task] of this.tasks.entries()) {
      if (task.state === 'running' || task.state === 'cancelling') {
        this.tasks.set(id, {
          ...task,
          state: 'unknown',
          errorMessage: 'Desktop restarted while task was in progress',
          updatedAt: nowIso
        })
        recovered++
      }
    }
    return recovered
  }
}

export interface SqliteLikeStatement {
  run(...params: unknown[]): { changes: number }
  get(...params: unknown[]): Record<string, unknown> | undefined
  all(...params: unknown[]): Array<Record<string, unknown>>
}

export interface SqliteLikeDatabase {
  exec(sql: string): void
  prepare(sql: string): SqliteLikeStatement
}

export const REMOTE_AGENT_TASKS_MIGRATION_SQL = `
CREATE TABLE IF NOT EXISTS remote_agent_tasks (
  task_id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  source_node_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  prompt TEXT NOT NULL,
  prompt_preview TEXT NOT NULL,
  state TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 0,
  session_id TEXT,
  run_id TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_remote_agent_tasks_req
  ON remote_agent_tasks(account_id, source_node_id, request_id);
CREATE INDEX IF NOT EXISTS idx_remote_agent_tasks_state_priority
  ON remote_agent_tasks(state, priority DESC, created_at ASC);
`

function rowToTaskRecord(row: Record<string, unknown>): AgentTaskRecord {
  return {
    taskId: String(row.task_id),
    requestId: String(row.request_id),
    accountId: String(row.account_id),
    sourceNodeId: String(row.source_node_id),
    nodeId: String(row.node_id),
    workspaceId: String(row.workspace_id),
    profileId: String(row.profile_id),
    prompt: String(row.prompt),
    promptPreview: String(row.prompt_preview),
    state: String(row.state) as RemoteAgentTaskState,
    priority: Number(row.priority ?? 0),
    ...(row.session_id ? { sessionId: String(row.session_id) } : {}),
    ...(row.run_id ? { runId: String(row.run_id) } : {}),
    ...(row.error_message ? { errorMessage: String(row.error_message) } : {}),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  }
}

export class SqliteAgentTaskRepository implements AgentTaskRepository {
  constructor(private readonly db: SqliteLikeDatabase) {
    this.db.exec(REMOTE_AGENT_TASKS_MIGRATION_SQL)
  }

  insert(task: AgentTaskRecord): void {
    this.db
      .prepare(
        `INSERT INTO remote_agent_tasks (
          task_id, request_id, account_id, source_node_id, node_id, workspace_id,
          profile_id, prompt, prompt_preview, state, priority, session_id, run_id,
          error_message, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        task.taskId,
        task.requestId,
        task.accountId,
        task.sourceNodeId,
        task.nodeId,
        task.workspaceId,
        task.profileId,
        task.prompt,
        task.promptPreview,
        task.state,
        task.priority,
        task.sessionId ?? null,
        task.runId ?? null,
        task.errorMessage ?? null,
        task.createdAt,
        task.updatedAt
      )
  }

  getById(taskId: string): AgentTaskRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM remote_agent_tasks WHERE task_id = ?')
      .get(taskId)
    return row ? rowToTaskRecord(row) : undefined
  }

  getByRequestId(
    accountId: string,
    sourceNodeId: string,
    requestId: string
  ): AgentTaskRecord | undefined {
    const row = this.db
      .prepare(
        'SELECT * FROM remote_agent_tasks WHERE account_id = ? AND source_node_id = ? AND request_id = ?'
      )
      .get(accountId, sourceNodeId, requestId)
    return row ? rowToTaskRecord(row) : undefined
  }

  update(taskId: string, patch: Partial<AgentTaskRecord>): AgentTaskRecord | undefined {
    const existing = this.getById(taskId)
    if (!existing) return undefined
    const next: AgentTaskRecord = {
      ...existing,
      ...patch,
      taskId: existing.taskId,
      updatedAt: patch.updatedAt ?? new Date().toISOString()
    }
    this.db
      .prepare(
        `UPDATE remote_agent_tasks
         SET state = ?, session_id = ?, run_id = ?, error_message = ?, updated_at = ?
         WHERE task_id = ?`
      )
      .run(
        next.state,
        next.sessionId ?? null,
        next.runId ?? null,
        next.errorMessage ?? null,
        next.updatedAt,
        taskId
      )
    return next
  }

  list(filter?: AgentTaskListFilter): AgentTaskRecord[] {
    const clauses: string[] = []
    const params: unknown[] = []
    if (filter?.workspaceId) {
      clauses.push('workspace_id = ?')
      params.push(filter.workspaceId)
    }
    if (filter?.states?.length) {
      clauses.push(`state IN (${filter.states.map(() => '?').join(', ')})`)
      params.push(...filter.states)
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const limit = Math.max(1, Math.min(200, filter?.limit ?? 100))
    const rows = this.db
      .prepare(
        `SELECT * FROM remote_agent_tasks ${where} ORDER BY priority DESC, created_at ASC LIMIT ?`
      )
      .all(...params, limit)
    return rows.map(rowToTaskRecord)
  }

  recoverInterruptedTasks(nowIso = new Date().toISOString()): number {
    const res = this.db
      .prepare(
        `UPDATE remote_agent_tasks
         SET state = 'unknown', error_message = ?, updated_at = ?
         WHERE state IN ('running', 'cancelling')`
      )
      .run('Desktop restarted while task was in progress', nowIso)
    return res.changes
  }
}
