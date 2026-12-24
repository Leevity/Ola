import type { ContentBlock, ToolResultContent } from '@renderer/lib/api/types'
import type { ToolCallState, ToolCallStatus } from '@renderer/lib/agent/types'
import type { AgentRunChangeSet } from '@renderer/stores/agent-store'
import { sanitizeLegacyToolCallText } from '@renderer/lib/ui-error-dictionary'
import { aggregateDisplayableRunFileChanges } from '../file-change-utils'

const THINK_OPEN_TAG_RE = /<\s*think\s*>/i

export interface ToolCallRenderState {
  id: string
  toolUseId: string
  name: string
  input: Record<string, unknown>
  output?: ToolResultContent
  status: ToolCallStatus | 'completed'
  error?: string
  startedAt?: number
  completedAt?: number
}

export interface ThinkSegment {
  type: 'text' | 'think'
  content: string
  closed?: boolean
}

export function formatRetryDelay(delayMs: number): string {
  if (delayMs < 1000) return `${delayMs}ms`
  if (delayMs < 10_000) return `${(delayMs / 1000).toFixed(1)}s`
  return `${Math.round(delayMs / 1000)}s`
}

export function resolveToolCallStatus(
  isStreaming: boolean | undefined,
  liveToolCall: ToolCallState | undefined,
  result?: { isError?: boolean }
): ToolCallStatus | 'completed' {
  if (result) return result.isError ? 'error' : 'completed'
  if (liveToolCall?.status) return liveToolCall.status
  if (!result && isStreaming) return 'streaming'
  return 'completed'
}

export function resolvePendingToolCallStatus(
  isRunningFallback: boolean | undefined,
  liveToolCall: ToolCallState | undefined,
  result?: { isError?: boolean; content?: ToolResultContent }
): ToolCallStatus | 'completed' {
  if (result) return result.isError ? 'error' : 'completed'
  if (liveToolCall?.status) return liveToolCall.status
  return isRunningFallback ? 'running' : 'canceled'
}

function getWidgetRenderCode(input?: Record<string, unknown>): string {
  if (!input) return ''
  if (typeof input.widget_code === 'string') return input.widget_code
  if (typeof input.widget_code_preview === 'string') return input.widget_code_preview
  return ''
}

export function mergeWidgetToolInput(
  blockInput: Record<string, unknown>,
  liveInput?: Record<string, unknown>
): Record<string, unknown> {
  if (!liveInput || Object.keys(liveInput).length === 0) return blockInput
  if (!blockInput || Object.keys(blockInput).length === 0) return liveInput

  const merged: Record<string, unknown> = { ...blockInput, ...liveInput }
  const blockCode = getWidgetRenderCode(blockInput)
  const liveCode = getWidgetRenderCode(liveInput)

  if (blockCode && (!liveCode || blockCode.length > liveCode.length)) {
    if (typeof blockInput.widget_code === 'string') {
      merged.widget_code = blockInput.widget_code
    } else if (typeof blockInput.widget_code_preview === 'string') {
      merged.widget_code_preview = blockInput.widget_code_preview
    }
  }

  if (
    typeof blockInput.widget_code_chars === 'number' &&
    typeof liveInput.widget_code_chars === 'number'
  ) {
    merged.widget_code_chars = Math.max(blockInput.widget_code_chars, liveInput.widget_code_chars)
  }

  return merged
}

export function buildToolCallRenderState(
  block: Extract<ContentBlock, { type: 'tool_use' }>,
  options: {
    isStreaming?: boolean
    toolResults?: Map<string, { content: ToolResultContent; isError?: boolean }>
    liveToolCallMap?: Map<string, ToolCallState> | null
  }
): ToolCallRenderState {
  const result = options.toolResults?.get(block.id)
  const liveToolCall = options.liveToolCallMap?.get(block.id)
  const liveInput = liveToolCall?.input
  const effectiveInput = liveInput && Object.keys(liveInput).length > 0 ? liveInput : block.input
  return {
    id: block.id,
    toolUseId: block.id,
    name: block.name,
    input: effectiveInput,
    output: result?.content ?? liveToolCall?.output,
    status: resolveToolCallStatus(options.isStreaming, liveToolCall, result),
    error: liveToolCall?.error,
    startedAt: liveToolCall?.startedAt,
    completedAt: liveToolCall?.completedAt
  }
}

export function shouldShowToolInMessageList(name: string): boolean {
  return name !== 'TaskCreate' && name !== 'TaskUpdate' && name !== 'TaskList'
}

function stripThinkTagMarkers(text: string): string {
  return text.replace(/<\s*\/?\s*think\s*>/gi, '')
}

export function parseThinkTags(text: string): ThinkSegment[] {
  const sanitized = sanitizeLegacyToolCallText(text)
  if (!THINK_OPEN_TAG_RE.test(sanitized)) {
    return [{ type: 'text', content: stripThinkTagMarkers(sanitized) }]
  }

  const segments: ThinkSegment[] = []
  const regex = /<\s*think\s*>([\s\S]*?)(<\s*\/\s*think\s*>|$)/gi
  let lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = regex.exec(sanitized)) !== null) {
    if (match.index > lastIndex) {
      const before = stripThinkTagMarkers(sanitized.slice(lastIndex, match.index))
      if (before.trim()) segments.push({ type: 'text', content: before })
    }
    segments.push({ type: 'think', content: stripThinkTagMarkers(match[1]), closed: !!match[2] })
    lastIndex = regex.lastIndex
  }

  if (lastIndex < sanitized.length) {
    const remaining = stripThinkTagMarkers(sanitized.slice(lastIndex))
    if (remaining.trim()) segments.push({ type: 'text', content: remaining })
  }

  return segments.length > 0
    ? segments
    : [{ type: 'text', content: stripThinkTagMarkers(sanitized) }]
}

