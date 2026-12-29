/**
 * LocalLlmService facade managing hardware probing, model downloads, `llama-server`
 * lifecycle, remote OpenAI-compatible endpoint binding, health checks, and status
 * broadcasts to renderer listeners.
 */

import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import {
  DEFAULT_LOCAL_LLM_RUNTIME_CONFIG,
  normalizeLocalLlmRuntimeConfig,
  redactLlamaLogLine,
  resolveLocalModelProfile,
  shouldUseRouterTemplate,
  type DebugInferInput,
  type DebugInferMode,
  type DebugInferResult,
  type DebugMatchedSkill,
  type HardwareProbeResult,
  type InstalledLocalModel,
  type LocalLlmEndpointInfo,
  type LocalLlmHubBindManifest,
  type LocalLlmRuntimeConfig,
  type LocalLlmStatusSnapshot,
  type LocalModelDownloadProgress,
  type LocalModelListItem,
  type RemoteLocalLlmEndpointPublicInfo
} from '../../shared/local-llm/contracts'
import { SYSTEM_BUTLER_PROMPT } from '../../shared/local-llm/system-butler'
import { createLogger } from '../../shared/logger'
import { parseButlerToolCalls } from './butler-local-tools'
import { getButlerSkillRegistry } from './butler-skill-registry'
import { resolveHubCredential } from './hub-credential-vault'
import { LlamaLauncher, type LlamaLauncherOptions, type LlamaStartParams } from './llama-launcher'
import { LocalModelManager, type ModelManagerOptions } from './model-manager'
import { getRemoteApiBaseUrl } from '../remote/account-client'

const log = createLogger('local-llm:service')
const RUNTIME_CONFIG_FILE = 'runtime-config.json'

const HEX_SHA256_RE = /^[a-fA-F0-9]{64}$/

export interface LocalLlmServiceOptions {
  launcher?: LlamaLauncher
  modelManager?: LocalModelManager
  launcherOptions?: LlamaLauncherOptions
  modelManagerOptions?: ModelManagerOptions
}

export interface RemoteEndpointBindInput {
  baseUrl: string
  token?: string
  modelId: string
  displayName?: string
  contextLength?: number
}

interface BoundRemoteEndpoint extends RemoteLocalLlmEndpointPublicInfo {
  token: string
}

function normalizeRemoteBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (!trimmed) {
    throw new Error('Remote endpoint baseUrl must be a non-empty http(s) URL.')
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`Invalid remote endpoint URL: ${raw}`)
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Remote endpoint URL must use http:// or https://.')
  }
  if (parsed.username || parsed.password) {
    throw new Error('Remote endpoint URL must not embed credentials.')
  }
  return trimmed
}

export class LocalLlmService extends EventEmitter {
  readonly launcher: LlamaLauncher
  readonly modelManager: LocalModelManager
  private lastTtftMs: number | null = null
  private lastTokensPerSec: number | null = null
  private remoteEndpoint: BoundRemoteEndpoint | null = null
  private runtimeConfigCache: LocalLlmRuntimeConfig | null = null

  constructor(options: LocalLlmServiceOptions = {}) {
    super()
    this.launcher = options.launcher ?? new LlamaLauncher(options.launcherOptions)
    this.modelManager =
      options.modelManager ??
      new LocalModelManager({
        hostBaseUrl: () => getRemoteApiBaseUrl(),
        ...options.modelManagerOptions
      })

    this.launcher.on('state-changed', () => {
      this.emit('status-changed', this.getStatus())
    })
    this.modelManager.on('download-progress', (progress: LocalModelDownloadProgress) => {
      this.emit('download-progress', progress)
      this.emit('status-changed', this.getStatus())
    })
  }

  private get runtimeConfigPath(): string {
    return path.join(this.modelManager.modelsDir, RUNTIME_CONFIG_FILE)
  }

  getRuntimeConfig(): LocalLlmRuntimeConfig {
    if (this.runtimeConfigCache) {
      return { ...this.runtimeConfigCache }
    }
    try {
      if (fs.existsSync(this.runtimeConfigPath)) {
        const parsed = JSON.parse(
          fs.readFileSync(this.runtimeConfigPath, 'utf8')
        ) as Partial<LocalLlmRuntimeConfig>
        this.runtimeConfigCache = normalizeLocalLlmRuntimeConfig(parsed)
        return { ...this.runtimeConfigCache }
      }
    } catch (err) {
      log.warn('Failed to read local-llm runtime-config.json; using defaults', {
        err: err instanceof Error ? err.message : String(err)
      })
    }
    this.runtimeConfigCache = { ...DEFAULT_LOCAL_LLM_RUNTIME_CONFIG }
    return { ...this.runtimeConfigCache }
  }

