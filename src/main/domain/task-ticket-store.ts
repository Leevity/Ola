import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  isTerminalTicketStatus,
  type CreateTaskTicketInput,
  type TaskTicket,
  type TaskTicketFilter,
  type TaskTicketStatus
} from '../../shared/domain/assistant-workspace-task'
import { DEFAULT_ACCOUNT_ASSISTANT_ID } from '../../shared/assistant/account-assistant-profile'

export class TaskTicketStore {
  private readonly filePath: string
  private readonly tickets = new Map<string, TaskTicket>()
  private loaded = false

  constructor(filePath?: string) {
    this.filePath = filePath ?? path.join(os.homedir(), '.ola', 'task-tickets.json')
  }

  private ensureLoaded(): void {
    if (this.loaded) return
    this.loaded = true
    try {
      if (!fs.existsSync(this.filePath)) return
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'))
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && typeof item === 'object' && typeof item.ticketId === 'string') {
            this.tickets.set(item.ticketId, item as TaskTicket)
          }
        }
      }
    } catch {
      // Ignore corrupt file; start clean.
    }
  }

  private persist(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
    fs.writeFileSync(
      this.filePath,
      `${JSON.stringify(Array.from(this.tickets.values()), null, 2)}\n`,
      'utf8'
    )
  }

  create(input: CreateTaskTicketInput): TaskTicket {
    this.ensureLoaded()
    const now = Date.now()
    const ticketId = input.ticketId?.trim() || `tkt-${randomUUID().slice(0, 12)}`
    const ticket: TaskTicket = {
      ticketId,
      title: input.title.trim() || 'Untitled Task',
      description: input.description ?? '',
      workspaceId: input.workspaceId,
      assistantId: input.assistantId?.trim() || DEFAULT_ACCOUNT_ASSISTANT_ID,
      parentTicketId: input.parentTicketId ?? null,
      sessionIds: input.sessionId ? [input.sessionId] : [],
      status: 'open',
      priority: input.priority ?? 'normal',
      acceptanceCriteria: [...(input.acceptanceCriteria ?? [])],
      artifactIds: [],
      assignedNodeId: input.assignedNodeId ?? null,
      createdAt: now,
      updatedAt: now,
      completedAt: null
    }
    this.tickets.set(ticketId, ticket)
    this.persist()
    return { ...ticket }
  }

  get(ticketId: string): TaskTicket | null {
    this.ensureLoaded()
    const found = this.tickets.get(ticketId)
    return found ? { ...found } : null
  }

  list(filter: TaskTicketFilter = {}): TaskTicket[] {
    this.ensureLoaded()
    const statuses = filter.status
      ? Array.isArray(filter.status)
        ? new Set(filter.status)
        : new Set([filter.status])
      : null

    let items = Array.from(this.tickets.values())
    if (filter.workspaceId) items = items.filter((t) => t.workspaceId === filter.workspaceId)
    if (filter.assistantId) items = items.filter((t) => t.assistantId === filter.assistantId)
    if (filter.parentTicketId !== undefined) {
      items = items.filter((t) => (t.parentTicketId ?? null) === filter.parentTicketId)
    }
    if (statuses) items = items.filter((t) => statuses.has(t.status))

    items.sort((a, b) => b.updatedAt - a.updatedAt)
    if (filter.limit && filter.limit > 0) items = items.slice(0, filter.limit)
    return items.map((t) => ({ ...t }))
  }

  update(
    ticketId: string,
    patch: Partial<
      Pick<
        TaskTicket,
        | 'title'
        | 'description'
        | 'assistantId'
        | 'status'
        | 'priority'
        | 'acceptanceCriteria'
        | 'assignedNodeId'
      >
    >
  ): TaskTicket | null {
    this.ensureLoaded()
    const existing = this.tickets.get(ticketId)
    if (!existing) return null
    const now = Date.now()
    const nextStatus: TaskTicketStatus = patch.status ?? existing.status
    const next: TaskTicket = {
      ...existing,
      ...patch,
      status: nextStatus,
      updatedAt: now,
      completedAt: isTerminalTicketStatus(nextStatus)
        ? (existing.completedAt ?? now)
        : existing.completedAt
    }
    this.tickets.set(ticketId, next)
    this.persist()
    return { ...next }
  }

  attachSession(ticketId: string, sessionId: string): TaskTicket | null {
    this.ensureLoaded()
    const existing = this.tickets.get(ticketId)
    if (!existing) return null
    if (!existing.sessionIds.includes(sessionId)) {
      existing.sessionIds = [...existing.sessionIds, sessionId]
      existing.updatedAt = Date.now()
      this.persist()
    }
    return { ...existing }
  }

  attachArtifact(ticketId: string, artifactId: string): TaskTicket | null {
    this.ensureLoaded()
    const existing = this.tickets.get(ticketId)
    if (!existing) return null
    if (!existing.artifactIds.includes(artifactId)) {
      existing.artifactIds = [...existing.artifactIds, artifactId]
      existing.updatedAt = Date.now()
      this.persist()
    }
    return { ...existing }
  }
}
