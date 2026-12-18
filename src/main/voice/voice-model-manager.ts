import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  createReadStream,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { createLogger } from '../../shared/logger'
import type {
  LocalVoiceModelId,
  LocalVoiceModelStatus,
  VoiceModelMirrorId
} from '../../shared/voice'
import { olaDataRoot } from '../lib/ola-data-root'
import {
  getLocalVoiceModelDefinition,
  LOCAL_VOICE_MODEL_REGISTRY,
  type LocalVoiceModelArchiveType,
  type LocalVoiceModelDefinition,
  resolveMirrorUrls
} from './local-model-registry'

const execFileAsync = promisify(execFile)
const log = createLogger('voice-model-manager')

export interface LocalVoiceModelManifest {
  id: LocalVoiceModelId
  version: string
  sha256: string
  installedAt: string
  files: string[]
}

export interface ExtractArchiveParams {
  archivePath: string
  archiveType: LocalVoiceModelArchiveType
  stagingDir: string
  targetFileName?: string
}

export type ExtractArchiveFn = (params: ExtractArchiveParams) => Promise<void>

export interface VoiceModelDownloadOptions {
  mirror?: VoiceModelMirrorId
  onProgress?: (status: LocalVoiceModelStatus) => void
}

export interface VoiceModelManagerOptions {
  modelsDir?: string
  fetchImpl?: typeof fetch
  extractImpl?: ExtractArchiveFn
  registryOverride?: Partial<Record<LocalVoiceModelId, LocalVoiceModelDefinition>>
  progressThrottleMs?: number
}

/**
 * Validates that an archive entry path cannot escape `stagingDir` via path traversal,
 * absolute paths, null bytes, or Windows drive prefixes.
 */
export function assertSafeArchiveEntryPath(stagingDir: string, entryPath: string): string {
  if (!entryPath || typeof entryPath !== 'string') {
    throw new Error('ARCHIVE_PATH_TRAVERSAL: empty archive entry path')
  }
  if (entryPath.includes('\0')) {
    throw new Error(`ARCHIVE_PATH_TRAVERSAL: null byte in archive entry "${entryPath}"`)
  }

  const normalizedSlashes = entryPath.replace(/\\/g, '/')
  if (
    normalizedSlashes.startsWith('/') ||
    normalizedSlashes.startsWith('//') ||
    /^[a-zA-Z]:/.test(normalizedSlashes)
  ) {
    throw new Error(`ARCHIVE_PATH_TRAVERSAL: absolute path "${entryPath}"`)
  }

  const segments = normalizedSlashes.split('/').filter((segment) => segment.length > 0)
  if (segments.some((segment) => segment === '..')) {
    throw new Error(`ARCHIVE_PATH_TRAVERSAL: parent directory traversal in "${entryPath}"`)
  }

  const resolvedStaging = resolve(stagingDir)
  const resolvedTarget = resolve(resolvedStaging, ...segments)
  const rel = relative(resolvedStaging, resolvedTarget)

  if (
    resolvedTarget !== resolvedStaging &&
    !resolvedTarget.startsWith(`${resolvedStaging}${sep}`)
  ) {
    throw new Error(`ARCHIVE_PATH_TRAVERSAL: resolved path escapes staging dir "${entryPath}"`)
  }
  if (rel.startsWith('..') || rel.includes(`..${sep}`)) {
    throw new Error(`ARCHIVE_PATH_TRAVERSAL: relative path escapes staging dir "${entryPath}"`)
  }

  return resolvedTarget
}

export function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolveHash, rejectHash) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('data', (chunk) => {
      hash.update(chunk)
    })
    stream.on('error', rejectHash)
    stream.on('end', () => {
      resolveHash(hash.digest('hex'))
    })
  })
}

function assertNoSymlinksUnderDir(rootDir: string): void {
  const resolvedRoot = resolve(rootDir)
  const walk = (currentDir: string): void => {
    const entries = readdirSync(currentDir, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = join(currentDir, entry.name)
      const stats = lstatSync(fullPath)
      if (stats.isSymbolicLink()) {
        throw new Error(`ARCHIVE_PATH_TRAVERSAL: symlink not allowed "${entry.name}"`)
      }
      const rel = relative(resolvedRoot, fullPath)
      if (rel.startsWith('..')) {
        throw new Error(`ARCHIVE_PATH_TRAVERSAL: extracted path outside staging "${entry.name}"`)
      }
      if (stats.isDirectory()) {
        walk(fullPath)
      }
    }
  }
  if (existsSync(resolvedRoot)) {
    walk(resolvedRoot)
  }
}

