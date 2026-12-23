/**
 * Seedance video endpoint resolution.
 *
 * Official Volcengine Ark serves the native task API under `/api/v3`, so a base URL of
 * `https://ark.cn-beijing.volces.com/api/v3` maps to `.../api/v3/contents/generations/tasks`.
 *
 * OpenAI-compatible aggregators (e.g. New API gateways) expose the same native Ark task API at the
 * host root `/api/v3/contents/generations/tasks` (also mirrored under `/doubao/api/v3/...`), while
 * their OpenAI-style base URL ends in `/v1`. Appending `/contents/generations/tasks` to a `/v1`
 * base produces `/v1/contents/generations/tasks`, which such gateways reject with
 * `Invalid URL (POST /v1/contents/generations/tasks)`.
 */
export function seedanceTaskCollectionUrls(baseUrl: string): string[] {
  const normalized = baseUrl
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/(chat\/completions|responses)$/i, '')
    .replace(/\/contents\/generations\/tasks$/i, '')
  if (!normalized) throw new Error('Video provider base URL is required')
  const url = new URL(normalized)
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '::1'].includes(url.hostname))
  ) {
    throw new Error('Video provider API must use HTTPS')
  }
  if (/\/api\/v3$/i.test(normalized) || /\/doubao$/i.test(normalized)) {
    return [`${normalized}/contents/generations/tasks`]
  }
  if (/\/v1$/i.test(normalized)) {
    const root = normalized.replace(/\/v1$/i, '')
    return [
      `${root}/api/v3/contents/generations/tasks`,
      `${root}/doubao/api/v3/contents/generations/tasks`
    ]
  }
  return [
    `${normalized}/contents/generations/tasks`,
    `${normalized}/api/v3/contents/generations/tasks`
  ]
}

/** True when a failed response means "this route does not exist", so the next candidate may be tried. */
export function isMissingRouteResponse(status: number, bodyText: string): boolean {
  if (status === 404 || status === 405) return true
  return /invalid url/i.test(bodyText)
}

const SEEDANCE_MODEL_PATTERN = /(^|[/\-_.])seedance([-_.]|$)/i

/** Known Seedance video model ids, e.g. `doubao-seedance-2.0`, `bytedance/seedance-2.5`. */
export function isSeedanceVideoModelId(modelId: string | undefined | null): boolean {
  if (!modelId) return false
  return SEEDANCE_MODEL_PATTERN.test(modelId.trim())
}

/**
 * Effective request protocol for video capability checks. An explicit per-model protocol override
 * always wins; otherwise Seedance model ids pulled from an OpenAI-compatible provider are treated
 * as `seedance-video` so users do not have to set the override by hand.
 */
export function resolveVideoRequestType(options: {
  modelId: string
  modelType?: string
  providerType?: string
}): string | undefined {
  if (options.modelType) return options.modelType
  if (
    isSeedanceVideoModelId(options.modelId) &&
    (!options.providerType || options.providerType === 'openai-chat')
  ) {
    return 'seedance-video'
  }
  return options.providerType
}