  private saveRuntimeConfig(config: LocalLlmRuntimeConfig): void {
    fs.mkdirSync(this.modelManager.modelsDir, { recursive: true })
    const tmp = `${this.runtimeConfigPath}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(config, null, 2), 'utf8')
    fs.renameSync(tmp, this.runtimeConfigPath)
    this.runtimeConfigCache = { ...config }
  }

  async updateRuntimeConfig(
    patch: Partial<LocalLlmRuntimeConfig>,
    options: { restartIfRunning?: boolean } = {}
  ): Promise<{
    config: LocalLlmRuntimeConfig
    restarted: boolean
    status: LocalLlmStatusSnapshot
  }> {
    const prev = this.getRuntimeConfig()
    const next = normalizeLocalLlmRuntimeConfig({ ...prev, ...patch })
    this.saveRuntimeConfig(next)

    const launchArgsChanged =
      prev.ctxSize !== next.ctxSize ||
      prev.threads !== next.threads ||
      prev.gpuLayers !== next.gpuLayers ||
      prev.idleUnloadMs !== next.idleUnloadMs

    let restarted = false
    if (
      options.restartIfRunning &&
      launchArgsChanged &&
      !this.remoteEndpoint &&
      this.launcher.engineState === 'running'
    ) {
      const activeId = this.modelManager.getActiveModelId()
      const installed = activeId ? this.modelManager.getInstalledModel(activeId) : null
      if (installed && this.launcher.getBinaryPath()) {
        await this.launcher.start(this.buildStartParams(installed))
        restarted = true
      }
    }

    const status = this.getStatus()
    this.emit('status-changed', status)
    return { config: next, restarted, status }
  }

  private buildStartParams(installed: InstalledLocalModel): LlamaStartParams {
    const cfg = this.getRuntimeConfig()
    const contextLength = cfg.ctxSize || installed.contextLength || 4096
    return {
      modelId: installed.id,
      modelPath: installed.filePath,
      contextLength,
      threads: cfg.threads,
      gpuLayers: cfg.gpuLayers,
      idleUnloadMs: cfg.idleUnloadMs,
      useRouterTemplate: shouldUseRouterTemplate(installed)
    }
  }

  probeHardware(): HardwareProbeResult {
    return this.modelManager.probeHardware()
  }

  async refreshManifest(force = false): Promise<void> {
    await this.modelManager.refreshManifest(force)
  }

  listModels(): LocalModelListItem[] {
    return this.modelManager.listModels()
  }

  getStatus(): LocalLlmStatusSnapshot {
    const activeId = this.modelManager.getActiveModelId()
    const activeModel = activeId ? this.modelManager.getInstalledModel(activeId) : null
    const binaryPath = this.launcher.getBinaryPath()

    if (this.remoteEndpoint) {
      const remotePublic: RemoteLocalLlmEndpointPublicInfo = {
        baseUrl: this.remoteEndpoint.baseUrl,
        modelId: this.remoteEndpoint.modelId,
        displayName: this.remoteEndpoint.displayName,
        contextLength: this.remoteEndpoint.contextLength,
        boundAt: this.remoteEndpoint.boundAt
      }
      return {
        engineState: 'running',
        binaryAvailable: Boolean(binaryPath),
        binaryPath,
        activeModelId: remotePublic.modelId,
        activeModelDisplayName: remotePublic.displayName,
        activeModelTier: 'custom',
        endpoint: remotePublic.baseUrl,
        endpointSource: 'remote',
        remoteEndpoint: remotePublic,
        pid: null,
        contextLength: remotePublic.contextLength,
        idleUnloadMs: this.getRuntimeConfig().idleUnloadMs,
        lastActivityAt: this.launcher.activityTimestamp,
        lastHealthCheckAt: this.launcher.healthCheckTimestamp,
        restartCount: this.launcher.restarts,
        memoryRssBytes: null,
        tokensPerSec: this.lastTokensPerSec,
        ttftMs: this.lastTtftMs,
        error: null,
        download: this.modelManager.getDownloadProgress()
      }
    }

    const endpoint = this.launcher.getEndpointInfo()

    return {
      engineState: this.launcher.engineState,
      binaryAvailable: Boolean(binaryPath),
      binaryPath,
      activeModelId: activeModel?.id ?? null,
      activeModelDisplayName: activeModel?.displayName ?? null,
      activeModelTier: activeModel?.tier ?? null,
      activeModelProfile: activeModel ? resolveLocalModelProfile(activeModel) : null,
      endpoint: endpoint?.baseUrl ?? null,
      endpointSource: endpoint ? 'local' : null,
      remoteEndpoint: null,
      pid: this.launcher.pid,
      contextLength:
        endpoint?.contextLength ?? activeModel?.contextLength ?? this.getRuntimeConfig().ctxSize,
      idleUnloadMs: this.getRuntimeConfig().idleUnloadMs,
      lastActivityAt: this.launcher.activityTimestamp,
      lastHealthCheckAt: this.launcher.healthCheckTimestamp,
      restartCount: this.launcher.restarts,
      memoryRssBytes: this.launcher.engineState === 'running' ? process.memoryUsage().rss : null,
      tokensPerSec: this.lastTokensPerSec,
      ttftMs: this.lastTtftMs,
      error: this.launcher.error,
      download: this.modelManager.getDownloadProgress()
    }
  }

  private engineStartPromise: Promise<void> | null = null

  /**
   * Silently pre-warms `llama-server` in the background during App launch when
   * `autoStartOnLaunch` is enabled and both binary and active model are ready.
   * Never throws and never blocks window display.
   */
  async warmupOnAppLaunch(): Promise<LocalLlmStatusSnapshot> {
    const cfg = this.getRuntimeConfig()
    if (!cfg.autoStartOnLaunch) return this.getStatus()
    if (this.remoteEndpoint || this.launcher.getEndpointInfo()) return this.getStatus()
    const activeId = this.modelManager.getActiveModelId()
    const installed = activeId ? this.modelManager.getInstalledModel(activeId) : null
    if (!installed || !this.launcher.getBinaryPath()) {
      return this.getStatus()
    }
    try {
      return await this.ensureEngineRunning()
    } catch (err) {
      log.warn('Background llama-server warmup failed', {
        err: err instanceof Error ? err.message : String(err)
      })
      return this.getStatus()
    }
  }

  /**
   * Starts the selected installed local model when the managed engine is stopped.
   * No-op when a remote endpoint is bound, when the engine is already running/starting,
   * when no model is installed, or when the llama-server binary is missing. Never throws.
   */
  async ensureEngineRunning(): Promise<LocalLlmStatusSnapshot> {
    if (this.remoteEndpoint || this.launcher.getEndpointInfo()) return this.getStatus()
    if (this.launcher.engineState !== 'stopped') {
      if (this.engineStartPromise) await this.engineStartPromise
      return this.getStatus()
    }
    const activeId = this.modelManager.getActiveModelId()
    const installed = activeId ? this.modelManager.getInstalledModel(activeId) : null
    if (!installed || !this.launcher.getBinaryPath()) return this.getStatus()
    if (!this.engineStartPromise) {
      this.engineStartPromise = this.launcher
        .start(this.buildStartParams(installed))
        .then(() => undefined)
        .catch(() => undefined)
        .finally(() => {
          this.engineStartPromise = null
          this.emit('status-changed', this.getStatus())
        })
    }
    await this.engineStartPromise
    return this.getStatus()
  }

  recordMetrics(metrics: { ttftMs?: number; tokensPerSec?: number }): void {
    if (typeof metrics.ttftMs === 'number' && Number.isFinite(metrics.ttftMs)) {
      this.lastTtftMs = metrics.ttftMs
    }
    if (typeof metrics.tokensPerSec === 'number' && Number.isFinite(metrics.tokensPerSec)) {
      this.lastTokensPerSec = metrics.tokensPerSec
    }
    this.launcher.touchActivity()
    this.emit('status-changed', this.getStatus())
  }

  /**
   * Returns the active OpenAI-compatible endpoint + token for `utilityProcess` reverse RPC.
   * Prefers an explicitly bound remote endpoint (e.g. LAN/Mesh GPU `llama-server`) over the
   * local managed `LlamaLauncher` loopback server. Returns `null` when neither is active.
   */
  getActiveEndpointInfo(): LocalLlmEndpointInfo | null {
    if (this.remoteEndpoint) {
      return {
        baseUrl: this.remoteEndpoint.baseUrl,
        token: this.remoteEndpoint.token,
        modelId: this.remoteEndpoint.modelId,
        contextLength: this.remoteEndpoint.contextLength
      }
    }
    const info = this.launcher.getEndpointInfo()
    if (!info) return null
    this.launcher.touchActivity()
    return info
  }

  async bindRemoteEndpoint(input: RemoteEndpointBindInput): Promise<LocalLlmStatusSnapshot> {
    const baseUrl = normalizeRemoteBaseUrl(input.baseUrl)
    const modelId = input.modelId.trim()
    if (!modelId) {
      throw new Error('Remote endpoint modelId must be a non-empty string.')
    }
    const contextLength =
      typeof input.contextLength === 'number' &&
      Number.isInteger(input.contextLength) &&
      input.contextLength >= 256
        ? input.contextLength
        : 4096

    if (this.launcher.engineState !== 'stopped') {
      await this.launcher.stop()
    }

    this.remoteEndpoint = {
      baseUrl,
      token: typeof input.token === 'string' ? input.token.trim() : '',
      modelId,
      displayName: input.displayName?.trim() || modelId,
      contextLength,
      boundAt: Date.now()
    }
    const status = this.getStatus()
    this.emit('status-changed', status)
    return status
  }

  clearRemoteEndpoint(): LocalLlmStatusSnapshot {
    this.remoteEndpoint = null
    const status = this.getStatus()
    this.emit('status-changed', status)
    return status
  }

  async downloadModel(modelId: string): Promise<InstalledLocalModel> {
    const runningModelId =
      this.launcher.engineState !== 'stopped'
        ? (this.launcher.getEndpointInfo()?.modelId ?? this.modelManager.getActiveModelId())
        : null
    const needsRestart = runningModelId === modelId
    if (needsRestart) {
      await this.launcher.stop()
    }
    const installed = await this.modelManager.downloadModel(modelId)
    if (needsRestart && this.launcher.getBinaryPath()) {
      await this.launcher.start(this.buildStartParams(installed))
    }
    this.emit('status-changed', this.getStatus())
    return installed
  }

  cancelDownload(): boolean {
    const cancelled = this.modelManager.cancelDownload()
    this.emit('status-changed', this.getStatus())
    return cancelled
  }

  async switchModel(modelId: string, startEngine = true): Promise<LocalLlmStatusSnapshot> {
    this.remoteEndpoint = null
    const installed = this.modelManager.setActiveModel(modelId)
    if (startEngine && this.launcher.getBinaryPath()) {
      await this.launcher.start(this.buildStartParams(installed))
    } else if (this.launcher.engineState === 'running') {
      await this.launcher.stop()
    }
    const status = this.getStatus()
    this.emit('status-changed', status)
    return status
  }

  async importGguf(
    sourcePath: string,
    displayName?: string,
    options?: { expectedSha256?: string; startEngine?: boolean; preserveActiveModel?: boolean }
  ): Promise<InstalledLocalModel> {
    const imported = await this.modelManager.importGguf(sourcePath, displayName, {
      activate: options?.preserveActiveModel !== true
    })
    const expectedSha = options?.expectedSha256?.trim()
    if (expectedSha) {
      if (!HEX_SHA256_RE.test(expectedSha)) {
        this.modelManager.deleteModel(imported.id)
        throw new Error('expectedSha256 must be a valid 64-character hex string.')
      }
      if (!imported.sha256 || imported.sha256.toLowerCase() !== expectedSha.toLowerCase()) {
        this.modelManager.deleteModel(imported.id)
        throw new Error(
          `Imported GGUF SHA-256 mismatch: expected ${expectedSha.slice(0, 12)}..., got ${imported.sha256?.slice(0, 12) ?? 'none'}...`
        )
      }
    }
    this.remoteEndpoint = null
    if (options?.startEngine && this.launcher.getBinaryPath()) {
      await this.launcher.start(this.buildStartParams(imported))
    }
    this.emit('status-changed', this.getStatus())
    return imported
  }

  /**
   * One-click binding hook for `ola-local-model-hub`'s `localLlmManifest`:
   * - `mode === 'local'`: imports the GGUF into `~/.ola/models/` (verifying SHA-256 if given)
   *   and optionally starts the local managed `llama-server`.
   * - `mode === 'remote'`: binds the remote LAN/Mesh OpenAI-compatible endpoint directly.
   */
  async bindHubManifest(
    manifest: LocalLlmHubBindManifest,
    options?: { startEngine?: boolean }
  ): Promise<{
    mode: 'local' | 'remote'
    model?: InstalledLocalModel
    status: LocalLlmStatusSnapshot
  }> {
    if (!manifest || typeof manifest !== 'object') {
      throw new Error('Hub manifest must be an object.')
    }
    if (manifest.mode === 'remote') {
      if (!manifest.endpoint || !manifest.endpoint.trim()) {
        throw new Error('Remote hub manifest requires a non-empty endpoint.')
      }
      const stagedToken = resolveHubCredential(manifest.endpoint)
      const status = await this.bindRemoteEndpoint({
        baseUrl: manifest.endpoint,
        token: manifest.apiKey?.trim() || stagedToken || undefined,
        modelId: manifest.id,
        displayName: manifest.displayName,
        contextLength: manifest.contextLength
      })
      return { mode: 'remote', status }
    }
    if (manifest.mode === 'local') {
      if (!manifest.filePath || !manifest.filePath.trim()) {
        throw new Error('Local hub manifest requires a non-empty filePath.')
      }
      const runningModelId =
        this.launcher.engineState === 'running'
          ? (this.launcher.getEndpointInfo()?.modelId ?? null)
          : null
      const preserveActiveModel =
        options?.startEngine !== true && Boolean(runningModelId) && runningModelId !== manifest.id
      const model = await this.importGguf(manifest.filePath, manifest.displayName || manifest.id, {
        expectedSha256: manifest.sha256,
        startEngine: options?.startEngine,
        preserveActiveModel
      })
      return { mode: 'local', model, status: this.getStatus() }
    }
    throw new Error(
      `Unsupported hub manifest mode: ${String((manifest as { mode?: unknown }).mode)}`
    )
  }

  async deleteModel(modelId: string): Promise<boolean> {
    const activeId = this.modelManager.getActiveModelId()
    if (activeId === modelId && this.launcher.engineState !== 'stopped') {
      await this.launcher.stop()
    }
    const deleted = this.modelManager.deleteModel(modelId)
    this.emit('status-changed', this.getStatus())
    return deleted
  }

  getRecentLogs(limit?: number): string[] {
    return this.launcher.getRecentLogs(limit)
  }

  /**
   * Dry-run local inference for the model debug panel.
   * Never executes write tools and never escalates to cloud providers.
   */
  async debugInfer(
    input: DebugInferInput,
    deps: {
      fetchFn?: typeof fetch
      resolveSkillPrompt?: (
        prompt: string,
        mode: DebugInferMode
      ) => { matchedSkills: DebugMatchedSkill[]; systemPrompt: string }
    } = {}
  ): Promise<DebugInferResult> {
    const startedAt = Date.now()
    const mode: DebugInferMode =
      input.mode === 'skill' || input.mode === 'chat' || input.mode === 'auto'
        ? input.mode
        : 'auto'
    const dryRun = input.dryRun !== false
    const cfg = this.getRuntimeConfig()
    const temperature =
      typeof input.overrides?.temperature === 'number' &&
      Number.isFinite(input.overrides.temperature)
        ? Math.min(1.5, Math.max(0, input.overrides.temperature))
        : cfg.temperature
    const topP =
      typeof input.overrides?.topP === 'number' && Number.isFinite(input.overrides.topP)
        ? Math.min(1, Math.max(0.1, input.overrides.topP))
        : cfg.topP
    const maxTokens =
      typeof input.overrides?.maxTokens === 'number' && Number.isFinite(input.overrides.maxTokens)
        ? Math.min(4096, Math.max(64, Math.trunc(input.overrides.maxTokens)))
        : cfg.maxTokens

    const activeId = this.modelManager.getActiveModelId()
    const activeModel = activeId ? this.modelManager.getInstalledModel(activeId) : null
    const modelProfile = activeModel ? resolveLocalModelProfile(activeModel) : null

    const skillContext = deps.resolveSkillPrompt
      ? deps.resolveSkillPrompt(input.prompt, mode)
      : (() => {
          if (mode === 'chat') {
            return {
              matchedSkills: [] as DebugMatchedSkill[],
              systemPrompt: `${SYSTEM_BUTLER_PROMPT}\n请直接用简洁中文回答用户问题，不要输出工具调用标记。`
            }
          }
          const matches = getButlerSkillRegistry().matchSkills(input.prompt, { topK: 2 })
          const built = getButlerSkillRegistry().buildSkillExecutionPrompt(matches)
          return {
            matchedSkills: matches.map((m) => ({
              id: m.skill.id,
              title: m.skill.title,
              score: m.score
            })),
            systemPrompt: built.systemPrompt
          }
        })()

    const assembledSystemPrompt =
      typeof input.overrides?.systemPrompt === 'string' && input.overrides.systemPrompt.trim()
        ? input.overrides.systemPrompt.trim()
        : skillContext.systemPrompt

    const endpoint = this.getActiveEndpointInfo()
    if (!endpoint) {
      const totalMs = Date.now() - startedAt
      return {
        ok: false,
        dryRun,
        mode,
        matchedSkills: skillContext.matchedSkills,
        assembledSystemPrompt,
        rawModelOutput: '',
        parsedToolCall: null,
        ttftMs: totalMs,
        totalMs,
        tokensPerSec: null,
        engineModelId: activeModel?.id ?? null,
        modelProfile,
        error: 'Local engine is not running. Start or activate a local model first.'
      }
    }

    const fetchFn = deps.fetchFn ?? fetch
    const base = endpoint.baseUrl.replace(/\/+$/, '')
    const url = base.endsWith('/v1') ? `${base}/chat/completions` : `${base}/v1/chat/completions`
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 30_000)

    try {
      const response = await fetchFn(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(endpoint.token ? { Authorization: `Bearer ${endpoint.token}` } : {})
        },
        body: JSON.stringify({
          model: endpoint.modelId,
          temperature,
          top_p: topP,
          max_tokens: maxTokens,
          messages: [
            { role: 'system', content: assembledSystemPrompt },
            { role: 'user', content: input.prompt }
          ]
        }),
        signal: controller.signal
      })

      const ttftMs = Date.now() - startedAt
      if (!response.ok) {
        return {
          ok: false,
          dryRun,
          mode,
          matchedSkills: skillContext.matchedSkills,
          assembledSystemPrompt,
          rawModelOutput: '',
          parsedToolCall: null,
          ttftMs,
          totalMs: Date.now() - startedAt,
          tokensPerSec: null,
          engineModelId: endpoint.modelId,
          modelProfile,
          error: `Local engine returned HTTP ${response.status}`
        }
      }

      const payload = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>
        usage?: { completion_tokens?: number }
        timings?: { predicted_per_second?: number; prompt_ms?: number }
      }
      const totalMs = Math.max(1, Date.now() - startedAt)
      const rawModelOutput = payload.choices?.[0]?.message?.content ?? ''
      const calls = parseButlerToolCalls(rawModelOutput)
      const parsedToolCall = calls[0] ?? null

      let tokensPerSec: number | null = null
      if (typeof payload.timings?.predicted_per_second === 'number') {
        tokensPerSec = Math.round(payload.timings.predicted_per_second * 10) / 10
      } else if (typeof payload.usage?.completion_tokens === 'number' && totalMs > 0) {
        tokensPerSec = Math.round((payload.usage.completion_tokens / (totalMs / 1000)) * 10) / 10
      }

      const reportedTtft =
        typeof payload.timings?.prompt_ms === 'number'
          ? Math.round(payload.timings.prompt_ms)
          : ttftMs

      this.recordMetrics({
        ttftMs: reportedTtft,
        ...(tokensPerSec !== null ? { tokensPerSec } : {})
      })

      return {
        ok: true,
        dryRun,
        mode,
        matchedSkills: skillContext.matchedSkills,
        assembledSystemPrompt,
        rawModelOutput,
        parsedToolCall,
        ttftMs: reportedTtft,
        totalMs,
        tokensPerSec,
        engineModelId: endpoint.modelId,
        modelProfile
      }
    } catch (err) {
      const totalMs = Date.now() - startedAt
      return {
        ok: false,
        dryRun,
        mode,
        matchedSkills: skillContext.matchedSkills,
        assembledSystemPrompt,
        rawModelOutput: '',
        parsedToolCall: null,
        ttftMs: totalMs,
        totalMs,
        tokensPerSec: null,
        engineModelId: endpoint.modelId,
        modelProfile,
        error: redactLlamaLogLine(err instanceof Error ? err.message : String(err))
      }
    } finally {
      clearTimeout(timer)
    }
  }

  async stop(): Promise<LocalLlmStatusSnapshot> {
    this.remoteEndpoint = null
    await this.launcher.stop()
    const status = this.getStatus()
    this.emit('status-changed', status)
    return status
  }
}

let singleton: LocalLlmService | null = null

export function getLocalLlmService(): LocalLlmService {
  if (!singleton) {
    singleton = new LocalLlmService()
  }
  return singleton
}

export async function shutdownLocalLlmOnQuit(): Promise<void> {
  if (!singleton) return
  singleton.cancelDownload()
  await singleton.stop()
}

export function resetLocalLlmServiceForTests(): void {
  singleton = null
}