async function execTarWithPlatformFallback(
  primaryArgs: string[],
  fallbackArgs?: string[]
): Promise<{ stdout: string; stderr: string }> {
  try {
    return await execFileAsync('tar', primaryArgs, {
      maxBuffer: 16 * 1024 * 1024
    })
  } catch (primaryErr) {
    if (fallbackArgs) {
      try {
        return await execFileAsync('tar', fallbackArgs, {
          maxBuffer: 16 * 1024 * 1024
        })
      } catch (fallbackErr) {
        const detail = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr)
        throw new Error(
          `ARCHIVE_EXTRACT_FAILED (${process.platform}): tar failed to process archive: ${detail}`
        )
      }
    }
    const detail = primaryErr instanceof Error ? primaryErr.message : String(primaryErr)
    throw new Error(
      `ARCHIVE_EXTRACT_FAILED (${process.platform}): tar failed to process archive: ${detail}`
    )
  }
}

async function listTarEntriesAndValidate(archivePath: string, stagingDir: string): Promise<void> {
  // Windows built-in bsdtar auto-detects bzip2 with -tvf and may fail with -j in minimal environments.
  const primaryArgs =
    process.platform === 'win32' ? ['-tvf', archivePath] : ['-tvjf', archivePath]
  const fallbackArgs =
    process.platform === 'win32' ? ['-tvjf', archivePath] : ['-tvf', archivePath]
  const { stdout } = await execTarWithPlatformFallback(primaryArgs, fallbackArgs)
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)

  for (const line of lines) {
    // Reject symlinks ('l') and hardlinks ('h') before extraction.
    if (line.startsWith('l') || line.startsWith('h') || line.includes(' -> ')) {
      throw new Error(`ARCHIVE_PATH_TRAVERSAL: link entry rejected in archive "${line}"`)
    }
    const tokens = line.split(/\s+/)
    const entryName = tokens[tokens.length - 1]
    if (entryName && entryName !== '.' && entryName !== './') {
      assertSafeArchiveEntryPath(stagingDir, entryName)
    }
  }
}

async function listZipEntriesAndValidate(archivePath: string, stagingDir: string): Promise<void> {
  const { stdout } = await execTarWithPlatformFallback(['-tf', archivePath])
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)

  for (const entryName of lines) {
    if (entryName !== '.' && entryName !== './') {
      assertSafeArchiveEntryPath(stagingDir, entryName)
    }
  }
}

export async function extractArchiveSafely(
  params: ExtractArchiveParams & { extractImpl?: ExtractArchiveFn }
): Promise<void> {
  const { archivePath, archiveType, stagingDir, targetFileName, extractImpl } = params
  mkdirSync(stagingDir, { recursive: true })

  if (extractImpl) {
    await extractImpl({ archivePath, archiveType, stagingDir, targetFileName })
    assertNoSymlinksUnderDir(stagingDir)
    return
  }

  if (archiveType === 'file') {
    const fileName = targetFileName ?? 'model.onnx'
    const safeTarget = assertSafeArchiveEntryPath(stagingDir, fileName)
    copyFileSync(archivePath, safeTarget)
    assertNoSymlinksUnderDir(stagingDir)
    return
  }

  if (archiveType === 'tar.bz2') {
    await listTarEntriesAndValidate(archivePath, stagingDir)
    const primaryArgs =
      process.platform === 'win32'
        ? ['-xf', archivePath, '-C', stagingDir]
        : ['-xjf', archivePath, '-C', stagingDir]
    const fallbackArgs =
      process.platform === 'win32'
        ? ['-xjf', archivePath, '-C', stagingDir]
        : ['-xf', archivePath, '-C', stagingDir]
    await execTarWithPlatformFallback(primaryArgs, fallbackArgs)
    assertNoSymlinksUnderDir(stagingDir)
    return
  }

  if (archiveType === 'zip') {
    await listZipEntriesAndValidate(archivePath, stagingDir)
    await execFileAsync('tar', ['-xf', archivePath, '-C', stagingDir], {
      maxBuffer: 16 * 1024 * 1024
    })
    assertNoSymlinksUnderDir(stagingDir)
    return
  }

  throw new Error(`Unsupported archive type: ${String(archiveType)}`)
}

