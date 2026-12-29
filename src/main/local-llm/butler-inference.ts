/**
 * Main-process inference & cloud-escalation helpers for Ola-AI (System Butler).
 *
 * Keeps ephemeral loopback Bearer tokens and cloud provider API keys strictly in Main:
 * - `runLocalButlerInference()` invokes the live `llama-server` via `LocalLlamaProvider`.
 * - `runCloudButlerEscalation()` resolves the user's configured cloud provider via
 *   `provider-main-store`, redacts secrets before leaving the device, and calls the
 *   upstream API directly.
 */

import {
  DEFAULT_LOCAL_LLM_RUNTIME_CONFIG,
  redactBriefingSecrets,
  resolveLocalModelProfile,
  type LocalLlmRuntimeConfig,
  type LocalRoutingDecision
} from '../../shared/local-llm/contracts'
import {
  BUTLER_HOST_ALLOWED_TOOLS,
  isButlerHostAllowedTool,
  type ButlerConfigDraft,
  type ButlerHistoryMessage,
  type ButlerInferStreamEvent,
  type PendingButlerAction
} from '../../shared/local-llm/butler-skill-contracts'
import { SYSTEM_BUTLER_PROMPT } from '../../shared/local-llm/system-butler'
import type { SharedProviderRecord } from '../../shared/provider-contract'
import type { RunSpec } from '../../shared/runtime/contracts'
import { LocalLlamaProvider } from '../../runtime/providers/local-llama'
import {
  type MainProviderRuntimeAuth,
  resolveMainFastProviderModel,
  resolveMainProviderModel,
  resolveMainProviderRuntimeAuth,
  resolveMainProviderRuntimeHeaders
} from '../providers/provider-main-store'
import type { LocalLlmService } from './service'
import { readPersistedSettingsState } from '../ipc/settings-handlers'
import {
  containsToolCallMarkup,
  detectButlerReadOnlySystemIntent,
  detectButlerWorkspaceIntent,
  executeButlerLocalTool,
  getButlerToolLabel,
  parseButlerToolCalls,
  stripToolCallMarkup
} from './butler-local-tools'
import { ButlerConfigDraftStore, getButlerConfigDraftStore } from './butler-config-draft-store'
import { ButlerSkillRegistry, getButlerSkillRegistry } from './butler-skill-registry'
import fs from 'node:fs'
import { homedir } from 'node:os'

export interface ButlerLocalInferResult {
  engine: 'local' | 'cloud'
  decision: LocalRoutingDecision
  text?: string
  modelId?: string
  latencyMs: number
  /**
   * Set when a local tool route (e.g. file_list) was executed by the host. The text is a
   * formatted result, never raw tool-call markup.
   */
  toolExecuted?: boolean
  toolName?: string
  /** Skill IDs matched in Stage 1 progressive loading. */
  matchedSkillIds?: string[]
  /** Set when strictLocalOnly prevented automatic cloud escalation. */
  strictLocalBlocked?: boolean
  /** Pending write action awaiting explicit user confirmation via LOCAL_LLM_CONFIRM_ACTION. */
  pendingAction?: PendingButlerAction
  /** Active multi-turn configuration draft to render as a secure mini-form card. */
  configDraft?: ButlerConfigDraft
  /**
   * Direct local chat answer (no routing prompt) produced when the router escalated
   * (e.g. returned unknown for ordinary Q&A) while the local engine is running.
   */
  localAnswer?: string
}

export interface ButlerCloudEscalateResult {
  ok: boolean
  text?: string
  providerName?: string
  modelId?: string
  error?: string
  latencyMs: number
}

export interface ManagedButlerModelResource {
  id: string
  model: string
  providerName?: string
  displayName?: string
  enabled?: boolean
  isDefault?: boolean
  category?: string
  protocol?: 'openai-chat' | 'openai-responses'
}

export interface ButlerInferenceDeps {
  fetchFn?: typeof fetch
  resolveCloudModel?: typeof resolveMainFastProviderModel
  resolveSpecificCloudModel?: typeof resolveMainProviderModel
  resolveCloudAuth?: typeof resolveMainProviderRuntimeAuth
  resolveCloudHeaders?: typeof resolveMainProviderRuntimeHeaders
  loadManagedWorkspaceIds?: () => Promise<Set<string>>
  loadManagedModelResources?: (workspaceId: string) => Promise<unknown[]>
  openManagedModelRequest?: (input: {
    workspaceId: string
    resourceId: string
    sessionId: string
    endpoint: string
    body: Uint8Array
    contentType: string
    signal: AbortSignal
  }) => Promise<Response>
  timeoutMs?: number
  skillRegistry?: ButlerSkillRegistry
  draftStore?: ButlerConfigDraftStore
  history?: ButlerHistoryMessage[]
  activeDraftId?: string
  strictLocalOnly?: boolean
  cloudTarget?: { providerId: string; modelId: string }
  requestId?: string
  onStreamEvent?: (event: ButlerInferStreamEvent) => void
}

const MAX_HISTORY_MESSAGES = 24
const MAX_HISTORY_CHARS = 400
const COMPRESS_TRIGGER_MESSAGES = 8
const COMPRESS_TRIGGER_CHARS = 1800
const COMPRESS_KEEP_RECENT = 6
const COMPRESS_SUMMARY_MAX_CHARS = 600

