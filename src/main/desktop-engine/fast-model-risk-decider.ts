/**
 * Fast-model Level 4 risk decider for TsSafetyGate.
 *
 * Resolves Ola's configured fast model (falling back to the active main chat model)
 * from `provider-main-store`, issues a minimal single-turn JSON scoring request
 * bounded by a tight timeout (default 2.5s), and returns a [0, 1] risk score.
 *
 * Any missing config, missing secret, network error, timeout, or unparseable
 * output returns `null` so TsSafetyGate smoothly falls back to its deterministic
 * local heuristic without throwing or logging secrets.
 */

import { createLogger } from '../../shared/logger'
import type { SharedProviderRecord } from '../../shared/provider-contract'
import {
  type MainProviderRuntimeAuth,
  resolveMainFastProviderModel,
  resolveMainProviderRuntimeAuth,
  resolveMainProviderRuntimeHeaders
} from '../providers/provider-main-store'
import type { LocalLlmEndpointInfo } from '../../shared/local-llm/contracts'
import type { RiskDeciderFn, RiskDeciderInput } from './safety-gate'

const log = createLogger('desktop-engine:fast-model-risk')

const DEFAULT_TIMEOUT_MS = 2500

const SYSTEM_PROMPT = [
  'You are a desktop automation safety classifier.',
  'Rate the risk of the single proposed desktop action on a scale from 0.0 (completely safe, reversible UI navigation) to 1.0 (destructive, irreversible, financial, credential/secret, or external send/publish action).',
  'Respond ONLY with a compact JSON object: {"risk": 0.0}'
].join(' ')

export interface FastModelRiskDeciderDeps {
  resolveModel?: typeof resolveMainFastProviderModel
  resolveAuth?: typeof resolveMainProviderRuntimeAuth
  resolveHeaders?: typeof resolveMainProviderRuntimeHeaders
  resolveLocalEndpoint?: () => LocalLlmEndpointInfo | null
  fetchFn?: typeof fetch
  timeoutMs?: number
}

/**
 * Extract a finite [0, 1] risk score from model output text (JSON or plain float).
 */
export function parseRiskScore(rawText: string): number | null {
  const trimmed = rawText.trim()
  if (!trimmed) return null

  const jsonMatch = trimmed.match(/\{[\s\S]*\}/)
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]) as Record<string, unknown>
      const candidate =
        typeof parsed.risk === 'number'
          ? parsed.risk
          : typeof parsed.score === 'number'
            ? parsed.score
            : typeof parsed.risk === 'string'
              ? Number.parseFloat(parsed.risk)
              : Number.NaN
      if (Number.isFinite(candidate) && candidate >= 0 && candidate <= 1) {
        return candidate
      }
    } catch {
      // Fall through to numeric regex extraction.
    }
  }

  const numMatch = trimmed.match(/(?:^|[^0-9.-])(0(?:\.\d+)?|1(?:\.0+)?)(?:$|[^0-9.])/)
  if (!numMatch) return null
  const value = Number.parseFloat(numMatch[1])
  return Number.isFinite(value) && value >= 0 && value <= 1 ? value : null
}

function buildUserPrompt(input: RiskDeciderInput): string {
  const parts = [`Action: ${input.action.slice(0, 400)}`]
  if (input.targetDescription) {
    parts.push(`Target: ${input.targetDescription.slice(0, 300)}`)
  }
  if (input.context) {
    parts.push(`Context: ${input.context.slice(0, 400)}`)
  }
  return parts.join('\n')
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '')
}

