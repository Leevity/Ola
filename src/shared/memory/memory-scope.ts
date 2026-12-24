/**
 * WP-4.2: Four-Layer Scoped Memory Model (L1 Account / L2 Assistant / L3 Workspace / L4 Task).
 * Pure TypeScript shared module.
 */

export type MemoryLayer = 'L1_account' | 'L2_assistant' | 'L3_workspace' | 'L4_task'

export const MEMORY_LAYER_ORDER: readonly MemoryLayer[] = [
  'L1_account',
  'L2_assistant',
  'L3_workspace',
  'L4_task'
] as const

export const MEMORY_LAYER_TOKEN_QUOTAS: Readonly<Record<MemoryLayer, number>> = Object.freeze({
  L1_account: 800,
  L2_assistant: 600,
  L3_workspace: 1500,
  L4_task: 2000
})

export interface MemoryScopeFilter {
  accountId?: string
  assistantId?: string | null
  workspaceId?: string | null
  ticketId?: string | null
}

export interface ScopedMemoryItem {
  id: string
  layer: MemoryLayer
  accountId?: string
  assistantId?: string | null
  workspaceId?: string | null
  ticketId?: string | null
  content: string
  confidence: number
  tags?: string[]
  updatedAt: number
  sourceSessionId?: string | null
}

/** Lightweight deterministic token estimator (~3.5 chars/token for mixed CJK/ASCII). */
export function estimateTokenCount(text: string): number {
  if (!text) return 0
  return Math.max(1, Math.ceil(text.length / 3.5))
}

export function buildMemoryScopeKey(layer: MemoryLayer, filter: MemoryScopeFilter): string {
  switch (layer) {
    case 'L1_account':
      return `L1:${filter.accountId ?? 'local'}`
    case 'L2_assistant':
      return `L2:${filter.assistantId ?? 'assistant:primary'}`
    case 'L3_workspace':
      return `L3:${filter.workspaceId ?? 'local-personal'}`
    case 'L4_task':
      return `L4:${filter.ticketId ?? 'adhoc'}`
  }
}

export function matchesMemoryScope(item: ScopedMemoryItem, filter: MemoryScopeFilter): boolean {
  switch (item.layer) {
    case 'L1_account':
      return !filter.accountId || !item.accountId || item.accountId === filter.accountId
    case 'L2_assistant':
      return Boolean(filter.assistantId && item.assistantId === filter.assistantId)
    case 'L3_workspace':
      return Boolean(filter.workspaceId && item.workspaceId === filter.workspaceId)
    case 'L4_task':
      return Boolean(filter.ticketId && item.ticketId === filter.ticketId)
  }
}
