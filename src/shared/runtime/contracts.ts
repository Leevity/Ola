import { parseModelSource, type ModelSource } from './model-source'
import type { ModelOptions } from './model'
import { isConversationMode, type ConversationMode } from './conversation-mode'

export const RUNTIME_PROTOCOL_VERSION = 2
/**
 * Version 1 peers stay usable as observers: they may submit and replay runs but
 * are never asked to serve host callbacks, so an older CLI cannot be handed
 * credential or tool authority it does not implement.
 */
export const MIN_RUNTIME_PROTOCOL_VERSION = 1
/** Schema of the on-disk connection.json, which evolves separately from the wire protocol. */
export const RUNTIME_CONNECTION_DESCRIPTOR_VERSION = 1
export const MAX_RUNTIME_FRAME_BYTES = 1024 * 1024
/**
 * Model context and tool batches are exchanged with the host, not the renderer.
 * They outgrow the public bound, so only an authenticated host peer may use it.
 */
export const MAX_HOST_FRAME_BYTES = 8 * 1024 * 1024
export const RUNTIME_CAPABILITIES = [
  'runs',
  'replay',
  'cancel',
  'interactions',
  'workspace-switch',
  'stream',
  'host'
] as const
export type RuntimeCapability = (typeof RUNTIME_CAPABILITIES)[number]
export type RunStatus =
  | 'queued'
  | 'running'
  | 'waiting_interaction'
  | 'waiting_capability'
  | 'cancelling'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted'
export const TERMINAL_STATUSES: ReadonlySet<RunStatus> = new Set([
  'completed',
  'failed',
  'cancelled',
  'interrupted'
])
export interface RunSpec {
  runId: string
  taskId: string
  /** Optional business TaskItem that explicitly initiated this run. */
  businessTaskId?: string
  /** Main-captured label retained when the linked business task later changes. */
  businessTaskTitle?: string
  requestId: string
  traceId: string
  sessionId: string
  /** Main-captured project ownership for durable result grouping. */
  projectId?: string
  /** Existing chat message receiving this run's projected output. */
  assistantMessageId?: string
  /** Main-validated channel target for the narrowly scoped plugin tools. */
  channelContext?: { pluginId: string; chatId: string; messageId?: string }
  /** Explicit team collaboration scope for the Team* tools. */
  teamContext?: { teamName: string; memberName?: string }
  workspaceId: string
  environmentId: string
  /** Optional per-turn policy for interactive conversation runs. */
  conversationMode?: ConversationMode
  /** Explicit local execution root for this run; it is not a workspace identity. */
  workingDirectory?: string
  /** Main-owned SSH connection selected for remote tools; contains no credentials. */
  sshConnectionId?: string
  /** Explicit project-scoped extension activation snapshot for this run. */
  extensionIds?: string[]
  /** Main-owned ephemeral translation buffer capabilities for translation Agent runs. */
  translationContext?: {
    sourceLanguage: string
    targetLanguage: string
    fileRoot?: string
  }
  /**
   * Model-visible capability snapshot. An omitted list deliberately means no
   * tools; hosts must never grant ambient tools based on current UI state.
   */
  toolNames?: string[]
  /** Per-run loop budget. The host may impose a lower default, never a higher implicit limit. */
  maxTurns?: number
  /** Per-run cap across every model response; checked before any call executes. */
  maxToolCalls?: number
  modelSource: ModelSource
  /** Optional independent model binding for ImageGenerate; never falls back silently across resources. */
  imageModelSource?: ModelSource
  /** Public, per-run model behavior. Credentials and request headers are never accepted here. */
  modelOptions?: ModelOptions
  prompt: string
  /** Current-turn images that fit the bounded runtime frame contract. */
  promptImages?: RuntimeImage[]
  /** Prior conversation turns (including bounded paired tool rounds), oldest first. */
  history?: RuntimeTextMessage[]
  unattended: boolean
}
export interface RuntimeHistoryToolCall {
  id: string
  name: string
  input: Record<string, unknown>
  signature?: string
}
export interface RuntimeHistoryToolResult {
  id: string
  name: string
  output: string
  isError?: boolean
}
export type RuntimeTextMessage =
  | {
      role: 'system' | 'user'
      text: string
      images?: RuntimeImage[]
    }
  | {
      role: 'assistant'
      text: string
      images?: RuntimeImage[]
      reasoning?: string
      toolCalls?: RuntimeHistoryToolCall[]
    }
  | {
      role: 'tool'
      results: RuntimeHistoryToolResult[]
    }
