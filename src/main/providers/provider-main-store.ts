import { createHash } from 'node:crypto'
import {
  PROVIDER_CONTRACT_VERSION,
  PROVIDER_STORE_KEY,
  type PersistedProviderState,
  type ProviderMirrorSnapshot,
  type SharedProviderRecord
} from '../../shared/provider-contract'
import { decodePersistedStoreState } from '../ipc/settings-handlers'
import { getProviderSecretStore } from './provider-secret-store'
import { resolveVideoRequestType } from '../../shared/seedance-video-endpoint'

let mirroredState: PersistedProviderState = { providers: [] }
let revision = revisionOf(mirroredState)

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, stableValue(item)])
  )
}

function revisionOf(value: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(stableValue(value)))
    .digest('hex')
}

function isProvider(value: unknown): value is SharedProviderRecord {
  if (!value || typeof value !== 'object') return false
  const provider = value as Partial<SharedProviderRecord>
  return (
    typeof provider.id === 'string' &&
    typeof provider.name === 'string' &&
    typeof provider.type === 'string' &&
    typeof provider.baseUrl === 'string' &&
    typeof provider.enabled === 'boolean' &&
    Array.isArray(provider.models)
  )
}

export function updateProviderMainMirror(key: string, raw: unknown): void {
  if (key !== PROVIDER_STORE_KEY) return
  const decoded = decodePersistedStoreState<PersistedProviderState>(raw)
  const providers = Array.isArray(decoded?.providers) ? decoded.providers.filter(isProvider) : []
  mirroredState = { ...(decoded ?? {}), providers }
  revision = revisionOf(mirroredState)
}

export function hydrateProviderMainMirror(config: Record<string, unknown>): void {
  updateProviderMainMirror(PROVIDER_STORE_KEY, config[PROVIDER_STORE_KEY])
}

export interface UpsertMainProviderInput {
  providerId?: string
  presetId?: string
  displayName: string
  protocol: string
  baseUrl: string
  modelId: string
  apiKey?: string
  setAsDefault?: boolean
  requiresApiKey?: boolean
}

/**
 * Safely creates or updates a provider record from System Butler:
 * - Hydrates `~/.ola/config.json` first when the in-memory mirror is empty so existing providers are never wiped.
 * - Matches built-in presets by `id` or `builtinId` so existing built-in providers are updated in place instead of duplicated.
 * - Persists through `setConfigValue(PROVIDER_STORE_KEY, ...)` so `ProviderSecretStore` encrypts credentials atomically with rollback,
 *   `~/.ola/config.json` stores only sanitized metadata (`apiKeyStored: true`), and the Main mirror refreshes immediately.
 * - Never returns plaintext `apiKey` to callers.
 */
