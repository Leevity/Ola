import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const MODELS_DEV_API_URL = 'https://models.dev/api.json'

export type SyncedModelCategory = 'chat' | 'image' | 'video' | 'speech' | 'embedding'

export interface SyncedModelMetadata {
  contextLength?: number
  maxOutputTokens?: number
  supportsVision?: boolean
  supportsFunctionCall?: boolean
  supportsThinking?: boolean
  inputPricePerMillion?: number
  outputPricePerMillion?: number
}

export interface SyncedCatalogModel extends SyncedModelMetadata {
  id: string
  name: string
  vendor: string
  category?: SyncedModelCategory
}

export interface ModelCatalogSyncResult {
  success: boolean
  source: 'remote' | 'cache' | 'not-modified' | 'unavailable'
  updatedAt: number
  modelCount: number
  models: Record<string, SyncedModelMetadata>
  catalogEntries: SyncedCatalogModel[]
  error?: string
}

interface PersistedCatalogCache {
  etag?: string
  updatedAt: number
  models: Record<string, SyncedModelMetadata>
  catalogEntries?: SyncedCatalogModel[]
}

const USD_PRICE_VENDORS = new Set(['anthropic', 'openai', 'google', 'xai', 'mistral', 'groq'])

const FIRST_PARTY_VENDOR_MAP: Readonly<Record<string, string>> = {
  openai: 'openai',
  anthropic: 'anthropic',
  google: 'google',
  deepseek: 'deepseek',
  xai: 'xai',
  mistral: 'mistral',
  minimax: 'minimax',
  moonshotai: 'moonshot',
  'moonshotai-cn': 'moonshot',
  zhipuai: 'zhipu',
  alibaba: 'qwen',
  'alibaba-cn': 'qwen',
  xiaomi: 'xiaomi',
  meta: 'meta',
  cohere: 'cohere',
  groq: 'groq',
  volcengine: 'doubao',
  bytedance: 'doubao'
}

function defaultCachePath(): string {
  return join(homedir(), '.ola', 'model-catalog-cache.json')
}