export interface RuntimeImage {
  mimeType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'
  data?: string
  url?: string
  /** Main-owned staged image; never a filesystem path supplied by the renderer. */
  assetId?: string
}
export interface RunRecord extends RunSpec {
  status: RunStatus
  seq: number
  createdAt: number
  updatedAt: number
}
/** Run lists are operational metadata; request context stays available only via an authorized snapshot. */
export type RunSummary = Omit<RunRecord, 'prompt' | 'promptImages' | 'history' | 'modelOptions'>

export interface RunEvent {
  runId: string
  workspaceId: string
  seq: number
  traceId: string
  type: string
  data: unknown
  timestamp: number
}
export type RuntimeInteractionKind = 'question' | 'tool-approval' | 'plan-approval' | 'browser-tool'
export interface PendingRuntimeInteraction {
  runId: string
  workspaceId: string
  interactionId: string
  kind: RuntimeInteractionKind
  payload: unknown
  version?: string
  createdAt: number
}
export interface RunSnapshot {
  run: RunRecord
  events: RunEvent[]
  pendingInteractions: PendingRuntimeInteraction[]
}

/**
 * Server-initiated frames carry no request id. A `run.event` frame mirrors one
 * persisted journal event; `run.resync` tells the client that the subscription
 * was dropped (slow consumer or revoked access) and that it must reconcile with
 * a snapshot instead of assuming the stream is still contiguous.
 */
export type RuntimeNotification =
  | { event: 'run.event'; subscriptionId: string; payload: RunEvent }
  | { event: 'run.resync'; subscriptionId: string; reason: string }

export class RuntimeError extends Error {
  constructor(
    readonly code: string,
    readonly modelHint?: string,
    readonly upstreamStatus?: number,
    /** Desensitized, bounded upstream reason. Never a credential and never a full body. */
    readonly upstreamReason?: string
  ) {
    super(code)
    this.name = 'RuntimeError'
  }
}

const UPSTREAM_REASON_MAX_LENGTH = 240
const UPSTREAM_REASON_SECRETS = [
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}/g,
  /\bBearer\s+[A-Za-z0-9._-]{8,}/gi,
  /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
  /\b(?:api[_-]?key|authorization|(?:access|refresh|id)[_-]?token|client[_-]?secret|token|secret|password)["']?\s*[:=]\s*(?:"[^"\n]*"|'[^'\n]*'|[^\s,;]+)/gi
]

function isControlCharacter(character: string): boolean {
  const code = character.charCodeAt(0)
  return code < 32 || code === 127
}

/**
 * Turns an upstream error text into a short, single-line, credential-free reason that may
 * be persisted on a run and shown to the user. Anything unrecognizable is dropped rather
 * than guessed.
 */
export function sanitizeUpstreamReason(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  let text = Array.from(value)
    .map((character) => (isControlCharacter(character) ? ' ' : character))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) return undefined
  for (const pattern of UPSTREAM_REASON_SECRETS) text = text.replace(pattern, '[redacted]')
  return text.length > UPSTREAM_REASON_MAX_LENGTH
    ? `${text.slice(0, UPSTREAM_REASON_MAX_LENGTH)}…`
    : text
}

function optionalText(value: unknown, maximum: number): string | undefined {
  if (value === undefined) return undefined
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > maximum ||
    Array.from(value).some((character) => character.charCodeAt(0) < 32)
  )
    throw new RuntimeError('INVALID_RUN')
  return value
}