export async function upsertMainProviderRecord(input: UpsertMainProviderInput): Promise<{
  provider: SharedProviderRecord
  activeProviderId?: string | null
  activeModelId?: string
}> {
  const { readConfig, setConfigValue } = await import('../ipc/secure-key-store')
  if (mirroredState.providers.length === 0) {
    await readConfig().catch(() => undefined)
  }

  const normalizedPresetId =
    input.presetId && input.presetId.trim() && input.presetId.trim() !== 'custom'
      ? input.presetId.trim().toLowerCase()
      : undefined
  const requestedId = input.providerId?.trim() || undefined

  const existingIndex = mirroredState.providers.findIndex(
    (p) =>
      (requestedId !== undefined && p.id === requestedId) ||
      (normalizedPresetId !== undefined &&
        (p.builtinId?.toLowerCase() === normalizedPresetId ||
          p.id.toLowerCase() === normalizedPresetId))
  )
  const existing = existingIndex >= 0 ? mirroredState.providers[existingIndex] : null
  const providerId = existing?.id ?? requestedId ?? normalizedPresetId ?? `custom-${Date.now()}`

  const modelId = input.modelId.trim()
  const baseUrl = input.baseUrl.trim().replace(/\/+$/, '')
  const displayName = input.displayName.trim()
  const apiKey = input.apiKey?.trim() ?? ''

  const existingModels = Array.isArray(existing?.models) ? existing!.models : []
  const hasModel = existingModels.some((m) => m && m.id === modelId)
  const nextModels = hasModel
    ? existingModels.map((m) => (m && m.id === modelId ? { ...m, enabled: true } : m))
    : [
        ...existingModels,
        {
          id: modelId,
          name: modelId,
          enabled: true
        }
      ]

  const nextProviderForPersist: SharedProviderRecord = {
    ...(existing ?? {}),
    id: providerId,
    name: displayName,
    type: input.protocol || existing?.type || 'openai-chat',
    baseUrl,
    enabled: true,
    apiKey: apiKey || existing?.apiKey || '',
    models: nextModels,
    ...(normalizedPresetId ? { builtinId: existing?.builtinId ?? normalizedPresetId } : {}),
    ...(input.requiresApiKey === false ? { requiresApiKey: false } : {}),
    authMode: existing?.authMode ?? 'apiKey'
  }

  const nextProviders =
    existingIndex >= 0
      ? mirroredState.providers.map((p, idx) =>
          idx === existingIndex ? nextProviderForPersist : p
        )
      : [...mirroredState.providers, nextProviderForPersist]

  const nextActiveProviderId = input.setAsDefault
    ? providerId
    : (mirroredState.activeProviderId ?? providerId)
  const nextActiveModelId = input.setAsDefault ? modelId : (mirroredState.activeModelId ?? modelId)

  const nextState: PersistedProviderState = {
    ...mirroredState,
    providers: nextProviders,
    activeProviderId: nextActiveProviderId,
    activeModelId: nextActiveModelId
  }

  const result = await setConfigValue(PROVIDER_STORE_KEY, { state: nextState, version: 0 })
  if (!result.success) {
    throw new Error(result.error || 'Failed to save provider configuration')
  }

  return {
    provider: { ...nextProviderForPersist, apiKey: '' },
    activeProviderId: nextActiveProviderId,
    activeModelId: nextActiveModelId
  }
}

export function getProviderMainMirrorSnapshot(): ProviderMirrorSnapshot {
  return {
    version: PROVIDER_CONTRACT_VERSION,
    revision,
    providerCount: mirroredState.providers.length,
    providers: mirroredState.providers.map((provider) => ({
      id: provider.id,
      name: provider.name,
      type: provider.type,
      baseUrl: provider.baseUrl,
      enabled: provider.enabled,
      modelIds: provider.models
        .map((model) => (model && typeof model.id === 'string' ? model.id : ''))
        .filter(Boolean),
      ...(provider.builtinId ? { builtinId: provider.builtinId } : {}),
      ...(provider.authMode ? { authMode: provider.authMode } : {}),
      hasSecret: typeof provider.apiKey === 'string' && provider.apiKey.length > 0
    })),
    activeProviderId: mirroredState.activeProviderId,
    activeModelId: mirroredState.activeModelId
  }
}

export function resolveMainProviderModel(
  providerId: string,
  modelId: string
): {
  provider: SharedProviderRecord
  model: SharedProviderRecord['models'][number]
} | null {
  const provider = mirroredState.providers.find(
    (candidate) => candidate.id === providerId && candidate.enabled
  )
  if (!provider) return null
  const model = provider.models.find(
    (candidate) => candidate.id === modelId && candidate.enabled !== false
  )
  return model ? { provider, model } : null
}

/**
 * Resolve a Main-owned secret. A legacy config value is accepted only as a
 * one-time migration input and is immediately copied into the encrypted Main
 * store; it is never returned as an ongoing runtime fallback.
 */