function finitePositive(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

function extractModelMetadata(
  rawModel: Record<string, unknown>,
  adoptPrice: boolean
): SyncedModelMetadata {
  const limit =
    rawModel.limit && typeof rawModel.limit === 'object'
      ? (rawModel.limit as Record<string, unknown>)
      : undefined
  const modalities =
    rawModel.modalities && typeof rawModel.modalities === 'object'
      ? (rawModel.modalities as Record<string, unknown>)
      : undefined
  const inputModalities = Array.isArray(modalities?.input) ? modalities.input : []
  const cost =
    adoptPrice && rawModel.cost && typeof rawModel.cost === 'object'
      ? (rawModel.cost as Record<string, unknown>)
      : undefined

  const contextLength = finitePositive(limit?.context)
  const maxOutputTokens = finitePositive(limit?.output)
  const supportsVision =
    inputModalities.includes('image') || rawModel.attachment === true ? true : undefined
  const supportsFunctionCall =
    typeof rawModel.tool_call === 'boolean' ? rawModel.tool_call : undefined
  const supportsThinking =
    typeof rawModel.reasoning === 'boolean' ? rawModel.reasoning : undefined
  const inputPricePerMillion = finitePositive(cost?.input)
  const outputPricePerMillion = finitePositive(cost?.output)

  return {
    ...(contextLength ? { contextLength } : {}),
    ...(maxOutputTokens ? { maxOutputTokens } : {}),
    ...(supportsVision !== undefined ? { supportsVision } : {}),
    ...(supportsFunctionCall !== undefined ? { supportsFunctionCall } : {}),
    ...(supportsThinking !== undefined ? { supportsThinking } : {}),
    ...(inputPricePerMillion !== undefined ? { inputPricePerMillion } : {}),
    ...(outputPricePerMillion !== undefined ? { outputPricePerMillion } : {})
  }
}

function inferModelCategory(
  rawId: string,
  rawModel: Record<string, unknown>
): SyncedModelCategory {
  const id = rawId.trim().toLowerCase()
  const modalities =
    rawModel.modalities && typeof rawModel.modalities === 'object'
      ? (rawModel.modalities as Record<string, unknown>)
      : undefined
  const outputModalities = Array.isArray(modalities?.output)
    ? modalities.output.filter((item): item is string => typeof item === 'string')
    : []

  if (id.includes('embedding') || id.startsWith('text-embedding')) {
    return 'embedding'
  }
  if (
    (outputModalities.includes('video') && !outputModalities.includes('text')) ||
    /(^|[/\-_.])(sora|veo|seedance)([\-_.]|$)/.test(id)
  ) {
    return 'video'
  }
  if (
    (outputModalities.includes('image') && !outputModalities.includes('text')) ||
    /(^|[/\-_.])(dall-e|gpt-image|imagen|cogview)([\-_.]|$)/.test(id)
  ) {
    return 'image'
  }
  if (
    (outputModalities.includes('audio') && !outputModalities.includes('text')) ||
    /(^|[/\-_.])(whisper|transcribe|tts)([\-_.]|$)/.test(id)
  ) {
    return 'speech'
  }
  return 'chat'
}

/**
 * Parses the `https://models.dev/api.json` payload into a flat, lowercase-keyed
 * lookup table. Follows NextCoWork 3.0's currency safety rule: only adopts USD
 * pricing from first-party USD vendors so non-USD regional catalogs never get
 * mislabeled as USD.
 */
export function parseModelsDevCatalog(payload: unknown): Record<string, SyncedModelMetadata> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return {}
  const result: Record<string, SyncedModelMetadata> = {}

  for (const [vendorKey, vendorVal] of Object.entries(payload as Record<string, unknown>)) {
    if (!vendorVal || typeof vendorVal !== 'object' || Array.isArray(vendorVal)) continue
    const modelsObj = (vendorVal as { models?: unknown }).models
    if (!modelsObj || typeof modelsObj !== 'object' || Array.isArray(modelsObj)) continue
    const adoptPrice = USD_PRICE_VENDORS.has(vendorKey.toLowerCase())

    for (const [rawId, rawModel] of Object.entries(modelsObj as Record<string, unknown>)) {
      if (!rawModel || typeof rawModel !== 'object' || Array.isArray(rawModel)) continue
      const entry = extractModelMetadata(rawModel as Record<string, unknown>, adoptPrice)
      if (Object.keys(entry).length === 0) continue

      const normalizedId = rawId.trim().toLowerCase()
      if (!normalizedId) continue
      // Prefer first-party vendor entries over third-party aggregator aliases.
      if (!result[normalizedId] || adoptPrice) {
        result[normalizedId] = entry
      }
      const slashIndex = normalizedId.lastIndexOf('/')
      if (slashIndex > 0) {
        const bareId = normalizedId.slice(slashIndex + 1)
        if (bareId && (!result[bareId] || adoptPrice)) {
          result[bareId] = entry
        }
      }
    }
  }

  return result
}

/**
 * Parses first-party vendor models from `https://models.dev/api.json` into full
 * catalog entries (id, display name, normalized vendor, modality category, limits,
 * capabilities, and USD pricing where safe) so the renderer's global model catalog
 * can discover and add newly released models.
 */
export function parseModelsDevCatalogEntries(payload: unknown): SyncedCatalogModel[] {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return []
  const byKey = new Map<string, SyncedCatalogModel>()

  for (const [vendorKey, vendorVal] of Object.entries(payload as Record<string, unknown>)) {
    const normalizedVendor = FIRST_PARTY_VENDOR_MAP[vendorKey.toLowerCase()]
    if (!normalizedVendor) continue
    if (!vendorVal || typeof vendorVal !== 'object' || Array.isArray(vendorVal)) continue
    const modelsObj = (vendorVal as { models?: unknown }).models
    if (!modelsObj || typeof modelsObj !== 'object' || Array.isArray(modelsObj)) continue
    const adoptPrice = USD_PRICE_VENDORS.has(vendorKey.toLowerCase())

    for (const [rawId, rawModel] of Object.entries(modelsObj as Record<string, unknown>)) {
      if (!rawModel || typeof rawModel !== 'object' || Array.isArray(rawModel)) continue
      const model = rawModel as Record<string, unknown>
      if (model.status === 'deprecated') continue

      const cleanId = rawId.trim()
      if (!cleanId) continue
      const key = cleanId.toLowerCase()

      const metadata = extractModelMetadata(model, adoptPrice)
      const name =
        typeof model.name === 'string' && model.name.trim().length > 0
          ? model.name.trim()
          : cleanId
      const category = inferModelCategory(cleanId, model)

      const candidate: SyncedCatalogModel = {
        id: cleanId,
        name,
        vendor: normalizedVendor,
        ...(category !== 'chat' ? { category } : {}),
        ...metadata
      }

      if (!byKey.has(key) || adoptPrice) {
        byKey.set(key, candidate)
      }
    }
  }

  return Array.from(byKey.values())
}

