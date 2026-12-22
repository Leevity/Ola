/**
 * Local `llama-server` provider adapter for the isolated TypeScript runtime.
 *
 * Reuses `OpenAIChatAdapter` (`openai-chat.ts`) and `LocalModelTransport` (`transport.ts`)
 * so streaming semantics, error sanitization, and credential isolation match the rest of
 * the runtime.
 *
 * Boundary rule: MUST remain independent of `electron`, `react`, `zustand`, `src/main/**`,
 * and `src/renderer/**`.
 */

import type { LocalLlmEndpointInfo, LocalRoutingDecision } from '../../shared/local-llm/contracts'
import type { RunSpec } from '../../shared/runtime/contracts'
import type { ModelDelta, ModelInput, ProviderAdapter } from '../../shared/runtime/model'
import { OpenAIChatAdapter } from './openai-chat'

export type LocalEndpointResolver = (run: RunSpec) => Promise<LocalLlmEndpointInfo | null>

export interface LocalLlamaProviderOptions {
  resolveEndpoint: LocalEndpointResolver
  cloudFallback?: ProviderAdapter
  fetcher?: typeof fetch
  timeoutMs?: number
}

const DEFAULT_ROUTE_TIMEOUT_MS = 4000

/**
 * Parses a structured System Butler JSON routing output into a `LocalRoutingDecision`.
 * Outputs requesting `unknown`, malformed JSON, or missing tool names escalate to cloud.
 */
export function parseLocalRoutingOutput(rawText: string, latencyMs?: number): LocalRoutingDecision {
  const trimmed = rawText.trim()
  if (!trimmed) {
    return {
      outcome: 'escalated',
      engine: 'cloud',
      reason: 'empty_local_output',
      rawOutput: rawText,
      latencyMs
    }
  }

  const toolCallTagMatch = trimmed.match(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/i)
  const candidate = toolCallTagMatch ? toolCallTagMatch[1].trim() : trimmed
  const jsonMatch = candidate.match(/\{[\s\S]*\}/)
  if (!jsonMatch) {
    return {
      outcome: 'escalated',
      engine: 'cloud',
      reason: 'invalid_json',
      rawOutput: rawText,
      latencyMs
    }
  }

  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(jsonMatch[0]) as Record<string, unknown>
  } catch {
    return {
      outcome: 'escalated',
      engine: 'cloud',
      reason: 'invalid_json',
      rawOutput: rawText,
      latencyMs
    }
  }

  const toolName =
    typeof parsed.name === 'string'
      ? parsed.name.trim()
      : typeof parsed.tool === 'string'
        ? parsed.tool.trim()
        : typeof parsed.action === 'string'
          ? parsed.action.trim()
          : ''
  const confidence =
    typeof parsed.confidence === 'number' && Number.isFinite(parsed.confidence)
      ? parsed.confidence
      : undefined
  const rawArgs = parsed.arguments ?? parsed.args
  const toolArgs =
    rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
      ? (rawArgs as Record<string, unknown>)
      : undefined

  if (!toolName || toolName === 'unknown') {
    return {
      outcome: 'escalated',
      engine: 'cloud',
      reason: toolName === 'unknown' ? 'model_requested_escalation' : 'missing_tool',
      confidence,
      rawOutput: rawText,
      latencyMs
    }
  }

  if (confidence !== undefined && confidence < 0.55) {
    return {
      outcome: 'escalated',
      engine: 'cloud',
      reason: 'low_confidence',
      toolName,
      toolArgs,
      confidence,
      rawOutput: rawText,
      latencyMs
    }
  }

  if (toolName === 'ask_user') {
    return {
      outcome: 'ask_user',
      engine: 'local',
      reason: 'safety_gate_confirmation',
      toolName,
      toolArgs,
      confidence,
      rawOutput: rawText,
      latencyMs
    }
  }

  return {
    outcome: 'acted',
    engine: 'local',
    reason: 'matched_local_tool',
    toolName,
    toolArgs,
    confidence,
    rawOutput: rawText,
    latencyMs
  }
}

