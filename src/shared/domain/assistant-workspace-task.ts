/**
 * WP-4.1: 3D Domain Model — Assistant × Workspace × TaskTicket.
 * Pure TypeScript shared module (zero Node/Electron/React imports).
 */

export type TaskTicketStatus =
  | 'open'
  | 'in_progress'
  | 'waiting_approval'
  | 'blocked'
  | 'needs_review'
  | 'completed'
  | 'failed'
  | 'cancelled'

export type TaskTicketPriority = 'low' | 'normal' | 'high' | 'urgent'

export interface WorkspaceBinding {
  workspaceId: string
  /** Opaque SHA-256 hash of workspace identity; safe to advertise in zero-knowledge directory. */
  workspaceHash: string
  projectId?: string | null
  /** Local filesystem path (kept strictly local; never synced in plaintext to Ola-admin). */
  localPath?: string | null
  defaultAssistantId?: string | null
  boundNodeId?: string | null
  updatedAt: number
}

export interface TaskTicket {
  ticketId: string
  title: string
  description: string
  workspaceId: string
  assistantId: string
  parentTicketId?: string | null
  sessionIds: string[]
  status: TaskTicketStatus
  priority: TaskTicketPriority
  acceptanceCriteria: string[]
  artifactIds: string[]
  assignedNodeId?: string | null
  createdAt: number
  updatedAt: number
  completedAt?: number | null
}

export interface CreateTaskTicketInput {
  ticketId?: string
  title: string
  description?: string
  workspaceId: string
  assistantId?: string
  parentTicketId?: string | null
  sessionId?: string
  priority?: TaskTicketPriority
  acceptanceCriteria?: string[]
  assignedNodeId?: string | null
}

export interface TaskTicketFilter {
  workspaceId?: string
  assistantId?: string
  parentTicketId?: string | null
  status?: TaskTicketStatus | TaskTicketStatus[]
  limit?: number
}

export const TERMINAL_TICKET_STATUSES: ReadonlySet<TaskTicketStatus> = new Set([
  'completed',
  'failed',
  'cancelled'
])

export function isTerminalTicketStatus(status: TaskTicketStatus): boolean {
  return TERMINAL_TICKET_STATUSES.has(status)
}