function optionalMultilineText(value: unknown, maximum: number): string | undefined {
  if (value === undefined) return undefined
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > maximum ||
    Array.from(value).some((character) => {
      const code = character.charCodeAt(0)
      return code < 32 && code !== 9 && code !== 10 && code !== 13
    })
  )
    throw new RuntimeError('INVALID_RUN')
  return value
}

function boundedNumber(value: unknown, minimum: number, maximum: number): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum)
    throw new RuntimeError('INVALID_RUN')
  return value
}

function isSensitiveOverrideKey(key: string): boolean {
  return /(api[-_]?key|authorization|cookie|credential|password|secret|token)/i.test(key)
}

function parsePublicJsonValue(value: unknown, depth = 0, state = { nodes: 0 }): unknown {
  if (++state.nodes > 512 || depth > 8) throw new RuntimeError('INVALID_RUN')
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (Array.isArray(value)) return value.map((item) => parsePublicJsonValue(item, depth + 1, state))
  if (!value || typeof value !== 'object') throw new RuntimeError('INVALID_RUN')
  const result: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    if (
      !/^[A-Za-z][A-Za-z0-9_.-]{0,127}$/.test(key) ||
      isSensitiveOverrideKey(key) ||
      key === '__proto__' ||
      key === 'constructor' ||
      key === 'prototype'
    )
      throw new RuntimeError('INVALID_RUN')
    result[key] = parsePublicJsonValue(item, depth + 1, state)
  }
  return result
}

function parseHistoryJsonValue(value: unknown, depth = 0, state = { nodes: 0 }): unknown {
  if (++state.nodes > 256 || depth > 8) throw new RuntimeError('INVALID_RUN')
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (Array.isArray(value))
    return value.map((item) => parseHistoryJsonValue(item, depth + 1, state))
  if (!value || typeof value !== 'object') throw new RuntimeError('INVALID_RUN')
  const result: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    if (
      typeof key !== 'string' ||
      !key ||
      key.length > 128 ||
      key === '__proto__' ||
      key === 'constructor' ||
      key === 'prototype'
    )
      throw new RuntimeError('INVALID_RUN')
    result[key] = parseHistoryJsonValue(item, depth + 1, state)
  }
  return result
}

function parseHistoryToolInput(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new RuntimeError('INVALID_RUN')
  const parsed = parseHistoryJsonValue(value)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new RuntimeError('INVALID_RUN')
  if (new TextEncoder().encode(JSON.stringify(parsed)).byteLength > 16 * 1024)
    throw new RuntimeError('INVALID_RUN')
  return parsed as Record<string, unknown>
}

function parsePublicBodyOverrides(value: unknown): Record<string, unknown> | undefined {
  if (value === undefined) return undefined
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new RuntimeError('INVALID_RUN')
  const result = parsePublicJsonValue(value)
  if (!result || typeof result !== 'object' || Array.isArray(result))
    throw new RuntimeError('INVALID_RUN')
  if (new TextEncoder().encode(JSON.stringify(result)).byteLength > 64 * 1024)
    throw new RuntimeError('INVALID_RUN')
  return result as Record<string, unknown>
}

function parseOmitBodyKeys(value: unknown): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > 64) throw new RuntimeError('INVALID_RUN')
  const seen = new Set<string>()
  return value.map((item) => {
    if (typeof item !== 'string' || !/^[A-Za-z][A-Za-z0-9_.-]{0,127}$/.test(item) || seen.has(item))
      throw new RuntimeError('INVALID_RUN')
    seen.add(item)
    return item
  })
}

const MAX_RUNTIME_IMAGES = 4
const MAX_RUNTIME_IMAGE_BYTES = 768 * 1024
const RUNTIME_IMAGE_TYPES = new Set<RuntimeImage['mimeType']>([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp'
])

