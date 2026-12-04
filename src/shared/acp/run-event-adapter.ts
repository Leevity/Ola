import type { AcpSessionEvent } from './contracts'
import type { PendingRuntimeInteraction, RunEvent } from '../runtime/contracts'

export interface AcpRunEventAdapterContext {
  runId: string
  workspaceId: string
  traceId?: string
  now?: () => number
}

export interface AcpAdaptedFrame {
  runEvents: RunEvent[]
  interaction?: PendingRuntimeInteraction
}

export interface AcpRunEventAdapter {
  adapt: (event: AcpSessionEvent) => AcpAdaptedFrame
}

/**
 * Translates external ACP session events into the canonical `RunEvent` +
 * `PendingRuntimeInteraction` vocabulary owned by `src/shared/runtime/contracts.ts`,
 * keeping Renderer projection, Channels, and Hooks aligned on a single event schema.
 */
export function createAcpRunEventAdapter(context: AcpRunEventAdapterContext): AcpRunEventAdapter {
  let seq = 0
  const traceId = context.traceId ?? context.runId
  const now = context.now ?? Date.now
  const seenToolCalls = new Set<string>()

  const makeEvent = (type: string, data: unknown, timestamp: number): RunEvent => ({
    runId: context.runId,
    workspaceId: context.workspaceId,
    seq: ++seq,
    traceId,
    type,
    data,
    timestamp
  })

  return {
    adapt(event: AcpSessionEvent): AcpAdaptedFrame {
      const timestamp = now()

      switch (event.type) {
        case 'acp:status': {
          if (event.status === 'running') {
            return { runEvents: [makeEvent('run.status', { status: 'running' }, timestamp)] }
          }
          if (event.status === 'waiting_permission') {
            return {
              runEvents: [makeEvent('run.status', { status: 'waiting_interaction' }, timestamp)]
            }
          }
          if (event.status === 'cancelling') {
            return { runEvents: [makeEvent('run.status', { status: 'cancelling' }, timestamp)] }
          }
          if (event.status === 'disconnected') {
            return {
              runEvents: [
                makeEvent(
                  'run.status',
                  { status: 'interrupted', ...(event.reason ? { reason: event.reason } : {}) },
                  timestamp
                )
              ]
            }
          }
          if (event.status === 'closed') {
            return {
              runEvents: [
                makeEvent(
                  'run.status',
                  { status: 'cancelled', ...(event.reason ? { reason: event.reason } : {}) },
                  timestamp
                )
              ]
            }
          }
          return {
            runEvents: [
              makeEvent(
                'run.status',
                {
                  status: event.status,
                  ...(event.reason ? { reason: event.reason } : {})
                },
                timestamp
              )
            ]
          }
        }

        case 'acp:delta':
          return {
            runEvents: [
              makeEvent(
                event.channel === 'thought' ? 'thinking.delta' : 'message.delta',
                { text: event.text, messageId: event.messageId },
                timestamp
              )
            ]
          }

        case 'acp:tool_call': {
          const runEvents: RunEvent[] = []
          const input: Record<string, unknown> = {
            category: event.category,
            ...(event.inputSummary ? { summary: event.inputSummary } : {}),
            ...(event.diffPaths ? { diffPaths: event.diffPaths } : {})
          }
          if (
            !seenToolCalls.has(event.callId) ||
            event.status === 'pending' ||
            event.status === 'running'
          ) {
            if (!seenToolCalls.has(event.callId)) {
              seenToolCalls.add(event.callId)
              runEvents.push(
                makeEvent(
                  'tool.generated',
                  { id: event.callId, name: event.name, input },
                  timestamp
                )
              )
            }
          }
          if (event.status === 'completed' || event.status === 'failed') {
            const output =
              event.outputSummary ??
              (event.diffPaths && event.diffPaths.length > 0 ? event.diffPaths.join('\n') : '')
            runEvents.push(
              makeEvent(
                'tool.result',
                {
                  id: event.callId,
                  name: event.name,
                  output,
                  isError: event.status === 'failed'
                },
                timestamp
              )
            )
          }
          return { runEvents }
        }

        case 'acp:usage':
          return {
            runEvents: [
              makeEvent(
                'message.completed',
                {
                  usage: {
                    inputTokens: event.usage.inputTokens,
                    outputTokens: event.usage.outputTokens,
                    cacheReadTokens: event.usage.cacheReadTokens,
                    cacheCreationTokens: event.usage.cacheWriteTokens,
                    reasoningTokens: event.usage.reasoningTokens
                  }
                },
                timestamp
              )
            ]
          }

        case 'acp:turn_done':
          return {
            runEvents: [
              makeEvent(
                'run.status',
                { status: 'completed', stopReason: event.stopReason },
                timestamp
              )
            ]
          }

        case 'acp:permission_request':
          return {
            runEvents: [],
            interaction: {
              runId: context.runId,
              workspaceId: context.workspaceId,
              interactionId: event.request.requestId,
              kind: 'tool-approval',
              payload: event.request,
              createdAt: timestamp
            }
          }
      }
    }
  }
}
