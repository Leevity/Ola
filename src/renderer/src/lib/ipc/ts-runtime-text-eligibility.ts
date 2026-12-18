import type { ProviderConfig, UnifiedMessage } from '@renderer/lib/api/types'
import { parseModelSource, type ModelSource } from '../../../../shared/runtime/model-source'
import type { ModelOptions } from '../../../../shared/runtime/model'
import type {
  RuntimeHistoryToolCall,
  RuntimeHistoryToolResult,
  RuntimeImage,
  RuntimeTextMessage
} from '../../../../shared/runtime/contracts'

export type TsRuntimeTextEligibility =
  | {
      eligible: true
      prompt: string
      promptImages: RuntimeImage[]
      history: RuntimeTextMessage[]
      modelOptions: ModelOptions
    }
  | { eligible: false; reason: string }

const TS_RUNTIME_READ_ONLY_TOOL_NAMES = new Set([
  'Read',
  'LS',
  'Glob',
  'Grep',
  'codegraph_explore',
  'WebSearch',
  'WebFetch',
  'AskUserQuestion',
  'desktop_observe',
  'desktop_guide',
  'desktop_stop'
])
const TS_RUNTIME_LOCAL_READ_TOOL_NAMES = new Set([
  'Read',
  'LS',
  'Glob',
  'Grep',
  'codegraph_explore'
])
export const TS_RUNTIME_CHANNEL_TOOL_NAMES = new Set([
  'PluginGetGroupMessages',
  'PluginGetCurrentChatMessages',
  'PluginSummarizeGroup',
  'PluginListGroups',
  'PluginSendMessage',
  'PluginReplyMessage',
  'FeishuListChatMembers',
  'FeishuSendImage',
  'FeishuSendFile',
  'FeishuSendAudio',
  'FeishuSendVideo',
  'FeishuAtMember',
  'FeishuSendUrgent',
  'WeixinSendImage',
  'WeixinSendFile',
  'FeishuBitableListApps',
  'FeishuBitableListTables',
  'FeishuBitableListFields',
  'FeishuBitableGetRecords',
  'FeishuBitableCreateRecords',
  'FeishuBitableUpdateRecords',
  'FeishuBitableDeleteRecords'
])
const TS_RUNTIME_AGENT_TOOL_NAMES = new Set([
  ...TS_RUNTIME_READ_ONLY_TOOL_NAMES,
  'Write',
  'Edit',
  'NotebookEdit',
  'Bash',
  'PowerShell',
  'Monitor',
  'Notify',
  'TaskList',
  'TaskGet',
  'TaskCreate',
  'TaskUpdate',
  'TaskDelete',
  'Task',
  'Skill',
  'Agent',
  'AskUserQuestion',
  'visualize_show_widget',
  'EnterPlanMode',
  'ExitPlanMode',
  'ImageGenerate',
  'get_goal',
  'create_goal',
  'update_goal',
  'CronAdd',
  'CronCreate',
  'CronUpdate',
  'CronRemove',
  'CronDelete',
  'CronList',
  'MemoryList',
  'MemoryRead',
  'MemorySearch',
  'BrowserNavigate',
  'BrowserGetContent',
  'BrowserScreenshot',
  'BrowserSnapshot',
  'BrowserClick',
  'BrowserType',
  'BrowserScroll',
  // Unified DesktopEngine tools are Main-owned and need no workspace root.
  'desktop_observe',
  'desktop_act',
  'desktop_open',
  'desktop_guide',
  'desktop_stop',
  'TeamCreate',
  'SendMessage',
  'TeamStatus',
  'TeamDelete',
  'TeamTaskCreate',
  'TeamTaskUpdate',
  // Channel tools are Main-owned and workspace-authorized.
  ...TS_RUNTIME_CHANNEL_TOOL_NAMES
])
const TS_RUNTIME_LOCAL_AGENT_TOOL_NAMES = new Set([
  ...TS_RUNTIME_LOCAL_READ_TOOL_NAMES,
  'Write',
  'Edit',
  'NotebookEdit',
  'Bash',
  'PowerShell',
  'Monitor'
])
/**
 * Capabilities the renderer registers into the chat catalog when a setting or app plugin is
 * switched on, for which the TS runtime has no Main-owned tool. A run drops these from its
 * catalog and says so in the transcript, because refusing the whole conversation over an
 * optional draw button is the worse failure. A name outside this list and outside the
 * allowlist still fails closed: an undocumented drop is how a model ends up promising work
 * it cannot do.
 */
