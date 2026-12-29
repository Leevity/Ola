import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  validateHandoffTicket,
  type CreateHandoffInput,
  type HandoffArtifactRef,
  type HandoffStatus,
  type HandoffTicket
} from '../../shared/handoff/handoff-ticket'

export class HandoffStore {
  private readonly filePath: string
  private readonly items = new Map<string, HandoffTicket>()
  private loaded = false

  constructor(filePath?: string) {
    this.filePath = filePath ?? path.join(os.homedir(), '.ola', 'handoff-tickets.json')
  }

  private ensureLoaded(): void {
    if (this.loaded) return
    this.loaded = true
    try {
      if (!fs.existsSync(this.filePath)) return
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'))
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && typeof item === 'object' && typeof item.handoffId === 'string') {
            this.items.set(item.handoffId, item as HandoffTicket)
          }
        }
      }
    } catch {
      // Ignore corrupt file
    }
  }

  private persist(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
    fs.writeFileSync(
      this.filePath,
      `${JSON.stringify(Array.from(this.items.values()), null, 2)}\n`,
      'utf8'
    )
  }

  create(input: CreateHandoffInput): HandoffTicket {
    this.ensureLoaded()
    const errors = validateHandoffTicket(input)
    if (errors.length > 0) {
      throw new Error(`Invalid handoff ticket: ${errors.join('; ')}`)
    }
    const now = Date.now()
    const handoffId = input.handoffId?.trim() || `hof-${randomUUID().slice(0, 12)}`
    const ticket: HandoffTicket = {
      handoffId,
      parentTicketId: input.parentTicketId,
      stepId: input.stepId,
      workspaceId: input.workspaceId,
      fromAssistantId: input.fromAssistantId,
      toAssistantId: input.toAssistantId,
      toRunnerId: input.toRunnerId ?? null,
      targetNodeId: input.targetNodeId ?? null,
      goal: input.goal,
      constraints: [...(input.constraints ?? [])],
      acceptanceCriteria: [...(input.acceptanceCriteria ?? [])],
      contextSummary: input.contextSummary ?? '',
      hasSideEffects: Boolean(input.hasSideEffects),
      status: 'draft',
      resultSummary: null,
      artifacts: [],
      term: input.term ?? 1,
      createdAt: now,
      updatedAt: now,
      completedAt: null
    }
    this.items.set(handoffId, ticket)
    this.persist()
    return { ...ticket }
  }

  get(handoffId: string): HandoffTicket | null {
    this.ensureLoaded()
    const found = this.items.get(handoffId)
    return found ? { ...found } : null
  }

  list(
    filter: {
      parentTicketId?: string
      workspaceId?: string
      status?: HandoffStatus
      limit?: number
    } = {}
  ): HandoffTicket[] {
    this.ensureLoaded()
    let out = Array.from(this.items.values())
    if (filter.parentTicketId) {
      out = out.filter((h) => h.parentTicketId === filter.parentTicketId)
    }
    if (filter.workspaceId) {
      out = out.filter((h) => h.workspaceId === filter.workspaceId)
    }
    if (filter.status) {
      out = out.filter((h) => h.status === filter.status)
    }
    out.sort((a, b) => b.updatedAt - a.updatedAt)
    if (filter.limit && filter.limit > 0) out = out.slice(0, filter.limit)
    return out.map((h) => ({ ...h }))
  }

  update(
    handoffId: string,
    patch: {
      status?: HandoffStatus
      resultSummary?: string | null
      artifacts?: HandoffArtifactRef[]
      targetNodeId?: string | null
    }
  ): HandoffTicket | null {
    this.ensureLoaded()
    const existing = this.items.get(handoffId)
    if (!existing) return null
    const now = Date.now()
    const nextStatus = patch.status ?? existing.status
    const next: HandoffTicket = {
      ...existing,
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.resultSummary !== undefined ? { resultSummary: patch.resultSummary } : {}),
      ...(patch.artifacts !== undefined ? { artifacts: [...patch.artifacts] } : {}),
      ...(patch.targetNodeId !== undefined ? { targetNodeId: patch.targetNodeId } : {}),
      updatedAt: now,
      completedAt:
        nextStatus === 'completed' || nextStatus === 'failed' || nextStatus === 'rejected'
          ? (existing.completedAt ?? now)
          : existing.completedAt
    }
    this.items.set(handoffId, next)
    this.persist()
    return { ...next }
  }
}