export function sanitizeHistoryMessages(history?: ButlerHistoryMessage[]): ButlerHistoryMessage[] {
  if (!Array.isArray(history) || history.length === 0) return []
  const cleaned: ButlerHistoryMessage[] = []
  for (const item of history.slice(-MAX_HISTORY_MESSAGES)) {
    if (!item || (item.role !== 'user' && item.role !== 'assistant')) continue
    if (typeof item.content !== 'string') continue
    const stripped = stripToolCallMarkup(item.content.trim())
    if (!stripped) continue
    // Drop stale assistant messages that were raw tool names (e.g. "provider_list") so 0.5B never echoes them.
    const bareToken = stripped.replace(/^[`"'\s]+|[`"'\s().;。；]+$/g, '').toLowerCase()
    if (item.role === 'assistant' && BUTLER_HOST_ALLOWED_TOOLS.has(bareToken)) continue
    const redacted = redactBriefingSecrets(stripped)
    if (!redacted) continue
    cleaned.push({
      role: item.role,
      content:
        redacted.length > MAX_HISTORY_CHARS ? `${redacted.slice(0, MAX_HISTORY_CHARS)}…` : redacted
    })
  }
  return cleaned
}

/**
 * Compresses long multi-turn butler history so continuous tasks never overflow context windows:
 * - Keeps recent turns verbatim (up to COMPRESS_KEEP_RECENT messages).
 * - Folds earlier turns into a single compact `[历史对话摘要]` entry when length or char budget exceeds threshold.
 */
export function compressButlerHistory(history?: ButlerHistoryMessage[]): {
  messages: ButlerHistoryMessage[]
  compressed: boolean
  originalCount: number
} {
  const cleaned = sanitizeHistoryMessages(history)
  const totalChars = cleaned.reduce((sum, item) => sum + item.content.length, 0)
  if (cleaned.length <= COMPRESS_TRIGGER_MESSAGES && totalChars <= COMPRESS_TRIGGER_CHARS) {
    return { messages: cleaned, compressed: false, originalCount: cleaned.length }
  }
  const older = cleaned.slice(0, Math.max(0, cleaned.length - COMPRESS_KEEP_RECENT))
  const recent = cleaned.slice(-COMPRESS_KEEP_RECENT)
  if (older.length === 0) {
    return { messages: recent, compressed: false, originalCount: cleaned.length }
  }
  const snippets = older.map((item) => {
    const prefix = item.role === 'user' ? '用户' : '助理'
    const oneLine = item.content.replace(/\s+/g, ' ').trim()
    const clipped = oneLine.length > 64 ? `${oneLine.slice(0, 64)}…` : oneLine
    return `${prefix}:${clipped}`
  })
  let summary = `[历史对话摘要（已压缩前 ${older.length} 条消息）] ${snippets.join(' | ')}`
  if (summary.length > COMPRESS_SUMMARY_MAX_CHARS) {
    summary = `${summary.slice(0, COMPRESS_SUMMARY_MAX_CHARS)}…`
  }
  return {
    messages: [{ role: 'assistant', content: summary }, ...recent],
    compressed: true,
    originalCount: cleaned.length
  }
}

const DEFAULT_LOCAL_TIMEOUT_MS = 12_000
const DEFAULT_CLOUD_TIMEOUT_MS = 30_000

const BUTLER_RUN_SPEC = {
  runId: 'system-butler-local',
  taskId: 'system-butler',
  requestId: 'system-butler',
  traceId: 'system-butler',
  workspaceId: 'local-personal',
  environmentId: 'local',
  sessionId: 'system-butler',
  mode: 'chat',
  model: 'local',
  prompt: '',
  workingFolder: '',
  maxSteps: 1
} as unknown as RunSpec

function extractCloudText(protocol: string, payload: unknown): string {
  if (!payload || typeof payload !== 'object') return ''
  const record = payload as Record<string, unknown>

  if (protocol === 'anthropic') {
    const content = record.content
    if (Array.isArray(content)) {
      return content
        .map((block) =>
          block &&
          typeof block === 'object' &&
          typeof (block as Record<string, unknown>).text === 'string'
            ? ((block as Record<string, unknown>).text as string)
            : ''
        )
        .join('')
        .trim()
    }
    return ''
  }

  if (protocol === 'gemini' || protocol === 'vertex-ai') {
    const candidates = record.candidates
    if (Array.isArray(candidates) && candidates[0] && typeof candidates[0] === 'object') {
      const content = (candidates[0] as Record<string, unknown>).content as
        | { parts?: Array<{ text?: string }> }
        | undefined
      if (Array.isArray(content?.parts)) {
        return content.parts
          .map((part) => part.text ?? '')
          .join('')
          .trim()
      }
    }
    return ''
  }

  if (protocol === 'openai-responses') {
    if (typeof record.output_text === 'string') return record.output_text.trim()
    const output = record.output
    if (Array.isArray(output)) {
      const chunks: string[] = []
      for (const item of output) {
        if (!item || typeof item !== 'object') continue
        const content = (item as Record<string, unknown>).content
        if (!Array.isArray(content)) continue
        for (const part of content) {
          if (
            part &&
            typeof part === 'object' &&
            typeof (part as Record<string, unknown>).text === 'string'
          ) {
            chunks.push((part as Record<string, unknown>).text as string)
          }
        }
      }
      return chunks.join('').trim()
    }
    return ''
  }

  const choices = record.choices
  if (Array.isArray(choices) && choices[0] && typeof choices[0] === 'object') {
    const message = (choices[0] as Record<string, unknown>).message as
      | { content?: string | Array<{ text?: string }> }
      | undefined
    if (typeof message?.content === 'string') return message.content.trim()
    if (Array.isArray(message?.content)) {
      return message.content
        .map((part) => part.text ?? '')
        .join('')
        .trim()
    }
  }
  return ''
}

function buildCloudRequest(
  provider: SharedProviderRecord,
  modelId: string,
  protocol: string,
  auth: MainProviderRuntimeAuth,
  extraHeaders: Record<string, string> | undefined,
  prompt: string,
  options: {
    systemPrompt?: string
    history?: ButlerHistoryMessage[]
    stream?: boolean
    maxTokens?: number
    temperature?: number
  } = {}
): { url: string; headers: Record<string, string>; body: string } | null {
  const base = provider.baseUrl.trim().replace(/\/+$/, '')
  if (!base) return null

  const systemPrompt = options.systemPrompt ?? SYSTEM_BUTLER_PROMPT
  const history = options.history ?? []
  const maxTokens = options.maxTokens ?? 1024
  const temperature = options.temperature ?? 0.3

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(extraHeaders ?? {})
  }
  const token = auth.bearerToken ?? auth.apiKey ?? ''

  if (protocol === 'anthropic') {
    if (auth.bearerToken) headers.Authorization = `Bearer ${auth.bearerToken}`
    else if (auth.apiKey) headers['x-api-key'] = auth.apiKey
    else return null
    headers['anthropic-version'] = '2023-06-01'
    return {
      url: base.endsWith('/v1') ? `${base}/messages` : `${base}/v1/messages`,
      headers,
      body: JSON.stringify({
        model: modelId,
        max_tokens: maxTokens,
        temperature,
        system: systemPrompt,
        messages: [...history, { role: 'user', content: prompt }]
      })
    }
  }

  if (protocol === 'gemini' || protocol === 'vertex-ai') {
    if (auth.bearerToken) headers.Authorization = `Bearer ${auth.bearerToken}`
    else if (auth.apiKey) headers['x-goog-api-key'] = auth.apiKey
    else return null
    return {
      url: `${base}/models/${encodeURIComponent(modelId)}:generateContent`,
      headers,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [
          ...history.map((m) => ({
            role: m.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: m.content }]
          })),
          { role: 'user', parts: [{ text: prompt }] }
        ],
        generationConfig: { temperature, maxOutputTokens: maxTokens }
      })
    }
  }

  if (token) headers.Authorization = `Bearer ${token}`

  if (protocol === 'openai-responses') {
    const joinedInput =
      history.length > 0
        ? `${history.map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`).join('\n')}\nUser: ${prompt}`
        : prompt
    return {
      url: base.endsWith('/responses') ? base : `${base}/responses`,
      headers,
      body: JSON.stringify({
        model: modelId,
        instructions: systemPrompt,
        input: joinedInput,
        max_output_tokens: maxTokens,
        temperature
      })
    }
  }

  return {
    url: base.endsWith('/chat/completions') ? base : `${base}/chat/completions`,
    headers,
    body: JSON.stringify({
      model: modelId,
      max_tokens: maxTokens,
      temperature,
      ...(options.stream ? { stream: true } : {}),
      messages: [
        { role: 'system', content: systemPrompt },
        ...history,
        { role: 'user', content: prompt }
      ]
    })
  }
}

async function runCloudTargetCompletion(
  target: { providerId: string; modelId: string },
  systemPrompt: string,
  prompt: string,
  deps: Pick<
    ButlerInferenceDeps,
    | 'fetchFn'
    | 'timeoutMs'
    | 'history'
    | 'requestId'
    | 'onStreamEvent'
    | 'resolveSpecificCloudModel'
    | 'resolveCloudAuth'
    | 'resolveCloudHeaders'
  > & { allowStream?: boolean }
): Promise<{ ok: boolean; text?: string; providerName?: string; modelId: string; error?: string }> {
  const resolveSpecific = deps.resolveSpecificCloudModel ?? resolveMainProviderModel
  const resolveAuth = deps.resolveCloudAuth ?? resolveMainProviderRuntimeAuth
  const resolveHeaders = deps.resolveCloudHeaders ?? resolveMainProviderRuntimeHeaders
  const fetchFn = deps.fetchFn ?? fetch
  const timeoutMs = deps.timeoutMs ?? DEFAULT_CLOUD_TIMEOUT_MS

  let resolved = resolveSpecific(target.providerId, target.modelId)
  if (!resolved && !deps.resolveSpecificCloudModel) {
    try {
      const { readConfig } = await import('../ipc/secure-key-store')
      await readConfig()
      resolved = resolveSpecific(target.providerId, target.modelId)
    } catch {
      // Ignore hydration failure in isolated test environments
    }
  }
  if (!resolved) {
    return {
      ok: false,
      modelId: target.modelId,
      error: `未找到已启用的云端模型（${target.modelId}），请检查「设置 → 模型服务商」是否已启用该服务商与模型。`
    }
  }

  const { provider, model } = resolved
  const protocol = (typeof model.type === 'string' && model.type) || provider.type || 'openai-chat'
  const auth = await resolveAuth(provider)
  const extraHeaders = resolveHeaders(provider, model, { accountId: auth.accountId })
  const effectiveProvider: SharedProviderRecord = auth.copilotApiUrl
    ? { ...provider, baseUrl: auth.copilotApiUrl }
    : provider
  const wantsStream = Boolean(
    deps.allowStream && deps.onStreamEvent && deps.requestId && protocol === 'openai-chat'
  )

  const req = buildCloudRequest(
    effectiveProvider,
    model.id,
    protocol,
    auth,
    extraHeaders,
    redactBriefingSecrets(prompt),
    {
      systemPrompt,
      history: deps.history,
      stream: wantsStream,
      maxTokens: 1024,
      temperature: 0.2
    }
  )
  if (!req) {
    return {
      ok: false,
      providerName: provider.name,
      modelId: model.id,
      error: `云端服务商「${provider.name}」缺少有效的接口地址或 API Key。`
    }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetchFn(req.url, {
      method: 'POST',
      headers: req.headers,
      body: req.body,
      signal: controller.signal
    })
    if (!response.ok) {
      return {
        ok: false,
        providerName: provider.name,
        modelId: model.id,
        error: `云端服务商「${provider.name}」返回 HTTP ${response.status}。`
      }
    }
    const contentType = response.headers?.get?.('content-type') ?? ''
    if (wantsStream && contentType.includes('text/event-stream') && response.body) {
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let fullText = ''
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          const lines = buffer.split(/\r?\n/)
          buffer = lines.pop() ?? ''
          for (const rawLine of lines) {
            const line = rawLine.trim()
            if (!line.startsWith('data:')) continue
            const data = line.slice(5).trim()
            if (!data || data === '[DONE]') continue
            try {
              const parsed = JSON.parse(data) as {
                choices?: Array<{ delta?: { content?: string }; message?: { content?: string } }>
              }
              const delta =
                parsed.choices?.[0]?.delta?.content ?? parsed.choices?.[0]?.message?.content ?? ''
              if (delta) {
                fullText += delta
                deps.onStreamEvent?.({
                  requestId: deps.requestId!,
                  phase: 'token',
                  textDelta: delta
                })
              }
            } catch {
              // Ignore partial SSE JSON chunk
            }
          }
        }
      } finally {
        reader.releaseLock()
      }
      const text = fullText.trim()
      if (!text) {
        return {
          ok: false,
          providerName: provider.name,
          modelId: model.id,
          error: `云端服务商「${provider.name}」返回了空内容。`
        }
      }
      return { ok: true, text, providerName: provider.name, modelId: model.id }
    }

    const payload = (await response.json()) as unknown
    const text = extractCloudText(protocol, payload)
    if (!text) {
      return {
        ok: false,
        providerName: provider.name,
        modelId: model.id,
        error: `云端服务商「${provider.name}」返回了空内容。`
      }
    }
    if (wantsStream && !containsToolCallMarkup(text)) {
      deps.onStreamEvent?.({
        requestId: deps.requestId!,
        phase: 'token',
        textDelta: text
      })
    }
    return { ok: true, text, providerName: provider.name, modelId: model.id }
  } catch (error) {
    const message =
      error instanceof Error && error.name === 'AbortError'
        ? `云端模型请求超时（${Math.round(timeoutMs / 1000)}s）。`
        : error instanceof Error
          ? error.message
          : String(error)
    return {
      ok: false,
      providerName: provider.name,
      modelId: model.id,
      error: message
    }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Host-side handling of read-only workspace requests and of tool-call markup emitted by a model.
 * Returns null when nothing could be handled.
 */
async function executeParsedButlerTool(
  call: { name: string; args: Record<string, unknown> } | null
): Promise<{ text: string; handled: boolean; toolName: string } | null> {
  if (!call) return null
  const execution = await executeButlerLocalTool(call.name, call.args, resolveButlerWorkspace())
  return { text: execution.text, handled: execution.handled, toolName: call.name }
}

/** Turns model text containing tool-call markup into an executed result or markup-free text. */
async function resolveToolCallText(
  text: string
): Promise<{ text: string; handled: boolean; toolName?: string }> {
  const calls = parseButlerToolCalls(text)
  const supported = calls.find((call) => call.name === 'file_list' || call.name === 'file_read')
  if (supported) {
    const execution = await executeButlerLocalTool(
      supported.name,
      supported.args,
      resolveButlerWorkspace()
    )
    return { text: execution.text, handled: execution.handled, toolName: supported.name }
  }
  if (calls.length > 0) {
    const execution = await executeButlerLocalTool(
      calls[0].name,
      calls[0].args,
      resolveButlerWorkspace()
    )
    const lead = stripToolCallMarkup(text)
    return {
      text: lead ? lead + String.fromCharCode(10, 10) + execution.text : execution.text,
      handled: false,
      toolName: calls[0].name
    }
  }
  return { text: stripToolCallMarkup(text), handled: false }
}

/**
 * Calls the local llama-server with a Stage-2 Skill-augmented system prompt.
 * Never makes requests to any non-local endpoint.
 */
async function runLocalSkillCompletion(
  endpoint: { baseUrl: string; token: string; modelId: string },
  systemPrompt: string,
  userPrompt: string,
  runtimeConfig: LocalLlmRuntimeConfig,
  deps: Pick<ButlerInferenceDeps, 'fetchFn' | 'timeoutMs' | 'history'> = {}
): Promise<string | null> {
  const fetchFn = deps.fetchFn ?? fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? LOCAL_CHAT_TIMEOUT_MS)
  try {
    const base = endpoint.baseUrl.replace(/\/+$/, '')
    const url = base.endsWith('/v1') ? `${base}/chat/completions` : `${base}/v1/chat/completions`
    const history = sanitizeHistoryMessages(deps.history)
    const response = await fetchFn(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(endpoint.token ? { Authorization: `Bearer ${endpoint.token}` } : {})
      },
      body: JSON.stringify({
        model: endpoint.modelId,
        temperature: runtimeConfig.temperature,
        top_p: runtimeConfig.topP,
        max_tokens: runtimeConfig.maxTokens,
        messages: [
          { role: 'system', content: systemPrompt },
          ...history,
          { role: 'user', content: userPrompt }
        ]
      }),
      signal: controller.signal
    })
    if (!response.ok) return null
    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>
    }
    return payload.choices?.[0]?.message?.content?.trim() ?? null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

function tryParseRouterJsonTool(
  raw: string
): { name: string; args: Record<string, unknown>; confidence?: number } | null {
  const trimmed = raw.trim()
  if (!trimmed.startsWith('{')) return null
  try {
    const parsed = JSON.parse(trimmed) as {
      tool?: unknown
      name?: unknown
      args?: unknown
      arguments?: unknown
      confidence?: unknown
    }
    const toolName =
      typeof parsed.tool === 'string'
        ? parsed.tool.trim()
        : typeof parsed.name === 'string'
          ? parsed.name.trim()
          : ''
    if (!toolName || toolName === 'unknown') return null
    const rawArgs = parsed.args ?? parsed.arguments
    const args =
      rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
        ? (rawArgs as Record<string, unknown>)
        : {}
    return {
      name: toolName.toLowerCase(),
      args,
      ...(typeof parsed.confidence === 'number' ? { confidence: parsed.confidence } : {})
    }
  } catch {
    return null
  }
}

function extractFirstBalancedJsonObject(text: string): string | null {
  const start = text.indexOf('{')
  if (start < 0) return null
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      inString = true
    } else if (ch === '{') {
      depth += 1
    } else if (ch === '}') {
      depth -= 1
      if (depth === 0) return text.slice(start, i + 1)
    }
  }
  return null
}

function parseSimpleCallArgs(rawArgs: string): Record<string, unknown> {
  const trimmed = rawArgs.trim()
  if (!trimmed) return {}
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      // fall through to key=value parsing
    }
  }
  const args: Record<string, unknown> = {}
  const kvRe = /([A-Za-z_][\w-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^,\s)]+))/g
  let match: RegExpExecArray | null
  while ((match = kvRe.exec(trimmed))) {
    const key = match[1]
    const val = match[2] ?? match[3] ?? match[4] ?? ''
    if (val === 'true') args[key] = true
    else if (val === 'false') args[key] = false
    else if (/^-?\d+(?:\.\d+)?$/.test(val) && match[2] === undefined && match[3] === undefined) {
      args[key] = Number(val)
    } else {
      args[key] = val
    }
  }
  return args
}

/**
 * Relaxed fallback parser for lightweight local models (e.g. 0.5B) that identify the right tool
 * from a matched Skill but omit `<tool_call>` tags — e.g. bare `provider_list`, `provider_list()`,
 * backtick/fenced JSON, or inline JSON objects. Strictly constrained to `allowedSet` so normal
 * conversational text is never mis-routed and unauthorized tools are never invoked.
 */
export function tryParseRelaxedSkillToolCall(
  raw: string,
  allowedSet: ReadonlySet<string>
): { name: string; args: Record<string, unknown> } | null {
  if (!raw || allowedSet.size === 0) return null
  const strippedFence = raw
    .trim()
    .replace(/^```(?:json|xml|text|tool_call)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim()

  // 1. Fenced or inline JSON object containing an allowlisted tool name
  const jsonCandidate = strippedFence.startsWith('{')
    ? strippedFence
    : extractFirstBalancedJsonObject(strippedFence)
  if (jsonCandidate) {
    const parsed = tryParseRouterJsonTool(jsonCandidate)
    if (parsed && allowedSet.has(parsed.name)) {
      return { name: parsed.name, args: parsed.args }
    }
  }

  // 2. Bare tool name or function-style call: `provider_list`, `provider_list()`, `settings_update({...})`
  const unwrapped = strippedFence.replace(/^[`"'\s]+|[`"'\s.;。；:：]+$/g, '').trim()
  if (!unwrapped) return null

  const bareLower = unwrapped.toLowerCase()
  if (allowedSet.has(bareLower)) {
    return { name: bareLower, args: {} }
  }

  const fnCallMatch = /^([A-Za-z_][\w-]*)\s*\(([\s\S]*)\)$/.exec(unwrapped)
  if (fnCallMatch) {
    const fnName = fnCallMatch[1].toLowerCase()
    if (allowedSet.has(fnName)) {
      return { name: fnName, args: parseSimpleCallArgs(fnCallMatch[2]) }
    }
  }

  return null
}

async function summarizeToolResultWithCloud(
  cloudTarget: { providerId: string; modelId: string },
  userPrompt: string,
  toolName: string,
  toolOutput: string,
  deps: Pick<
    ButlerInferenceDeps,
    | 'fetchFn'
    | 'timeoutMs'
    | 'history'
    | 'requestId'
    | 'onStreamEvent'
    | 'resolveSpecificCloudModel'
    | 'resolveCloudAuth'
    | 'resolveCloudHeaders'
  >
): Promise<string | null> {
  const synthSystemPrompt = [
    SYSTEM_BUTLER_PROMPT,
    '你是 Ola 的内置助理「小欧」。你刚刚调用了系统只读查询工具并获得了原始返回结果。',
    '请严格基于工具返回的真实数据，用自然、简洁、有条理的简体中文直接回答用户的问题：',
    '- 突出用户真正关心的重点（例如当前已启用/可用的服务商与模型、默认模型、异常项或关键配置）；',
    '- 不要把工具原始输出原封不动全量粘贴出来，也不要逐条罗列未启用/未配置的预置项（用一句话概括数量即可）；',
    '- 严禁编造工具结果中不存在的模型、服务商、路径或数值；不要输出任何 <tool_call> 或 XML 标签。'
  ].join('\n')
  const synthUserPrompt = [
    `用户问题：${userPrompt}`,
    `已调用工具：${getButlerToolLabel(toolName)} (${toolName})`,
    '工具返回数据：',
    toolOutput,
    '',
    '请基于以上数据直接给出简洁清晰的总结回答。'
  ].join('\n')
  const resp = await runCloudTargetCompletion(cloudTarget, synthSystemPrompt, synthUserPrompt, {
    ...deps,
    allowStream: true
  })
  if (!resp.ok || !resp.text) return null
  const cleaned = stripToolCallMarkup(resp.text)
  return cleaned || null
}

function buildStrictLocalUnavailableText(
  service: Partial<Pick<LocalLlmService, 'getStatus'>>
): string {
  const status = typeof service.getStatus === 'function' ? service.getStatus() : null
  if (status && !status.binaryAvailable && status.endpointSource !== 'remote') {
    return '严格本地模式已开启，且未检测到本地推理内核 llama-server。请前往「模型管理」安装内核，或手动点击「本次使用云端」发起单次云端请求。'
  }
  if (status && !status.activeModelId) {
    return '严格本地模式已开启，但尚未安装或激活任何本地模型。请前往「模型管理」下载 Ola 专属模型或通用端侧模型。'
  }
  return '严格本地模式已开启，本地推理引擎当前未运行。请前往「模型管理」启动模型，或手动点击「本次使用云端」。'
}

export async function runLocalButlerInference(
  service: Pick<LocalLlmService, 'getActiveEndpointInfo' | 'recordMetrics'> &
    Partial<Pick<LocalLlmService, 'ensureEngineRunning' | 'getRuntimeConfig' | 'getStatus'>>,
  prompt: string,
  deps: Pick<
    ButlerInferenceDeps,
    | 'fetchFn'
    | 'timeoutMs'
    | 'skillRegistry'
    | 'draftStore'
    | 'history'
    | 'activeDraftId'
    | 'strictLocalOnly'
    | 'cloudTarget'
    | 'resolveSpecificCloudModel'
    | 'resolveCloudAuth'
    | 'resolveCloudHeaders'
    | 'requestId'
    | 'onStreamEvent'
  > = {}
): Promise<ButlerLocalInferResult> {
  const startedAt = Date.now()
  const requestId = deps.requestId ?? ''
  const emitStream = (event: Omit<ButlerInferStreamEvent, 'requestId'>): void => {
    if (!deps.onStreamEvent || !requestId) return
    try {
      deps.onStreamEvent({ requestId, ...event })
    } catch {
      // Ignore stream callback errors
    }
  }
  const draftStore = deps.draftStore ?? getButlerConfigDraftStore()
  const draftContextSummary = draftStore.buildDraftContextSummary(deps.activeDraftId)
  const { messages: sanitizedHistory } = compressButlerHistory(deps.history)
  const hasRuntimeConfig = typeof service.getRuntimeConfig === 'function'
  const runtimeConfig: LocalLlmRuntimeConfig = hasRuntimeConfig
    ? service.getRuntimeConfig!()
    : { ...DEFAULT_LOCAL_LLM_RUNTIME_CONFIG }
  const strictLocalOnly =
    typeof deps.strictLocalOnly === 'boolean'
      ? deps.strictLocalOnly
      : hasRuntimeConfig
        ? runtimeConfig.strictLocalOnly
        : false
  const skillRegistry = deps.skillRegistry ?? getButlerSkillRegistry()
  const enabledSkillIds = new Set(
    skillRegistry
      .listSkills()
      .filter((s) => s.enabled)
      .map((s) => s.id)
  )
  const selectedEngine: 'local' | 'cloud' = deps.cloudTarget ? 'cloud' : 'local'

  // Deterministic read-only workspace requests (list directory / read file) are executed by the
  // host directly, independent of engine state and of whichever tool-call format a model emits.
  const intent = detectButlerWorkspaceIntent(prompt)
  if (intent) {
    emitStream({
      phase: 'tool',
      toolName: intent.name,
      toolLabel: getButlerToolLabel(intent.name),
      toolStatus: 'running'
    })
  }
  const intentResult = await executeParsedButlerTool(intent)
  if (intentResult) {
    const latencyMs = Date.now() - startedAt
    emitStream({
      phase: 'tool',
      toolName: intentResult.toolName,
      toolLabel: getButlerToolLabel(intentResult.toolName),
      toolStatus: intentResult.handled ? 'done' : 'error',
      latencyMs
    })
    emitStream({ phase: 'done', latencyMs })
    return {
      engine: selectedEngine,
      decision: {
        outcome: 'acted',
        engine: selectedEngine,
        toolName: intentResult.toolName,
        toolArgs: intent?.args ?? {},
        reason: 'host_workspace_intent',
        latencyMs
      } as LocalRoutingDecision,
      text: intentResult.text,
      toolExecuted: intentResult.handled,
      toolName: intentResult.toolName,
      ...(deps.cloudTarget ? { modelId: deps.cloudTarget.modelId } : {}),
      latencyMs
    }
  }

  // Deterministic fast-path for high-frequency read-only system status & configuration queries
  // (models/providers, settings, MCP, sync, cron). Respects disabled skills in Skills Center.
  const readOnlySystemIntent = detectButlerReadOnlySystemIntent(prompt, enabledSkillIds)
  if (readOnlySystemIntent) {
    emitStream({ phase: 'skill', skillIds: [readOnlySystemIntent.skillId] })
    emitStream({
      phase: 'tool',
      skillIds: [readOnlySystemIntent.skillId],
      toolName: readOnlySystemIntent.toolName,
      toolLabel: getButlerToolLabel(readOnlySystemIntent.toolName),
      toolStatus: 'running'
    })
    const execution = await executeButlerLocalTool(
      readOnlySystemIntent.toolName,
      readOnlySystemIntent.args,
      resolveButlerWorkspace(),
      { draftStore }
    )
    const toolLatencyMs = Date.now() - startedAt
    emitStream({
      phase: 'tool',
      skillIds: [readOnlySystemIntent.skillId],
      toolName: readOnlySystemIntent.toolName,
      toolLabel: getButlerToolLabel(readOnlySystemIntent.toolName),
      toolStatus: execution.handled ? 'done' : 'error',
      latencyMs: toolLatencyMs
    })
    let finalText = execution.text
    if (deps.cloudTarget && execution.handled && execution.text) {
      const summarized = await summarizeToolResultWithCloud(
        deps.cloudTarget,
        prompt,
        readOnlySystemIntent.toolName,
        execution.text,
        { ...deps, history: sanitizedHistory }
      )
      if (summarized) {
        finalText = summarized
      }
    }
    const latencyMs = Date.now() - startedAt
    emitStream({ phase: 'done', latencyMs })
    return {
      engine: selectedEngine,
      decision: {
        outcome: 'acted',
        engine: selectedEngine,
        toolName: readOnlySystemIntent.toolName,
        toolArgs: readOnlySystemIntent.args,
        reason: `skill:${readOnlySystemIntent.skillId}`,
        latencyMs
      },
      text: finalText,
      toolExecuted: execution.handled,
      toolName: readOnlySystemIntent.toolName,
      matchedSkillIds: [readOnlySystemIntent.skillId],
      ...(deps.cloudTarget ? { modelId: deps.cloudTarget.modelId } : {}),
      latencyMs
    }
  }

  // Cloud-selected System Butler execution: runs the full Skill + Tool pipeline against the
  // user-selected cloud provider/model from Model Management.
  if (deps.cloudTarget) {
    const cloudTarget = deps.cloudTarget
    const matchedSkills = skillRegistry.matchSkills(prompt, { topK: 2 })
    if (matchedSkills.length > 0) {
      const matchedSkillIds = matchedSkills.map((m) => m.skill.id)
      emitStream({ phase: 'skill', skillIds: matchedSkillIds })
      const { systemPrompt: baseSystemPrompt, allowedTools } =
        skillRegistry.buildSkillExecutionPrompt(matchedSkills)
      const systemPrompt = draftContextSummary
        ? `${baseSystemPrompt}\n\n${draftContextSummary}`
        : baseSystemPrompt
      const allowedSet = new Set(allowedTools)
      const cloudResp = await runCloudTargetCompletion(cloudTarget, systemPrompt, prompt, {
        ...deps,
        history: sanitizedHistory,
        allowStream: false
      })
      const latencyMs = Date.now() - startedAt
      if (!cloudResp.ok || !cloudResp.text) {
        emitStream({ phase: 'done', latencyMs })
        return {
          engine: 'cloud',
          decision: {
            outcome: 'unavailable',
            engine: 'cloud',
            reason: 'cloud_target_failed',
            latencyMs
          },
          text: cloudResp.error ?? '云端模型调用失败，请检查服务商配置或网络连接。',
          matchedSkillIds,
          modelId: cloudTarget.modelId,
          latencyMs
        }
      }
      const rawOutput = cloudResp.text
      const parsedCalls = parseButlerToolCalls(rawOutput)
      const routerCall = parsedCalls.length === 0 ? tryParseRouterJsonTool(rawOutput) : null
      const relaxedCall =
        parsedCalls.length === 0 && !routerCall
          ? tryParseRelaxedSkillToolCall(rawOutput, allowedSet)
          : null
      const chosenCall = parsedCalls[0] ?? routerCall ?? relaxedCall

      if (chosenCall) {
        if (!isButlerHostAllowedTool(chosenCall.name) || !allowedSet.has(chosenCall.name)) {
          emitStream({ phase: 'done', latencyMs })
          return {
            engine: 'cloud',
            decision: {
              outcome: 'acted',
              engine: 'cloud',
              toolName: chosenCall.name,
              toolArgs: chosenCall.args,
              reason: 'skill_tool_blocked_by_allowlist',
              rawOutput,
              latencyMs
            },
            text: `安全拦截：当前命中的 Skill 不允许调用工具「${chosenCall.name}」。`,
            toolExecuted: false,
            toolName: chosenCall.name,
            matchedSkillIds,
            modelId: cloudTarget.modelId,
            latencyMs
          }
        }
        emitStream({
          phase: 'tool',
          skillIds: matchedSkillIds,
          toolName: chosenCall.name,
          toolLabel: getButlerToolLabel(chosenCall.name),
          toolStatus: 'running'
        })
        const execution = await executeButlerLocalTool(
          chosenCall.name,
          chosenCall.args,
          resolveButlerWorkspace(),
          { draftStore }
        )
        const toolLatency = Date.now() - startedAt
        emitStream({
          phase: 'tool',
          skillIds: matchedSkillIds,
          toolName: chosenCall.name,
          toolLabel: getButlerToolLabel(chosenCall.name),
          toolStatus: execution.handled ? 'done' : 'error',
          latencyMs: toolLatency
        })
        let finalText = execution.text
        if (
          !execution.pendingAction &&
          !execution.configDraft &&
          execution.handled &&
          execution.text
        ) {
          const summarized = await summarizeToolResultWithCloud(
            cloudTarget,
            prompt,
            chosenCall.name,
            execution.text,
            { ...deps, history: sanitizedHistory }
          )
          if (summarized) {
            finalText = summarized
          }
        }
        const doneLatency = Date.now() - startedAt
        emitStream({ phase: 'done', latencyMs: doneLatency })
        return {
          engine: 'cloud',
          decision: {
            outcome: 'acted',
            engine: 'cloud',
            toolName: chosenCall.name,
            toolArgs: chosenCall.args,
            reason: `skill:${matchedSkillIds[0]}`,
            rawOutput,
            latencyMs: doneLatency
          },
          text: finalText,
          toolExecuted: execution.handled,
          toolName: chosenCall.name,
          ...(execution.pendingAction ? { pendingAction: execution.pendingAction } : {}),
          ...(execution.configDraft ? { configDraft: execution.configDraft } : {}),
          matchedSkillIds,
          modelId: cloudTarget.modelId,
          latencyMs: doneLatency
        }
      }

      const cleaned = stripToolCallMarkup(rawOutput)
      if (cleaned) {
        emitStream({ phase: 'done', latencyMs })
        return {
          engine: 'cloud',
          decision: {
            outcome: 'acted',
            engine: 'cloud',
            reason: `skill_direct:${matchedSkillIds[0]}`,
            rawOutput,
            latencyMs
          },
          text: cleaned,
          matchedSkillIds,
          modelId: cloudTarget.modelId,
          latencyMs
        }
      }
    }

    // Direct cloud chat with streaming when no skill matched (or skill produced no text)
    const chatSystemPrompt = [
      SYSTEM_BUTLER_PROMPT,
      '你是 Ola 的内置助理「小欧」。请直接回答用户的问题；使用用户使用的语言（默认简体中文），简洁友好。不要输出工具调用或 XML 标签。',
      ...(draftContextSummary ? [draftContextSummary] : [])
    ].join('\n')
    const cloudChat = await runCloudTargetCompletion(cloudTarget, chatSystemPrompt, prompt, {
      ...deps,
      history: sanitizedHistory,
      allowStream: true
    })
    const latencyMs = Date.now() - startedAt
    emitStream({ phase: 'done', latencyMs })
    if (cloudChat.ok && cloudChat.text) {
      const cleaned = stripToolCallMarkup(cloudChat.text)
      return {
        engine: 'cloud',
        decision: {
          outcome: 'acted',
          engine: 'cloud',
          reason: 'cloud_butler_chat',
          latencyMs
        },
        text: cleaned,
        modelId: cloudTarget.modelId,
        latencyMs
      }
    }
    return {
      engine: 'cloud',
      decision: {
        outcome: 'unavailable',
        engine: 'cloud',
        reason: 'cloud_target_failed',
        latencyMs
      },
      text: cloudChat.error ?? '云端模型调用失败，请检查服务商配置或网络连接。',
      modelId: cloudTarget.modelId,
      latencyMs
    }
  }

  let endpoint = service.getActiveEndpointInfo()
  if (!endpoint && typeof service.ensureEngineRunning === 'function') {
    try {
      await service.ensureEngineRunning()
    } catch {
      // Start failure is reported through status; fall through to the unavailable path.
    }
    endpoint = service.getActiveEndpointInfo()
  }
  if (!endpoint) {
    emitStream({ phase: 'done', latencyMs: Date.now() - startedAt })
    if (strictLocalOnly) {
      return {
        engine: 'local',
        strictLocalBlocked: true,
        decision: {
          outcome: 'unavailable',
          engine: 'local',
          reason: 'local_model_not_running',
          latencyMs: Date.now() - startedAt
        },
        text: buildStrictLocalUnavailableText(service),
        latencyMs: Date.now() - startedAt
      }
    }
    return {
      engine: 'cloud',
      decision: {
        outcome: 'unavailable',
        engine: 'cloud',
        reason: 'local_model_not_running',
        latencyMs: Date.now() - startedAt
      },
      latencyMs: Date.now() - startedAt
    }
  }

  const statusSnapshot = typeof service.getStatus === 'function' ? service.getStatus() : null
  const modelProfile =
    statusSnapshot?.activeModelProfile ?? resolveLocalModelProfile({ id: endpoint.modelId })

  // Stage 1: Progressive Skill recall (shared by both ola-router and general-instruct models)
  const matchedSkills = skillRegistry.matchSkills(prompt, { topK: 2 })
  if (matchedSkills.length > 0) {
    const matchedSkillIds = matchedSkills.map((m) => m.skill.id)
    emitStream({ phase: 'skill', skillIds: matchedSkillIds })
    const { systemPrompt: baseSystemPrompt, allowedTools } =
      skillRegistry.buildSkillExecutionPrompt(matchedSkills)
    const systemPrompt = draftContextSummary
      ? `${baseSystemPrompt}\n\n${draftContextSummary}`
      : baseSystemPrompt
    const allowedSet = new Set(allowedTools)
    const rawOutput = await runLocalSkillCompletion(endpoint, systemPrompt, prompt, runtimeConfig, {
      ...deps,
      history: sanitizedHistory
    })
    const latencyMs = Date.now() - startedAt
    service.recordMetrics({ ttftMs: latencyMs })

    if (rawOutput) {
      const parsedCalls = parseButlerToolCalls(rawOutput)
      const routerCall = parsedCalls.length === 0 ? tryParseRouterJsonTool(rawOutput) : null
      const relaxedCall =
        parsedCalls.length === 0 && !routerCall
          ? tryParseRelaxedSkillToolCall(rawOutput, allowedSet)
          : null
      const chosenCall = parsedCalls[0] ?? routerCall ?? relaxedCall

      if (chosenCall) {
        if (!isButlerHostAllowedTool(chosenCall.name) || !allowedSet.has(chosenCall.name)) {
          // Allow legacy router-only names if not in strict skill whitelist when strictLocalOnly is off
          if (routerCall && !strictLocalOnly && !isButlerHostAllowedTool(chosenCall.name)) {
            emitStream({
              phase: 'tool',
              skillIds: matchedSkillIds,
              toolName: chosenCall.name,
              toolLabel: getButlerToolLabel(chosenCall.name),
              toolStatus: 'running'
            })
            const execution = await executeButlerLocalTool(
              chosenCall.name,
              chosenCall.args,
              resolveButlerWorkspace()
            )
            const doneLatency = Date.now() - startedAt
            emitStream({
              phase: 'tool',
              skillIds: matchedSkillIds,
              toolName: chosenCall.name,
              toolLabel: getButlerToolLabel(chosenCall.name),
              toolStatus: execution.handled ? 'done' : 'error',
              latencyMs: doneLatency
            })
            emitStream({ phase: 'done', latencyMs: doneLatency })
            return {
              engine: 'local',
              decision: {
                outcome: 'acted',
                engine: 'local',
                toolName: chosenCall.name,
                toolArgs: chosenCall.args,
                reason: 'skill_matched_router_tool',
                rawOutput,
                latencyMs: doneLatency
              },
              text: execution.text,
              toolExecuted: execution.handled,
              toolName: chosenCall.name,
              matchedSkillIds,
              modelId: endpoint.modelId,
              latencyMs: doneLatency
            }
          }
          emitStream({ phase: 'done', latencyMs })
          return {
            engine: 'local',
            decision: {
              outcome: 'acted',
              engine: 'local',
              toolName: chosenCall.name,
              toolArgs: chosenCall.args,
              reason: 'skill_tool_blocked_by_allowlist',
              rawOutput,
              latencyMs
            },
            text: `安全拦截：当前命中的 Skill 不允许调用工具「${chosenCall.name}」。`,
            toolExecuted: false,
            toolName: chosenCall.name,
            matchedSkillIds,
            modelId: endpoint.modelId,
            latencyMs
          }
        }

        emitStream({
          phase: 'tool',
          skillIds: matchedSkillIds,
          toolName: chosenCall.name,
          toolLabel: getButlerToolLabel(chosenCall.name),
          toolStatus: 'running'
        })
        const execution = await executeButlerLocalTool(
          chosenCall.name,
          chosenCall.args,
          resolveButlerWorkspace(),
          { draftStore }
        )
        const doneLatency = Date.now() - startedAt
        emitStream({
          phase: 'tool',
          skillIds: matchedSkillIds,
          toolName: chosenCall.name,
          toolLabel: getButlerToolLabel(chosenCall.name),
          toolStatus: execution.handled ? 'done' : 'error',
          latencyMs: doneLatency
        })
        emitStream({ phase: 'done', latencyMs: doneLatency })
        return {
          engine: 'local',
          decision: {
            outcome: 'acted',
            engine: 'local',
            toolName: chosenCall.name,
            toolArgs: chosenCall.args,
            reason: `skill:${matchedSkillIds[0]}`,
            rawOutput,
            latencyMs: doneLatency
          },
          text: execution.text,
          toolExecuted: execution.handled,
          toolName: chosenCall.name,
          ...(execution.pendingAction ? { pendingAction: execution.pendingAction } : {}),
          ...(execution.configDraft ? { configDraft: execution.configDraft } : {}),
          matchedSkillIds,
          modelId: endpoint.modelId,
          latencyMs: doneLatency
        }
      }

      const cleaned = stripToolCallMarkup(rawOutput)
      if (cleaned) {
        emitStream({ phase: 'done', latencyMs })
        return {
          engine: 'local',
          decision: {
            outcome: 'acted',
            engine: 'local',
            reason: `skill_direct:${matchedSkillIds[0]}`,
            rawOutput,
            latencyMs
          },
          text: cleaned,
          matchedSkillIds,
          modelId: endpoint.modelId,
          latencyMs
        }
      }
    }
  }

  // General-instruct models without a matched skill answer directly via local chat.
  if (modelProfile === 'general-instruct') {
    const localAnswer = await runLocalButlerChat(endpoint, prompt, {
      ...deps,
      runtimeConfig,
      history: sanitizedHistory,
      draftContextSummary
    })
    const latencyMs = Date.now() - startedAt
    service.recordMetrics({ ttftMs: latencyMs })
    if (localAnswer) {
      return {
        engine: 'local',
        decision: {
          outcome: 'acted',
          engine: 'local',
          reason: 'general_local_chat',
          latencyMs
        },
        text: stripToolCallMarkup(localAnswer),
        localAnswer: stripToolCallMarkup(localAnswer),
        modelId: endpoint.modelId,
        latencyMs
      }
    }
    if (strictLocalOnly) {
      return {
        engine: 'local',
        strictLocalBlocked: true,
        decision: {
          outcome: 'unavailable',
          engine: 'local',
          reason: 'local_chat_failed',
          latencyMs
        },
        text: '本地模型暂时未能生成回复（严格本地模式已阻止自动云端外发）。你可以重试或手动点击「本次使用云端」。',
        modelId: endpoint.modelId,
        latencyMs
      }
    }
  }

  const provider = new LocalLlamaProvider({
    resolveEndpoint: async () => endpoint,
    fetcher: deps.fetchFn,
    timeoutMs: deps.timeoutMs ?? DEFAULT_LOCAL_TIMEOUT_MS
  })

  const decision = await provider.routeIntent({
    run: BUTLER_RUN_SPEC,
    prompt
  })
  const latencyMs = Date.now() - startedAt
  service.recordMetrics({ ttftMs: latencyMs })

  if (decision.outcome === 'escalated' || decision.outcome === 'unavailable') {
    // Ordinary conversation is routed to "unknown" by the 0.5B router. Answer it directly
    // with the local model instead of forcing a cloud escalation that may fail (e.g. HTTP 402).
    let localAnswer =
      decision.outcome === 'escalated'
        ? await runLocalButlerChat(endpoint, prompt, {
            ...deps,
            runtimeConfig,
            history: sanitizedHistory,
            draftContextSummary
          })
        : null
    // The router may escalate while its raw output is an XML-style tool call (e.g. bash).
    const rawRouter = decision.rawOutput ?? ''
    if (containsToolCallMarkup(rawRouter)) {
      const resolved = await resolveToolCallText(rawRouter)
      if (resolved.handled) {
        return {
          engine: 'local',
          decision: { ...decision, outcome: 'acted', engine: 'local' },
          text: resolved.text,
          toolExecuted: true,
          toolName: resolved.toolName,
          modelId: endpoint.modelId,
          latencyMs: Date.now() - startedAt
        }
      }
    }
    if (localAnswer && containsToolCallMarkup(localAnswer)) {
      const resolved = await resolveToolCallText(localAnswer)
      if (resolved.handled) {
        emitStream({ phase: 'done', latencyMs: Date.now() - startedAt })
        return {
          engine: 'local',
          decision: { ...decision, outcome: 'acted', engine: 'local' },
          text: resolved.text,
          toolExecuted: true,
          toolName: resolved.toolName,
          modelId: endpoint.modelId,
          latencyMs: Date.now() - startedAt
        }
      }
      localAnswer = resolved.text || null
    }
    if (localAnswer) {
      const relaxedFallback = tryParseRelaxedSkillToolCall(localAnswer, BUTLER_HOST_ALLOWED_TOOLS)
      if (relaxedFallback) {
        emitStream({
          phase: 'tool',
          toolName: relaxedFallback.name,
          toolLabel: getButlerToolLabel(relaxedFallback.name),
          toolStatus: 'running'
        })
        const execution = await executeButlerLocalTool(
          relaxedFallback.name,
          relaxedFallback.args,
          resolveButlerWorkspace(),
          { draftStore }
        )
        const doneLatency = Date.now() - startedAt
        emitStream({
          phase: 'tool',
          toolName: relaxedFallback.name,
          toolLabel: getButlerToolLabel(relaxedFallback.name),
          toolStatus: execution.handled ? 'done' : 'error',
          latencyMs: doneLatency
        })
        emitStream({ phase: 'done', latencyMs: doneLatency })
        return {
          engine: 'local',
          decision: {
            ...decision,
            outcome: 'acted',
            engine: 'local',
            toolName: relaxedFallback.name,
            toolArgs: relaxedFallback.args
          },
          text: execution.text,
          toolExecuted: execution.handled,
          toolName: relaxedFallback.name,
          ...(execution.pendingAction ? { pendingAction: execution.pendingAction } : {}),
          ...(execution.configDraft ? { configDraft: execution.configDraft } : {}),
          modelId: endpoint.modelId,
          latencyMs: doneLatency
        }
      }
    }
    emitStream({ phase: 'done', latencyMs: Date.now() - startedAt })
    if (strictLocalOnly) {
      return {
        engine: 'local',
        strictLocalBlocked: !localAnswer,
        decision: {
          ...decision,
          outcome: localAnswer ? 'acted' : 'unavailable',
          engine: 'local'
        },
        text:
          localAnswer ||
          '本地模型未能完成回答（严格本地模式已开启，未向云端发送任何数据）。如需云端协助，请手动点击「本次使用云端」。',
        modelId: endpoint.modelId,
        latencyMs: Date.now() - startedAt,
        ...(localAnswer ? { localAnswer } : {})
      }
    }
    return {
      engine: 'cloud',
      decision,
      modelId: endpoint.modelId,
      latencyMs: Date.now() - startedAt,
      ...(localAnswer ? { localAnswer } : {})
    }
  }

  if (decision.outcome === 'acted' && decision.toolName) {
    const execution = await executeButlerLocalTool(
      decision.toolName,
      decision.toolArgs,
      resolveButlerWorkspace()
    )
    return {
      engine: 'local',
      decision,
      text: execution.text,
      toolExecuted: execution.handled,
      toolName: decision.toolName,
      modelId: endpoint.modelId,
      latencyMs
    }
  }

  const summaryParts = [`Local route matched: ${decision.toolName ?? 'direct'}`]
  if (decision.confidence !== undefined) {
    summaryParts.push(`confidence=${decision.confidence.toFixed(2)}`)
  }
  if (decision.toolArgs && Object.keys(decision.toolArgs).length > 0) {
    summaryParts.push(`args=${JSON.stringify(decision.toolArgs)}`)
  }

  const rawText = decision.rawOutput?.trim() || ''
  if (containsToolCallMarkup(rawText)) {
    const resolved = await resolveToolCallText(rawText)
    return {
      engine: 'local',
      decision,
      text: resolved.text || summaryParts.join(' · '),
      toolExecuted: resolved.handled,
      toolName: resolved.toolName ?? decision.toolName,
      modelId: endpoint.modelId,
      latencyMs
    }
  }
  return {
    engine: 'local',
    decision,
    text: rawText || summaryParts.join(' · '),
    modelId: endpoint.modelId,
    latencyMs
  }
}

const LOCAL_CHAT_TIMEOUT_MS = 30_000
const TOOL_CALL_MARKUP_RE = /<\/?tool_call>/i

/** Current workspace for read-only butler tools: last used project directory, else home. */
export function resolveButlerWorkspace(): string {
  try {
    const settings = readPersistedSettingsState()
    for (const key of ['lastProjectDirectory', 'projectDefaultDirectory']) {
      const value = settings[key]
      if (typeof value === 'string' && value.trim() && fs.existsSync(value.trim())) {
        return value.trim()
      }
    }
  } catch {
    // Settings unavailable; fall back to the home directory.
  }
  return homedir()
}

/**
 * Direct chat completion against the running local llama-server, without the router
 * system prompt or tools. Returns null when the local engine cannot answer.
 */
export async function runLocalButlerChat(
  endpoint: { baseUrl: string; token: string; modelId: string },
  prompt: string,
  deps: Pick<ButlerInferenceDeps, 'fetchFn' | 'history' | 'requestId' | 'onStreamEvent'> & {
    runtimeConfig?: LocalLlmRuntimeConfig
    draftContextSummary?: string | null
  } = {}
): Promise<string | null> {
  const fetchFn = deps.fetchFn ?? fetch
  const cfg = deps.runtimeConfig ?? DEFAULT_LOCAL_LLM_RUNTIME_CONFIG
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), LOCAL_CHAT_TIMEOUT_MS)
  const wantsStream = Boolean(deps.onStreamEvent && deps.requestId)
  try {
    const base = endpoint.baseUrl.replace(/\/+$/, '')
    const url = base.endsWith('/v1') ? base + '/chat/completions' : base + '/v1/chat/completions'
    const history = sanitizeHistoryMessages(deps.history)
    const systemContent = [
      SYSTEM_BUTLER_PROMPT,
      '你是 Ola 的内置助理「小欧」。请直接回答用户的问题；使用用户使用的语言（默认简体中文），简洁友好。不要输出工具调用或 XML 标签。',
      ...(deps.draftContextSummary ? [deps.draftContextSummary] : [])
    ].join('\n')
    const response = await fetchFn(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + endpoint.token
      },
      body: JSON.stringify({
        model: endpoint.modelId,
        temperature: cfg.temperature,
        top_p: cfg.topP,
        max_tokens: cfg.maxTokens,
        ...(wantsStream ? { stream: true } : {}),
        messages: [
          { role: 'system', content: systemContent },
          ...history,
          { role: 'user', content: prompt }
        ]
      }),
      signal: controller.signal
    })
    if (!response.ok) return null

    const contentType = response.headers?.get?.('content-type') ?? ''
    if (wantsStream && contentType.includes('text/event-stream') && response.body) {
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let fullText = ''
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          const lines = buffer.split(/\r?\n/)
          buffer = lines.pop() ?? ''
          for (const rawLine of lines) {
            const line = rawLine.trim()
            if (!line.startsWith('data:')) continue
            const data = line.slice(5).trim()
            if (!data || data === '[DONE]') continue
            try {
              const parsed = JSON.parse(data) as {
                choices?: Array<{ delta?: { content?: string }; message?: { content?: string } }>
              }
              const delta =
                parsed.choices?.[0]?.delta?.content ?? parsed.choices?.[0]?.message?.content ?? ''
              if (delta) {
                fullText += delta
                deps.onStreamEvent?.({
                  requestId: deps.requestId!,
                  phase: 'token',
                  textDelta: delta
                })
              }
            } catch {
              // Ignore partial or malformed SSE JSON frame
            }
          }
        }
      } finally {
        reader.releaseLock()
      }
      const text = fullText.trim()
      return text || null
    }

    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>
    }
    const text = payload.choices?.[0]?.message?.content?.trim() ?? ''
    if (!text) return null
    if (wantsStream && !containsToolCallMarkup(text) && !TOOL_CALL_MARKUP_RE.test(text)) {
      deps.onStreamEvent?.({
        requestId: deps.requestId!,
        phase: 'token',
        textDelta: text
      })
    }
    if (containsToolCallMarkup(text) || TOOL_CALL_MARKUP_RE.test(text)) {
      // Keep tool-call markup so runLocalButlerInference can execute supported calls.
      return text
    }
    return text
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