function computeDirectorySizeBytes(dirPath: string): number {
  if (!existsSync(dirPath)) return 0
  let total = 0
  const walk = (current: string): void => {
    const entries = readdirSync(current, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = join(current, entry.name)
      const stats = lstatSync(fullPath)
      if (stats.isDirectory()) {
        walk(fullPath)
      } else if (stats.isFile()) {
        total += stats.size
      }
    }
  }
  walk(dirPath)
  return total
}

function hasAllRequiredFiles(dirPath: string, requiredFiles: string[]): boolean {
  if (!existsSync(dirPath)) return false
  return requiredFiles.every((file) => existsSync(join(dirPath, file)))
}

function resolveExtractedRootDir(stagingDir: string, requiredFiles: string[]): string {
  if (hasAllRequiredFiles(stagingDir, requiredFiles)) {
    return stagingDir
  }
  const entries = readdirSync(stagingDir, { withFileTypes: true })
  const subdirs = entries.filter((entry) => entry.isDirectory())
  if (subdirs.length === 1) {
    const nestedDir = join(stagingDir, subdirs[0].name)
    if (hasAllRequiredFiles(nestedDir, requiredFiles)) {
      return nestedDir
    }
  }
  return stagingDir
}

function readManifest(modelDir: string): LocalVoiceModelManifest | null {
  const manifestPath = join(modelDir, 'manifest.json')
  if (!existsSync(manifestPath)) return null
  try {
    const raw = readFileSync(manifestPath, 'utf-8')
    return JSON.parse(raw) as LocalVoiceModelManifest
  } catch {
    return null
  }
}

export class VoiceModelManager {
  private readonly modelsDir: string
  private readonly fetchImpl: typeof fetch
  private readonly extractImpl?: ExtractArchiveFn
  private readonly registryOverride?: Partial<Record<LocalVoiceModelId, LocalVoiceModelDefinition>>
  private readonly progressThrottleMs: number

  private readonly activeDownloads = new Map<
    LocalVoiceModelId,
    { controller: AbortController; promise: Promise<LocalVoiceModelStatus> }
  >()
  private readonly runtimeStatuses = new Map<LocalVoiceModelId, LocalVoiceModelStatus>()

  constructor(options: VoiceModelManagerOptions = {}) {
    this.modelsDir = options.modelsDir ?? join(olaDataRoot(), 'voice-models')
    this.fetchImpl = options.fetchImpl ?? fetch
    this.extractImpl = options.extractImpl
    this.registryOverride = options.registryOverride
    this.progressThrottleMs = options.progressThrottleMs ?? 150
  }

  private getDefinition(id: string): LocalVoiceModelDefinition | null {
    const base = getLocalVoiceModelDefinition(id)
    if (!base) return null
    const override = this.registryOverride?.[base.catalog.id]
    return override ?? base
  }

  getModelsDir(): string {
    return this.modelsDir
  }

  getModelDir(id: LocalVoiceModelId): string {
    return join(this.modelsDir, id)
  }

  private getPartPath(id: LocalVoiceModelId): string {
    return join(this.modelsDir, `${id}.archive.part`)
  }

  private getStagingDir(id: LocalVoiceModelId): string {
    return join(this.modelsDir, `${id}.staging`)
  }

  isModelInstalled(id: LocalVoiceModelId): boolean {
    const def = this.getDefinition(id)
    if (!def) return false
    return hasAllRequiredFiles(this.getModelDir(id), def.requiredFiles)
  }