export const TS_RUNTIME_UNMIGRATED_CAPABILITY_TOOLS: ReadonlySet<string> = new Set([
  'CanvasOperation',
  'GenerateVideo'
])

export function isUnmigratedTsRuntimeCapabilityTool(name: string): boolean {
  return TS_RUNTIME_UNMIGRATED_CAPABILITY_TOOLS.has(name)
}

// Alias is lowercase and `_`-free, so the first `__` after the prefix is the separator and the
// whole name stays within the 64-char provider limit by construction.
const TS_RUNTIME_MCP_TOOL_NAME = /^mcp__[a-z0-9-]{1,12}__[A-Za-z0-9_-]{1,47}$/

function isTsRuntimeAgentToolName(name: string): boolean {
  return TS_RUNTIME_AGENT_TOOL_NAMES.has(name) || TS_RUNTIME_MCP_TOOL_NAME.test(name)
}

/**
 * The staged agent path only accepts tools whose Main-owned TS definitions
 * are protocol-compatible with the Chat mode catalog. Unsupported tool sets
 * fail closed until their Main-owned TS contract is available.
 */
export function supportsTsRuntimeReadOnlyTools(input: {
  toolNames: readonly string[]
  workingDirectory?: string | null
}): boolean {
  if (input.toolNames.some((name) => !TS_RUNTIME_READ_ONLY_TOOL_NAMES.has(name))) return false
  return (
    !input.toolNames.some((name) => TS_RUNTIME_LOCAL_READ_TOOL_NAMES.has(name)) ||
    Boolean(input.workingDirectory?.trim())
  )
}

/**
 * Execute-mode migration gate. Write and shell calls still pass through the
 * scheduler's persisted Main-side approval flow; this function only verifies
 * that an equivalent TS tool exists and has an explicit execution root.
 */
export function supportsTsRuntimeAgentTools(input: {
  toolNames: readonly string[]
  workingDirectory?: string | null
  /** Exact Main-owned declarative extension tool snapshot for this run. */
  extensionToolNames?: readonly string[]
}): boolean {
  const extensionTools = new Set(input.extensionToolNames ?? [])
  if (input.toolNames.some((name) => !isTsRuntimeAgentToolName(name) && !extensionTools.has(name)))
    return false
  return (
    !input.toolNames.some((name) => TS_RUNTIME_LOCAL_AGENT_TOOL_NAMES.has(name)) ||
    Boolean(input.workingDirectory?.trim())
  )
}

/**
 * The TS bridge replays plain text plus bounded image content. Reasoning cards, error cards and
 * tool traffic are dropped because the run contract has no field for them; unprojectable history
 * turns are skipped as well, so a past tool round cannot disable later turns. The current prompt
 * and provider-specific features still fail closed.
 */
export function diagnoseTsRuntimeProviderOptions(provider: ProviderConfig): string[] {
  const issues: string[] = []
  const headerIssue = inspectRequestOverrideHeaders(provider.requestOverrides?.headers)
  if (headerIssue) issues.push(headerIssue)
  if (projectRequestOverrides(provider.requestOverrides) === null && !headerIssue) {
    if (
      provider.requestOverrides?.body !== undefined &&
      !isSafeBodyOverrides(provider.requestOverrides.body)
    ) {
      issues.push('requestOverrides.body')
    }
    if (
      provider.requestOverrides?.omitBodyKeys !== undefined &&
      !isSafeOmitBodyKeys(provider.requestOverrides.omitBodyKeys)
    ) {
      issues.push('requestOverrides.omitBodyKeys')
    }
  }
  if (projectResponsesSessionScope(provider.responsesSessionScope) === null) {
    issues.push('responsesSessionScope')
  }
  if (hasUnmigratedResponsesImageGeneration(provider.responsesImageGeneration)) {
    issues.push('responsesImageGeneration')
  }
  if (provider.computerUseEnabled) issues.push('computerUseEnabled')
  if (provider.thinkingEnabled && !provider.thinkingConfig) {
    issues.push('thinkingEnabled (missing thinkingConfig)')
  }
  return issues
}

function hasUnmigratedResponsesImageGeneration(
  config: ProviderConfig['responsesImageGeneration']
): boolean {
  if (!config || config.enabled === false) return false
  return config.action === 'edit' || Boolean(config.inputImageMask)
}