export async function resolveMainProviderSecret(
  providerId: string,
  legacyApiKey?: string
): Promise<string> {
  const secure = await getProviderSecretStore().get(providerId)
  if (secure) return secure
  const legacy = legacyApiKey?.trim() ?? ''
  if (!legacy) return ''
  try {
    await getProviderSecretStore().set(providerId, legacy)
    return (await getProviderSecretStore().get(providerId)) || ''
  } catch {
    // Fail closed if the encrypted store is unavailable. Do not return the
    // legacy value to a runtime request after a failed migration.
    return ''
  }
}

export interface MainProviderRuntimeAuth {
  apiKey?: string
  bearerToken?: string
  accountId?: string
  copilotApiUrl?: string
}

const FORBIDDEN_CUSTOM_HEADER_NAMES =
  /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-goog-api-key|host|content-length)$/i
const VALID_CUSTOM_HEADER_NAME = /^[A-Za-z0-9_-]{1,128}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function readTrimmedString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed : undefined
}

function isSafeHeaderValue(value: string): boolean {
  if (value.length > 4096) return false
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code < 32 || code === 127) return false
  }
  return true
}

function collectSafeHeaders(target: Record<string, string>, raw: unknown): void {
  if (!isRecord(raw)) return
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== 'string') continue
    const trimmedKey = key.trim()
    if (!VALID_CUSTOM_HEADER_NAME.test(trimmedKey)) continue
    if (FORBIDDEN_CUSTOM_HEADER_NAMES.test(trimmedKey)) continue
    if (!isSafeHeaderValue(value)) continue
    target[trimmedKey] = value
  }
}

/**
 * Resolves Main-owned runtime credentials for API-key, OAuth, and channel-backed
 * providers without exposing secrets to the renderer or run records.
 */
export async function resolveMainProviderRuntimeAuth(
  provider: SharedProviderRecord
): Promise<MainProviderRuntimeAuth> {
  const store = getProviderSecretStore()
  let parsedBundle: Record<string, unknown> | null = null
  if (typeof store.getAuthBundle === 'function') {
    const rawBundle = await store.getAuthBundle(provider.id)
    if (rawBundle) {
      try {
        const parsed: unknown = JSON.parse(rawBundle)
        if (isRecord(parsed)) parsedBundle = parsed
      } catch {
        parsedBundle = null
      }
    }
  }

  const oauthRecord = isRecord(parsedBundle?.oauth)
    ? parsedBundle.oauth
    : isRecord(provider.oauth)
      ? provider.oauth
      : null
  const channelRecord = isRecord(parsedBundle?.channel)
    ? parsedBundle.channel
    : isRecord(provider.channel)
      ? provider.channel
      : null
  const authMode = provider.authMode ?? 'apiKey'

  if (authMode === 'oauth' && oauthRecord) {
    const copilotToken = readTrimmedString(oauthRecord.copilotAccessToken)
    const accessToken = readTrimmedString(oauthRecord.accessToken)
    const accountId = readTrimmedString(oauthRecord.accountId)
    const copilotApiUrl = readTrimmedString(oauthRecord.copilotApiUrl)
    const bearerToken =
      provider.builtinId === 'copilot-oauth'
        ? (copilotToken ?? accessToken)
        : (accessToken ?? copilotToken)
    return {
      ...(bearerToken ? { bearerToken } : {}),
      ...(accountId ? { accountId } : {}),
      ...(copilotApiUrl ? { copilotApiUrl } : {})
    }
  }

  if (authMode === 'channel' && channelRecord) {
    const bearerToken = readTrimmedString(channelRecord.accessToken)
    return {
      ...(bearerToken ? { bearerToken } : {})
    }
  }

  const secret = await resolveMainProviderSecret(provider.id, provider.apiKey)
  return {
    ...(secret ? { apiKey: secret } : {})
  }
}

/**
 * Builds Main-owned non-secret headers for a local model request from the
 * persisted provider/model mirror (User-Agent, requestOverrides.headers, and
 * OAuth account header when present).
 */
