const OPENAI_RESPONSES_HOST_PATTERN = /(^|\.)openai\.com$|(^|\.)openai\.azure\.com$/i
const GPT5_OR_GPT6_PATTERN = /^gpt-(?:5|6)(?:[.\-_]|$)/i
const GPT6_PATTERN = /^gpt-6(?:[.\-_]|$)/i
const GPT5_RESPONSES_PREFERRED_PATTERN = /^gpt-5(?:\.\d+|-(?:codex|pro|chat)|$)/i

function bareModelName(modelId?: string): string {
  if (!modelId) return ''
  const trimmed = modelId.trim()
  return trimmed.split('/').pop() ?? trimmed
}

export function isGpt5Or6Model(modelId?: string): boolean {
  return GPT5_OR_GPT6_PATTERN.test(bareModelName(modelId))
}

function isOpenAiOrAzureHost(baseUrl?: string): boolean {
  if (!baseUrl) return false
  try {
    const parsed = new URL(baseUrl.trim())
    return OPENAI_RESPONSES_HOST_PATTERN.test(parsed.hostname)
  } catch {
    return false
  }
}

export function isOpenAiResponsesCapableProvider(options: {
  providerBuiltinId?: string
  baseUrl?: string
}): boolean {
  if (
    options.providerBuiltinId === 'openai' ||
    options.providerBuiltinId === 'azure-openai' ||
    options.providerBuiltinId === 'codex-oauth'
  ) {
    return true
  }
  return isOpenAiOrAzureHost(options.baseUrl)
}

/**
 * Resolves the effective OpenAI request protocol for a model.
 *
 * Precedence (aligned with NextCoWork):
 * 1. Explicit per-model `modelType` override always wins.
 * 2. Provider-level `providerType` (e.g. toggled via "Use Responses API").
 * 3. Safe fallback: when a model inherits `openai-chat` from an official
 *    OpenAI / Azure OpenAI provider without an explicit per-model override,
 *    upgrade GPT-5/6 models to `openai-responses` because `/v1/chat/completions`
 *    rejects function tools + `reasoning_effort` on those models.
 */
export function resolveOpenAiModelProtocol<T extends string>(options: {
  modelId?: string
  modelType?: T
  providerType: T
  providerBuiltinId?: string
  baseUrl?: string
  category?: string
}): T | 'openai-responses' {
  if (options.modelType) {
    return options.modelType
  }
  const effectiveType = options.providerType
  if (options.category === 'image' || options.category === 'speech') {
    return effectiveType
  }
  if (effectiveType !== 'openai-chat') {
    return effectiveType
  }
  if (!isOpenAiResponsesCapableProvider(options)) {
    return effectiveType
  }
  const bare = bareModelName(options.modelId)
  if (GPT6_PATTERN.test(bare) || GPT5_RESPONSES_PREFERRED_PATTERN.test(bare)) {
    return 'openai-responses'
  }
  return effectiveType
}

/**
 * Computes the actual request endpoint URL that will be sent for a given
 * provider baseUrl and protocol type (for UI preview, similar to NextCoWork's
 * `previewUrl`).
 */
export function previewProviderRequestUrl(
  baseUrl: string | undefined,
  requestType: string
): string {
  const defaultBase =
    requestType === 'anthropic'
      ? 'https://api.anthropic.com'
      : requestType === 'gemini'
        ? 'https://generativelanguage.googleapis.com/v1beta'
        : requestType === 'seedance-video'
          ? 'https://ark.cn-beijing.volces.com/api/v3'
          : 'https://api.openai.com/v1'

  const trimmed = (baseUrl?.trim() || defaultBase).replace(/\/+$/, '')

  if (requestType === 'anthropic') {
    const root = trimmed.replace(/\/v1(?:\/messages)?$/i, '')
    return `${root}/v1/messages`
  }
  if (requestType === 'openai-responses') {
    if (/\/responses$/i.test(trimmed)) return trimmed
    return `${trimmed}/responses`
  }
  if (requestType === 'openai-chat') {
    if (/\/chat\/completions$/i.test(trimmed)) return trimmed
    return `${trimmed}/chat/completions`
  }
  if (requestType === 'gemini' || requestType === 'vertex-ai') {
    const root = trimmed.replace(/\/openai$/i, '')
    return `${root}/models/{model}:streamGenerateContent`
  }
  if (requestType === 'seedance-video') {
    const root = trimmed.replace(/\/(chat\/completions|responses)$/i, '')
    return `${root}/contents/generations/tasks`
  }
  return trimmed
}
