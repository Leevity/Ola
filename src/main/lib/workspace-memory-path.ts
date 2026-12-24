import { createHash } from 'crypto'
import { join } from 'path'
import type { MemoryLayer } from '../../shared/memory/memory-scope'

/** The legacy personal directory remains stable; managed spaces never share its files. */
export function workspaceMemoryHome(userHome: string, workspaceId: string): string {
  return workspaceMemoryDataRoot(join(userHome, '.ola'), workspaceId)
}

export function workspaceMemoryDataRoot(personalHome: string, workspaceId: string): string {
  if (!workspaceId || workspaceId.length > 1024) throw new Error('Invalid memory workspace')
  if (workspaceId === 'local-personal') return personalHome
  const key = createHash('sha256').update(workspaceId, 'utf8').digest('hex')
  return join(personalHome, 'workspaces', key)
}

/**
 * WP-4.2: Resolves isolated local storage directory for L1/L2/L3/L4 scoped memories.
 */
export function scopedMemoryDirectory(
  personalHome: string,
  options: {
    layer: MemoryLayer
    workspaceId?: string | null
    assistantId?: string | null
    ticketId?: string | null
  }
): string {
  const hash = (value: string): string =>
    createHash('sha256').update(value.trim(), 'utf8').digest('hex').slice(0, 24)
  switch (options.layer) {
    case 'L1_account':
      return join(personalHome, 'memory', 'L1-account')
    case 'L2_assistant':
      return join(
        personalHome,
        'memory',
        'L2-assistant',
        hash(options.assistantId || 'assistant:primary')
      )
    case 'L3_workspace':
      return join(
        workspaceMemoryDataRoot(personalHome, options.workspaceId || 'local-personal'),
        'memory',
        'L3-workspace'
      )
    case 'L4_task':
      return join(
        workspaceMemoryDataRoot(personalHome, options.workspaceId || 'local-personal'),
        'memory',
        'L4-task',
        hash(options.ticketId || 'adhoc')
      )
  }
}