  getModelStatus(id: LocalVoiceModelId): LocalVoiceModelStatus {
    const def = this.getDefinition(id)
    if (!def) {
      throw new Error(`UNKNOWN_LOCAL_VOICE_MODEL: "${id}" is not in the model whitelist`)
    }

    const active = this.runtimeStatuses.get(id)
    if (active) {
      return { ...active }
    }

    const modelDir = this.getModelDir(id)
    if (hasAllRequiredFiles(modelDir, def.requiredFiles)) {
      const manifest = readManifest(modelDir)
      const diskBytes = computeDirectorySizeBytes(modelDir)
      return {
        id,
        kind: def.catalog.kind,
        state: 'installed',
        installedVersion: manifest?.version ?? def.version,
        diskBytes,
        progressPercent: 100,
        downloadedBytes: diskBytes,
        totalBytes: diskBytes,
        errorMessage: null
      }
    }

    return {
      id,
      kind: def.catalog.kind,
      state: 'not-installed',
      installedVersion: null,
      diskBytes: 0,
      progressPercent: 0,
      downloadedBytes: 0,
      totalBytes: def.catalog.sizeBytes,
      errorMessage: null
    }
  }

  getAllStatuses(): Record<LocalVoiceModelId, LocalVoiceModelStatus> {
    const ids = Object.keys(LOCAL_VOICE_MODEL_REGISTRY) as LocalVoiceModelId[]
    const result = {} as Record<LocalVoiceModelId, LocalVoiceModelStatus>
    for (const id of ids) {
      result[id] = this.getModelStatus(id)
    }
    return result
  }

  async downloadModel(
    id: LocalVoiceModelId,
    options: VoiceModelDownloadOptions = {}
  ): Promise<LocalVoiceModelStatus> {
    const def = this.getDefinition(id)
    if (!def) {
      throw new Error(`UNKNOWN_LOCAL_VOICE_MODEL: "${id}" is not in the model whitelist`)
    }

    const existing = this.activeDownloads.get(id)
    if (existing) {
      return existing.promise
    }

    const controller = new AbortController()
    const promise = this.runDownloadPipeline(def, controller, options).finally(() => {
      const current = this.activeDownloads.get(id)
      if (current?.controller === controller) {
        this.activeDownloads.delete(id)
      }
    })

    this.activeDownloads.set(id, { controller, promise })
    return promise
  }

