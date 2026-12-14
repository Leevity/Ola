import {
  builtinProviderPresets,
  normalizeModelKey,
  normalizeProviderBaseUrl,
  type ManagedModelConfig
} from '@renderer/stores/provider-store'
import {
  buildMoonshotCommonHeaders,
  isMoonshotProviderConfig
} from '@renderer/lib/auth/oauth'
import type {
  ProviderType,
  AIModelConfig,
  AIProvider,
  ReasoningEffortLevel
} from '@renderer/lib/api/types'
import { RESPONSES_IMAGE_GENERATION_DEFAULT_OPTION } from '@renderer/lib/api/responses-image-generation'
import { resolveProviderUserAgent } from '@renderer/lib/api/api-user-agent'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'

export const MODEL_ICON_OPTIONS = [
  'openai',
  'claude',
  'anthropic',
  'gemini',
  'deepseek',
  'qwen',
  'chatglm',
  'minimax',
  'kimi',
  'moonshot',
  'grok',
  'meta',
  'llama',
  'mistral',
  'baidu',
  'hunyuan',
  'nvidia',
  'stepfun',
  'doubao',
  'ollama',
  'siliconcloud',
  'mimo',
  'bigmodel'
] as const

export const REASONING_EFFORT_OPTIONS: ReasoningEffortLevel[] = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'max',
  'xhigh'
]

export const ALL_PROVIDER_FILTER = '__all__'
const CUSTOM_PROVIDER_KEY_PREFIX = 'provider:'
const BUILTIN_PROVIDER_KEY_PREFIX = 'builtin:'

export type ManagedModelProviderSource = {
  key: string
  name: string
  type: ProviderType
  builtinId?: string
  configured: boolean
  enabled?: boolean
}

export function toOptionalSelectValue<T extends string>(
  value?: T
): T | typeof RESPONSES_IMAGE_GENERATION_DEFAULT_OPTION {
  return value ?? RESPONSES_IMAGE_GENERATION_DEFAULT_OPTION
}

export function toModelConfig(model: ManagedModelConfig): AIModelConfig {
  const { normalizedKey, ...nextModel } = model
  void normalizedKey
  return nextModel
}

function normalizePositiveInteger(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.floor(value)
  }
  if (typeof value === 'string') {
    const parsed = Number(value.trim())
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.floor(parsed)
    }
  }
  return undefined
}

function readDiscoveredModelInteger(
  model: Record<string, unknown>,
  keys: string[]
): number | undefined {
  for (const key of keys) {
    const normalized = normalizePositiveInteger(model[key])
    if (normalized) return normalized
  }
  return undefined
}

function resolveBuiltinDiscoveredModelFallback(
  builtinId: string | undefined,
  modelId: string
): AIModelConfig | undefined {
  if (!builtinId) return undefined
  const builtinPreset = builtinProviderPresets.find((preset) => preset.builtinId === builtinId)
  if (!builtinPreset) return undefined
  const modelKey = normalizeModelKey(modelId)
  return builtinPreset.defaultModels.find((model) => normalizeModelKey(model.id) === modelKey)
}