function pickDefaultManagedChatModel(resources: unknown[]): ManagedButlerModelResource | null {
  const candidates: ManagedButlerModelResource[] = []
  for (const item of resources) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    if (typeof rec.id !== 'string' || !rec.id || typeof rec.model !== 'string' || !rec.model) {
      continue
    }
    if (rec.enabled === false) continue
    const category = typeof rec.category === 'string' ? rec.category : 'chat'
    if (category !== 'chat') continue
    candidates.push({
      id: rec.id,
      model: rec.model,
      providerName: typeof rec.providerName === 'string' ? rec.providerName : 'Ola Platform',
      displayName: typeof rec.displayName === 'string' ? rec.displayName : undefined,
      enabled: rec.enabled !== false,
      isDefault: rec.isDefault === true,
      category,
      protocol:
        rec.protocol === 'openai-responses' || rec.protocol === 'openai-chat'
          ? rec.protocol
          : 'openai-chat'
    })
  }
  return candidates.find((c) => c.isDefault) ?? candidates[0] ?? null
}

async function resolveManagedAccountFallback(
  safePrompt: string,
  timeoutMs: number,
  startedAt: number,
  deps: ButlerInferenceDeps
): Promise<ButlerCloudEscalateResult | null> {
  let loadWorkspaceIds = deps.loadManagedWorkspaceIds
  let loadResources = deps.loadManagedModelResources
  let openManagedRequest = deps.openManagedModelRequest

  if (!loadWorkspaceIds || !loadResources || !openManagedRequest) {
    try {
      const accountClient = await import('../remote/account-client')
      loadWorkspaceIds = loadWorkspaceIds ?? accountClient.loadManagedWorkspaceIds
      loadResources = loadResources ?? accountClient.loadManagedModelResources
      openManagedRequest = openManagedRequest ?? accountClient.openManagedModelRequest
    } catch {
      return null
    }
  }

  let workspaceIds: Set<string>
  try {
    workspaceIds = await loadWorkspaceIds()
  } catch {
    return null
  }
  if (!workspaceIds || workspaceIds.size === 0) return null

  let chosen: { workspaceId: string; resource: ManagedButlerModelResource } | null = null
  for (const workspaceId of workspaceIds) {
    try {
      const resources = await loadResources(workspaceId)
      const resource = pickDefaultManagedChatModel(resources)
      if (resource) {
        chosen = { workspaceId, resource }
        break
      }
    } catch {
      // Try next workspace
    }
  }
  if (!chosen) return null

  const protocol = chosen.resource.protocol ?? 'openai-chat'
  const endpoint = protocol === 'openai-responses' ? 'responses' : 'chat/completions'
  const payloadObj =
    protocol === 'openai-responses'
      ? {
          model: chosen.resource.model,
          instructions: SYSTEM_BUTLER_PROMPT,
          input: safePrompt,
          max_output_tokens: 1024,
          temperature: 0.3
        }
      : {
          model: chosen.resource.model,
          max_tokens: 1024,
          temperature: 0.3,
          messages: [
            { role: 'system', content: SYSTEM_BUTLER_PROMPT },
            { role: 'user', content: safePrompt }
          ]
        }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await openManagedRequest({
      workspaceId: chosen.workspaceId,
      resourceId: chosen.resource.id,
      sessionId: 'system-butler',
      endpoint,
      body: new TextEncoder().encode(JSON.stringify(payloadObj)),
      contentType: 'application/json',
      signal: controller.signal
    })
    if (!response.ok) {
      return {
        ok: false,
        providerName: chosen.resource.providerName ?? 'Ola Platform',
        modelId: chosen.resource.model,
        error: `Cloud provider "${chosen.resource.providerName ?? 'Ola Platform'}" returned HTTP ${response.status}.`,
        latencyMs: Date.now() - startedAt
      }
    }
    const payload = (await response.json()) as unknown
    const text = extractCloudText(protocol, payload)
    if (!text) {
      return {
        ok: false,
        providerName: chosen.resource.providerName ?? 'Ola Platform',
        modelId: chosen.resource.model,
        error: `Cloud provider "${chosen.resource.providerName ?? 'Ola Platform'}" returned an empty response.`,
        latencyMs: Date.now() - startedAt
      }
    }
    return {
      ok: true,
      text,
      providerName: chosen.resource.providerName ?? 'Ola Platform',
      modelId: chosen.resource.model,
      latencyMs: Date.now() - startedAt
    }
  } catch (error) {
    const message =
      error instanceof Error && error.name === 'AbortError'
        ? `Cloud request timed out after ${Math.round(timeoutMs / 1000)}s.`
        : error instanceof Error
          ? error.message
          : String(error)
    return {
      ok: false,
      providerName: chosen.resource.providerName ?? 'Ola Platform',
      modelId: chosen.resource.model,
      error: message,
      latencyMs: Date.now() - startedAt
    }
  } finally {
    clearTimeout(timer)
  }
}