export function stripThinkTags(text: string): string {
  return sanitizeLegacyToolCallText(
    text
      .replace(/<\s*think\s*>[\s\S]*?(<\s*\/\s*think\s*>|$)/gi, '')
      .replace(/<\s*\/?\s*think\s*>/gi, '')
  ).trim()
}

export function normalizeStructuredBlocks(blocks: ContentBlock[]): ContentBlock[] {
  const hasStructuredThinkingBlocks = blocks.some((b) => b.type === 'thinking')
  const normalized: ContentBlock[] = []
  const toolUseIndices = new Map<string, number>()

  for (const block of blocks) {
    if (block.type === 'text') {
      const text = hasStructuredThinkingBlocks ? stripThinkTags(block.text) : block.text
      if (!text.trim()) continue
      const last = normalized[normalized.length - 1]
      if (last && last.type === 'text') {
        normalized[normalized.length - 1] = { ...last, text: `${last.text}${text}` }
      } else {
        normalized.push({ ...block, text })
      }
      continue
    }

    if (block.type === 'thinking') {
      const cleanedThinking = stripThinkTagMarkers(block.thinking).trim()
      if (!cleanedThinking) continue
      const last = normalized[normalized.length - 1]
      if (last && last.type === 'thinking') {
        const separator =
          last.thinking.endsWith('\n') || cleanedThinking.startsWith('\n') ? '' : '\n'
        normalized[normalized.length - 1] = {
          ...last,
          thinking: `${last.thinking}${separator}${cleanedThinking}`,
          startedAt: last.startedAt ?? block.startedAt,
          completedAt: block.completedAt ?? last.completedAt
        }
      } else {
        normalized.push({ ...block, thinking: cleanedThinking })
      }
      continue
    }

    if (block.type === 'tool_use' && block.id) {
      const existingIndex = toolUseIndices.get(block.id)
      if (existingIndex !== undefined) {
        normalized[existingIndex] = {
          ...(normalized[existingIndex] as Extract<ContentBlock, { type: 'tool_use' }>),
          ...block
        }
        continue
      }

      toolUseIndices.set(block.id, normalized.length)
    }

    normalized.push(block)
  }

  return normalized
}

export function resolveRunChangeSetForMessage(
  changesByRunId: Record<string, AgentRunChangeSet>,
  msgId?: string,
  sessionId?: string | null,
  toolUseIds: readonly string[] = []
): AgentRunChangeSet | undefined {
  if (!msgId) return undefined

  const exact = changesByRunId[msgId]
  if (exact) return exact

  const uniqueChangeSets = new Map<string, AgentRunChangeSet>()
  for (const changeSet of Object.values(changesByRunId)) {
    uniqueChangeSets.set(changeSet.runId, changeSet)
  }

  for (const changeSet of uniqueChangeSets.values()) {
    if (changeSet.assistantMessageId === msgId) return changeSet
  }

  const toolUseIdSet = new Set(toolUseIds)
  if (toolUseIdSet.size === 0) return undefined

  let bestMatch: { changeSet: AgentRunChangeSet; matchCount: number } | null = null
  for (const changeSet of uniqueChangeSets.values()) {
    let matchCount = 0
    for (const change of changeSet.changes) {
      if (change.toolUseId && toolUseIdSet.has(change.toolUseId)) {
        matchCount += 1
      }
    }
    if (matchCount === 0) continue
    if (
      sessionId &&
      changeSet.sessionId &&
      changeSet.sessionId !== sessionId &&
      !changeSet.changes.some((change) => change.sessionId === sessionId)
    ) {
      continue
    }

    if (
      !bestMatch ||
      matchCount > bestMatch.matchCount ||
      (matchCount === bestMatch.matchCount && changeSet.updatedAt > bestMatch.changeSet.updatedAt)
    ) {
      bestMatch = { changeSet, matchCount }
    }
  }

  return bestMatch?.changeSet
}

function changeSetBelongsToSession(
  changeSet: AgentRunChangeSet,
  sessionId?: string | null
): boolean {
  if (!sessionId) return false
  return (
    changeSet.sessionId === sessionId ||
    changeSet.changes.some((change) => change.sessionId === sessionId)
  )
}

export function resolveLatestSessionRunChangeSet(
  changesByRunId: Record<string, AgentRunChangeSet>,
  sessionId?: string | null,
  assistantMessageIds: readonly string[] = [],
  toolUseIds: readonly string[] = []
): AgentRunChangeSet | undefined {
  if (!sessionId) return undefined

  const uniqueChangeSets = new Map<string, AgentRunChangeSet>()
  for (const changeSet of Object.values(changesByRunId)) {
    uniqueChangeSets.set(changeSet.runId, changeSet)
  }

  const assistantMessageIdSet = new Set(assistantMessageIds)
  const toolUseIdSet = new Set(toolUseIds)
  let latest: AgentRunChangeSet | undefined
  for (const changeSet of uniqueChangeSets.values()) {
    const matchesSession =
      changeSetBelongsToSession(changeSet, sessionId) ||
      assistantMessageIdSet.has(changeSet.assistantMessageId) ||
      assistantMessageIdSet.has(changeSet.runId) ||
      changeSet.changes.some((change) => change.toolUseId && toolUseIdSet.has(change.toolUseId))

    if (!matchesSession) continue
    if (aggregateDisplayableRunFileChanges(changeSet.changes).length === 0) continue
    if (!latest || changeSet.updatedAt > latest.updatedAt) {
      latest = changeSet
    }
  }

  return latest
}
