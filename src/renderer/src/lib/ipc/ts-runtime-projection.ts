import type { RequestTiming, StreamEvent, TokenUsage } from '@renderer/lib/api/types'
import type {
  PendingRuntimeInteraction,
  RunEvent,
  RunStatus
} from '../../../../shared/runtime/contracts'

export interface TsRuntimeInteractionEvent {
  type: 'runtime_interaction_requested'
  interaction: PendingRuntimeInteraction
}

/**
 * The one message a cancelled run projects. Consumers match on it to finish a cancelled turn
 * without a failure card, a red toast or a background inbox entry, so it must stay stable.
 */
export const TS_RUNTIME_CANCELLED_MESSAGE = 'TS runtime execution was cancelled.'

/**
 * Runtime snapshots are delivered in small, independently projected batches.
 * Keep only the public tool-call fields needed to join `tool.generated` to a
 * later `tool.result`; credentials and provider replay metadata never enter
 * this renderer state.
 */
export interface TsRuntimeProjectionState {
  toolCalls: Map<string, { name: string; input: Record<string, unknown> }>
}

export function createTsRuntimeProjectionState(): TsRuntimeProjectionState {
  return { toolCalls: new Map() }
}

/** The subset of existing chat events emitted by the TS runtime projection. */
export type TsRuntimeProjectedEvent =
  | StreamEvent
  | TsRuntimeInteractionEvent
  | { type: 'loop_end'; reason: 'completed' }
  | {
      type: 'tool_use_generated'
      toolUseBlock: { id: string; name: string; input: Record<string, unknown> }
    }
  | {
      type: 'tool_call_result'
      toolCall: {
        id: string
        name: string
        input: Record<string, unknown>
        status: 'completed' | 'error'
        output: string
        error?: string
        requiresApproval: false
        completedAt: number
      }
    }

function usage(value: unknown): TokenUsage | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const item = value as Record<string, unknown>
  if (typeof item.inputTokens !== 'number' || typeof item.outputTokens !== 'number')
    return undefined
  return {
    inputTokens: item.inputTokens,
    outputTokens: item.outputTokens,
    // This event reports a single provider call, not the accumulated turn usage.
    contextTokens: item.inputTokens,
    ...(typeof item.cacheReadTokens === 'number' ? { cacheReadTokens: item.cacheReadTokens } : {}),
    ...(typeof item.cacheCreationTokens === 'number'
      ? { cacheCreationTokens: item.cacheCreationTokens }
      : {}),
    ...(typeof item.reasoningTokens === 'number' ? { reasoningTokens: item.reasoningTokens } : {})
  }
}

/** Preserves the persisted interaction identity so its response can be scoped to this run. */
export function projectTsRuntimeInteraction(
  interaction: PendingRuntimeInteraction
): TsRuntimeInteractionEvent {
  return { type: 'runtime_interaction_requested', interaction }
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function toolOutput(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value)
  } catch {
    return 'TOOL_RESULT_UNAVAILABLE'
  }
}

function imageBlocks(value: unknown): Array<{
  type: 'image'
  source: { type: 'base64'; mediaType: string; filePath: string }
}> {
  let candidate: unknown = value
  if (typeof candidate === 'string') {
    const trimmed = candidate.trim()
    if (!trimmed.startsWith('{') || !trimmed.includes('__olaImageResult')) return []
    try {
      candidate = JSON.parse(trimmed)
    } catch {
      return []
    }
  }
  const item = record(candidate)
  if (!item || item.__olaImageResult !== true || !Array.isArray(item.images)) return []
  return item.images.flatMap((image) => {
    const row = record(image)
    return typeof row?.filePath === 'string' && row.filePath.trim()
      ? [
          {
            type: 'image' as const,
            source: {
              type: 'base64' as const,
              mediaType: typeof row.mediaType === 'string' ? row.mediaType : 'image/png',
              filePath: row.filePath
            }
          }
        ]
      : []
  })
}