export async function runCloudButlerEscalation(
  prompt: string,
  deps: ButlerInferenceDeps = {}
): Promise<ButlerCloudEscalateResult> {
  const startedAt = Date.now()
  const resolveModel = deps.resolveCloudModel ?? resolveMainFastProviderModel
  const resolveAuth = deps.resolveCloudAuth ?? resolveMainProviderRuntimeAuth
  const resolveHeaders = deps.resolveCloudHeaders ?? resolveMainProviderRuntimeHeaders
  const fetchFn = deps.fetchFn ?? fetch
  const timeoutMs = deps.timeoutMs ?? DEFAULT_CLOUD_TIMEOUT_MS
  const safePrompt = redactBriefingSecrets(prompt)

  const resolved = resolveModel()
  if (!resolved) {
    const managedResult = await resolveManagedAccountFallback(
      safePrompt,
      timeoutMs,
      startedAt,
      deps
    )
    if (managedResult) return managedResult
    return {
      ok: false,
      error: 'No cloud AI provider is configured. Add one in Settings → Models.',
      latencyMs: Date.now() - startedAt
    }
  }

  const { provider, model } = resolved
  const protocol = (typeof model.type === 'string' && model.type) || provider.type || 'openai-chat'
  const auth = await resolveAuth(provider)
  const extraHeaders = resolveHeaders(provider, model, { accountId: auth.accountId })
  const effectiveProvider: SharedProviderRecord = auth.copilotApiUrl
    ? { ...provider, baseUrl: auth.copilotApiUrl }
    : provider

  const req = buildCloudRequest(
    effectiveProvider,
    model.id,
    protocol,
    auth,
    extraHeaders,
    safePrompt
  )
  if (!req) {
    const managedResult = await resolveManagedAccountFallback(
      safePrompt,
      timeoutMs,
      startedAt,
      deps
    )
    if (managedResult) return managedResult
    return {
      ok: false,
      providerName: provider.name,
      modelId: model.id,
      error: `Cloud provider "${provider.name}" is missing a valid endpoint or API key.`,
      latencyMs: Date.now() - startedAt
    }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetchFn(req.url, {
      method: 'POST',
      headers: req.headers,
      body: req.body,
      signal: controller.signal
    })
    if (!response.ok) {
      return {
        ok: false,
        providerName: provider.name,
        modelId: model.id,
        error: `Cloud provider "${provider.name}" returned HTTP ${response.status}.`,
        latencyMs: Date.now() - startedAt
      }
    }
    const payload = (await response.json()) as unknown
    const text = extractCloudText(protocol, payload)
    if (!text) {
      return {
        ok: false,
        providerName: provider.name,
        modelId: model.id,
        error: `Cloud provider "${provider.name}" returned an empty response.`,
        latencyMs: Date.now() - startedAt
      }
    }
    return {
      ok: true,
      text,
      providerName: provider.name,
      modelId: model.id,
      latencyMs: Date.now() - startedAt
    }
  } catch (error) {
    const message =
      error instanceof Error && error.name === 'AbortError'
        ? `Cloud request timed out after ${Math.round(timeoutMs / 1000)}s.`
        : error instanceof Error
          ? error.message
          : String(error)
    return {
      ok: false,
      providerName: provider.name,
      modelId: model.id,
      error: message,
      latencyMs: Date.now() - startedAt
    }
  } finally {
    clearTimeout(timer)
  }
}