  private async runDownloadPipeline(
    def: LocalVoiceModelDefinition,
    controller: AbortController,
    options: VoiceModelDownloadOptions
  ): Promise<LocalVoiceModelStatus> {
    const id = def.catalog.id
    const mirror = options.mirror ?? 'auto'
    const partPath = this.getPartPath(id)
    const stagingDir = this.getStagingDir(id)
    const modelDir = this.getModelDir(id)

    mkdirSync(this.modelsDir, { recursive: true })

    let lastEmitAt = 0
    const emit = (status: LocalVoiceModelStatus, force = false): void => {
      this.runtimeStatuses.set(id, status)
      if (!options.onProgress) return
      const now = Date.now()
      if (force || now - lastEmitAt >= this.progressThrottleMs) {
        lastEmitAt = now
        options.onProgress({ ...status })
      }
    }

    const makeStatus = (patch: Partial<LocalVoiceModelStatus>): LocalVoiceModelStatus => ({
      id,
      kind: def.catalog.kind,
      state: 'downloading',
      installedVersion: null,
      diskBytes: 0,
      progressPercent: 0,
      downloadedBytes: 0,
      totalBytes: def.catalog.sizeBytes,
      errorMessage: null,
      ...patch
    })

    emit(makeStatus({ state: 'downloading', progressPercent: 0 }), true)

    try {
      const urls = resolveMirrorUrls(def, mirror)
      let downloadedBytes = 0
      let totalBytes = def.catalog.sizeBytes
      let lastError: Error | null = null
      let downloaded = false

      for (const url of urls) {
        if (controller.signal.aborted) {
          throw new Error('DOWNLOAD_ABORTED')
        }
        try {
          const result = await this.streamDownloadToPart({
            url,
            partPath,
            signal: controller.signal,
            fallbackTotalBytes: def.catalog.sizeBytes,
            onBytes: (currentBytes, expectedTotal) => {
              downloadedBytes = currentBytes
              totalBytes = expectedTotal
              const progressPercent =
                expectedTotal > 0
                  ? Math.min(100, Math.round((currentBytes / expectedTotal) * 100))
                  : 0
              emit(
                makeStatus({
                  state: 'downloading',
                  downloadedBytes: currentBytes,
                  totalBytes: expectedTotal,
                  progressPercent
                })
              )
            }
          })
          downloadedBytes = result.downloadedBytes
          totalBytes = result.totalBytes
          downloaded = true
          break
        } catch (err) {
          if (controller.signal.aborted) {
            throw err
          }
          lastError = err instanceof Error ? err : new Error(String(err))
        }
      }

      if (!downloaded) {
        throw lastError ?? new Error('Failed to download model from all configured mirrors')
      }

      if (controller.signal.aborted) {
        throw new Error('DOWNLOAD_ABORTED')
      }

      emit(
        makeStatus({
          state: 'verifying',
          downloadedBytes,
          totalBytes,
          progressPercent: 100
        }),
        true
      )

      const actualSha256 = await computeFileSha256(partPath)
      if (!def.sha256) {
        log.warn(
          'Model registry entry has no pinned SHA-256; relying on Content-Length & structure checks',
          {
            modelId: id,
            actualSha256
          }
        )
      } else if (actualSha256.toLowerCase() !== def.sha256.toLowerCase()) {
        // Security invariant: immediately delete tampered/corrupted `.part` file on mismatch.
        rmSync(partPath, { force: true })
        const errorStatus = makeStatus({
          state: 'error',
          downloadedBytes: 0,
          totalBytes,
          progressPercent: 0,
          errorMessage: `SHA-256 checksum mismatch: expected ${def.sha256}, got ${actualSha256}`
        })
        emit(errorStatus, true)
        return errorStatus
      }

      emit(
        makeStatus({
          state: 'extracting',
          downloadedBytes,
          totalBytes,
          progressPercent: 100
        }),
        true
      )

      rmSync(stagingDir, { recursive: true, force: true })
      await extractArchiveSafely({
        archivePath: partPath,
        archiveType: def.archiveType,
        stagingDir,
        targetFileName: def.archiveFileName,
        extractImpl: this.extractImpl
      })

      const extractedRoot = resolveExtractedRootDir(stagingDir, def.requiredFiles)
      if (!hasAllRequiredFiles(extractedRoot, def.requiredFiles)) {
        throw new Error(
          `Extracted archive is missing required model files: ${def.requiredFiles.join(', ')}`
        )
      }

      const manifest: LocalVoiceModelManifest = {
        id,
        version: def.version,
        sha256: actualSha256,
        installedAt: new Date().toISOString(),
        files: [...def.requiredFiles]
      }
      writeFileSync(
        join(extractedRoot, 'manifest.json'),
        JSON.stringify(manifest, null, 2),
        'utf-8'
      )

      rmSync(modelDir, { recursive: true, force: true })
      renameSync(extractedRoot, modelDir)
      if (extractedRoot !== stagingDir) {
        rmSync(stagingDir, { recursive: true, force: true })
      }
      rmSync(partPath, { force: true })

      this.runtimeStatuses.delete(id)
      const finalStatus = this.getModelStatus(id)
      options.onProgress?.({ ...finalStatus })
      return finalStatus
    } catch (err) {
      rmSync(stagingDir, { recursive: true, force: true })
      if (controller.signal.aborted) {
        rmSync(partPath, { force: true })
        this.runtimeStatuses.delete(id)
        const cancelledStatus = this.getModelStatus(id)
        options.onProgress?.({ ...cancelledStatus })
        return cancelledStatus
      }

      const message = err instanceof Error ? err.message : String(err)
      const errorStatus = makeStatus({
        state: 'error',
        errorMessage: message
      })
      emit(errorStatus, true)
      return errorStatus
    }
  }

