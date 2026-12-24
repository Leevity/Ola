import { randomUUID } from 'node:crypto'

export type OrchestratorApprovalDecision = 'approve' | 'reject'

export interface OrchestratorApprovalRequest {
  approvalId: string
  ticketId: string
  stepId: string
  handoffId?: string | null
  reason: string
  status: 'pending' | 'approved' | 'rejected'
  createdAt: number
  resolvedAt?: number | null
  resolvedBy?: string | null
}

export class OrchestratorApprovalGate {
  private readonly requests = new Map<string, OrchestratorApprovalRequest>()

  requestApproval(input: {
    ticketId: string
    stepId: string
    handoffId?: string | null
    reason: string
  }): OrchestratorApprovalRequest {
    const approvalId = `oapr-${randomUUID().slice(0, 12)}`
    const req: OrchestratorApprovalRequest = {
      approvalId,
      ticketId: input.ticketId,
      stepId: input.stepId,
      handoffId: input.handoffId ?? null,
      reason: input.reason,
      status: 'pending',
      createdAt: Date.now(),
      resolvedAt: null,
      resolvedBy: null
    }
    this.requests.set(approvalId, req)
    return { ...req }
  }

  resolve(
    approvalId: string,
    decision: OrchestratorApprovalDecision,
    resolvedBy?: string
  ): OrchestratorApprovalRequest | null {
    const existing = this.requests.get(approvalId)
    if (!existing) return null
    existing.status = decision === 'approve' ? 'approved' : 'rejected'
    existing.resolvedAt = Date.now()
    existing.resolvedBy = resolvedBy ?? null
    return { ...existing }
  }

  get(approvalId: string): OrchestratorApprovalRequest | null {
    const existing = this.requests.get(approvalId)
    return existing ? { ...existing } : null
  }

  listPending(ticketId?: string): OrchestratorApprovalRequest[] {
    return Array.from(this.requests.values())
      .filter((r) => r.status === 'pending' && (!ticketId || r.ticketId === ticketId))
      .map((r) => ({ ...r }))
  }
}