function toDiscoveredModelConfig(
  rawModel: Record<string, unknown>,
  options: {
    builtinId?: string
    id?: string
    name?: string
  } = {}
): AIModelConfig | null {
  const idCandidate =
    options.id ??
    (typeof rawModel.id === 'string' && rawModel.id.trim()
      ? rawModel.id.trim()
      : typeof rawModel.slug === 'string' && rawModel.slug.trim()
        ? rawModel.slug.trim()
        : '')
  if (!idCandidate) return null

  const fallback = resolveBuiltinDiscoveredModelFallback(options.builtinId, idCandidate)
  const resolvedName =
    options.name?.trim() ||
    (typeof rawModel.name === 'string' && rawModel.name.trim()) ||
    (typeof rawModel.display_name === 'string' && rawModel.display_name.trim()) ||
    (typeof rawModel.displayName === 'string' && rawModel.displayName.trim()) ||
    fallback?.name ||
    idCandidate
  const contextLength =
    readDiscoveredModelInteger(rawModel, [
      'context_length',
      'contextLength',
      'max_context_length',
      'maxContextLength',
      'input_token_limit',
      'inputTokenLimit',
      'max_input_tokens',
      'maxInputTokens'
    ]) ?? fallback?.contextLength
  const maxOutputTokens =
    readDiscoveredModelInteger(rawModel, [
      'max_output_tokens',
      'maxOutputTokens',
      'output_token_limit',
      'outputTokenLimit',
      'max_completion_tokens',
      'maxCompletionTokens'
    ]) ?? fallback?.maxOutputTokens

  return {
    ...(fallback ?? {}),
    id: idCandidate,
    name: resolvedName,
    enabled: true,
    ...(contextLength ? { contextLength } : {}),
    ...(maxOutputTokens ? { maxOutputTokens } : {})
  }
}

function getProviderSourceKey(provider: Pick<AIProvider, 'id' | 'builtinId'>): string {
  return provider.builtinId
    ? `${BUILTIN_PROVIDER_KEY_PREFIX}${provider.builtinId}`
    : `${CUSTOM_PROVIDER_KEY_PREFIX}${provider.id}`
}

function addManagedModelProviderSource(
  index: Map<string, ManagedModelProviderSource[]>,
  modelId: string,
  source: ManagedModelProviderSource
): void {
  const modelKey = normalizeModelKey(modelId)
  const sources = index.get(modelKey) ?? []
  const existingIndex = sources.findIndex((item) => item.key === source.key)

  if (existingIndex >= 0) {
    const existing = sources[existingIndex]
    sources[existingIndex] = {
      ...existing,
      ...source,
      configured: existing.configured || source.configured,
      enabled: existing.enabled || source.enabled
    }
    index.set(modelKey, sources)
    return
  }

  index.set(modelKey, [...sources, source])
}

export function sortManagedModelProviderSources(
  sources: ManagedModelProviderSource[]
): ManagedModelProviderSource[] {
  return [...sources].sort((a, b) => {
    const rank = (source: ManagedModelProviderSource): number => {
      if (source.configured && source.enabled) return 0
      if (source.configured) return 1
      return 2
    }
    const rankCompare = rank(a) - rank(b)
    if (rankCompare !== 0) return rankCompare
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
  })
}

export function buildManagedModelProviderSourceIndex(
  providers: AIProvider[]
): Map<string, ManagedModelProviderSource[]> {
  const index = new Map<string, ManagedModelProviderSource[]>()

  for (const provider of providers) {
    const source: ManagedModelProviderSource = {
      key: getProviderSourceKey(provider),
      name: provider.name,
      type: provider.type,
      builtinId: provider.builtinId,
      configured: true,
      enabled: provider.enabled
    }

    for (const model of provider.models) {
      addManagedModelProviderSource(index, model.id, source)
    }
  }

  for (const preset of builtinProviderPresets) {
    const source: ManagedModelProviderSource = {
      key: `${BUILTIN_PROVIDER_KEY_PREFIX}${preset.builtinId}`,
      name: preset.name,
      type: preset.type,
      builtinId: preset.builtinId,
      configured: false
    }

    for (const model of preset.defaultModels) {
      addManagedModelProviderSource(index, model.id, source)
    }
  }

  for (const [modelKey, sources] of index) {
    index.set(modelKey, sortManagedModelProviderSources(sources))
  }

  return index
}

// --- Fetch models from provider API ---

