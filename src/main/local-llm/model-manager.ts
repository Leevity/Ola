/**
 * Local LLM model manager:
 * - Probes hardware (RAM, CPU, free disk, rough VRAM hint) and recommends a model tier.
 * - Fetches `/api/local-models/manifest` from the configured Ola host first, with disk cache
 *   and bundled `models-manifest.json` fallback when offline or unreachable.
 * - Filters catalog models by `toolContractVersion` compatibility and detects SHA-256 updates
 *   for already-installed models (`updateAvailable: true`).
 * - Downloads or atomically updates models with multi-source fallback, HTTP Range resume,
 *   SHA-256 verification, and atomic rename into `~/.ola/models/<model-id>.gguf`.
 * - Supports importing an external `.gguf` file and deleting/uninstalling models.
 */

import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import {
  computeDownloadPercent,
  hasRemoteModelUpdate,
  isToolContractCompatible,
  LOCAL_LLM_SUPPORTED_TOOL_CONTRACTS,
  LOCAL_LLM_TOOL_CONTRACT_VERSION,
  recommendLocalModelTier,
  resolveLocalModelCategory,
  resolveLocalModelProfile,
  shouldUseRouterTemplate,
  validateLocalModelManifest,
  type HardwareProbeResult,
  type InstalledLocalModel,
  type LocalModelDownloadProgress,
  type LocalModelListItem,
  type LocalModelManifest,
  type LocalModelManifestEntry,
  type LocalModelProfile
} from '../../shared/local-llm/contracts'
import bundledManifest from '../../shared/local-llm/models-manifest.json'
import { createLogger } from '../../shared/logger'
import { olaDataRoot } from '../lib/ola-data-root'

const log = createLogger('local-llm:model-manager')

const INSTALLED_REGISTRY_FILE = 'registry.json'
const MANIFEST_CACHE_FILE = 'manifest-cache.json'
const DEFAULT_MANIFEST_CACHE_TTL_MS = 60 * 1000
const DEFAULT_MANIFEST_FETCH_TIMEOUT_MS = 5 * 1000
const SAFE_MODEL_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,127}$/
const HEX_SHA256_RE = /^[a-fA-F0-9]{64}$/

export interface ModelManagerOptions {
  modelsDir?: string
  manifestOverride?: LocalModelManifest
  manifestUrl?: string | (() => string)
  hostBaseUrl?: string | (() => string)
  supportedToolContracts?: readonly string[]
  manifestCacheTtlMs?: number
  fetchFn?: typeof fetch
  probeDiskFreeBytesFn?: (dir: string) => number
}

interface InstalledRegistry {
  activeModelId: string | null
  models: Record<string, InstalledLocalModel>
}

export async function computeFileSha256(filePath: string): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = fs.createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

function defaultFreeDiskBytes(dir: string): number {
  try {
    fs.mkdirSync(dir, { recursive: true })
    const statfs = fs.statfsSync(dir)
    return statfs.bavail * statfs.bsize
  } catch {
    return 0
  }
}

function sanitizeModelId(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/\.gguf$/i, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (!SAFE_MODEL_ID_RE.test(cleaned)) {
    throw new Error(`Invalid model id: ${raw}`)
  }
  return cleaned
}

function resolveMaybeRelativeUrl(rawUrl: string, hostBaseUrl?: string): string {
  const trimmed = rawUrl.trim()
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  if (trimmed.startsWith('/') && hostBaseUrl) {
    return `${hostBaseUrl.replace(/\/+$/, '')}${trimmed}`
  }
  return trimmed
}

export class LocalModelManager extends EventEmitter {
  readonly modelsDir: string
  readonly supportedToolContracts: readonly string[]
  private readonly fetchFn: typeof fetch
  private readonly probeDiskFreeBytesFn: (dir: string) => number
  private readonly manifestUrlProvider?: string | (() => string)
  private readonly hostBaseUrlProvider?: string | (() => string)
  private readonly manifestCacheTtlMs: number
  private readonly manifestOverridden: boolean
  private manifest: LocalModelManifest
  private lastManifestFetchAt = 0
  private inflightManifestFetch: Promise<LocalModelManifest> | null = null
  private activeAbort: AbortController | null = null
  private currentDownload: LocalModelDownloadProgress | null = null
  private registryCache: InstalledRegistry | null = null