export function assessTsRuntimeTextEligibility(input: {
  messages: readonly UnifiedMessage[]
  modelSource: unknown
  provider: ProviderConfig
}): TsRuntimeTextEligibility {
  try {
    parseModelSource(input.modelSource)
  } catch {
    return { eligible: false, reason: 'MODEL_SOURCE_NOT_MIGRATED' }
  }
  if (!input.messages.length) return { eligible: false, reason: 'EMPTY_MESSAGES' }
  const requestOverrideOptions = projectRequestOverrides(input.provider.requestOverrides)
  const responsesSessionScope = projectResponsesSessionScope(input.provider.responsesSessionScope)
  if (
    requestOverrideOptions === null ||
    responsesSessionScope === null ||
    hasUnmigratedResponsesImageGeneration(input.provider.responsesImageGeneration) ||
    input.provider.computerUseEnabled
  )
    return { eligible: false, reason: 'PROVIDER_OPTIONS_NOT_MIGRATED' }
  if (input.provider.thinkingEnabled && !input.provider.thinkingConfig)
    return { eligible: false, reason: 'PROVIDER_OPTIONS_NOT_MIGRATED' }
  const thinkingBody = input.provider.thinkingConfig?.bodyParams?.thinking
  const thinkingOptions = input.provider.thinkingConfig
    ? {
        ...(input.provider.thinkingEnabled
          ? { bodyOverrides: input.provider.thinkingConfig.bodyParams }
          : input.provider.thinkingConfig.disabledBodyParams
            ? { bodyOverrides: input.provider.thinkingConfig.disabledBodyParams }
            : {}),
        ...(input.provider.thinkingEnabled && thinkingBody && typeof thinkingBody === 'object'
          ? {
              thinking:
                (thinkingBody as { type?: unknown }).type === 'adaptive'
                  ? ({ type: 'adaptive' } as const)
                  : typeof (thinkingBody as { budget_tokens?: unknown }).budget_tokens === 'number'
                    ? {
                        type: 'enabled' as const,
                        budgetTokens: (thinkingBody as { budget_tokens: number }).budget_tokens
                      }
                    : undefined
            }
          : {})
      }
    : {}
  // Background memory/context services may persist a system reminder after the
  // submitted user turn. Treat those reminders as preceding turn context for
  // the runtime projection; assistant/tool tails still fail closed because
  // they may represent an incomplete tool round-trip.
  let currentUserIndex = -1
  for (let index = input.messages.length - 1; index >= 0; index -= 1) {
    if (input.messages[index].role === 'user') {
      currentUserIndex = index
      break
    }
  }
  const current = currentUserIndex >= 0 ? input.messages[currentUserIndex] : undefined
  const trailingContext = input.messages.slice(currentUserIndex + 1)
  if (!current || trailingContext.some((message) => message.role !== 'system'))
    return { eligible: false, reason: 'CURRENT_PROMPT_NOT_MIGRATED' }
  const currentContent = extractRuntimeContent(current.content)
  if (!currentContent || (!currentContent.text && currentContent.images.length === 0))
    return { eligible: false, reason: 'CURRENT_PROMPT_NOT_MIGRATED' }
  const historyMessages = [...input.messages.slice(0, currentUserIndex), ...trailingContext]
  const history = projectRuntimeHistoryMessages(historyMessages)
  const effectiveSystemPrompt = [
    input.provider.instructionsPrompt?.trim(),
    input.provider.systemPrompt?.trim()
  ]
    .filter(Boolean)
    .join('\n\n')
  return {
    eligible: true,
    prompt: currentContent.text || '[User attached images without additional text.]',
    promptImages: currentContent.images,
    history,
    modelOptions: {
      ...(effectiveSystemPrompt ? { systemPrompt: effectiveSystemPrompt } : {}),
      ...(input.provider.maxTokens ? { maxTokens: input.provider.maxTokens } : {}),
      ...(input.provider.temperature !== undefined
        ? { temperature: input.provider.temperature }
        : {}),
      ...(input.provider.reasoningEffort
        ? { reasoningEffort: input.provider.reasoningEffort }
        : {}),
      ...(input.provider.enablePromptCache !== undefined
        ? { enablePromptCache: input.provider.enablePromptCache }
        : {}),
      ...(input.provider.cacheTtl ? { cacheTtl: input.provider.cacheTtl } : {}),
      ...(input.provider.serviceTier ? { serviceTier: input.provider.serviceTier } : {}),
      ...(input.provider.promptCacheKey ? { promptCacheKey: input.provider.promptCacheKey } : {}),
      ...(responsesSessionScope ? { responsesSessionScope } : {}),
      ...(input.provider.thinkingConfig?.forceTemperature !== undefined &&
      input.provider.thinkingEnabled
        ? { temperature: input.provider.thinkingConfig.forceTemperature }
        : {}),
      ...thinkingOptions,
      ...(requestOverrideOptions?.bodyOverrides
        ? { bodyOverrides: requestOverrideOptions.bodyOverrides }
        : {}),
      ...(requestOverrideOptions?.omitBodyKeys
        ? { omitBodyKeys: requestOverrideOptions.omitBodyKeys }
        : {})
    }
  }
}