  private async streamDownloadToPart(params: {
    url: string
    partPath: string
    signal: AbortSignal
    fallbackTotalBytes: number
    onBytes: (downloadedBytes: number, totalBytes: number) => void
  }): Promise<{ downloadedBytes: number; totalBytes: number }> {
    const { url, partPath, signal, fallbackTotalBytes, onBytes } = params
    const existingBytes = existsSync(partPath) ? statSync(partPath).size : 0
    const headers: Record<string, string> = {}
    if (existingBytes > 0) {
      headers.Range = `bytes=${existingBytes}-`
    }

    const response = await this.fetchImpl(url, { headers, signal })
    if (!response.ok && response.status !== 206) {
      throw new Error(`HTTP ${response.status} while downloading ${url}`)
    }

    const contentType = (response.headers.get('content-type') ?? '').toLowerCase()
    if (contentType.includes('text/html')) {
      throw new Error(
        `DOWNLOAD_INVALID_CONTENT_TYPE: mirror returned HTML instead of model archive (${url})`
      )
    }

    const isResume = response.status === 206 && existingBytes > 0
    const startOffset = isResume ? existingBytes : 0
    const contentLengthHeader = response.headers.get('content-length')
    const contentLength = contentLengthHeader ? Number(contentLengthHeader) : Number.NaN
    const expectedResponseBytes =
      Number.isFinite(contentLength) && contentLength > 0 ? contentLength : null
    const totalBytes =
      expectedResponseBytes !== null ? startOffset + expectedResponseBytes : fallbackTotalBytes

    const writer = createWriteStream(partPath, { flags: isResume ? 'a' : 'w' })
    // Prevent unhandled stream 'error' events if the stream is destroyed mid-open on abort.
    writer.on('error', () => {})
    let downloadedBytes = startOffset
    let receivedThisRequest = 0

    try {
      if (!response.body) {
        const buffer = Buffer.from(await response.arrayBuffer())
        await writeChunk(writer, buffer)
        downloadedBytes += buffer.byteLength
        receivedThisRequest += buffer.byteLength
        onBytes(downloadedBytes, totalBytes)
      } else {
        const reader = response.body.getReader()
        while (true) {
          if (signal.aborted) {
            await reader.cancel().catch(() => {})
            throw new Error('DOWNLOAD_ABORTED')
          }
          const { done, value } = await reader.read()
          if (done) break
          if (value && value.byteLength > 0) {
            await writeChunk(writer, value)
            downloadedBytes += value.byteLength
            receivedThisRequest += value.byteLength
            onBytes(downloadedBytes, totalBytes)
          }
        }
      }
      await closeWriteStream(writer)
      if (expectedResponseBytes !== null && receivedThisRequest !== expectedResponseBytes) {
        throw new Error(
          `DOWNLOAD_INCOMPLETE: expected ${expectedResponseBytes} bytes, received ${receivedThisRequest} bytes`
        )
      }
      return { downloadedBytes, totalBytes: Math.max(totalBytes, downloadedBytes) }
    } catch (err) {
      writer.destroy()
      throw err
    }
  }

  cancelDownload(id: LocalVoiceModelId): boolean {
    const active = this.activeDownloads.get(id)
    let cancelled = false
    if (active) {
      active.controller.abort()
      this.activeDownloads.delete(id)
      cancelled = true
    }

    const partPath = this.getPartPath(id)
    if (existsSync(partPath)) {
      rmSync(partPath, { force: true })
      cancelled = true
    }

    const stagingDir = this.getStagingDir(id)
    if (existsSync(stagingDir)) {
      rmSync(stagingDir, { recursive: true, force: true })
    }

    if (cancelled) {
      this.runtimeStatuses.delete(id)
    }

    return cancelled
  }

  async deleteModel(id: LocalVoiceModelId): Promise<boolean> {
    this.cancelDownload(id)
    const modelDir = this.getModelDir(id)
    const partPath = this.getPartPath(id)
    const stagingDir = this.getStagingDir(id)

    rmSync(modelDir, { recursive: true, force: true })
    rmSync(partPath, { force: true })
    rmSync(stagingDir, { recursive: true, force: true })
    this.runtimeStatuses.delete(id)
    return true
  }
}

function writeChunk(
  stream: ReturnType<typeof createWriteStream>,
  chunk: Uint8Array
): Promise<void> {
  return new Promise((resolveWrite, rejectWrite) => {
    const ok = stream.write(chunk, (err) => {
      if (err) rejectWrite(err)
    })
    if (ok) {
      resolveWrite()
    } else {
      stream.once('drain', resolveWrite)
      stream.once('error', rejectWrite)
    }
  })
}

function closeWriteStream(stream: ReturnType<typeof createWriteStream>): Promise<void> {
  return new Promise((resolveClose, rejectClose) => {
    stream.once('finish', resolveClose)
    stream.once('error', rejectClose)
    stream.end()
  })
}

let singletonManager: VoiceModelManager | null = null

export function getVoiceModelManager(): VoiceModelManager {
  if (!singletonManager) {
    singletonManager = new VoiceModelManager()
  }
  return singletonManager
}