/**
 * Provider adapter backed by the local `llama-server` loopback endpoint.
 * Gracefully delegates to `cloudFallback` when no local model is running or when
 * the local call fails before emitting output.
 */
export class LocalLlamaProvider implements ProviderAdapter {
  private readonly resolveEndpoint: LocalEndpointResolver
  private readonly cloudFallback?: ProviderAdapter
  private readonly fetcher: typeof fetch
  private readonly timeoutMs: number

  constructor(options: LocalLlamaProviderOptions) {
    this.resolveEndpoint = options.resolveEndpoint
    this.cloudFallback = options.cloudFallback
    this.fetcher = options.fetcher ?? fetch
    this.timeoutMs = options.timeoutMs ?? DEFAULT_ROUTE_TIMEOUT_MS
  }

  async *stream(input: ModelInput): AsyncIterable<ModelDelta> {
    const endpoint = await this.resolveEndpoint(input.run)
    if (!endpoint) {
      if (this.cloudFallback) {
        yield* this.cloudFallback.stream(input)
        return
      }
      throw new Error('LOCAL_LLM_UNAVAILABLE')
    }

    const adapter = new OpenAIChatAdapter(
      async () => ({
        baseUrl: endpoint.baseUrl.endsWith('/v1')
          ? endpoint.baseUrl
          : `${endpoint.baseUrl.replace(/\/+$/, '')}/v1`,
        model: endpoint.modelId,
        apiKey: endpoint.token
      }),
      this.fetcher
    )

    let emittedAny = false
    try {
      for await (const delta of adapter.stream(input)) {
        emittedAny = true
        yield delta
      }
    } catch (error) {
      if (!emittedAny && this.cloudFallback) {
        yield* this.cloudFallback.stream(input)
        return
      }
      throw error
    }
  }

  async routeIntent(input: {
    run: RunSpec
    prompt: string
    signal?: AbortSignal
  }): Promise<LocalRoutingDecision> {
    const startedAt = Date.now()
    const endpoint = await this.resolveEndpoint(input.run)
    if (!endpoint) {
      return {
        outcome: this.cloudFallback ? 'escalated' : 'unavailable',
        engine: 'cloud',
        reason: 'local_model_not_running',
        latencyMs: Date.now() - startedAt
      }
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    const onExternalAbort = (): void => controller.abort()
    input.signal?.addEventListener('abort', onExternalAbort, { once: true })

    try {
      const base = endpoint.baseUrl.replace(/\/+$/, '')
      const url = base.endsWith('/v1') ? `${base}/chat/completions` : `${base}/v1/chat/completions`
      const response = await this.fetcher(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${endpoint.token}`
        },
        body: JSON.stringify({
          model: endpoint.modelId,
          temperature: 0,
          max_tokens: 256,
          cache_prompt: true,
          messages: [
            {
              role: 'system',
              content:
                'You are Ola System Butler router. Reply ONLY with JSON: {"tool":"<name>|ask_user|unknown","args":{},"confidence":0.0}'
            },
            { role: 'user', content: input.prompt }
          ]
        }),
        signal: controller.signal
      })

      if (!response.ok) {
        return {
          outcome: 'escalated',
          engine: 'cloud',
          reason: `local_http_${response.status}`,
          latencyMs: Date.now() - startedAt
        }
      }

      const payload = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>
      }
      const text = payload.choices?.[0]?.message?.content ?? ''
      return parseLocalRoutingOutput(text, Date.now() - startedAt)
    } catch (error) {
      const isTimeout = error instanceof Error && error.name === 'AbortError'
      return {
        outcome: 'escalated',
        engine: 'cloud',
        reason: isTimeout ? 'local_timeout' : 'local_error',
        latencyMs: Date.now() - startedAt
      }
    } finally {
      clearTimeout(timer)
      input.signal?.removeEventListener('abort', onExternalAbort)
    }
  }
}