const MAX_TS_RUNTIME_IMAGE_COUNT = 4
const MAX_TS_RUNTIME_IMAGE_BYTES = 20 * 1024 * 1024
const MAX_HISTORY_MESSAGES = 128
const MAX_HISTORY_BYTES = 384 * 1024
const MAX_HISTORY_TOOL_OUTPUT_CHARS = 3_600
const MAX_HISTORY_TOOL_INPUT_STRING_CHARS = 900
const MAX_HISTORY_REASONING_CHARS = 1_500
const VALID_HISTORY_TOOL_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/

function truncateHistoryToolOutput(raw: string): string {
  if (raw.length <= MAX_HISTORY_TOOL_OUTPUT_CHARS) return raw
  const head = raw.slice(0, 2_500)
  const tail = raw.slice(-900)
  return `${head}\n...[truncated ${raw.length - 3_400} chars]...\n${tail}`
}

function extractToolResultText(content: unknown): string {
  if (typeof content === 'string') return truncateHistoryToolOutput(content)
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const item of content) {
    if (!item || typeof item !== 'object') continue
    const block = item as { type?: unknown; text?: unknown }
    if (block.type === 'text' && typeof block.text === 'string' && block.text) {
      parts.push(block.text)
    }
  }
  return truncateHistoryToolOutput(parts.join('\n'))
}

function sanitizeHistoryJsonValue(value: unknown, depth = 0, state = { nodes: 0 }): unknown {
  if (++state.nodes > 128 || depth > 6) return '[truncated]'
  if (value === null || typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string') {
    return value.length <= MAX_HISTORY_TOOL_INPUT_STRING_CHARS
      ? value
      : `${value.slice(0, MAX_HISTORY_TOOL_INPUT_STRING_CHARS)}...[truncated ${value.length - MAX_HISTORY_TOOL_INPUT_STRING_CHARS} chars]`
  }
  if (Array.isArray(value)) {
    return value.slice(0, 32).map((item) => sanitizeHistoryJsonValue(item, depth + 1, state))
  }
  if (!value || typeof value !== 'object') return String(value)
  if ((value as { __elided?: unknown }).__elided === true) {
    const bytes = (value as { bytes?: unknown }).bytes
    return `[elided ${typeof bytes === 'number' ? `${bytes} bytes` : 'content'}]`
  }
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value).slice(0, 32)) {
    if (
      !key ||
      key.length > 128 ||
      key === '__proto__' ||
      key === 'constructor' ||
      key === 'prototype'
    )
      continue
    out[key] = sanitizeHistoryJsonValue(item, depth + 1, state)
  }
  return out
}

function sanitizeHistoryToolInput(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {}
  const sanitized = sanitizeHistoryJsonValue(input)
  if (!sanitized || typeof sanitized !== 'object' || Array.isArray(sanitized)) return {}
  const encoded = new TextEncoder().encode(JSON.stringify(sanitized)).byteLength
  if (encoded > 8 * 1024) return { __summary: '[large tool input truncated]' }
  return sanitized as Record<string, unknown>
}

function estimateHistoryUnitBytes(unit: readonly RuntimeTextMessage[]): number {
  const encoder = new TextEncoder()
  let total = 0
  for (const item of unit) {
    if (item.role === 'tool') {
      for (const result of item.results) {
        total += encoder.encode(result.output).byteLength + result.id.length + result.name.length
      }
      continue
    }
    total += encoder.encode(item.text).byteLength
    if (item.role === 'assistant') {
      if (item.reasoning) total += encoder.encode(item.reasoning).byteLength
      if (item.toolCalls) {
        for (const call of item.toolCalls) {
          total += encoder.encode(JSON.stringify(call.input)).byteLength + call.id.length
        }
      }
    }
  }
  return total
}

