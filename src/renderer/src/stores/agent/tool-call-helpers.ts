import type { ToolCallState } from '../../lib/agent/types'
import type { ToolResultContent } from '../../lib/api/types'
import { compactBashToolResultContent } from '../../lib/tools/bash-output'
import { summarizeToolInputForHistory } from '../../lib/tools/tool-input-sanitizer'

export const MAX_TRACKED_TOOL_CALLS = 200
export const MAX_TOOL_INPUT_PREVIEW_CHARS = 6_000
export const DEFAULT_MAX_TOOL_OUTPUT_TEXT_CHARS = 8_000
export const MAX_TOOL_ERROR_CHARS = 2_000
export const MAX_IMAGE_BASE64_CHARS = 4_096
const SHELL_TOOL_NAMES = new Set(['Bash', 'Shell', 'PowerShell'])

export interface SessionToolCallCache {
  pending: ToolCallState[]
  executed: ToolCallState[]
}

export function truncateText(value: string, max: number): string {
  if (value.length <= max) return value
  return `${value.slice(0, max)}\n... [truncated, ${value.length} chars total]`
}

export function sigHasEntry(sig: string, value: string): boolean {
  if (!sig || !value) return false
  return sig.split('\u0000').includes(value)
}

export function normalizeToolInput(
  input: Record<string, unknown>,
  toolName?: string
): Record<string, unknown> {
  const summarized = toolName ? summarizeToolInputForHistory(toolName, input) : input
  try {
    const serialized = JSON.stringify(summarized)
    if (serialized.length <= MAX_TOOL_INPUT_PREVIEW_CHARS) return summarized
    return {
      _truncated: true,
      preview: truncateText(serialized, MAX_TOOL_INPUT_PREVIEW_CHARS)
    }
  } catch {
    return { _truncated: true, preview: '[unserializable input]' }
  }
}

export function normalizeToolCallInput(
  toolName: string | undefined,
  input: Record<string, unknown>
): Record<string, unknown> {
  return normalizeToolInput(input, toolName)
}

export function limitToolResultContent(
  output: ToolResultContent | undefined,
  maxOutputChars = DEFAULT_MAX_TOOL_OUTPUT_TEXT_CHARS
): ToolResultContent | undefined {
  if (output === undefined) return undefined
  if (typeof output === 'string') {
    return truncateText(output, maxOutputChars)
  }

  const normalized: Array<
    | { type: 'text'; text: string }
    | {
        type: 'image'
        source: {
          type: 'base64' | 'url'
          mediaType?: string
          data?: string
          url?: string
          filePath?: string
        }
      }
  > = []
  let totalChars = 0

  for (const block of output) {
    if (block.type === 'text') {
      const text = truncateText(block.text, maxOutputChars)
      totalChars += text.length
      normalized.push({ ...block, text })
      if (totalChars >= maxOutputChars) {
        normalized.push({
          type: 'text',
          text: `[tool output truncated after ${maxOutputChars} chars]`
        })
        break
      }
      continue
    }

    if (
      block.type === 'image' &&
      block.source.data &&
      block.source.data.length > MAX_IMAGE_BASE64_CHARS
    ) {
      const sourceWithoutData = { ...block.source }
      delete sourceWithoutData.data
      if (sourceWithoutData.filePath || sourceWithoutData.url) {
        normalized.push({
          type: 'image',
          source: sourceWithoutData
        })
        continue
      }

      normalized.push({
        type: 'text',
        text: `[image data omitted, ${block.source.data.length} base64 chars]`
      })
      continue
    }

    normalized.push(block)
  }

  return normalized
}

export function normalizeToolOutput(
  toolName: string | undefined,
  output: ToolResultContent | undefined,
  maxOutputChars = DEFAULT_MAX_TOOL_OUTPUT_TEXT_CHARS
): ToolResultContent | undefined {
  if (output === undefined) return undefined
  const compacted =
    toolName && SHELL_TOOL_NAMES.has(toolName) ? compactBashToolResultContent(output) : output
  return limitToolResultContent(compacted, maxOutputChars)
}

export function normalizeToolCall(
  tc: ToolCallState,
  maxOutputChars = DEFAULT_MAX_TOOL_OUTPUT_TEXT_CHARS
): ToolCallState {
  return {
    ...tc,
    input: normalizeToolCallInput(tc.name, tc.input),
    output: normalizeToolOutput(tc.name, tc.output, maxOutputChars),
    error: tc.error ? truncateText(tc.error, MAX_TOOL_ERROR_CHARS) : tc.error
  }
}

export function normalizeToolCallPatch(
  patch: Partial<ToolCallState>,
  toolName?: string,
  maxOutputChars = DEFAULT_MAX_TOOL_OUTPUT_TEXT_CHARS
): Partial<ToolCallState> {
  return {
    ...patch,
    ...(patch.input ? { input: normalizeToolCallInput(patch.name ?? toolName, patch.input) } : {}),
    ...(patch.output !== undefined
      ? { output: normalizeToolOutput(patch.name ?? toolName, patch.output, maxOutputChars) }
      : {}),
    ...(patch.error ? { error: truncateText(patch.error, MAX_TOOL_ERROR_CHARS) } : {})
  }
}

export function toolCallPatchHasChanges(
  existing: ToolCallState,
  patch: Partial<ToolCallState>
): boolean {
  for (const [key, nextValue] of Object.entries(patch)) {
    const currentValue = (existing as unknown as Record<string, unknown>)[key]
    if (Object.is(currentValue, nextValue)) continue

    // For object-like fields (input/output), callers may pass new objects with the
    // same content frequently. Avoid forcing a rerender when nothing actually changed.
    if (typeof currentValue === 'object' && typeof nextValue === 'object') {
      try {
        const a = JSON.stringify(currentValue)
        const b = JSON.stringify(nextValue)
        if (a === b) continue
      } catch {
        // If either value can't be stringified, treat it as changed.
      }
    }

    return true
  }
  return false
}