  constructor(options: ModelManagerOptions = {}) {
    super()
    this.modelsDir = options.modelsDir ?? path.join(olaDataRoot(), 'models')
    this.supportedToolContracts =
      options.supportedToolContracts ?? LOCAL_LLM_SUPPORTED_TOOL_CONTRACTS
    this.fetchFn = options.fetchFn ?? fetch
    this.probeDiskFreeBytesFn = options.probeDiskFreeBytesFn ?? defaultFreeDiskBytes
    this.manifestUrlProvider = options.manifestUrl
    this.hostBaseUrlProvider = options.hostBaseUrl
    this.manifestCacheTtlMs = options.manifestCacheTtlMs ?? DEFAULT_MANIFEST_CACHE_TTL_MS
    this.manifestOverridden = Boolean(options.manifestOverride)

    if (options.manifestOverride) {
      this.manifest = options.manifestOverride
    } else {
      const cached = this.loadCachedManifest()
      if (cached) {
        this.manifest = cached
      } else {
        this.manifest = this.getBundledManifest()
      }
    }
  }

  private getBundledManifest(): LocalModelManifest {
    const validated = validateLocalModelManifest(bundledManifest, {
      allowPlaceholderSha: true
    })
    return validated.ok && validated.manifest
      ? validated.manifest
      : { schemaVersion: 1, toolContractVersion: LOCAL_LLM_TOOL_CONTRACT_VERSION, models: [] }
  }

  /**
   * Preserves bundled general-edge catalog models when a remote/cached manifest
   * only lists Ola-native models, while allowing remote entries with matching IDs
   * to take precedence.
   */
  private mergeWithBundledGeneralModels(manifest: LocalModelManifest): LocalModelManifest {
    const existingIds = new Set(manifest.models.map((m) => m.id))
    const bundledCompatible = this.filterCompatibleModels(this.getBundledManifest())
    const extraGeneral = bundledCompatible.filter(
      (entry) => !existingIds.has(entry.id) && resolveLocalModelCategory(entry) === 'general-edge'
    )
    if (extraGeneral.length === 0) return manifest
    return {
      ...manifest,
      models: [...manifest.models, ...extraGeneral]
    }
  }

  private resolveHostBaseUrl(): string | undefined {
    const raw =
      typeof this.hostBaseUrlProvider === 'function'
        ? this.hostBaseUrlProvider()
        : this.hostBaseUrlProvider
    if (raw && raw.trim()) return raw.trim().replace(/\/+$/, '')
    const manifestUrl = this.resolveManifestUrl()
    if (!manifestUrl) return undefined
    try {
      return new URL(manifestUrl).origin
    } catch {
      return undefined
    }
  }

  private resolveManifestUrl(): string | undefined {
    if (typeof this.manifestUrlProvider === 'function') {
      const value = this.manifestUrlProvider().trim()
      return value || undefined
    }
    if (typeof this.manifestUrlProvider === 'string' && this.manifestUrlProvider.trim()) {
      return this.manifestUrlProvider.trim()
    }
    const base =
      typeof this.hostBaseUrlProvider === 'function'
        ? this.hostBaseUrlProvider().trim()
        : this.hostBaseUrlProvider?.trim()
    if (base) {
      return `${base.replace(/\/+$/, '')}/api/local-models/manifest`
    }
    return undefined
  }

  private get manifestCachePath(): string {
    return path.join(this.modelsDir, MANIFEST_CACHE_FILE)
  }

  private loadCachedManifest(): LocalModelManifest | null {
    try {
      if (!fs.existsSync(this.manifestCachePath)) return null
      const raw = JSON.parse(fs.readFileSync(this.manifestCachePath, 'utf8'))
      const validated = validateLocalModelManifest(raw)
      if (!validated.ok || !validated.manifest) return null
      const compatibleModels = this.filterCompatibleModels(validated.manifest)
      if (compatibleModels.length === 0) return null
      return this.mergeWithBundledGeneralModels({
        ...validated.manifest,
        models: compatibleModels
      })
    } catch {
      return null
    }
  }