function extractSingleImageBlock(
  block: { source?: { type?: unknown; mediaType?: unknown; data?: unknown; url?: unknown } },
  state: { count: number; bytes: number }
): RuntimeImage | null {
  if (state.count >= MAX_TS_RUNTIME_IMAGE_COUNT) return null
  const source = block.source
  if (!source) return null
  if (
    source.type === 'base64' &&
    typeof source.data === 'string' &&
    typeof source.mediaType === 'string'
  ) {
    if (!isRuntimeImageType(source.mediaType)) return null
    const added = new TextEncoder().encode(source.data).byteLength
    if (state.bytes + added > MAX_TS_RUNTIME_IMAGE_COUNT * MAX_TS_RUNTIME_IMAGE_BYTES) return null
    state.bytes += added
    state.count += 1
    return { mimeType: source.mediaType, data: source.data }
  }
  if (
    source.type === 'url' &&
    typeof source.mediaType === 'string' &&
    typeof source.url === 'string' &&
    /^https:\/\//i.test(source.url)
  ) {
    if (!isRuntimeImageType(source.mediaType)) return null
    const added = new TextEncoder().encode(source.url).byteLength
    if (state.bytes + added > MAX_TS_RUNTIME_COUNTED_URL_BYTES) return null
    state.bytes += added
    state.count += 1
    return { mimeType: source.mediaType, url: source.url }
  }
  return null
}

function projectRuntimeHistoryMessages(
  historyMessages: readonly UnifiedMessage[]
): RuntimeTextMessage[] {
  const toolResultsById = new Map<string, { output: string; isError?: boolean }>()
  for (const message of historyMessages) {
    if (!Array.isArray(message.content)) continue
    for (const block of message.content) {
      if (
        block.type === 'tool_result' &&
        typeof block.toolUseId === 'string' &&
        block.toolUseId.trim() &&
        block.toolUseId.length <= 128
      ) {
        toolResultsById.set(block.toolUseId, {
          output: extractToolResultText(block.content),
          ...(block.isError ? { isError: true } : {})
        })
      }
    }
  }

  const units: RuntimeTextMessage[][] = []
  const usedToolIds = new Set<string>()

  for (const message of historyMessages) {
    if (message.role !== 'system' && message.role !== 'user' && message.role !== 'assistant')
      continue

    if (message.role !== 'assistant' || !Array.isArray(message.content)) {
      const content = extractRuntimeContent(message.content)
      if (!content || (!content.text && content.images.length === 0)) continue
      units.push([
        {
          role: message.role,
          text: content.text,
          ...(content.images.length ? { images: content.images } : {})
        }
      ])
      continue
    }

    let textParts: string[] = []
    let images: RuntimeImage[] = []
    let reasoningParts: string[] = []
    let calls: RuntimeHistoryToolCall[] = []
    let results: RuntimeHistoryToolResult[] = []
    let imageState = { count: 0, bytes: 0 }
    let invalidImageEncountered = false

    const flushSegment = (): void => {
      const joinedText = textParts.join('\n').trim()
      if (calls.length > 0) {
        const joinedReasoning = reasoningParts
          .join('\n')
          .trim()
          .slice(0, MAX_HISTORY_REASONING_CHARS)
        units.push([
          {
            role: 'assistant',
            text: joinedText,
            ...(images.length ? { images } : {}),
            ...(joinedReasoning ? { reasoning: joinedReasoning } : {}),
            toolCalls: calls
          },
          {
            role: 'tool',
            results
          }
        ])
      } else if (joinedText || images.length > 0) {
        units.push([
          {
            role: 'assistant',
            text: joinedText,
            ...(images.length ? { images } : {})
          }
        ])
      }
      textParts = []
      images = []
      reasoningParts = []
      calls = []
      results = []
      imageState = { count: 0, bytes: 0 }
    }

    for (const block of message.content) {
      if (block.type === 'text') {
        if (calls.length > 0) flushSegment()
        if (block.text.trim()) textParts.push(block.text)
        continue
      }
      if (block.type === 'thinking') {
        if (calls.length > 0) flushSegment()
        if (typeof block.thinking === 'string' && block.thinking.trim()) {
          reasoningParts.push(block.thinking)
        }
        continue
      }
      if (block.type === 'tool_use') {
        const matched =
          typeof block.id === 'string' &&
          block.id.trim() &&
          block.id.length <= 128 &&
          !usedToolIds.has(block.id) &&
          typeof block.name === 'string' &&
          VALID_HISTORY_TOOL_NAME.test(block.name) &&
          calls.length < 64
            ? toolResultsById.get(block.id)
            : undefined
        if (!matched) continue
        usedToolIds.add(block.id)
        const signature = block.extraContent?.google?.thought_signature
        calls.push({
          id: block.id,
          name: block.name,
          input: sanitizeHistoryToolInput(block.input),
          ...(typeof signature === 'string' && signature && signature.length <= 8192
            ? { signature }
            : {})
        })
        results.push({
          id: block.id,
          name: block.name,
          output: matched.output,
          ...(matched.isError ? { isError: true } : {})
        })
        continue
      }
      if (
        block.type === 'tool_result' ||
        block.type === 'agent_error' ||
        block.type === 'image_error'
      ) {
        continue
      }
      if (block.type === 'image') {
        if (calls.length > 0) flushSegment()
        const extracted = extractSingleImageBlock(block, imageState)
        if (!extracted) {
          invalidImageEncountered = true
          break
        }
        images.push(extracted)
        continue
      }
      invalidImageEncountered = true
      break
    }

    if (invalidImageEncountered) continue
    flushSegment()
  }

  let totalMessages = units.reduce((sum, unit) => sum + unit.length, 0)
  let totalBytes = units.reduce((sum, unit) => sum + estimateHistoryUnitBytes(unit), 0)
  while (
    units.length > 0 &&
    (totalMessages > MAX_HISTORY_MESSAGES || totalBytes > MAX_HISTORY_BYTES)
  ) {
    const dropIndex = units.findIndex((unit) => unit[0]?.role !== 'system')
    const targetIndex = dropIndex >= 0 ? dropIndex : 0
    const [removed] = units.splice(targetIndex, 1)
    totalMessages -= removed.length
    totalBytes -= estimateHistoryUnitBytes(removed)
  }

  return units.flat()
}

