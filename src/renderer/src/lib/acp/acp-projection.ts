import {
  createTsRuntimeProjectionState,
  projectTsRuntimeEvents,
  type TsRuntimeProjectionState
} from '@renderer/lib/ipc/ts-runtime-projection'
import type { AcpSessionEvent } from '../../../../shared/acp/contracts'
import {
  type AcpRunEventAdapter,
  createAcpRunEventAdapter
} from '../../../../shared/acp/run-event-adapter'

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

const sessionPipelines = new Map<
  string,
  { adapter: AcpRunEventAdapter; state: TsRuntimeProjectionState }
>()

function getPipeline(sessionId: string): {
  adapter: AcpRunEventAdapter
  state: TsRuntimeProjectionState
} {
  let entry = sessionPipelines.get(sessionId)
  if (!entry) {
    entry = {
      adapter: createAcpRunEventAdapter({ runId: sessionId, workspaceId: 'acp' }),
      state: createTsRuntimeProjectionState()
    }
    sessionPipelines.set(sessionId, entry)
  }
  return entry
}

export function resetAcpProjectionSession(sessionId: string): void {
  sessionPipelines.delete(sessionId)
}

/**
 * Project an ACP session event through the canonical `RunEvent` adapter and
 * `projectTsRuntimeEvents` pipeline so ACP shares Ola's unified runtime vocabulary.
 */
export function projectAcpEvent(event: AcpSessionEvent): AcpUiItem | null {
  const { adapter, state } = getPipeline(event.sessionId)
  const { runEvents } = adapter.adapt(event)
  const projectedEvents = projectTsRuntimeEvents(runEvents, state)

  if (event.type === 'acp:delta') {
    for (const projected of projectedEvents) {
      if (projected.type === 'text_delta' && typeof projected.text === 'string') {
        return { kind: 'text', id: event.messageId, text: projected.text }
      }
      if (projected.type === 'thinking_delta' && typeof projected.thinking === 'string') {
        return { kind: 'thought', id: event.messageId, text: projected.thinking }
      }
    }
    return null
  }

  if (event.type === 'acp:tool_call') {
    let resultItem: AcpUiItem | null = null
    for (const projected of projectedEvents) {
      if (projected.type === 'tool_use_generated') {
        const paths = Array.isArray(projected.toolUseBlock.input.diffPaths)
          ? (projected.toolUseBlock.input.diffPaths as string[])
          : (event.diffPaths ?? [])
        resultItem = {
          kind: 'tool',
          id: projected.toolUseBlock.id,
          name: projected.toolUseBlock.name,
          category: String(projected.toolUseBlock.input.category ?? event.category),
          status: event.status,
          paths
        }
      } else if (projected.type === 'tool_call_result') {
        const paths = Array.isArray(projected.toolCall.input.diffPaths)
          ? (projected.toolCall.input.diffPaths as string[])
          : (event.diffPaths ?? [])
        resultItem = {
          kind: 'tool',
          id: projected.toolCall.id,
          name: projected.toolCall.name,
          category: String(projected.toolCall.input.category ?? event.category),
          status: projected.toolCall.status === 'error' ? 'failed' : 'completed',
          paths
        }
      }
    }
    return resultItem
  }

  return null
}