/** Projects persisted TS runtime events into the existing provider-stream vocabulary. */
export function projectTsRuntimeEvents(
  events: readonly RunEvent[],
  state: TsRuntimeProjectionState = createTsRuntimeProjectionState()
): TsRuntimeProjectedEvent[] {
  const output: TsRuntimeProjectedEvent[] = []
  for (const event of events) {
    const data = record(event.data)
    if (event.type === 'run.status' && data?.status === 'running') {
      output.push({ type: 'message_start' })
    } else if (event.type === 'message.delta' && typeof data?.text === 'string') {
      output.push({ type: 'text_delta', text: data.text })
    } else if (event.type === 'thinking.delta' && typeof data?.text === 'string') {
      output.push({ type: 'thinking_delta', thinking: data.text })
    } else if (event.type === 'message.completed') {
      const metrics = record(data?.timing)
      const timing: RequestTiming | undefined =
        typeof metrics?.totalMs === 'number'
          ? {
              totalMs: metrics.totalMs,
              ...(typeof metrics.ttftMs === 'number' ? { ttftMs: metrics.ttftMs } : {}),
              ...(typeof metrics.tps === 'number' ? { tps: metrics.tps } : {})
            }
          : undefined
      output.push({ type: 'message_end', usage: usage(data?.usage), ...(timing ? { timing } : {}) })
    } else if (event.type === 'run.status' && data?.status === 'completed') {
      // The renderer's full Agent flow expects a loop terminal event to commit a
      // successful run. The scheduler persists completion separately from the
      // final provider message, so preserve both events rather than treating a
      // cleanly exhausted stream as an error.
      output.push({ type: 'loop_end', reason: 'completed' })
    } else if (
      event.type === 'tool.generated' &&
      typeof data?.id === 'string' &&
      typeof data.name === 'string' &&
      record(data.input)
    ) {
      const input = record(data.input)!
      state.toolCalls.set(data.id, { name: data.name, input })
      output.push({
        type: 'tool_use_generated',
        toolUseBlock: { id: data.id, name: data.name, input }
      })
    } else if (
      event.type === 'tool.result' &&
      typeof data?.id === 'string' &&
      typeof data.name === 'string'
    ) {
      const failed = data.isError === true
      const outputValue = toolOutput(data.output)
      if (!failed && data.name === 'ImageGenerate') {
        for (const imageBlock of imageBlocks(data.output))
          output.push({ type: 'image_generated', imageBlock })
      }
      const generated = state.toolCalls.get(data.id)
      // A result can be recovered after reconnect without its earlier event
      // batch. Preserve the result in that case, but never invent an input.
      const input = generated?.name === data.name ? generated.input : {}
      state.toolCalls.delete(data.id)
      output.push({
        type: 'tool_call_result',
        toolCall: {
          id: data.id,
          name: data.name,
          input,
          status: failed ? 'error' : 'completed',
          output: outputValue,
          ...(failed ? { error: outputValue } : {}),
          requiresApproval: false,
          completedAt: event.timestamp
        }
      })
    } else if (
      event.type === 'run.status' &&
      (data?.status === 'failed' || data?.status === 'interrupted')
    ) {
      // The scheduler persists a desensitized upstream reason and status next to the reason
      // code, so the user sees what the provider actually said instead of a generic line.
      const upstreamReason =
        typeof data.upstreamReason === 'string' && data.upstreamReason.trim()
          ? data.upstreamReason
          : undefined
      const upstreamStatus =
        typeof data.upstreamStatus === 'number' && Number.isFinite(data.upstreamStatus)
          ? data.upstreamStatus
          : undefined
      output.push({
        type: 'error',
        error: {
          type: typeof data.reason === 'string' ? data.reason : 'RUNTIME_FAILED',
          message: upstreamReason ?? 'TS runtime execution failed.',
          ...(upstreamStatus === undefined ? {} : { upstreamStatus })
        }
      })
    } else if (event.type === 'run.status' && data?.status === 'cancelled') {
      output.push({
        type: 'error',
        error: {
          type: 'RUN_CANCELLED',
          message: TS_RUNTIME_CANCELLED_MESSAGE
        }
      })
    }
  }
  return output
}

/**
 * A cancelled run is a user or shutdown outcome, never a provider failure: consumers must
 * finish it without drawing a failure card. Both the live turn and the reattach replay read
 * this, so a cancellation looks the same in every window.
 */
export function isTsRuntimeCancellation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { type?: unknown }).type === 'RUN_CANCELLED'
  )
}

export function isTerminalTsRuntimeStatus(status: RunStatus): boolean {
  return (
    status === 'completed' ||
    status === 'failed' ||
    status === 'cancelled' ||
    status === 'interrupted'
  )
}
