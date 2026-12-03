import type { AcpSessionEvent } from '../../../../shared/acp/contracts'

export type AcpUiItem =
  | { kind: 'user' | 'text' | 'thought'; id: string; text: string }
  | {
      kind: 'tool'
      id: string
      name: string
      category: string
      status: string
      paths: string[]
    }

export function projectAcpEvent(event: AcpSessionEvent): AcpUiItem | null {
  if (event.type === 'acp:delta') {
    return {
      kind: event.channel,
      id: event.messageId,
      text: event.text
    }
  }
  if (event.type === 'acp:tool_call') {
    return {
      kind: 'tool',
      id: event.callId,
      name: event.name,
      category: event.category,
      status: event.status,
      paths: event.diffPaths ?? []
    }
  }
  return null
}
