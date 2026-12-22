/**
 * Local LLM model manager:
 * - Probes hardware (RAM, CPU, free disk, rough VRAM hint) and recommends a model tier.
 * - Lists catalog models from `models-manifest.json` merged with installed/imported `.gguf` files.
 * - Downloads models with multi-source fallback, HTTP Range resume, SHA-256 verification,
 *   and atomic rename into `~/.ola/models/<model-id>.gguf`.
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
  recommendLocalModelTier,
  validateLocalModelManifest,
  type HardwareProbeResult,
  type InstalledLocalModel,
  type LocalModelDownloadProgress,
  type LocalModelListItem,
  type LocalModelManifest,
  type LocalModelManifestEntry
} from '../../shared/local-llm/contracts'
import bundledManifest from '../../shared/local-llm/models-manifest.json'
import { createLogger } from '../../shared/logger'
import { olaDataRoot } from '../lib/ola-data-root'

const log = createLogger('local-llm:model-manager')

const INSTALLED_REGISTRY_FILE = 'registry.json'
const SAFE_MODEL_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,127}$/
const HEX_SHA256_RE = /^[a-fA-F0-9]{64}$/

export interface ModelManagerOptions {
  modelsDir?: string
  manifestOverride?: LocalModelManifest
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

export class LocalModelManager extends EventEmitter {
  readonly modelsDir: string
  private readonly fetchFn: typeof fetch
  private readonly probeDiskFreeBytesFn: (dir: string) => number
  private readonly manifest: LocalModelManifest
  private activeAbort: AbortController | null = null
  private currentDownload: LocalModelDownloadProgress | null = null
  private registryCache: InstalledRegistry | null = null

  constructor(options: ModelManagerOptions = {}) {
    super()
    this.modelsDir = options.modelsDir ?? path.join(olaDataRoot(), 'models')
    this.fetchFn = options.fetchFn ?? fetch
    this.probeDiskFreeBytesFn = options.probeDiskFreeBytesFn ?? defaultFreeDiskBytes

    if (options.manifestOverride) {
      this.manifest = options.manifestOverride
    } else {
      const validated = validateLocalModelManifest(bundledManifest, { allowPlaceholderSha: true })
      this.manifest =
        validated.ok && validated.manifest
          ? validated.manifest
          : { schemaVersion: 1, toolContractVersion: 'v3', models: [] }
    }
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

    const rec = recommendLocalModelTier({
      totalRamGB,
      vramGB,
      availableDiskGB,
      models: this.manifest.models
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

    for (const entry of this.manifest.models) {
      seen.add(entry.id)
      const installed = registry.models[entry.id]
      const exists = Boolean(installed && fs.existsSync(installed.filePath))
      items.push({
        ...entry,
        installed: exists,
        active: exists && activeId === entry.id,
        source: installed?.source ?? 'catalog',
        localPath: exists ? installed?.filePath : undefined,
        installedSizeBytes: exists ? installed?.sizeBytes : undefined,
        installedAt: exists ? installed?.installedAt : undefined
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
        sizeBytes: installed.sizeBytes,
        sha256: installed.sha256 ?? '',
        minRamGB: 0,
        minVramGB: 0,
        supportedPlatforms: ['desktop'],
        urls: [],
        contextLength: installed.contextLength,
        installed: true,
        active: activeId === installed.id,
        source: 'imported',
        localPath: installed.filePath,
        installedSizeBytes: installed.sizeBytes,
        installedAt: installed.installedAt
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
    const entry = this.manifest.models.find((m) => m.id === modelId)
    if (!entry) {
      throw new Error(`Unknown model id in manifest: ${modelId}`)
    }
    if (this.activeAbort) {
      throw new Error('Another local model download is already in progress.')
    }

    fs.mkdirSync(this.modelsDir, { recursive: true })
    const finalPath = path.join(this.modelsDir, `${entry.id}.gguf`)
    const partPath = `${finalPath}.part`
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