  private saveCachedManifest(manifest: LocalModelManifest): void {
    try {
      fs.mkdirSync(this.modelsDir, { recursive: true })
      const tmp = `${this.manifestCachePath}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(manifest, null, 2), 'utf8')
      fs.renameSync(tmp, this.manifestCachePath)
    } catch (err) {
      log.warn('Failed to persist remote local-models manifest cache', { err })
    }
  }

  private filterCompatibleModels(manifest: LocalModelManifest): LocalModelManifestEntry[] {
    const hostBase = this.resolveHostBaseUrl()
    return manifest.models
      .filter((entry) => {
        const contract = entry.toolContractVersion ?? manifest.toolContractVersion
        return isToolContractCompatible(contract, this.supportedToolContracts)
      })
      .map((entry) => ({
        ...entry,
        toolContractVersion: entry.toolContractVersion ?? manifest.toolContractVersion,
        urls: entry.urls.map((u) => resolveMaybeRelativeUrl(u, hostBase))
      }))
  }

  /**
   * Refreshes the model catalog from the configured Ola host (`/api/local-models/manifest`),
   * filtering entries by `toolContractVersion` compatibility. Falls back silently to the
   * last cached or bundled manifest when offline or when the host has no compatible models.
   */
  async refreshManifest(force = false): Promise<LocalModelManifest> {
    if (this.manifestOverridden) return this.manifest
    const manifestUrl = this.resolveManifestUrl()
    if (!manifestUrl) return this.manifest

    const now = Date.now()
    if (
      !force &&
      this.lastManifestFetchAt > 0 &&
      now - this.lastManifestFetchAt < this.manifestCacheTtlMs
    ) {
      return this.manifest
    }
    if (this.inflightManifestFetch) {
      return await this.inflightManifestFetch
    }

    let pending: Promise<LocalModelManifest> | null = null
    pending = (async (): Promise<LocalModelManifest> => {
      try {
        const res = await this.fetchFn(manifestUrl, {
          method: 'GET',
          headers: { accept: 'application/json' },
          signal: AbortSignal.timeout(DEFAULT_MANIFEST_FETCH_TIMEOUT_MS)
        })
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`)
        }
        const raw = (await res.json()) as unknown
        const validated = validateLocalModelManifest(raw)
        if (!validated.ok || !validated.manifest) {
          log.warn('Remote local-models manifest failed validation; keeping current manifest', {
            errors: validated.errors
          })
          return this.manifest
        }
        const compatibleModels = this.filterCompatibleModels(validated.manifest)
        if (compatibleModels.length === 0) {
          log.info(
            'Remote local-models manifest has no compatible models; keeping current manifest',
            {
              supportedToolContracts: this.supportedToolContracts
            }
          )
          return this.manifest
        }
        const nextManifest = this.mergeWithBundledGeneralModels({
          schemaVersion: validated.manifest.schemaVersion,
          toolContractVersion: validated.manifest.toolContractVersion,
          models: compatibleModels
        })
        this.manifest = nextManifest
        this.lastManifestFetchAt = Date.now()
        this.saveCachedManifest(nextManifest)
        return this.manifest
      } catch (err) {
        log.warn('Failed to refresh remote local-models manifest; using fallback', {
          manifestUrl,
          error: err instanceof Error ? err.message : String(err)
        })
        return this.manifest
      } finally {
        if (this.inflightManifestFetch === pending) {
          this.inflightManifestFetch = null
        }
      }
    })()

    this.inflightManifestFetch = pending
    return await pending
  }

  getManifest(): LocalModelManifest {
    return this.manifest
  }

  getDownloadProgress(): LocalModelDownloadProgress | null {
    return this.currentDownload ? { ...this.currentDownload } : null
  }

  private get registryPath(): string {
    return path.join(this.modelsDir, INSTALLED_REGISTRY_FILE)
  }

  private loadRegistry(): InstalledRegistry {
    if (this.registryCache) return this.registryCache
    try {
      if (fs.existsSync(this.registryPath)) {
        const parsed = JSON.parse(
          fs.readFileSync(this.registryPath, 'utf8')
        ) as Partial<InstalledRegistry>
        if (parsed && typeof parsed === 'object') {
          this.registryCache = {
            activeModelId: typeof parsed.activeModelId === 'string' ? parsed.activeModelId : null,
            models: parsed.models && typeof parsed.models === 'object' ? parsed.models : {}
          }
          return this.registryCache
        }
      }
    } catch (err) {
      log.warn('Failed to load local model registry; starting empty', { err })
    }
    this.registryCache = { activeModelId: null, models: {} }
    return this.registryCache
  }

  private saveRegistry(registry: InstalledRegistry): void {
    fs.mkdirSync(this.modelsDir, { recursive: true })
    this.registryCache = registry
    const tmp = `${this.registryPath}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(registry, null, 2), 'utf8')
    fs.renameSync(tmp, this.registryPath)
  }

  private emitDownload(progress: LocalModelDownloadProgress): void {
    this.currentDownload = progress
    this.emit('download-progress', { ...progress })
  }

  probeHardware(): HardwareProbeResult {
    const cpus = os.cpus()
    const totalRamGB = Math.round((os.totalmem() / 1024 ** 3) * 10) / 10
    const freeRamGB = Math.round((os.freemem() / 1024 ** 3) * 10) / 10
    const availableDiskGB =
      Math.round((this.probeDiskFreeBytesFn(this.modelsDir) / 1024 ** 3) * 10) / 10
    const isAppleSilicon = process.platform === 'darwin' && process.arch === 'arm64'
    const vramGB = isAppleSilicon ? Math.round(totalRamGB * 0.65 * 10) / 10 : 0
    const gpuName = isAppleSilicon ? 'Apple Silicon (Unified Memory / Metal)' : undefined

    const compatibleModels = this.filterCompatibleModels(this.manifest)
    const rec = recommendLocalModelTier({
      totalRamGB,
      vramGB,
      availableDiskGB,
      models: compatibleModels
    })

    return {
      platform: process.platform,
      arch: process.arch,
      cpuModel: cpus[0]?.model ?? 'Unknown CPU',
      cpuCores: cpus.length,
      totalRamGB,
      freeRamGB,
      availableDiskGB,
      gpuName,
      vramGB,
      recommendedTier: rec.tier,
      recommendedModelId: rec.modelId,
      reason: rec.reason
    }
  }

  getActiveModelId(): string | null {
    const registry = this.loadRegistry()
    if (registry.activeModelId && registry.models[registry.activeModelId]) {
      return registry.activeModelId
    }
    return null
  }

  getInstalledModel(modelId: string): InstalledLocalModel | null {
    const registry = this.loadRegistry()
    const record = registry.models[modelId]
    if (!record) return null
    if (!fs.existsSync(record.filePath)) return null
    return record
  }

  setActiveModel(modelId: string): InstalledLocalModel {
    const installed = this.getInstalledModel(modelId)
    if (!installed) {
      throw new Error(`Model is not installed: ${modelId}`)
    }
    const registry = this.loadRegistry()
    registry.activeModelId = modelId
    this.saveRegistry(registry)
    return installed
  }

  listModels(): LocalModelListItem[] {
    const registry = this.loadRegistry()
    const activeId = this.getActiveModelId()
    const items: LocalModelListItem[] = []
    const seen = new Set<string>()
    const compatibleCatalog = this.filterCompatibleModels(this.manifest)

    for (const entry of compatibleCatalog) {
      if (!entry.supportedPlatforms.includes('desktop')) continue
      seen.add(entry.id)
      const installed = registry.models[entry.id]
      const exists = Boolean(installed && fs.existsSync(installed.filePath))
      const updateAvailable = exists && hasRemoteModelUpdate(installed?.sha256, entry.sha256)
      const installedCompatible = exists
        ? isToolContractCompatible(installed?.toolContractVersion, this.supportedToolContracts)
        : true
      items.push({
        ...entry,
        modelProfile: resolveLocalModelProfile(installed ?? entry),
        category: resolveLocalModelCategory(installed ?? entry),
        useRouterTemplate: shouldUseRouterTemplate(installed ?? entry),
        installed: exists,
        active: exists && activeId === entry.id,
        source: installed?.source ?? 'catalog',
        localPath: exists ? installed?.filePath : undefined,
        installedSizeBytes: exists ? installed?.sizeBytes : undefined,
        installedAt: exists ? installed?.installedAt : undefined,
        installedSha256: exists ? installed?.sha256 : undefined,
        installedToolContractVersion: exists ? installed?.toolContractVersion : undefined,
        updateAvailable,
        compatible: installedCompatible
      })
    }

    for (const installed of Object.values(registry.models)) {
      if (seen.has(installed.id)) continue
      const exists = fs.existsSync(installed.filePath)
      if (!exists) continue
      items.push({
        id: installed.id,
        displayName: installed.displayName,
        tier: installed.tier,
        quant: installed.quant,
        ...(installed.toolContractVersion
          ? { toolContractVersion: installed.toolContractVersion }
          : {}),
        modelProfile: resolveLocalModelProfile(installed),
        category: resolveLocalModelCategory(installed),
        useRouterTemplate: shouldUseRouterTemplate(installed),
        ...(installed.description ? { description: installed.description } : {}),
        ...(installed.capabilities ? { capabilities: installed.capabilities } : {}),
        sizeBytes: installed.sizeBytes,
        sha256: installed.sha256 ?? '',
        minRamGB: 0,
        minVramGB: 0,
        supportedPlatforms: ['desktop'],
        urls: [],
        contextLength: installed.contextLength,
        installed: true,
        active: activeId === installed.id,
        source: installed.source,
        localPath: installed.filePath,
        installedSizeBytes: installed.sizeBytes,
        installedAt: installed.installedAt,
        installedSha256: installed.sha256,
        installedToolContractVersion: installed.toolContractVersion,
        updateAvailable: false,
        compatible: isToolContractCompatible(
          installed.toolContractVersion,
          this.supportedToolContracts
        )
      })
    }

    return items
  }

  cancelDownload(): boolean {
    if (!this.activeAbort) return false
    this.activeAbort.abort()
    this.activeAbort = null
    if (this.currentDownload && this.currentDownload.phase !== 'completed') {
      this.emitDownload({
        ...this.currentDownload,
        phase: 'cancelled',
        speedBytesPerSec: 0,
        updatedAt: Date.now()
      })
    }
    return true
  }

  async downloadModel(modelId: string): Promise<InstalledLocalModel> {
    await this.refreshManifest(false)
    const compatibleCatalog = this.filterCompatibleModels(this.manifest)
    const entry = compatibleCatalog.find((m) => m.id === modelId)
    if (!entry) {
      throw new Error(`Unknown or incompatible model id in manifest: ${modelId}`)
    }
    if (this.activeAbort) {
      throw new Error('Another local model download is already in progress.')
    }

    fs.mkdirSync(this.modelsDir, { recursive: true })
    const finalPath = path.join(this.modelsDir, `${entry.id}.gguf`)
    const partPath = `${finalPath}.part`
    const existingInstalled = this.getInstalledModel(entry.id)
    const isUpdate = Boolean(
      existingInstalled && hasRemoteModelUpdate(existingInstalled.sha256, entry.sha256)
    )
    // When performing an update, discard any stale `.part` file from a previous version.
    if (isUpdate && fs.existsSync(partPath)) {
      fs.rmSync(partPath, { force: true })
    }

    const controller = new AbortController()
    this.activeAbort = controller

    this.emitDownload({
      modelId: entry.id,
      phase: 'queued',
      bytesDownloaded: fs.existsSync(partPath) ? fs.statSync(partPath).size : 0,
      totalBytes: entry.sizeBytes,
      percent: 0,
      speedBytesPerSec: 0,
      totalSources: entry.urls.length,
      updatedAt: Date.now()
    })

    let lastError: Error | null = null
    try {
      for (let idx = 0; idx < entry.urls.length; idx += 1) {
        const url = entry.urls[idx]
        try {
          await this.downloadFromSource(entry, url, idx, partPath, controller.signal)
          // Verify SHA-256 when manifest carries a real digest.
          this.emitDownload({
            modelId: entry.id,
            phase: 'verifying',
            bytesDownloaded: fs.statSync(partPath).size,
            totalBytes: entry.sizeBytes,
            percent: 100,
            speedBytesPerSec: 0,
            sourceUrl: url,
            sourceIndex: idx,
            totalSources: entry.urls.length,
            updatedAt: Date.now()
          })

          let digest = ''
          if (HEX_SHA256_RE.test(entry.sha256)) {
            digest = await computeFileSha256(partPath)
            if (digest.toLowerCase() !== entry.sha256.toLowerCase()) {
              fs.rmSync(partPath, { force: true })
              throw new Error(
                `SHA-256 mismatch for ${entry.id}: expected ${entry.sha256.slice(0, 12)}..., got ${digest.slice(0, 12)}...`
              )
            }
          } else {
            // Manifest carries a placeholder digest (e.g. external general-edge mirror); compute and record actual SHA-256.
            digest = await computeFileSha256(partPath)
          }

          this.emitDownload({
            modelId: entry.id,
            phase: 'installing',
            bytesDownloaded: fs.statSync(partPath).size,
            totalBytes: entry.sizeBytes,
            percent: 100,
            speedBytesPerSec: 0,
            sourceUrl: url,
            sourceIndex: idx,
            totalSources: entry.urls.length,
            updatedAt: Date.now()
          })

          fs.renameSync(partPath, finalPath)
          const stats = fs.statSync(finalPath)
          const installed: InstalledLocalModel = {
            id: entry.id,
            displayName: entry.displayName,
            tier: entry.tier,
            quant: entry.quant,
            toolContractVersion: entry.toolContractVersion ?? this.manifest.toolContractVersion,
            modelProfile: resolveLocalModelProfile(entry),
            category: resolveLocalModelCategory(entry),
            useRouterTemplate: shouldUseRouterTemplate(entry),
            ...(entry.description ? { description: entry.description } : {}),
            ...(entry.capabilities ? { capabilities: entry.capabilities } : {}),
            sizeBytes: stats.size,
            filePath: finalPath,
            sha256: digest || undefined,
            source: 'catalog',
            contextLength: entry.contextLength,
            installedAt: Date.now()
          }

          const registry = this.loadRegistry()
          registry.models[entry.id] = installed
          if (!registry.activeModelId) {
            registry.activeModelId = entry.id
          }
          this.saveRegistry(registry)

          this.emitDownload({
            modelId: entry.id,
            phase: 'completed',
            bytesDownloaded: stats.size,
            totalBytes: stats.size,
            percent: 100,
            speedBytesPerSec: 0,
            sourceUrl: url,
            sourceIndex: idx,
            totalSources: entry.urls.length,
            updatedAt: Date.now()
          })
          return installed
        } catch (err) {
          if (controller.signal.aborted) {
            this.emitDownload({
              modelId: entry.id,
              phase: 'cancelled',
              bytesDownloaded: fs.existsSync(partPath) ? fs.statSync(partPath).size : 0,
              totalBytes: entry.sizeBytes,
              percent: 0,
              speedBytesPerSec: 0,
              sourceUrl: url,
              sourceIndex: idx,
              totalSources: entry.urls.length,
              updatedAt: Date.now()
            })
            throw new Error('Download cancelled.')
          }
          lastError = err instanceof Error ? err : new Error(String(err))
          log.warn('Model download source failed; trying next mirror', {
            modelId: entry.id,
            sourceIndex: idx,
            error: lastError.message
          })
        }
      }

      const finalErr = lastError ?? new Error(`All download mirrors failed for ${entry.id}`)
      this.emitDownload({
        modelId: entry.id,
        phase: 'failed',
        bytesDownloaded: fs.existsSync(partPath) ? fs.statSync(partPath).size : 0,
        totalBytes: entry.sizeBytes,
        percent: computeDownloadPercent(
          fs.existsSync(partPath) ? fs.statSync(partPath).size : 0,
          entry.sizeBytes
        ),
        speedBytesPerSec: 0,
        error: finalErr.message,
        updatedAt: Date.now()
      })
      throw finalErr
    } finally {
      if (this.activeAbort === controller) {
        this.activeAbort = null
      }
    }
  }

  private async downloadFromSource(
    entry: LocalModelManifestEntry,
    url: string,
    sourceIndex: number,
    partPath: string,
    signal: AbortSignal
  ): Promise<void> {
    const existingBytes = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0
    const headers: Record<string, string> = {}
    if (existingBytes > 0) {
      headers.Range = `bytes=${existingBytes}-`
    }

    const res = await this.fetchFn(url, { method: 'GET', headers, signal })
    if (!res.ok && res.status !== 206) {
      throw new Error(`HTTP ${res.status} while downloading ${entry.id}`)
    }

    const resumed = existingBytes > 0 && res.status === 206
    let downloaded = resumed ? existingBytes : 0
    const contentLength = Number.parseInt(res.headers.get('content-length') ?? '0', 10)
    const totalBytes =
      Number.isFinite(contentLength) && contentLength > 0
        ? resumed
          ? existingBytes + contentLength
          : contentLength
        : entry.sizeBytes

    const fileStream = fs.createWriteStream(partPath, { flags: resumed ? 'a' : 'w' })
    const startTime = Date.now()
    let bytesSinceStart = 0

    try {
      if (!res.body) {
        throw new Error('Download response had empty body.')
      }
      const nodeStream = Readable.fromWeb(res.body as never)
      await new Promise<void>((resolve, reject) => {
        const onAbort = (): void => {
          nodeStream.destroy(new Error('aborted'))
        }
        signal.addEventListener('abort', onAbort, { once: true })
        nodeStream.on('data', (chunk: Buffer) => {
          downloaded += chunk.length
          bytesSinceStart += chunk.length
          const elapsedSec = Math.max(0.05, (Date.now() - startTime) / 1000)
          this.emitDownload({
            modelId: entry.id,
            phase: 'downloading',
            bytesDownloaded: downloaded,
            totalBytes,
            percent: computeDownloadPercent(downloaded, totalBytes),
            speedBytesPerSec: Math.round(bytesSinceStart / elapsedSec),
            sourceUrl: url,
            sourceIndex,
            totalSources: entry.urls.length,
            resumed,
            updatedAt: Date.now()
          })
        })
        nodeStream.on('error', (err) => {
          signal.removeEventListener('abort', onAbort)
          fileStream.destroy()
          reject(err)
        })
        fileStream.on('error', (err) => {
          signal.removeEventListener('abort', onAbort)
          reject(err)
        })
        fileStream.on('finish', () => {
          signal.removeEventListener('abort', onAbort)
          resolve()
        })
        nodeStream.pipe(fileStream)
      })
    } finally {
      if (!fileStream.closed) {
        fileStream.close()
      }
    }
  }

  async importGguf(
    sourcePath: string,
    displayName?: string,
    options?: { activate?: boolean }
  ): Promise<InstalledLocalModel> {
    if (!sourcePath || !sourcePath.toLowerCase().endsWith('.gguf')) {
      throw new Error('Only .gguf model files can be imported.')
    }
    const stats = fs.statSync(sourcePath)
    if (!stats.isFile() || stats.size <= 0) {
      throw new Error('Selected .gguf file is missing or empty.')
    }

    fs.mkdirSync(this.modelsDir, { recursive: true })
    const modelId = sanitizeModelId(path.basename(sourcePath, '.gguf'))
    const destPath = path.join(this.modelsDir, `${modelId}.gguf`)
    if (path.resolve(sourcePath) !== path.resolve(destPath)) {
      fs.copyFileSync(sourcePath, `${destPath}.tmp`)
      fs.renameSync(`${destPath}.tmp`, destPath)
    }

    const sha256 = await computeFileSha256(destPath)
    const installed: InstalledLocalModel = {
      id: modelId,
      displayName: displayName?.trim() || modelId,
      tier: 'custom',
      quant: 'custom',
      modelProfile: 'general-instruct',
      category: 'general-edge',
      useRouterTemplate: false,
      sizeBytes: fs.statSync(destPath).size,
      filePath: destPath,
      sha256,
      source: 'imported',
      contextLength: 4096,
      installedAt: Date.now()
    }

    const registry = this.loadRegistry()
    registry.models[modelId] = installed
    if (options?.activate !== false || !registry.activeModelId) {
      registry.activeModelId = modelId
    }
    this.saveRegistry(registry)
    return installed
  }

  setModelProfile(modelId: string, profile: LocalModelProfile): InstalledLocalModel {
    const installed = this.getInstalledModel(modelId)
    if (!installed) {
      throw new Error(`Model is not installed: ${modelId}`)
    }
    const registry = this.loadRegistry()
    const updated: InstalledLocalModel = {
      ...installed,
      modelProfile: profile,
      useRouterTemplate: profile === 'ola-router'
    }
    registry.models[modelId] = updated
    this.saveRegistry(registry)
    return updated
  }

  deleteModel(modelId: string): boolean {
    const registry = this.loadRegistry()
    const record = registry.models[modelId]
    if (!record) return false
    try {
      if (fs.existsSync(record.filePath)) {
        fs.rmSync(record.filePath, { force: true })
      }
      const partPath = `${record.filePath}.part`
      if (fs.existsSync(partPath)) {
        fs.rmSync(partPath, { force: true })
      }
    } catch (err) {
      log.warn('Failed to remove local model file', { modelId, err })
    }
    delete registry.models[modelId]
    if (registry.activeModelId === modelId) {
      const remaining = Object.keys(registry.models)
      registry.activeModelId = remaining[0] ?? null
    }
    this.saveRegistry(registry)
    return true
  }
}