async function readCache(cachePath: string): Promise<PersistedCatalogCache | null> {
  try {
    const raw = await readFile(cachePath, 'utf8')
    const parsed = JSON.parse(raw) as Partial<PersistedCatalogCache>
    if (
      parsed &&
      typeof parsed.updatedAt === 'number' &&
      parsed.models &&
      typeof parsed.models === 'object'
    ) {
      return {
        etag: typeof parsed.etag === 'string' ? parsed.etag : undefined,
        updatedAt: parsed.updatedAt,
        models: parsed.models,
        catalogEntries: Array.isArray(parsed.catalogEntries) ? parsed.catalogEntries : undefined
      }
    }
    return null
  } catch {
    return null
  }
}

export async function getCachedModelsDevCatalog(): Promise<Record<string, SyncedModelMetadata>> {
  return (await readCache(defaultCachePath()))?.models ?? {}
}

async function writeCache(cachePath: string, cache: PersistedCatalogCache): Promise<void> {
  try {
    await mkdir(dirname(cachePath), { recursive: true })
    await writeFile(cachePath, JSON.stringify(cache), 'utf8')
  } catch {
    // Non-fatal: cache write failures must not break model sync.
  }
}

export async function syncModelsDevCatalog(options?: {
  force?: boolean
  cachePath?: string
  fetchImpl?: typeof fetch
  url?: string
}): Promise<ModelCatalogSyncResult> {
  const cachePath = options?.cachePath ?? defaultCachePath()
  const fetchImpl = options?.fetchImpl ?? fetch
  const url = options?.url ?? MODELS_DEV_API_URL
  const cached = await readCache(cachePath)
  const hasCompleteCache = Boolean(
    cached && Array.isArray(cached.catalogEntries) && cached.catalogEntries.length > 0
  )

  // Reuse recent cache (< 6 hours) unless force refresh is requested or legacy cache lacks entries.
  if (
    !options?.force &&
    hasCompleteCache &&
    cached &&
    Date.now() - cached.updatedAt < 6 * 60 * 60 * 1000
  ) {
    return {
      success: true,
      source: 'cache',
      updatedAt: cached.updatedAt,
      modelCount: Object.keys(cached.models).length,
      models: cached.models,
      catalogEntries: cached.catalogEntries ?? []
    }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15_000)
  try {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': 'Ola-Desktop/1.0'
    }
    if (hasCompleteCache && cached?.etag) headers['If-None-Match'] = cached.etag
    const response = await fetchImpl(url, { headers, signal: controller.signal })
    if (response.status === 304 && cached) {
      const updatedAt = Date.now()
      await writeCache(cachePath, { ...cached, updatedAt })
      return {
        success: true,
        source: 'not-modified',
        updatedAt,
        modelCount: Object.keys(cached.models).length,
        models: cached.models,
        catalogEntries: cached.catalogEntries ?? []
      }
    }
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`)
    }
    const payload = (await response.json()) as unknown
    const models = parseModelsDevCatalog(payload)
    const catalogEntries = parseModelsDevCatalogEntries(payload)
    const updatedAt = Date.now()
    const etag = response.headers.get('etag') ?? undefined
    await writeCache(cachePath, { etag, updatedAt, models, catalogEntries })
    return {
      success: true,
      source: 'remote',
      updatedAt,
      modelCount: Object.keys(models).length,
      models,
      catalogEntries
    }
  } catch (error) {
    if (cached) {
      return {
        success: true,
        source: 'cache',
        updatedAt: cached.updatedAt,
        modelCount: Object.keys(cached.models).length,
        models: cached.models,
        catalogEntries: cached.catalogEntries ?? [],
        error: error instanceof Error ? error.message : String(error)
      }
    }
    return {
      success: false,
      source: 'unavailable',
      updatedAt: 0,
      modelCount: 0,
      models: {},
      catalogEntries: [],
      error: error instanceof Error ? error.message : String(error)
    }
  } finally {
    clearTimeout(timer)
  }
}