function extractRuntimeContent(
  content: UnifiedMessage['content']
): { text: string; images: RuntimeImage[] } | null {
  if (typeof content === 'string') return { text: content.trim(), images: [] }
  if (!Array.isArray(content)) return null
  const text: string[] = []
  const images: RuntimeImage[] = []
  let bytes = 0
  for (const block of content) {
    if (block.type === 'text') {
      if (block.text.trim()) text.push(block.text)
      continue
    }
    // Reasoning, error cards and tool traffic exist only in the rendered transcript. The run
    // contract carries role, text and images, so replaying such a turn means dropping the
    // block rather than failing the conversation — otherwise the first thinking reply, or the
    // first tool call, would disable every later turn in the session.
    if (
      block.type === 'thinking' ||
      block.type === 'agent_error' ||
      block.type === 'image_error' ||
      block.type === 'tool_use' ||
      block.type === 'tool_result'
    )
      continue
    if (block.type !== 'image') return null
    if (images.length >= MAX_TS_RUNTIME_IMAGE_COUNT) return null
    const source = block.source
    if (source.type === 'base64' && source.data && typeof source.mediaType === 'string') {
      if (!isRuntimeImageType(source.mediaType)) return null
      bytes += new TextEncoder().encode(source.data).byteLength
      if (bytes > MAX_TS_RUNTIME_IMAGE_COUNT * MAX_TS_RUNTIME_IMAGE_BYTES) return null
      images.push({
        mimeType: source.mediaType,
        data: source.data
      })
      continue
    }
    if (
      source.type === 'url' &&
      typeof source.mediaType === 'string' &&
      typeof source.url === 'string' &&
      /^https:\/\//i.test(source.url)
    ) {
      if (!isRuntimeImageType(source.mediaType)) return null
      bytes += new TextEncoder().encode(source.url).byteLength
      if (bytes > MAX_TS_RUNTIME_COUNTED_URL_BYTES) return null
      images.push({ mimeType: source.mediaType, url: source.url })
      continue
    }
    return null
  }
  return { text: text.join('\n').trim(), images }
}

const MAX_TS_RUNTIME_COUNTED_URL_BYTES = 768 * 1024

function projectResponsesSessionScope(value: unknown): string | null | undefined {
  if (value === undefined) return undefined
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 256 ||
    [...value].some((character) => {
      const code = character.codePointAt(0) ?? 0
      return code < 32 || code === 127
    })
  )
    return null
  return value
}