export async function fetchModelsFromProvider(
  type: ProviderType,
  baseUrl: string,
  apiKey: string,
  builtinId?: string,
  useSystemProxy?: boolean,
  userAgent?: string,
  oauth?: AIProvider['oauth']
): Promise<AIModelConfig[]> {
  const useAnthropicCompatAuth = builtinId === 'longcat'
  const resolvedUserAgent = resolveProviderUserAgent(userAgent)

  if (builtinId === 'openrouter') {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    headers['User-Agent'] = resolvedUserAgent
    const result = (await ipcClient.invoke('api:request', {
      url: 'https://openrouter.ai/api/frontend/models/find',
      method: 'GET',
      headers,
      useSystemProxy
    })) as { statusCode?: number; body?: string; error?: string }
    if (result?.error) throw new Error(result.error)
    const data = JSON.parse(result.body ?? '{}')
    const models = data?.data?.models ?? data?.data ?? []
    return models
      .slice(0, 200)
      .map((model: Record<string, unknown>) => toDiscoveredModelConfig(model, { builtinId }))
      .filter((model): model is AIModelConfig => Boolean(model))
  }

  // For OpenAI-compatible providers: GET /v1/models
  if (type === 'openai-chat' || type === 'openai-responses') {
    const url = `${(baseUrl || 'https://api.openai.com').replace(/\/+$/, '')}/models`
    const headers: Record<string, string> = {
      'Content-Type': 'application/json'
    }
    if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`
    headers['User-Agent'] = resolvedUserAgent
    if (isMoonshotProviderConfig({ providerBuiltinId: builtinId, baseUrl })) {
      Object.assign(headers, await buildMoonshotCommonHeaders(oauth?.deviceId))
    }
    if (builtinId === 'copilot-oauth') {
      headers['Copilot-Integration-Id'] = 'vscode-chat'
      headers['editor-version'] = 'vscode/1.105.0'
      headers['editor-plugin-version'] = 'copilot-chat/0.26.7'
    }
    const result = (await ipcClient.invoke('api:request', {
      url,
      method: 'GET',
      headers,
      useSystemProxy
    })) as { statusCode?: number; body?: string; error?: string }
    if (result?.error) throw new Error(result.error)
    if (result?.statusCode && result.statusCode >= 400) {
      throw new Error(`HTTP ${result.statusCode}: ${result.body?.slice(0, 200)}`)
    }
    const data = JSON.parse(result.body ?? '{}')
    const models = data?.data ?? []
    return models
      .map((model: Record<string, unknown>) => toDiscoveredModelConfig(model, { builtinId }))
      .filter((model): model is AIModelConfig => Boolean(model))
  }

  if (type === 'anthropic') {
    const url = `${normalizeProviderBaseUrl(baseUrl || 'https://api.anthropic.com', type)}/v1/models`
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01'
    }
    if (apiKey) {
      if (useAnthropicCompatAuth) {
        headers['Authorization'] = `Bearer ${apiKey}`
        headers['x-api-key'] = apiKey
      } else {
        headers['x-api-key'] = apiKey
      }
    }
    headers['User-Agent'] = resolvedUserAgent
    const result = (await ipcClient.invoke('api:request', {
      url,
      method: 'GET',
      headers,
      useSystemProxy
    })) as { statusCode?: number; body?: string; error?: string }
    if (result?.error) throw new Error(result.error)
    if (result?.statusCode && result.statusCode >= 400) {
      throw new Error(`HTTP ${result.statusCode}: ${result.body?.slice(0, 200)}`)
    }
    const data = JSON.parse(result.body ?? '{}')
    const models = data?.data ?? []
    const discoveredModels = models
      .map((model: Record<string, unknown>) => toDiscoveredModelConfig(model, { builtinId }))
      .filter((model): model is AIModelConfig => Boolean(model))

    if (discoveredModels.length > 0) {
      return discoveredModels
    }
  }

  if (type === 'anthropic' && builtinId) {
    const builtinPreset = builtinProviderPresets.find((preset) => preset.builtinId === builtinId)
    if (builtinPreset?.defaultModels.length) {
      return builtinPreset.defaultModels.map((model) => ({ ...model }))
    }
  }
  return []
}