export function trimToolCallArray(toolCalls: ToolCallState[]): void {
  if (toolCalls.length <= MAX_TRACKED_TOOL_CALLS) return
  toolCalls.splice(0, toolCalls.length - MAX_TRACKED_TOOL_CALLS)
}

export function cloneToolCallArray(toolCalls: ToolCallState[]): ToolCallState[] {
  return toolCalls.map((toolCall) => ({ ...toolCall }))
}

export function ensureSessionToolCallCache(
  state: {
    sessionToolCallsCache: Record<string, SessionToolCallCache>
  },
  sessionId: string
): SessionToolCallCache {
  const existing = state.sessionToolCallsCache[sessionId]
  if (existing) return existing
  const created: SessionToolCallCache = { pending: [], executed: [] }
  state.sessionToolCallsCache[sessionId] = created
  return created
}

export function resolveSessionToolCallTarget(
  state: {
    liveSessionId: string | null
    pendingToolCalls: ToolCallState[]
    executedToolCalls: ToolCallState[]
    sessionToolCallsCache: Record<string, SessionToolCallCache>
  },
  sessionId?: string | null
): SessionToolCallCache {
  if (!sessionId || sessionId === state.liveSessionId) {
    return {
      pending: state.pendingToolCalls,
      executed: state.executedToolCalls
    }
  }
  return ensureSessionToolCallCache(state, sessionId)
}

export function applyToolCallToBuckets(
  pending: ToolCallState[],
  executed: ToolCallState[],
  tc: ToolCallState,
  maxOutputChars = DEFAULT_MAX_TOOL_OUTPUT_TEXT_CHARS
): void {
  const normalizedTc = normalizeToolCall(tc, maxOutputChars)
  const execIdx = executed.findIndex((item) => item.id === normalizedTc.id)
  if (execIdx !== -1) {
    if (normalizedTc.status === 'pending_approval') {
      const [moved] = executed.splice(execIdx, 1)
      Object.assign(moved, normalizedTc)
      pending.push(moved)
    } else {
      Object.assign(executed[execIdx], normalizedTc)
    }
    trimToolCallArray(executed)
    trimToolCallArray(pending)
    return
  }

  const pendingIdx = pending.findIndex((item) => item.id === normalizedTc.id)
  if (pendingIdx !== -1) {
    if (normalizedTc.status !== 'pending_approval') {
      const [moved] = pending.splice(pendingIdx, 1)
      Object.assign(moved, normalizedTc)
      executed.push(moved)
    } else {
      Object.assign(pending[pendingIdx], normalizedTc)
    }
    trimToolCallArray(executed)
    trimToolCallArray(pending)
    return
  }

  if (normalizedTc.status === 'pending_approval') {
    pending.push(normalizedTc)
  } else {
    executed.push(normalizedTc)
  }
  trimToolCallArray(executed)
  trimToolCallArray(pending)
}

export function applyToolCallPatchToBuckets(
  pending: ToolCallState[],
  executed: ToolCallState[],
  id: string,
  patch: Partial<ToolCallState>,
  maxOutputChars = DEFAULT_MAX_TOOL_OUTPUT_TEXT_CHARS
): boolean {
  const pendingToolCall = pending.find((item) => item.id === id)
  const executedToolCall = executed.find((item) => item.id === id)
  const normalizedPatch = normalizeToolCallPatch(
    patch,
    pendingToolCall?.name ?? executedToolCall?.name,
    maxOutputChars
  )
  if (pendingToolCall) {
    if (!toolCallPatchHasChanges(pendingToolCall, normalizedPatch)) return false
    Object.assign(pendingToolCall, normalizedPatch)
    if (normalizedPatch.status && normalizedPatch.status !== 'pending_approval') {
      const index = pending.findIndex((item) => item.id === id)
      if (index !== -1) {
        const [moved] = pending.splice(index, 1)
        executed.push(moved)
      }
    }
    trimToolCallArray(executed)
    trimToolCallArray(pending)
    return true
  }

  if (executedToolCall) {
    if (!toolCallPatchHasChanges(executedToolCall, normalizedPatch)) return false
    Object.assign(executedToolCall, normalizedPatch)
    trimToolCallArray(executed)
    return true
  }

  return false
}

export function resolveApprovalInBuckets(
  pending: ToolCallState[],
  executed: ToolCallState[],
  toolCallId: string,
  approved: boolean,
  maxOutputChars = DEFAULT_MAX_TOOL_OUTPUT_TEXT_CHARS
): boolean {
  const idx = pending.findIndex((toolCall) => toolCall.id === toolCallId)
  if (idx === -1) return false

  const [moved] = pending.splice(idx, 1)
  moved.status = approved ? 'running' : 'canceled'
  if (approved) {
    delete moved.error
  } else {
    moved.error = 'User canceled operation'
    moved.completedAt = Date.now()
  }
  executed.push(normalizeToolCall(moved, maxOutputChars))
  trimToolCallArray(executed)
  trimToolCallArray(pending)
  return true
}

export function rejectPendingApprovalsInBuckets(
  pending: ToolCallState[],
  executed: ToolCallState[],
  error: string,
  maxOutputChars = DEFAULT_MAX_TOOL_OUTPUT_TEXT_CHARS
): void {
  if (pending.length === 0) return

  for (const tc of pending) {
    tc.status = 'error'
    tc.error = error
    executed.push(normalizeToolCall(tc, maxOutputChars))
  }
  pending.splice(0, pending.length)
  trimToolCallArray(executed)
}
