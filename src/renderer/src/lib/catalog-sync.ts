export interface RemoteCatalogModel {
  id: string
  name: string
  enabled: boolean
  type?: string
  contextLength?: number
  maxOutputTokens?: number
  supportsVision?: boolean
  supportsFunctionCall?: boolean
  supportsThinking?: boolean
  inputPrice?: number
  outputPrice?: number
}

export interface RemoteCatalogProvider {
  builtinId: string
  name: string
  type: string
  defaultBaseUrl: string
  homepage?: string
  apiKeyUrl?: string
  supportsOAuth?: boolean
  defaultModels: RemoteCatalogModel[]
  updatedAt?: string
}

export interface RemoteCatalogResponse {
  notModified: boolean
  version?: number
  etag?: string
  updatedAt?: string
  providers: RemoteCatalogProvider[]
}

export interface RemoteAnnouncement {
  id: string
  title: string
  body: string
  action?: 'sync_catalog' | 'none'
  catalogVersion?: number
  createdBy: string
  createdAt: string
  active: boolean
  read: boolean
}

export interface CatalogFeedbackPayload {
  kind: 'provider' | 'model'
  providerName: string
  baseUrl?: string
  protocol?: string
  modelIds: string[]
  notes?: string
}

export interface MergeableModel {
  id: string
  name: string
  enabled: boolean
  icon?: string
  type?: string
  contextLength?: number
  maxOutputTokens?: number
  supportsVision?: boolean
  supportsFunctionCall?: boolean
  supportsThinking?: boolean
  inputPrice?: number
  outputPrice?: number
}

export interface MergeableProvider {
  id: string
  builtinId?: string
  name: string
  type: string
  apiKey: string
  baseUrl: string
  enabled: boolean
  models: MergeableModel[]
  homepage?: string
  apiKeyUrl?: string
}

export interface CatalogMergeResult<T extends MergeableProvider> {
  providers: T[]
  addedProviders: number
  addedModels: number
}

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '')
}

function toMergeableModel(remote: RemoteCatalogModel, icon: string): MergeableModel {
  return {
    id: remote.id,
    name: remote.name,
    enabled: remote.enabled,
    icon,
    ...(remote.type ? { type: remote.type } : {}),
    ...(remote.contextLength ? { contextLength: remote.contextLength } : {}),
    ...(remote.maxOutputTokens ? { maxOutputTokens: remote.maxOutputTokens } : {}),
    ...(remote.supportsVision !== undefined ? { supportsVision: remote.supportsVision } : {}),
    ...(remote.supportsFunctionCall !== undefined
      ? { supportsFunctionCall: remote.supportsFunctionCall }
      : {}),
    ...(remote.supportsThinking !== undefined ? { supportsThinking: remote.supportsThinking } : {}),
    ...(remote.inputPrice !== undefined ? { inputPrice: remote.inputPrice } : {}),
    ...(remote.outputPrice !== undefined ? { outputPrice: remote.outputPrice } : {})
  }
}

/**
 * Losslessly merges remote catalog providers/models into the local provider store:
 * - Preserves user API keys, custom baseUrls, OAuth credentials, enabled toggles, and custom models.
 * - Appends new models for existing builtinId providers and appends new builtin providers (disabled by default).
 */
