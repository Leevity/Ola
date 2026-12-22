/**
 * Main-process inference & cloud-escalation helpers for Ola-AI (System Butler).
 *
 * Keeps ephemeral loopback Bearer tokens and cloud provider API keys strictly in Main:
 * - `runLocalButlerInference()` invokes the live `llama-server` via `LocalLlamaProvider`.
 * - `runCloudButlerEscalation()` resolves the user's configured cloud provider via
 *   `provider-main-store`, redacts secrets before leaving the device, and calls the
 *   upstream API directly.
 */

import { redactBriefingSecrets, type LocalRoutingDecision } from '../../shared/local-llm/contracts'
import { SYSTEM_BUTLER_PROMPT } from '../../shared/local-llm/system-butler'
import type { SharedProviderRecord } from '../../shared/provider-contract'
import type { RunSpec } from '../../shared/runtime/contracts'
import { LocalLlamaProvider } from '../../runtime/providers/local-llama'
import {
  type MainProviderRuntimeAuth,
  resolveMainFastProviderModel,
  resolveMainProviderRuntimeAuth,
  resolveMainProviderRuntimeHeaders
} from '../providers/provider-main-store'
import type { LocalLlmService } from './service'

export interface ButlerLocalInferResult {
  engine: 'local' | 'cloud'
  decision: LocalRoutingDecision
  text?: string
  modelId?: string
  latencyMs: number
}

export interface ButlerCloudEscalateResult {
  ok: boolean
  text?: string
  providerName?: string
  modelId?: string
  error?: string
  latencyMs: number
}

export interface ButlerInferenceDeps {
  fetchFn?: typeof fetch
  resolveCloudModel?: typeof resolveMainFastProviderModel
  resolveCloudAuth?: typeof resolveMainProviderRuntimeAuth
  resolveCloudHeaders?: typeof resolveMainProviderRuntimeHeaders
  timeoutMs?: number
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
  prompt: string
): { url: string; headers: Record<string, string>; body: string } | null {
  const base = provider.baseUrl.trim().replace(/\/+$/, '')
  if (!base) return null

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
        max_tokens: 1024,
        temperature: 0.3,
        system: SYSTEM_BUTLER_PROMPT,
        messages: [{ role: 'user', content: prompt }]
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
        systemInstruction: { parts: [{ text: SYSTEM_BUTLER_PROMPT }] },
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.3, maxOutputTokens: 1024 }
      })
    }
  }

  if (token) headers.Authorization = `Bearer ${token}`

  if (protocol === 'openai-responses') {
    return {
      url: base.endsWith('/responses') ? base : `${base}/responses`,
      headers,
      body: JSON.stringify({
        model: modelId,
        instructions: SYSTEM_BUTLER_PROMPT,
        input: prompt,
        max_output_tokens: 1024,
        temperature: 0.3
      })
    }
  }

  return {
    url: base.endsWith('/chat/completions') ? base : `${base}/chat/completions`,
    headers,
    body: JSON.stringify({
      model: modelId,
      max_tokens: 1024,
      temperature: 0.3,
      messages: [
        { role: 'system', content: SYSTEM_BUTLER_PROMPT },
        { role: 'user', content: prompt }
      ]
    })
  }
}

export async function runLocalButlerInference(
  service: Pick<LocalLlmService, 'getActiveEndpointInfo' | 'recordMetrics'>,
  prompt: string,
  deps: Pick<ButlerInferenceDeps, 'fetchFn' | 'timeoutMs'> = {}
): Promise<ButlerLocalInferResult> {
  const startedAt = Date.now()
  const endpoint = service.getActiveEndpointInfo()
  if (!endpoint) {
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
    return {
      engine: 'cloud',
      decision,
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

  return {
    engine: 'local',
    decision,
    text: decision.rawOutput?.trim() || summaryParts.join(' · '),
    modelId: endpoint.modelId,
    latencyMs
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

  const resolved = resolveModel()
  if (!resolved) {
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

  const safePrompt = redactBriefingSecrets(prompt)
  const req = buildCloudRequest(
    effectiveProvider,
    model.id,
    protocol,
    auth,
    extraHeaders,
    safePrompt
  )
  if (!req) {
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