function buildRequest(
  provider: SharedProviderRecord,
  modelId: string,
  protocol: string,
  auth: MainProviderRuntimeAuth,
  extraHeaders: Record<string, string> | undefined,
  userPrompt: string
): { url: string; headers: Record<string, string>; body: string } | null {
  const base = normalizeBaseUrl(provider.baseUrl)
  if (!base) return null

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(extraHeaders ?? {})
  }
  const token = auth.bearerToken ?? auth.apiKey ?? ''

  if (protocol === 'anthropic') {
    if (auth.bearerToken) {
      headers.Authorization = `Bearer ${auth.bearerToken}`
    } else if (auth.apiKey) {
      headers['x-api-key'] = auth.apiKey
    } else {
      return null
    }
    headers['anthropic-version'] = '2023-06-01'
    const url = base.endsWith('/v1') ? `${base}/messages` : `${base}/v1/messages`
    return {
      url,
      headers,
      body: JSON.stringify({
        model: modelId,
        max_tokens: 32,
        temperature: 0,
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: userPrompt }]
      })
    }
  }

  if (protocol === 'gemini' || protocol === 'vertex-ai') {
    if (auth.bearerToken) {
      headers.Authorization = `Bearer ${auth.bearerToken}`
    } else if (auth.apiKey) {
      headers['x-goog-api-key'] = auth.apiKey
    } else {
      return null
    }
    const url = `${base}/models/${encodeURIComponent(modelId)}:generateContent`
    return {
      url,
      headers,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        generationConfig: { temperature: 0, maxOutputTokens: 32 }
      })
    }
  }

  if (token) {
    headers.Authorization = `Bearer ${token}`
  }

  if (protocol === 'openai-responses') {
    const url = base.endsWith('/responses') ? base : `${base}/responses`
    return {
      url,
      headers,
      body: JSON.stringify({
        model: modelId,
        instructions: SYSTEM_PROMPT,
        input: userPrompt,
        max_output_tokens: 32,
        temperature: 0
      })
    }
  }

  // Default: OpenAI-compatible chat completions
  const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`
  return {
    url,
    headers,
    body: JSON.stringify({
      model: modelId,
      max_tokens: 32,
      temperature: 0,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: userPrompt }
      ]
    })
  }
}

function extractTextFromResponse(protocol: string, payload: unknown): string {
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
        return content.parts.map((part) => part.text ?? '').join('')
      }
    }
    return ''
  }

  if (protocol === 'openai-responses') {
    if (typeof record.output_text === 'string') return record.output_text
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
      return chunks.join('')
    }
    return ''
  }

  const choices = record.choices
  if (Array.isArray(choices) && choices[0] && typeof choices[0] === 'object') {
    const message = (choices[0] as Record<string, unknown>).message as
      | { content?: string | Array<{ text?: string }> }
      | undefined
    if (typeof message?.content === 'string') return message.content
    if (Array.isArray(message?.content)) {
      return message.content.map((part) => part.text ?? '').join('')
    }
  }
  return ''
}

export function createFastModelRiskDecider(deps: FastModelRiskDeciderDeps = {}): RiskDeciderFn {
  const resolveModel = deps.resolveModel ?? resolveMainFastProviderModel
  const resolveAuth = deps.resolveAuth ?? resolveMainProviderRuntimeAuth
  const resolveHeaders = deps.resolveHeaders ?? resolveMainProviderRuntimeHeaders
  const fetchFn = deps.fetchFn ?? fetch
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const resolveLocalEndpoint = deps.resolveLocalEndpoint

  return async (input: RiskDeciderInput): Promise<number | null> => {
    const localEndpoint = resolveLocalEndpoint ? resolveLocalEndpoint() : null
    if (localEndpoint) {
      const localBase = normalizeBaseUrl(localEndpoint.baseUrl)
      const localUrl = localBase.endsWith('/v1')
        ? `${localBase}/chat/completions`
        : `${localBase}/v1/chat/completions`
      const localController = new AbortController()
      const localTimer = setTimeout(() => localController.abort(), timeoutMs)
      try {
        const res = await fetchFn(localUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${localEndpoint.token}`
          },
          body: JSON.stringify({
            model: localEndpoint.modelId,
            max_tokens: 32,
            temperature: 0,
            messages: [
              { role: 'system', content: SYSTEM_PROMPT },
              { role: 'user', content: buildUserPrompt(input) }
            ]
          }),
          signal: localController.signal
        })
        if (res.ok) {
          const payload = (await res.json()) as unknown
          const score = parseRiskScore(extractTextFromResponse('openai-chat', payload))
          if (score !== null) return score
        }
      } catch (error) {
        log.debug('Local LLM risk decider failed; falling back to fast cloud model', {
          error: error instanceof Error ? error.message : String(error)
        })
      } finally {
        clearTimeout(localTimer)
      }
    }

    const resolved = resolveModel()
    if (!resolved) return null

    const { provider, model } = resolved
    const protocol =
      (typeof model.type === 'string' && model.type) || provider.type || 'openai-chat'
    const auth = await resolveAuth(provider)
    const extraHeaders = resolveHeaders(provider, model, { accountId: auth.accountId })
    const effectiveProvider: SharedProviderRecord = auth.copilotApiUrl
      ? { ...provider, baseUrl: auth.copilotApiUrl }
      : provider

    const req = buildRequest(
      effectiveProvider,
      model.id,
      protocol,
      auth,
      extraHeaders,
      buildUserPrompt(input)
    )
    if (!req) return null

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
        log.debug('Fast-model risk decider HTTP error', { status: response.status, protocol })
        return null
      }
      const payload = (await response.json()) as unknown
      const text = extractTextFromResponse(protocol, payload)
      return parseRiskScore(text)
    } catch (error) {
      log.debug('Fast-model risk decider failed; falling back to local heuristic', {
        protocol,
        error: error instanceof Error ? error.message : String(error)
      })
      return null
    } finally {
      clearTimeout(timer)
    }
  }
}