function parseRuntimeImages(
  value: unknown,
  totalBytes: { value: number }
): RuntimeImage[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > MAX_RUNTIME_IMAGES)
    throw new RuntimeError('INVALID_RUN')
  const images = value.map((candidate) => {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate))
      throw new RuntimeError('INVALID_RUN')
    const item = candidate as Record<string, unknown>
    if (
      Object.keys(item).some((key) => !['mimeType', 'data', 'url', 'assetId'].includes(key)) ||
      !RUNTIME_IMAGE_TYPES.has(item.mimeType as RuntimeImage['mimeType']) ||
      [item.data, item.url, item.assetId].filter((value) => value !== undefined).length !== 1
    )
      throw new RuntimeError('INVALID_RUN')
    const mimeType = item.mimeType as RuntimeImage['mimeType']
    if (item.data !== undefined) {
      if (typeof item.data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(item.data))
        throw new RuntimeError('INVALID_RUN')
      totalBytes.value += new TextEncoder().encode(item.data).byteLength
      if (totalBytes.value > MAX_RUNTIME_IMAGE_BYTES) throw new RuntimeError('INVALID_RUN')
      return { mimeType, data: item.data }
    }
    if (item.url !== undefined) {
      if (typeof item.url !== 'string' || item.url.length > 8192 || !/^https:\/\//i.test(item.url))
        throw new RuntimeError('INVALID_RUN')
      totalBytes.value += new TextEncoder().encode(item.url).byteLength
      if (totalBytes.value > MAX_RUNTIME_IMAGE_BYTES) throw new RuntimeError('INVALID_RUN')
      return { mimeType, url: item.url }
    }
    if (typeof item.assetId !== 'string' || !/^[a-f0-9-]{36}$/.test(item.assetId))
      throw new RuntimeError('INVALID_RUN')
    return { mimeType, assetId: item.assetId }
  })
  return images.length ? images : undefined
}

function parseRunModelOptions(input: unknown): ModelOptions | undefined {
  if (input === undefined) return undefined
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new RuntimeError('INVALID_RUN')
  const value = input as Record<string, unknown>
  const allowed = [
    'systemPrompt',
    'maxTokens',
    'temperature',
    'topP',
    'reasoningEffort',
    'thinking',
    'thinkingLevel',
    'enablePromptCache',
    'cacheTtl',
    'serviceTier',
    'promptCacheKey',
    'responsesSessionScope',
    'bodyOverrides',
    'omitBodyKeys'
  ]
  if (Object.keys(value).some((key) => !allowed.includes(key)))
    throw new RuntimeError('INVALID_RUN')
  const thinking = value.thinking
  if (thinking !== undefined) {
    if (!thinking || typeof thinking !== 'object' || Array.isArray(thinking))
      throw new RuntimeError('INVALID_RUN')
    const item = thinking as Record<string, unknown>
    const isEnabled =
      Object.keys(item).length === 2 &&
      item.type === 'enabled' &&
      Number.isSafeInteger(item.budgetTokens) &&
      (item.budgetTokens as number) >= 1024 &&
      (item.budgetTokens as number) <= 1_000_000
    const isSimple =
      Object.keys(item).length === 1 && (item.type === 'adaptive' || item.type === 'disabled')
    if (!isEnabled && !isSimple) throw new RuntimeError('INVALID_RUN')
  }
  if (value.enablePromptCache !== undefined && typeof value.enablePromptCache !== 'boolean')
    throw new RuntimeError('INVALID_RUN')
  if (value.cacheTtl !== undefined && value.cacheTtl !== '5m' && value.cacheTtl !== '1h')
    throw new RuntimeError('INVALID_RUN')
  const bodyOverrides = parsePublicBodyOverrides(value.bodyOverrides)
  const omitBodyKeys = parseOmitBodyKeys(value.omitBodyKeys)
  const result: ModelOptions = {
    ...(optionalMultilineText(value.systemPrompt, 128 * 1024)
      ? { systemPrompt: value.systemPrompt as string }
      : {}),
    ...(boundedNumber(value.maxTokens, 1, 2_000_000)
      ? { maxTokens: value.maxTokens as number }
      : {}),
    ...(boundedNumber(value.temperature, 0, 2) !== undefined
      ? { temperature: value.temperature as number }
      : {}),
    ...(boundedNumber(value.topP, 0, 1) !== undefined ? { topP: value.topP as number } : {}),
    ...(optionalText(value.reasoningEffort, 64)
      ? { reasoningEffort: value.reasoningEffort as string }
      : {}),
    ...(thinking ? { thinking: thinking as ModelOptions['thinking'] } : {}),
    ...(optionalText(value.thinkingLevel, 64)
      ? { thinkingLevel: value.thinkingLevel as string }
      : {}),
    ...(value.enablePromptCache !== undefined
      ? { enablePromptCache: value.enablePromptCache as boolean }
      : {}),
    ...(value.cacheTtl ? { cacheTtl: value.cacheTtl as '5m' | '1h' } : {}),
    ...(optionalText(value.serviceTier, 64) ? { serviceTier: value.serviceTier as string } : {}),
    ...(optionalText(value.promptCacheKey, 256)
      ? { promptCacheKey: value.promptCacheKey as string }
      : {}),
    ...(optionalText(value.responsesSessionScope, 256)
      ? { responsesSessionScope: value.responsesSessionScope as string }
      : {}),
    ...(bodyOverrides ? { bodyOverrides } : {}),
    ...(omitBodyKeys ? { omitBodyKeys } : {})
  }
  return Object.keys(result).length ? result : undefined
}

