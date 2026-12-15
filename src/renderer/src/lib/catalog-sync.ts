export type CatalogModelCategory = 'chat' | 'image' | 'video' | 'speech' | 'embedding'

export interface RemoteCatalogModel {
  id: string
  name: string
  enabled: boolean
  category?: CatalogModelCategory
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
  category?: CatalogModelCategory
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
  updatedModels: number
}

export interface CatalogMetadataUpdate {
  providerId: string
  builtinId: string
  providerName: string
  modelId: string
  modelName: string
  changes: string[]
  remote: RemoteCatalogModel
}

export interface CatalogNewModelItem {
  /** Stable selection key: `<builtinId>::<normalizedModelId>` */
  key: string
  providerId: string
  builtinId: string
  providerName: string
  model: RemoteCatalogModel
}

export interface CatalogSyncPreview {
  newProviders: RemoteCatalogProvider[]
  newModels: CatalogNewModelItem[]
  metadataUpdates: CatalogMetadataUpdate[]
}

export interface CatalogSyncSelection {
  /** Set of `builtinId`s for new providers to add. */
  selectedProviderIds?: ReadonlySet<string>
  /** Set of `<builtinId>::<normalizedModelId>` keys for new models to add. */
  selectedModelKeys?: ReadonlySet<string>
  /** Whether to apply protocol/capability/limit metadata updates to existing models. Default true. */
  applyMetadataUpdates?: boolean
}

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '')
}

export function catalogModelSelectionKey(builtinId: string, modelId: string): string {
  return `${builtinId.trim().toLowerCase()}::${modelId.trim().toLowerCase()}`
}

