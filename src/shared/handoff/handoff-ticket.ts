/**
 * WP-4.3: Structured Multi-Agent Handoff Ticket Contract.
 * Pure TypeScript shared module (zero Node/Electron imports).
 */

export type HandoffStatus =
  | 'draft'
  | 'dispatched'
  | 'in_progress'
  | 'waiting_approval'
  | 'needs_review'
  | 'completed'
  | 'failed'
  | 'rejected'

export interface HandoffArtifactRef {
  artifactId: string
  kind: 'diff' | 'patch' | 'report' | 'test_log' | 'file' | 'other'
  label: string
  sha256?: string
  byteLength?: number
}

export interface HandoffTicket {
  handoffId: string
  parentTicketId: string
  stepId: string
  workspaceId: string
  fromAssistantId: string
  toAssistantId: string
  toRunnerId?: string | null
  targetNodeId?: string | null
  goal: string
  constraints: string[]
  acceptanceCriteria: string[]
  contextSummary: string
  hasSideEffects: boolean
  status: HandoffStatus
  resultSummary?: string | null
  artifacts: HandoffArtifactRef[]
  term: number
  createdAt: number
  updatedAt: number
  completedAt?: number | null
}

export interface CreateHandoffInput {
  handoffId?: string
  parentTicketId: string
  stepId: string
  workspaceId: string
  fromAssistantId: string
  toAssistantId: string
  toRunnerId?: string | null
  targetNodeId?: string | null
  goal: string
  constraints?: string[]
  acceptanceCriteria?: string[]
  contextSummary?: string
  hasSideEffects?: boolean
  term?: number
}

export function validateHandoffTicket(ticket: Partial<HandoffTicket>): string[] {
  const errors: string[] = []
  if (!ticket.parentTicketId?.trim()) errors.push('parentTicketId is required')
  if (!ticket.stepId?.trim()) errors.push('stepId is required')
  if (!ticket.workspaceId?.trim()) errors.push('workspaceId is required')
  if (!ticket.goal?.trim()) errors.push('goal is required')
  if (typeof ticket.term === 'number' && (!Number.isInteger(ticket.term) || ticket.term < 1)) {
    errors.push('term must be a positive integer')
  }
  return errors
}