export function parseRunSpec(input: unknown): RunSpec {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new RuntimeError('INVALID_RUN')
  const value = input as Record<string, unknown>
  const allowed = [
    'runId',
    'taskId',
    'businessTaskId',
    'businessTaskTitle',
    'requestId',
    'traceId',
    'sessionId',
    'projectId',
    'assistantMessageId',
    'channelContext',
    'teamContext',
    'workspaceId',
    'environmentId',
    'conversationMode',
    'workingDirectory',
    'sshConnectionId',
    'extensionIds',
    'translationContext',
    'toolNames',
    'maxTurns',
    'maxToolCalls',
    'modelSource',
    'imageModelSource',
    'modelOptions',
    'prompt',
    'promptImages',
    'history',
    'unattended'
  ]
  if (Object.keys(value).some((key) => !allowed.includes(key)))
    throw new RuntimeError('INVALID_RUN')
  for (const field of [
    'runId',
    'taskId',
    'requestId',
    'traceId',
    'sessionId',
    'workspaceId',
    'environmentId'
  ]) {
    const item = value[field]
    if (
      typeof item !== 'string' ||
      item.length === 0 ||
      item.length > 256 ||
      Array.from(item).some((character) => character.charCodeAt(0) < 32)
    )
      throw new RuntimeError('INVALID_RUN')
  }
  if (
    value.conversationMode !== undefined &&
    (!isConversationMode(value.conversationMode) || value.unattended !== false)
  )
    throw new RuntimeError('INVALID_RUN')
  const conversationMode = isConversationMode(value.conversationMode)
    ? value.conversationMode
    : undefined
  const assistantMessageId = optionalText(value.assistantMessageId, 256)
  const projectId = optionalText(value.projectId, 256)
  const businessTaskId = optionalText(value.businessTaskId, 256)
  const businessTaskTitle = optionalText(value.businessTaskTitle, 512)
  if (businessTaskTitle && !businessTaskId) throw new RuntimeError('INVALID_RUN')
  let channelContext: RunSpec['channelContext']
  if (value.channelContext !== undefined) {
    if (
      !value.channelContext ||
      typeof value.channelContext !== 'object' ||
      Array.isArray(value.channelContext)
    )
      throw new RuntimeError('INVALID_RUN')
    const channel = value.channelContext as Record<string, unknown>
    if (
      Object.keys(channel).some((key) => !['pluginId', 'chatId', 'messageId'].includes(key)) ||
      typeof channel.pluginId !== 'string' ||
      typeof channel.chatId !== 'string' ||
      !channel.pluginId.trim() ||
      !channel.chatId.trim() ||
      channel.pluginId.length > 256 ||
      channel.chatId.length > 512
    )
      throw new RuntimeError('INVALID_RUN')
    const messageId = optionalText(channel.messageId, 512)
    channelContext = {
      pluginId: channel.pluginId.trim(),
      chatId: channel.chatId.trim(),
      ...(messageId ? { messageId } : {})
    }
  }
  let teamContext: RunSpec['teamContext']
  if (value.teamContext !== undefined) {
    if (
      !value.teamContext ||
      typeof value.teamContext !== 'object' ||
      Array.isArray(value.teamContext)
    )
      throw new RuntimeError('INVALID_RUN')
    const team = value.teamContext as Record<string, unknown>
    if (
      Object.keys(team).some((key) => !['teamName', 'memberName'].includes(key)) ||
      typeof team.teamName !== 'string' ||
      !team.teamName.trim() ||
      team.teamName.length > 128
    )
      throw new RuntimeError('INVALID_RUN')
    const memberName = optionalText(team.memberName, 128)
    teamContext = {
      teamName: team.teamName.trim(),
      ...(memberName ? { memberName: memberName.trim() } : {})
    }
  }
  const workingDirectory = optionalText(value.workingDirectory, 4096)
  if (workingDirectory && value.environmentId !== 'local') throw new RuntimeError('INVALID_RUN')
  const sshConnectionId = optionalText(value.sshConnectionId, 256)
  if (sshConnectionId && value.environmentId !== 'local') throw new RuntimeError('INVALID_RUN')
  let extensionIds: string[] | undefined
  if (value.extensionIds !== undefined) {
    if (!Array.isArray(value.extensionIds) || value.extensionIds.length > 64)
      throw new RuntimeError('INVALID_RUN')
    const seen = new Set<string>()
    extensionIds = value.extensionIds.map((item) => {
      if (typeof item !== 'string') throw new RuntimeError('INVALID_RUN')
      const id = item.trim().toLowerCase()
      if (!/^[a-z0-9_-]{2,64}$/.test(id) || seen.has(id)) throw new RuntimeError('INVALID_RUN')
      seen.add(id)
      return id
    })
  }
  let translationContext: RunSpec['translationContext']
  if (value.translationContext !== undefined) {
    if (
      !value.translationContext ||
      typeof value.translationContext !== 'object' ||
      Array.isArray(value.translationContext)
    )
      throw new RuntimeError('INVALID_RUN')
    const translation = value.translationContext as Record<string, unknown>
    if (
      Object.keys(translation).some(
        (key) => !['sourceLanguage', 'targetLanguage', 'fileRoot'].includes(key)
      ) ||
      typeof translation.sourceLanguage !== 'string' ||
      typeof translation.targetLanguage !== 'string' ||
      !translation.sourceLanguage.trim() ||
      !translation.targetLanguage.trim()
    )
      throw new RuntimeError('INVALID_RUN')
    const fileRoot = optionalText(translation.fileRoot, 4096)
    translationContext = {
      sourceLanguage: translation.sourceLanguage.trim().slice(0, 128),
      targetLanguage: translation.targetLanguage.trim().slice(0, 128),
      ...(fileRoot ? { fileRoot } : {})
    }
  }
  let toolNames: string[] | undefined
  if (value.toolNames !== undefined) {
    if (!Array.isArray(value.toolNames) || value.toolNames.length > 128)
      throw new RuntimeError('INVALID_RUN')
    const seen = new Set<string>()
    toolNames = value.toolNames.map((item) => {
      if (typeof item !== 'string') throw new RuntimeError('INVALID_RUN')
      const name = item.trim()
      // 64 chars and `[A-Za-z0-9_-]` are the upstream provider limit, not our preference: a name
      // that passes here but breaks there fails the whole run request.
      if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name) || seen.has(name))
        throw new RuntimeError('INVALID_RUN')
      seen.add(name)
      return name
    })
  }
  const maxTurns = boundedNumber(value.maxTurns, 1, 128)
  const maxToolCalls = boundedNumber(value.maxToolCalls, 1, 512)
  if (maxTurns !== undefined && !Number.isSafeInteger(maxTurns))
    throw new RuntimeError('INVALID_RUN')
  if (maxToolCalls !== undefined && !Number.isSafeInteger(maxToolCalls))
    throw new RuntimeError('INVALID_RUN')
  if (
    typeof value.prompt !== 'string' ||
    (!value.prompt.trim() && value.promptImages === undefined) ||
    new TextEncoder().encode(JSON.stringify(value.prompt)).byteLength > 128 * 1024 ||
    typeof value.unattended !== 'boolean'
  )
    throw new RuntimeError('INVALID_RUN')
  const imageBytes = { value: 0 }
  const promptImages = parseRuntimeImages(value.promptImages, imageBytes)
  let history: RuntimeTextMessage[] | undefined
  if (value.history !== undefined) {
    if (!Array.isArray(value.history) || value.history.length > 128)
      throw new RuntimeError('INVALID_RUN')
    let bytes = 0
    const pendingToolCalls = new Map<string, string>()
    const seenToolIds = new Set<string>()
    const encoder = new TextEncoder()
    history = value.history.map((message): RuntimeTextMessage => {
      if (!message || typeof message !== 'object' || Array.isArray(message))
        throw new RuntimeError('INVALID_RUN')
      const item = message as Record<string, unknown>
      if (item.role === 'tool') {
        if (
          Object.keys(item).some((key) => !['role', 'results'].includes(key)) ||
          !Array.isArray(item.results) ||
          item.results.length === 0 ||
          item.results.length > 64
        )
          throw new RuntimeError('INVALID_RUN')
        const results: RuntimeHistoryToolResult[] = item.results.map((entry) => {
          if (!entry || typeof entry !== 'object' || Array.isArray(entry))
            throw new RuntimeError('INVALID_RUN')
          const row = entry as Record<string, unknown>
          if (
            Object.keys(row).some((key) => !['id', 'name', 'output', 'isError'].includes(key)) ||
            typeof row.id !== 'string' ||
            !row.id.trim() ||
            row.id.length > 128 ||
            typeof row.name !== 'string' ||
            !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(row.name) ||
            typeof row.output !== 'string' ||
            (row.isError !== undefined && typeof row.isError !== 'boolean') ||
            pendingToolCalls.get(row.id) !== row.name
          )
            throw new RuntimeError('INVALID_RUN')
          const outputBytes = encoder.encode(row.output).byteLength
          if (outputBytes > 32 * 1024) throw new RuntimeError('INVALID_RUN')
          bytes += outputBytes + row.id.length + row.name.length
          if (bytes > 512 * 1024) throw new RuntimeError('INVALID_RUN')
          pendingToolCalls.delete(row.id)
          return {
            id: row.id,
            name: row.name,
            output: row.output,
            ...(row.isError === true ? { isError: true } : {})
          }
        })
        return { role: 'tool', results }
      }
      if (pendingToolCalls.size > 0) throw new RuntimeError('INVALID_RUN')
      if (
        !['system', 'user', 'assistant'].includes(item.role as string) ||
        typeof item.text !== 'string'
      )
        throw new RuntimeError('INVALID_RUN')
      const allowedKeys =
        item.role === 'assistant'
          ? ['role', 'text', 'images', 'reasoning', 'toolCalls']
          : ['role', 'text', 'images']
      if (Object.keys(item).some((key) => !allowedKeys.includes(key)))
        throw new RuntimeError('INVALID_RUN')
      let toolCalls: RuntimeHistoryToolCall[] | undefined
      if (item.role === 'assistant' && item.toolCalls !== undefined) {
        if (
          !Array.isArray(item.toolCalls) ||
          item.toolCalls.length === 0 ||
          item.toolCalls.length > 64
        )
          throw new RuntimeError('INVALID_RUN')
        toolCalls = item.toolCalls.map((entry) => {
          if (!entry || typeof entry !== 'object' || Array.isArray(entry))
            throw new RuntimeError('INVALID_RUN')
          const call = entry as Record<string, unknown>
          if (
            Object.keys(call).some((key) => !['id', 'name', 'input', 'signature'].includes(key)) ||
            typeof call.id !== 'string' ||
            !call.id.trim() ||
            call.id.length > 128 ||
            seenToolIds.has(call.id) ||
            typeof call.name !== 'string' ||
            !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(call.name) ||
            (call.signature !== undefined &&
              (typeof call.signature !== 'string' ||
                !call.signature ||
                call.signature.length > 8192))
          )
            throw new RuntimeError('INVALID_RUN')
          const parsedInput = parseHistoryToolInput(call.input)
          bytes += encoder.encode(JSON.stringify(parsedInput)).byteLength + call.id.length
          if (bytes > 512 * 1024) throw new RuntimeError('INVALID_RUN')
          seenToolIds.add(call.id)
          pendingToolCalls.set(call.id, call.name)
          return {
            id: call.id,
            name: call.name,
            input: parsedInput,
            ...(typeof call.signature === 'string' ? { signature: call.signature } : {})
          }
        })
      }
      let reasoning: string | undefined
      if (item.role === 'assistant' && item.reasoning !== undefined) {
        if (typeof item.reasoning !== 'string') throw new RuntimeError('INVALID_RUN')
        const reasoningBytes = encoder.encode(item.reasoning).byteLength
        if (reasoningBytes > 32 * 1024) throw new RuntimeError('INVALID_RUN')
        bytes += reasoningBytes
        if (bytes > 512 * 1024) throw new RuntimeError('INVALID_RUN')
        if (item.reasoning) reasoning = item.reasoning
      }
      if (!item.text.trim() && item.images === undefined && !toolCalls?.length)
        throw new RuntimeError('INVALID_RUN')
      bytes += encoder.encode(item.text).byteLength
      if (bytes > 512 * 1024) throw new RuntimeError('INVALID_RUN')
      const images = parseRuntimeImages(item.images, imageBytes)
      if (item.role === 'assistant') {
        return {
          role: 'assistant',
          text: item.text,
          ...(images ? { images } : {}),
          ...(reasoning ? { reasoning } : {}),
          ...(toolCalls ? { toolCalls } : {})
        }
      }
      return {
        role: item.role as 'system' | 'user',
        text: item.text,
        ...(images ? { images } : {})
      }
    })
    if (pendingToolCalls.size > 0) throw new RuntimeError('INVALID_RUN')
  }
  const modelSource = parseModelSource(value.modelSource)
  const imageModelSource =
    value.imageModelSource === undefined ? undefined : parseModelSource(value.imageModelSource)
  const modelOptions = parseRunModelOptions(value.modelOptions)
  if (modelSource.kind !== 'local' && modelSource.workspaceId !== value.workspaceId)
    throw new RuntimeError('WORKSPACE_MISMATCH')
  if (
    imageModelSource &&
    imageModelSource.kind !== 'local' &&
    imageModelSource.workspaceId !== value.workspaceId
  )
    throw new RuntimeError('WORKSPACE_MISMATCH')
  return {
    runId: value.runId as string,
    taskId: value.taskId as string,
    ...(businessTaskId ? { businessTaskId } : {}),
    ...(businessTaskTitle ? { businessTaskTitle } : {}),
    requestId: value.requestId as string,
    traceId: value.traceId as string,
    sessionId: value.sessionId as string,
    ...(projectId ? { projectId } : {}),
    ...(assistantMessageId ? { assistantMessageId } : {}),
    ...(channelContext ? { channelContext } : {}),
    ...(teamContext ? { teamContext } : {}),
    workspaceId: value.workspaceId as string,
    environmentId: value.environmentId as string,
    ...(conversationMode ? { conversationMode } : {}),
    ...(workingDirectory ? { workingDirectory } : {}),
    ...(sshConnectionId ? { sshConnectionId } : {}),
    ...(extensionIds?.length ? { extensionIds } : {}),
    ...(translationContext ? { translationContext } : {}),
    ...(toolNames?.length ? { toolNames } : {}),
    ...(maxTurns !== undefined ? { maxTurns } : {}),
    ...(maxToolCalls !== undefined ? { maxToolCalls } : {}),
    modelSource,
    ...(imageModelSource ? { imageModelSource } : {}),
    ...(modelOptions ? { modelOptions } : {}),
    prompt: value.prompt,
    ...(promptImages ? { promptImages } : {}),
    ...(history?.length ? { history } : {}),
    unattended: value.unattended
  }
}