function toMergeableModel(remote: RemoteCatalogModel, icon: string): MergeableModel {
  return {
    id: remote.id,
    name: remote.name,
    enabled: remote.enabled,
    icon,
    ...(remote.category ? { category: remote.category } : {}),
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
 * Computes human-readable metadata diffs between a local model and a remote
 * catalog entry (protocol, context limits, capabilities, pricing).
 * Never touches `enabled` or user credentials.
 */
function diffModelMetadata(local: MergeableModel, remote: RemoteCatalogModel): string[] {
  const changes: string[] = []
  if (remote.type && remote.type !== local.type) {
    changes.push(`协议 → ${remote.type}`)
  }
  if (remote.contextLength && remote.contextLength !== local.contextLength) {
    changes.push(`上下文 → ${Math.round(remote.contextLength / 1024)}K`)
  }
  if (remote.maxOutputTokens && remote.maxOutputTokens !== local.maxOutputTokens) {
    changes.push(`最大输出 → ${Math.round(remote.maxOutputTokens / 1024)}K`)
  }
  if (remote.supportsVision === true && local.supportsVision !== true) {
    changes.push('支持视觉')
  }
  if (remote.supportsFunctionCall === true && local.supportsFunctionCall === false) {
    changes.push('支持工具调用')
  }
  if (remote.supportsThinking === true && local.supportsThinking !== true) {
    changes.push('支持深度思考')
  }
  if (remote.inputPrice !== undefined && remote.inputPrice !== local.inputPrice) {
    changes.push(`输入价格 → $${remote.inputPrice}`)
  }
  if (remote.outputPrice !== undefined && remote.outputPrice !== local.outputPrice) {
    changes.push(`输出价格 → $${remote.outputPrice}`)
  }
  return changes
}

function applyModelMetadata(local: MergeableModel, remote: RemoteCatalogModel): MergeableModel {
  return {
    ...local,
    ...(remote.type ? { type: remote.type } : {}),
    ...(remote.contextLength ? { contextLength: remote.contextLength } : {}),
    ...(remote.maxOutputTokens ? { maxOutputTokens: remote.maxOutputTokens } : {}),
    ...(remote.supportsVision === true ? { supportsVision: true } : {}),
    ...(remote.supportsFunctionCall === true ? { supportsFunctionCall: true } : {}),
    ...(remote.supportsThinking === true ? { supportsThinking: true } : {}),
    ...(remote.inputPrice !== undefined ? { inputPrice: remote.inputPrice } : {}),
    ...(remote.outputPrice !== undefined ? { outputPrice: remote.outputPrice } : {})
  }
}

/**
 * Extracts all models from remote catalog providers as standalone managed-model
 * entries so the local model catalog library stays up to date with server
 * protocol & capability adaptations without dumping unwanted models into
 * individual providers.
 */
export function extractRemoteCatalogManagedModels(
  remoteProviders: RemoteCatalogProvider[]
): MergeableModel[] {
  const byKey = new Map<string, MergeableModel>()
  for (const provider of remoteProviders) {
    for (const rm of provider.defaultModels) {
      const key = rm.id.trim().toLowerCase()
      if (!key) continue
      const candidate = toMergeableModel(rm, provider.builtinId)
      const prev = byKey.get(key)
      if (!prev) {
        byKey.set(key, candidate)
      } else {
        byKey.set(key, applyModelMetadata(prev, rm))
      }
    }
  }
  return Array.from(byKey.values())
}

/**
 * Builds a NextCoWork-style preview of what a remote catalog sync can update
 * or add, so users can selectively import only the models they actually need.
 */
export function buildRemoteCatalogSyncPreview<T extends MergeableProvider>(
  localProviders: T[],
  remoteProviders: RemoteCatalogProvider[]
): CatalogSyncPreview {
  const byBuiltin = new Map<string, T>()
  for (const p of localProviders) {
    const bid = p.builtinId?.trim()
    if (bid) byBuiltin.set(bid, p)
  }

  const newProviders: RemoteCatalogProvider[] = []
  const newModels: CatalogNewModelItem[] = []
  const metadataUpdates: CatalogMetadataUpdate[] = []

  for (const remote of remoteProviders) {
    const local = byBuiltin.get(remote.builtinId)
    if (!local) {
      newProviders.push(remote)
      continue
    }

    const localByKey = new Map<string, MergeableModel>()
    for (const m of local.models) {
      localByKey.set(m.id.trim().toLowerCase(), m)
    }

    const seenRemote = new Set<string>()
    for (const rm of remote.defaultModels) {
      const key = rm.id.trim().toLowerCase()
      if (!key || seenRemote.has(key)) continue
      seenRemote.add(key)
      const existing = localByKey.get(key)
      if (!existing) {
        newModels.push({
          key: catalogModelSelectionKey(remote.builtinId, rm.id),
          providerId: local.id,
          builtinId: remote.builtinId,
          providerName: local.name || remote.name,
          model: rm
        })
      } else {
        const changes = diffModelMetadata(existing, rm)
        if (changes.length > 0) {
          metadataUpdates.push({
            providerId: local.id,
            builtinId: remote.builtinId,
            providerName: local.name || remote.name,
            modelId: existing.id,
            modelName: existing.name || rm.name || existing.id,
            changes,
            remote: rm
          })
        }
      }
    }
  }

  return { newProviders, newModels, metadataUpdates }
}

/**
 * Selectively applies remote catalog sync results:
 * - Preserves user API keys, custom baseUrls, OAuth credentials, enabled toggles, and custom models.
 * - Updates protocol & capability metadata for existing models when `applyMetadataUpdates !== false`.
 * - Adds ONLY user-selected new models and new providers.
 */
export function applySelectedRemoteCatalogSync<T extends MergeableProvider>(
  localProviders: T[],
  remoteProviders: RemoteCatalogProvider[],
  selection: CatalogSyncSelection
): CatalogMergeResult<T> {
  const applyMeta = selection.applyMetadataUpdates !== false
  const selectedProviders = selection.selectedProviderIds ?? new Set<string>()
  const selectedModels = selection.selectedModelKeys ?? new Set<string>()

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
  let updatedModels = 0

  for (const remote of remoteProviders) {
    const idx = byBuiltin.get(remote.builtinId)
    if (idx !== undefined) {
      const target = next[idx]
      const indexByKey = new Map<string, number>()
      for (let i = 0; i < target.models.length; i++) {
        indexByKey.set(target.models[i].id.trim().toLowerCase(), i)
      }
      const appended: MergeableModel[] = []
      for (const rm of remote.defaultModels) {
        const key = rm.id.trim().toLowerCase()
        const existingIdx = indexByKey.get(key)
        if (existingIdx !== undefined) {
          if (applyMeta && diffModelMetadata(target.models[existingIdx], rm).length > 0) {
            target.models[existingIdx] = applyModelMetadata(target.models[existingIdx], rm)
            updatedModels++
          }
        } else if (selectedModels.has(catalogModelSelectionKey(remote.builtinId, rm.id))) {
          indexByKey.set(key, target.models.length + appended.length)
          appended.push(toMergeableModel(rm, remote.builtinId))
          addedModels++
        }
      }
      if (appended.length > 0) {
        target.models = [...target.models, ...appended]
      }
      if (!target.homepage && remote.homepage) target.homepage = remote.homepage
      if (!target.apiKeyUrl && remote.apiKeyUrl) target.apiKeyUrl = remote.apiKeyUrl
    } else if (selectedProviders.has(remote.builtinId)) {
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

  return { providers: next, addedProviders, addedModels, updatedModels }
}

/**
 * Losslessly merges all remote catalog providers/models into the local provider store:
 * - Preserves user API keys, custom baseUrls, OAuth credentials, enabled toggles, and custom models.
 * - Updates metadata/protocol on existing models and appends new models/providers.
 */
export function mergeRemoteCatalogIntoProviders<T extends MergeableProvider>(
  localProviders: T[],
  remoteProviders: RemoteCatalogProvider[]
): CatalogMergeResult<T> {
  const allProviderIds = new Set(remoteProviders.map((p) => p.builtinId))
  const allModelKeys = new Set<string>()
  for (const p of remoteProviders) {
    for (const m of p.defaultModels) {
      allModelKeys.add(catalogModelSelectionKey(p.builtinId, m.id))
    }
  }
  return applySelectedRemoteCatalogSync(localProviders, remoteProviders, {
    selectedProviderIds: allProviderIds,
    selectedModelKeys: allModelKeys,
    applyMetadataUpdates: true
  })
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

export interface SyncedModelsDevEntry {
  id: string
  name: string
  vendor: string
  category?: CatalogModelCategory
  contextLength?: number
  maxOutputTokens?: number
  supportsVision?: boolean
  supportsFunctionCall?: boolean
  supportsThinking?: boolean
  inputPricePerMillion?: number
  outputPricePerMillion?: number
}

export interface ModelsDevSyncResponse {
  success: boolean
  source: 'remote' | 'cache' | 'not-modified' | 'unavailable'
  updatedAt: number
  modelCount: number
  models: Record<string, unknown>
  catalogEntries?: SyncedModelsDevEntry[]
  error?: string
}

const VENDOR_TO_BUILTIN_PROVIDER: Readonly<
  Record<
    string,
    { builtinId: string; name: string; type: string; defaultBaseUrl: string; icon: string }
  >
> = {
  openai: {
    builtinId: 'openai',
    name: 'OpenAI',
    type: 'openai-chat',
    defaultBaseUrl: 'https://api.openai.com/v1',
    icon: 'openai'
  },
  anthropic: {
    builtinId: 'anthropic',
    name: 'Anthropic',
    type: 'anthropic',
    defaultBaseUrl: 'https://api.anthropic.com',
    icon: 'anthropic'
  },
  google: {
    builtinId: 'google',
    name: 'Google Gemini',
    type: 'gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    icon: 'google'
  },
  deepseek: {
    builtinId: 'deepseek',
    name: 'DeepSeek',
    type: 'openai-chat',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    icon: 'deepseek'
  },
  qwen: {
    builtinId: 'qwen',
    name: '通义千问',
    type: 'openai-chat',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    icon: 'qwen'
  },
  zhipu: {
    builtinId: 'bigmodel',
    name: '智谱 BigModel',
    type: 'openai-chat',
    defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    icon: 'bigmodel'
  },
  moonshot: {
    builtinId: 'moonshot',
    name: 'Moonshot Kimi',
    type: 'openai-chat',
    defaultBaseUrl: 'https://api.moonshot.cn/v1',
    icon: 'moonshot'
  },
  minimax: {
    builtinId: 'minimax',
    name: 'MiniMax',
    type: 'openai-chat',
    defaultBaseUrl: 'https://api.minimax.chat/v1',
    icon: 'minimax'
  },
  doubao: {
    builtinId: 'volcengine',
    name: '火山方舟',
    type: 'openai-chat',
    defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    icon: 'volcengine'
  },
  xai: {
    builtinId: 'xai',
    name: 'xAI',
    type: 'openai-chat',
    defaultBaseUrl: 'https://api.x.ai/v1',
    icon: 'xai'
  },
  xiaomi: {
    builtinId: 'xiaomi',
    name: '小米 MiMo',
    type: 'openai-chat',
    defaultBaseUrl: 'https://api.xiaomimimo.com/v1',
    icon: 'xiaomi'
  }
}

function inferProtocolForModelsDevEntry(entry: SyncedModelsDevEntry): string | undefined {
  const id = entry.id.trim().toLowerCase()
  if (entry.category === 'image' && entry.vendor === 'openai') {
    return 'openai-images'
  }
  if (entry.vendor === 'anthropic') return 'anthropic'
  if (entry.vendor === 'google') return 'gemini'
  if (entry.vendor === 'openai') {
    if (/^(gpt-[56]|o[34]\b|codex)/.test(id)) {
      return 'openai-responses'
    }
    return 'openai-chat'
  }
  return 'openai-chat'
}

/**
 * Converts live `models.dev` catalog entries into managed model configs ready
 * for `useProviderStore.getState().syncManagedModelsFromCatalog(...)`.
 */
export function convertModelsDevEntriesToManagedModels(
  entries: readonly SyncedModelsDevEntry[]
): MergeableModel[] {
  const byKey = new Map<string, MergeableModel>()
  for (const entry of entries) {
    const id = entry.id.trim()
    const key = id.toLowerCase()
    if (!key || byKey.has(key)) continue
    const vendorMeta = VENDOR_TO_BUILTIN_PROVIDER[entry.vendor]
    const protocol = inferProtocolForModelsDevEntry(entry)
    byKey.set(key, {
      id,
      name: entry.name.trim() || id,
      enabled: true,
      ...(vendorMeta ? { icon: vendorMeta.icon } : {}),
      ...(entry.category && entry.category !== 'chat' ? { category: entry.category } : {}),
      ...(protocol ? { type: protocol } : {}),
      ...(entry.contextLength ? { contextLength: entry.contextLength } : {}),
      ...(entry.maxOutputTokens ? { maxOutputTokens: entry.maxOutputTokens } : {}),
      ...(entry.supportsVision !== undefined ? { supportsVision: entry.supportsVision } : {}),
      ...(entry.supportsFunctionCall !== undefined
        ? { supportsFunctionCall: entry.supportsFunctionCall }
        : {}),
      ...(entry.supportsThinking !== undefined ? { supportsThinking: entry.supportsThinking } : {}),
      ...(entry.inputPricePerMillion !== undefined
        ? { inputPrice: entry.inputPricePerMillion }
        : {}),
      ...(entry.outputPricePerMillion !== undefined
        ? { outputPrice: entry.outputPricePerMillion }
        : {})
    })
  }
  return Array.from(byKey.values())
}

/**
 * Groups first-party `models.dev` entries into `RemoteCatalogProvider` shells
 * matching Ola's built-in provider IDs so selective provider sync can offer
 * newly released models (e.g. latest OpenAI/Anthropic/Gemini models).
 */
export function convertModelsDevEntriesToRemoteProviders(
  entries: readonly SyncedModelsDevEntry[]
): RemoteCatalogProvider[] {
  const grouped = new Map<string, RemoteCatalogProvider>()
  for (const entry of entries) {
    const meta = VENDOR_TO_BUILTIN_PROVIDER[entry.vendor]
    if (!meta) continue
    let provider = grouped.get(meta.builtinId)
    if (!provider) {
      provider = {
        builtinId: meta.builtinId,
        name: meta.name,
        type: meta.type,
        defaultBaseUrl: meta.defaultBaseUrl,
        defaultModels: []
      }
      grouped.set(meta.builtinId, provider)
    }
    const protocol = inferProtocolForModelsDevEntry(entry)
    provider.defaultModels.push({
      id: entry.id.trim(),
      name: entry.name.trim() || entry.id.trim(),
      enabled: false,
      ...(entry.category && entry.category !== 'chat' ? { category: entry.category } : {}),
      ...(protocol ? { type: protocol } : {}),
      ...(entry.contextLength ? { contextLength: entry.contextLength } : {}),
      ...(entry.maxOutputTokens ? { maxOutputTokens: entry.maxOutputTokens } : {}),
      ...(entry.supportsVision !== undefined ? { supportsVision: entry.supportsVision } : {}),
      ...(entry.supportsFunctionCall !== undefined
        ? { supportsFunctionCall: entry.supportsFunctionCall }
        : {}),
      ...(entry.supportsThinking !== undefined ? { supportsThinking: entry.supportsThinking } : {}),
      ...(entry.inputPricePerMillion !== undefined
        ? { inputPrice: entry.inputPricePerMillion }
        : {}),
      ...(entry.outputPricePerMillion !== undefined
        ? { outputPrice: entry.outputPricePerMillion }
        : {})
    })
  }
  return Array.from(grouped.values())
}

/**
 * Merges base catalog providers (e.g. from `models.dev`) with priority remote
 * providers (e.g. from Ola-admin). Priority providers win on duplicate model IDs.
 */
export function mergeRemoteCatalogProviderLists(
  baseProviders: readonly RemoteCatalogProvider[],
  priorityProviders: readonly RemoteCatalogProvider[]
): RemoteCatalogProvider[] {
  const byBuiltin = new Map<string, RemoteCatalogProvider>()

  const upsert = (provider: RemoteCatalogProvider, overwriteModel: boolean): void => {
    const existing = byBuiltin.get(provider.builtinId)
    if (!existing) {
      byBuiltin.set(provider.builtinId, {
        ...provider,
        defaultModels: provider.defaultModels.map((m) => ({ ...m }))
      })
      return
    }
    const modelIdxByKey = new Map(
      existing.defaultModels.map((m, idx) => [m.id.trim().toLowerCase(), idx] as const)
    )
    for (const model of provider.defaultModels) {
      const key = model.id.trim().toLowerCase()
      if (!key) continue
      const idx = modelIdxByKey.get(key)
      if (idx === undefined) {
        modelIdxByKey.set(key, existing.defaultModels.length)
        existing.defaultModels.push({ ...model })
      } else if (overwriteModel) {
        existing.defaultModels[idx] = { ...existing.defaultModels[idx], ...model }
      }
    }
    if (overwriteModel) {
      if (provider.homepage) existing.homepage = provider.homepage
      if (provider.apiKeyUrl) existing.apiKeyUrl = provider.apiKeyUrl
      if (provider.defaultBaseUrl) existing.defaultBaseUrl = provider.defaultBaseUrl
    }
  }

  for (const p of baseProviders) upsert(p, false)
  for (const p of priorityProviders) upsert(p, true)

  return Array.from(byBuiltin.values())
}