function isRuntimeImageType(value: string): value is RuntimeImage['mimeType'] {
  return ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(value)
}

const FORBIDDEN_REQUEST_OVERRIDE_HEADERS =
  /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-goog-api-key|host|content-length)$/i
const VALID_REQUEST_OVERRIDE_HEADER_NAME = /^[A-Za-z0-9_-]{1,128}$/

function inspectRequestOverrideHeaders(headers: Record<string, string> | undefined): string | null {
  if (!headers) return null
  const entries = Object.entries(headers)
  if (entries.length > 32) return 'requestOverrides.headers (too many headers)'
  for (const [key, value] of entries) {
    const trimmedKey = key.trim()
    if (!VALID_REQUEST_OVERRIDE_HEADER_NAME.test(trimmedKey)) {
      return `requestOverrides.headers (invalid header name: ${key})`
    }
    if (FORBIDDEN_REQUEST_OVERRIDE_HEADERS.test(trimmedKey)) {
      return `requestOverrides.headers (forbidden header: ${trimmedKey})`
    }
    if (typeof value !== 'string' || value.length > 4096) {
      return `requestOverrides.headers (invalid header value: ${trimmedKey})`
    }
    for (let index = 0; index < value.length; index += 1) {
      const code = value.charCodeAt(index)
      if (code < 32 || code === 127) {
        return `requestOverrides.headers (control character in header: ${trimmedKey})`
      }
    }
  }
  return null
}

function isSafeBodyOverrides(body: unknown): body is Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false
  let nodes = 0
  const inspect = (value: unknown, depth: number): boolean => {
    if (++nodes > 512 || depth > 8) return false
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
    if (typeof value === 'number') return Number.isFinite(value)
    if (Array.isArray(value)) return value.every((item) => inspect(item, depth + 1))
    if (!value || typeof value !== 'object') return false
    return Object.entries(value).every(([key, item]) => {
      if (
        !/^[A-Za-z][A-Za-z0-9_.-]{0,127}$/.test(key) ||
        /(api[-_]?key|authorization|cookie|credential|password|secret|token)/i.test(key)
      )
        return false
      return inspect(item, depth + 1)
    })
  }
  if (!inspect(body, 0)) return false
  return new TextEncoder().encode(JSON.stringify(body)).byteLength <= 64 * 1024
}

function isSafeOmitBodyKeys(keys: readonly string[]): boolean {
  return keys.length <= 64 && keys.every((key) => /^[A-Za-z][A-Za-z0-9_.-]{0,127}$/.test(key))
}

function projectRequestOverrides(
  overrides: ProviderConfig['requestOverrides']
): { bodyOverrides?: Record<string, unknown>; omitBodyKeys?: string[] } | null {
  if (!overrides) return {}
  // Safe non-secret custom headers are applied directly by Main's LocalModelTransport
  // from the persisted provider mirror; reject auth/secret-smuggling or malformed headers.
  if (inspectRequestOverrideHeaders(overrides.headers) !== null) return null
  if (overrides.body !== undefined && !isSafeBodyOverrides(overrides.body)) return null
  if (overrides.omitBodyKeys && !isSafeOmitBodyKeys(overrides.omitBodyKeys)) return null
  return {
    ...(overrides.body ? { bodyOverrides: overrides.body } : {}),
    ...(overrides.omitBodyKeys?.length ? { omitBodyKeys: overrides.omitBodyKeys } : {})
  }
}

export function explicitTsRuntimeModelSource(input: {
  sessionModelSource?: ModelSource
  providerId?: string
  modelId: string
  managedWorkspaceKind?: 'ola-personal' | 'ola-team'
}): ModelSource | null {
  if (input.sessionModelSource) {
    try {
      return parseModelSource(input.sessionModelSource)
    } catch {
      return null
    }
  }
  if (!input.providerId) return null
  if (input.providerId.startsWith('ola-managed:')) {
    if (!input.managedWorkspaceKind) return null
    try {
      return parseModelSource({
        kind: input.managedWorkspaceKind,
        workspaceId: input.providerId.slice('ola-managed:'.length),
        resourceId: input.modelId
      })
    } catch {
      return null
    }
  }
  try {
    return parseModelSource({
      kind: 'local',
      providerId: input.providerId,
      modelId: input.modelId
    })
  } catch {
    return null
  }
}