export function resolveMainProviderRuntimeHeaders(
  provider: SharedProviderRecord,
  model: SharedProviderRecord['models'][number],
  options: { accountId?: string; userAgent?: string } = {}
): Record<string, string> | undefined {
  const headers: Record<string, string> = {}
  const userAgent = readTrimmedString(options.userAgent ?? provider.userAgent)
  if (userAgent && isSafeHeaderValue(userAgent)) {
    headers['User-Agent'] = userAgent
  }
  const providerOverrides = isRecord(provider.requestOverrides)
    ? provider.requestOverrides.headers
    : undefined
  const modelOverrides = isRecord(model.requestOverrides)
    ? model.requestOverrides.headers
    : undefined
  collectSafeHeaders(headers, providerOverrides)
  collectSafeHeaders(headers, modelOverrides)
  const accountId = readTrimmedString(options.accountId)
  if (accountId && isSafeHeaderValue(accountId)) {
    headers['Chatgpt-Account-Id'] = accountId
  }
  return Object.keys(headers).length > 0 ? headers : undefined
}

/** Resolves the configured fast model (falling back to the active main chat model or any enabled model). */
export function resolveMainFastProviderModel(): {
  provider: SharedProviderRecord
  model: SharedProviderRecord['models'][number]
} | null {
  const fastProviderId =
    typeof mirroredState.activeFastProviderId === 'string' &&
    mirroredState.activeFastProviderId.trim()
      ? mirroredState.activeFastProviderId
      : undefined
  const fastModelId =
    typeof mirroredState.activeFastModelId === 'string' && mirroredState.activeFastModelId.trim()
      ? mirroredState.activeFastModelId
      : undefined
  if (fastProviderId && fastModelId) {
    const fastResolved = resolveMainProviderModel(fastProviderId, fastModelId)
    if (fastResolved) return fastResolved
  }

  const activeProviderId =
    typeof mirroredState.activeProviderId === 'string' && mirroredState.activeProviderId.trim()
      ? mirroredState.activeProviderId
      : undefined
  const activeModelId =
    typeof mirroredState.activeModelId === 'string' && mirroredState.activeModelId.trim()
      ? mirroredState.activeModelId
      : undefined
  if (activeProviderId && activeModelId) {
    const activeResolved = resolveMainProviderModel(activeProviderId, activeModelId)
    if (activeResolved) return activeResolved
  }

  for (const provider of mirroredState.providers) {
    if (!provider.enabled) continue
    const model = provider.models.find((candidate) => candidate.enabled !== false)
    if (model) return { provider, model }
  }
  return null
}

/** Resolves the separately configured image model without borrowing the chat model. */
export function resolveMainImageProviderModel(): {
  provider: SharedProviderRecord
  model: SharedProviderRecord['models'][number]
} | null {
  const imageProviderId =
    typeof mirroredState.activeImageProviderId === 'string'
      ? mirroredState.activeImageProviderId
      : undefined
  const imageModelId =
    typeof mirroredState.activeImageModelId === 'string'
      ? mirroredState.activeImageModelId
      : undefined
  if (!imageProviderId || !imageModelId) return null
  return resolveMainProviderModel(imageProviderId, imageModelId)
}

export async function listMainProviderModels(requestType: string): Promise<
  Array<{
    providerId: string
    providerName: string
    modelId: string
  }>
> {
  const candidates = mirroredState.providers.filter((provider) => provider.enabled)
  const configured = await Promise.all(
    candidates.map(async (provider) => ({
      provider,
      secret: await resolveMainProviderSecret(provider.id, provider.apiKey)
    }))
  )
  return configured.flatMap(({ provider, secret }) => {
    if (!secret) return []
    return provider.models
      .filter(
        (model) =>
          model.enabled !== false &&
          (requestType === 'seedance-video'
            ? resolveVideoRequestType({
                modelId: model.id,
                modelType: model.type,
                providerType: provider.type
              })
            : (model.type ?? provider.type)) === requestType
      )
      .map((model) => ({
        providerId: provider.id,
        providerName: provider.name,
        modelId: model.id
      }))
  })
}