export function mergeRemoteCatalogIntoProviders<T extends MergeableProvider>(
  localProviders: T[],
  remoteProviders: RemoteCatalogProvider[]
): CatalogMergeResult<T> {
  const next = localProviders.map((p) => ({
    ...p,
    models: p.models.map((m) => ({ ...m }))
  }))
  const byBuiltin = new Map<string, number>()
  for (let i = 0; i < next.length; i++) {
    const bid = next[i].builtinId?.trim()
    if (bid) byBuiltin.set(bid, i)
  }

  let addedProviders = 0
  let addedModels = 0

  for (const remote of remoteProviders) {
    const idx = byBuiltin.get(remote.builtinId)
    if (idx !== undefined) {
      const target = next[idx]
      const existingKeys = new Set(target.models.map((m) => m.id.trim().toLowerCase()))
      const appended: MergeableModel[] = []
      for (const rm of remote.defaultModels) {
        const key = rm.id.trim().toLowerCase()
        if (!existingKeys.has(key)) {
          existingKeys.add(key)
          appended.push(toMergeableModel(rm, remote.builtinId))
          addedModels++
        }
      }
      if (appended.length > 0) {
        target.models = [...target.models, ...appended]
      }
      if (!target.homepage && remote.homepage) target.homepage = remote.homepage
      if (!target.apiKeyUrl && remote.apiKeyUrl) target.apiKeyUrl = remote.apiKeyUrl
    } else {
      const created = {
        id: `builtin-${remote.builtinId}`,
        builtinId: remote.builtinId,
        name: remote.name,
        type: remote.type,
        apiKey: '',
        baseUrl: remote.defaultBaseUrl,
        enabled: false,
        homepage: remote.homepage,
        apiKeyUrl: remote.apiKeyUrl,
        models: remote.defaultModels.map((rm) => toMergeableModel(rm, remote.builtinId))
      } as T
      next.push(created)
      byBuiltin.set(remote.builtinId, next.length - 1)
      addedProviders++
      addedModels += created.models.length
    }
  }

  return { providers: next, addedProviders, addedModels }
}

export async function fetchRemoteCatalog(
  apiBaseUrl: string,
  etag?: string,
  fetcher: typeof fetch = fetch
): Promise<RemoteCatalogResponse> {
  const headers = new Headers()
  if (etag) headers.set('If-None-Match', etag)
  const response = await fetcher(`${normalizeBaseUrl(apiBaseUrl)}/api/catalog/providers`, {
    method: 'GET',
    headers
  })
  if (response.status === 304) {
    return { notModified: true, etag, providers: [] }
  }
  if (!response.ok) {
    throw new Error(`Catalog fetch failed (${response.status})`)
  }
  const data = (await response.json()) as {
    version?: number
    updatedAt?: string
    providers?: RemoteCatalogProvider[]
  }
  return {
    notModified: false,
    version: data.version,
    etag: response.headers.get('ETag') ?? (data.version ? `"v${data.version}"` : undefined),
    updatedAt: data.updatedAt,
    providers: data.providers ?? []
  }
}

export async function submitCatalogFeedback(
  apiBaseUrl: string,
  accessToken: string,
  payload: CatalogFeedbackPayload,
  fetcher: typeof fetch = fetch
): Promise<void> {
  const response = await fetcher(`${normalizeBaseUrl(apiBaseUrl)}/api/catalog/requests`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${accessToken}`
    },
    body: JSON.stringify(payload)
  })
  if (!response.ok) {
    const err = (await response.json().catch(() => ({}))) as { error?: string }
    throw new Error(err.error || `Feedback submission failed (${response.status})`)
  }
}

export async function fetchRemoteAnnouncements(
  apiBaseUrl: string,
  accessToken: string,
  fetcher: typeof fetch = fetch
): Promise<{ announcements: RemoteAnnouncement[]; unreadCount: number }> {
  const response = await fetcher(`${normalizeBaseUrl(apiBaseUrl)}/api/announcements`, {
    method: 'GET',
    headers: { authorization: `Bearer ${accessToken}` }
  })
  if (!response.ok) {
    throw new Error(`Announcements fetch failed (${response.status})`)
  }
  return (await response.json()) as {
    announcements: RemoteAnnouncement[]
    unreadCount: number
  }
}

export async function markRemoteAnnouncementRead(
  apiBaseUrl: string,
  accessToken: string,
  id: string,
  fetcher: typeof fetch = fetch
): Promise<void> {
  await fetcher(
    `${normalizeBaseUrl(apiBaseUrl)}/api/announcements/${encodeURIComponent(id)}/read`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${accessToken}` }
    }
  )
}
