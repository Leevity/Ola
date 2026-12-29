/**
 * Lifecycle manager for the local `llama-server` subprocess.
 *
 * Security invariants:
 * - Always binds strictly to `127.0.0.1` on an OS-assigned ephemeral port (`port = 0` resolution).
 * - Always injects a freshly generated random Bearer token via `--api-key`.
 * - Never exposes the token in logs or renderer-facing status snapshots.
 * - Automatically unloads after 5 minutes of inactivity and terminates cleanly on app quit.
 */

import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import {
  LOCAL_LLM_IDLE_UNLOAD_MS,
  redactLlamaLogLine,
  type LocalEngineState,
  type LocalLlmEndpointInfo
} from '../../shared/local-llm/contracts'
import { createLogger } from '../../shared/logger'
import { olaDataRoot } from '../lib/ola-data-root'

const log = createLogger('local-llm:launcher')

const MAX_LOG_RING_ENTRIES = 200
const skipChatParsingSupportCache = new Map<string, boolean>()

export const MAX_LLAMA_RESTARTS = 2
const RESTART_BACKOFF_MS = [800, 2500] as const
const DEFAULT_HEALTH_TIMEOUT_MS = 20_000
const DEFAULT_HEALTH_POLL_MS = 250

export function probeSupportsSkipChatParsing(binaryPath: string): boolean {
  const cached = skipChatParsingSupportCache.get(binaryPath)
  if (cached !== undefined) return cached
  let supported = false
  try {
    const stdout = execFileSync(binaryPath, ['--help'], {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    supported = stdout.includes('--skip-chat-parsing')
  } catch (err) {
    const e = err as { stdout?: string | Buffer; stderr?: string | Buffer }
    const combined = `${e?.stdout ?? ''}\n${e?.stderr ?? ''}`
    supported = combined.includes('--skip-chat-parsing')
  }
  skipChatParsingSupportCache.set(binaryPath, supported)
  return supported
}

export interface LlamaLauncherOptions {
  binaryPathOverride?: string
  /** Optional explicit path to the router chat template (which strips empty tool `parameters`). */
  routerTemplatePathOverride?: string
  /** Optional override for whether the llama-server binary supports `--skip-chat-parsing`. */
  skipChatParsingSupported?: boolean
  resourcesPath?: string
  repoRoot?: string
  idleUnloadMs?: number
  healthTimeoutMs?: number
  healthPollMs?: number
  maxRestarts?: number
  fetchFn?: typeof fetch
  spawnFn?: typeof spawn
  findFreePortFn?: () => Promise<number>
}

export interface LlamaStartParams {
  modelId: string
  modelPath: string
  contextLength?: number
  threads?: number
  gpuLayers?: number
  idleUnloadMs?: number
  useRouterTemplate?: boolean
}

export function generateLlamaApiToken(): string {
  return randomBytes(24).toString('base64url')
}

export const ROUTER_CHAT_TEMPLATE_RELATIVE = path.join(
  'resources',
  'local-llm',
  'qwen-tool-router.jinja'
)

/**
 * Resolves the router chat template that matches the v4 training/GGUF-smoke prompt layout
 * (drops empty `parameters: {}` injected by llama-server's built-in Qwen template).
 */
export function resolveRouterChatTemplatePath(
  options: Pick<
    LlamaLauncherOptions,
    'routerTemplatePathOverride' | 'resourcesPath' | 'repoRoot'
  > = {}
): string | null {
  const candidates: string[] = []
  if (options.routerTemplatePathOverride) candidates.push(options.routerTemplatePathOverride)
  const resourcesPath =
    options.resourcesPath ?? (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  if (resourcesPath) {
    candidates.push(path.join(resourcesPath, 'local-llm', 'qwen-tool-router.jinja'))
  }
  const root = options.repoRoot ?? process.cwd()
  candidates.push(path.join(root, ROUTER_CHAT_TEMPLATE_RELATIVE))
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate
      }
    } catch {
      // ignore unreadable entries
    }
  }
  return null
}

/**
 * Environment variable pointing at a llama-server executable (or a directory that
 * contains it). Lets developers and users use an existing llama.cpp build without
 * copying it into the app bundle.
 */
export const LLAMA_SERVER_PATH_ENV = 'OLA_LLAMA_SERVER_PATH'

function isFile(candidate: string): boolean {
  try {
    return fs.existsSync(candidate) && fs.statSync(candidate).isFile()
  } catch {
    return false
  }
}

/** Ordered list of locations probed for the local llama-server binary. */
export function listLlamaServerBinaryCandidates(
  options: Pick<LlamaLauncherOptions, 'binaryPathOverride' | 'resourcesPath' | 'repoRoot'> = {}
): string[] {
  const binaryName = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server'
  const candidates: string[] = []
  if (options.binaryPathOverride) candidates.push(options.binaryPathOverride)
  const envPath = process.env[LLAMA_SERVER_PATH_ENV]?.trim().replace(/^"|"$/g, '')
  if (envPath) {
    candidates.push(envPath)
    candidates.push(path.join(envPath, binaryName))
  }
  const resourcesPath =
    options.resourcesPath ?? (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  if (resourcesPath) {
    candidates.push(path.join(resourcesPath, 'bin', binaryName))
    candidates.push(path.join(resourcesPath, 'local-llm', binaryName))
  }
  const root = options.repoRoot ?? process.cwd()
  candidates.push(
    path.join(root, 'build', 'local-llm', `${process.platform}-${process.arch}`, binaryName)
  )
  candidates.push(path.join(root, 'resources', 'bin', binaryName))

  // User-managed install locations under the Ola data root (~/.ola).
  try {
    const dataRoot = olaDataRoot()
    candidates.push(path.join(dataRoot, 'bin', binaryName))
    candidates.push(path.join(dataRoot, 'local-llm', binaryName))
    candidates.push(
      path.join(dataRoot, 'local-llm', process.platform + '-' + process.arch, binaryName)
    )
  } catch {
    // Invalid isolated data root override; skip user-managed locations.
  }

  // Also check standard PATH locations
  const pathEnv = process.env.PATH ?? ''
  for (const dir of pathEnv.split(path.delimiter)) {
    if (dir) candidates.push(path.join(dir, binaryName))
  }

  return candidates
}

export function resolveLlamaServerBinaryPath(
  options: Pick<LlamaLauncherOptions, 'binaryPathOverride' | 'resourcesPath' | 'repoRoot'> = {}
): string | null {
  if (options.binaryPathOverride && isFile(options.binaryPathOverride)) {
    return options.binaryPathOverride
  }
  for (const candidate of listLlamaServerBinaryCandidates(options)) {
    if (isFile(candidate)) return candidate
  }
  return null
}

async function defaultFindFreePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      if (!addr || typeof addr === 'string') {
        server.close()
        reject(new Error('Failed to allocate ephemeral localhost port for llama-server'))
        return
      }
      const port = addr.port
      server.close((err) => {
        if (err) reject(err)
        else resolve(port)
      })
    })
  })
}

export class LlamaLauncher extends EventEmitter {
  private child: ChildProcess | null = null
  private state: LocalEngineState = 'stopped'
  private endpointInfo: LocalLlmEndpointInfo | null = null
  private lastStartParams: LlamaStartParams | null = null
  private lastActivityAt: number | null = null
  private lastHealthCheckAt: number | null = null
  private lastError: string | null = null
  private restartCount = 0
  private stopping = false
  private idleTimer: ReturnType<typeof setInterval> | null = null
  private restartTimer: ReturnType<typeof setTimeout> | null = null
  private activeIdleUnloadMs: number
  private readonly logRing: string[] = []

  private readonly idleUnloadMs: number
  private readonly healthTimeoutMs: number
  private readonly healthPollMs: number
  private readonly maxRestarts: number
  private readonly fetchFn: typeof fetch
  private readonly spawnFn: typeof spawn
  private readonly findFreePortFn: () => Promise<number>
  private readonly skipChatParsingSupported?: boolean
  private readonly binaryOptions: Pick<
    LlamaLauncherOptions,
    'binaryPathOverride' | 'routerTemplatePathOverride' | 'resourcesPath' | 'repoRoot'
  >

  constructor(options: LlamaLauncherOptions = {}) {
    super()
    this.skipChatParsingSupported = options.skipChatParsingSupported
    this.binaryOptions = {
      binaryPathOverride: options.binaryPathOverride,
      routerTemplatePathOverride: options.routerTemplatePathOverride,
      resourcesPath: options.resourcesPath,
      repoRoot: options.repoRoot
    }
    this.idleUnloadMs = options.idleUnloadMs ?? LOCAL_LLM_IDLE_UNLOAD_MS
    this.activeIdleUnloadMs = this.idleUnloadMs
    this.healthTimeoutMs = options.healthTimeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS
    this.healthPollMs = options.healthPollMs ?? DEFAULT_HEALTH_POLL_MS
    this.maxRestarts = options.maxRestarts ?? MAX_LLAMA_RESTARTS
    this.fetchFn = options.fetchFn ?? fetch
    this.spawnFn = options.spawnFn ?? spawn
    this.findFreePortFn = options.findFreePortFn ?? defaultFindFreePort
  }

  get engineState(): LocalEngineState {
    return this.state
  }

  get pid(): number | null {
    return this.child?.pid ?? null
  }

  get restarts(): number {
    return this.restartCount
  }

  get error(): string | null {
    return this.lastError
  }

  get activityTimestamp(): number | null {
    return this.lastActivityAt
  }

  get healthCheckTimestamp(): number | null {
    return this.lastHealthCheckAt
  }

  getBinaryPath(): string | null {
    return resolveLlamaServerBinaryPath(this.binaryOptions)
  }

  getRouterTemplatePath(): string | null {
    return resolveRouterChatTemplatePath(this.binaryOptions)
  }

  getEndpointInfo(): LocalLlmEndpointInfo | null {
    if (this.state !== 'running' || !this.endpointInfo) return null
    return { ...this.endpointInfo }
  }

  touchActivity(): void {
    this.lastActivityAt = Date.now()
  }

  getRecentLogs(limit = MAX_LOG_RING_ENTRIES): string[] {
    const safeLimit = Math.max(0, Math.min(MAX_LOG_RING_ENTRIES, Math.trunc(limit)))
    if (safeLimit === 0) return []
    return this.logRing.slice(-safeLimit)
  }

  private pushLogChunk(stream: 'stdout' | 'stderr', chunk: Buffer | string): void {
    const lines = String(chunk).split(/\r?\n/)
    for (const raw of lines) {
      const trimmed = raw.trim()
      if (!trimmed) continue
      const safe = redactLlamaLogLine(trimmed).slice(0, 500)
      const entry = `[${stream}] ${safe}`
      this.logRing.push(entry)
      if (this.logRing.length > MAX_LOG_RING_ENTRIES) {
        this.logRing.splice(0, this.logRing.length - MAX_LOG_RING_ENTRIES)
      }
      if (stream === 'stderr') {
        log.debug('llama-server stderr', { line: safe.slice(0, 300) })
      }
    }
  }

  private setState(next: LocalEngineState, error: string | null = null): void {
    this.state = next
    this.lastError = error
    this.emit('state-changed', { state: next, error })
  }

  async start(params: LlamaStartParams): Promise<LocalLlmEndpointInfo> {
    const binaryPath = this.getBinaryPath()
    if (!binaryPath) {
      const msg = 'llama-server binary not found on this machine.'
      this.setState('error', msg)
      throw new Error(msg)
    }
    if (!fs.existsSync(params.modelPath)) {
      const msg = `Model file not found: ${params.modelPath}`
      this.setState('error', msg)
      throw new Error(msg)
    }

    await this.stop()
    this.stopping = false
    this.lastStartParams = { ...params }
    this.restartCount = 0
    return await this.spawnAndWait(binaryPath, params)
  }

  private async spawnAndWait(
    binaryPath: string,
    params: LlamaStartParams
  ): Promise<LocalLlmEndpointInfo> {
    this.setState('starting', null)
    const port = await this.findFreePortFn()
    const token = generateLlamaApiToken()
    const contextLength = params.contextLength ?? 4096
    const args = [
      '--model',
      params.modelPath,
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
      '--ctx-size',
      String(contextLength),
      '--api-key',
      token
    ]
    if (params.useRouterTemplate === true) {
      const supportsSkip = this.skipChatParsingSupported ?? probeSupportsSkipChatParsing(binaryPath)
      if (supportsSkip) {
        args.push('--skip-chat-parsing')
      }
      const routerTemplatePath = this.getRouterTemplatePath()
      if (routerTemplatePath) {
        args.push('--jinja', '--chat-template-file', routerTemplatePath)
      }
    }
    if (params.threads && params.threads > 0) {
      args.push('--threads', String(Math.floor(params.threads)))
    }
    if (typeof params.gpuLayers === 'number' && Number.isFinite(params.gpuLayers)) {
      args.push('-ngl', String(Math.trunc(params.gpuLayers)))
    }
    this.activeIdleUnloadMs =
      typeof params.idleUnloadMs === 'number' &&
      Number.isFinite(params.idleUnloadMs) &&
      params.idleUnloadMs >= 0
        ? Math.trunc(params.idleUnloadMs)
        : this.idleUnloadMs

    const launchLogs: string[] = []
    const child = this.spawnFn(binaryPath, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    })
    this.child = child

    child.stdout?.on('data', (chunk: Buffer | string) => {
      this.pushLogChunk('stdout', chunk)
    })

    child.stderr?.on('data', (chunk: Buffer | string) => {
      this.pushLogChunk('stderr', chunk)
      for (const raw of String(chunk).split(/\r?\n/)) {
        const trimmed = raw.trim()
        if (!trimmed) continue
        launchLogs.push(redactLlamaLogLine(trimmed).slice(0, 300))
        if (launchLogs.length > 20) launchLogs.shift()
      }
    })

    child.once('exit', (code, signal) => {
      if (this.child === child) {
        this.child = null
      }
      if (this.stopping) return
      log.warn('llama-server exited unexpectedly', { code, signal, modelId: params.modelId })
      this.endpointInfo = null
      this.stopIdleWatcher()
      if (this.restartCount < this.maxRestarts && this.lastStartParams) {
        const delay =
          RESTART_BACKOFF_MS[Math.min(this.restartCount, RESTART_BACKOFF_MS.length - 1)] ?? 2000
        this.restartCount += 1
        this.setState('starting', `llama-server crashed (exit=${code}); retrying`)
        this.restartTimer = setTimeout(() => {
          this.restartTimer = null
          if (this.stopping || !this.lastStartParams) return
          const bin = this.getBinaryPath()
          if (!bin) {
            this.setState('error', 'llama-server binary disappeared during retry')
            return
          }
          void this.spawnAndWait(bin, this.lastStartParams).catch((err) => {
            log.warn('llama-server auto-restart failed', {
              err: err instanceof Error ? err.message : String(err)
            })
          })
        }, delay)
        this.restartTimer.unref?.()
      } else {
        this.setState('error', `llama-server exited unexpectedly (code=${code}, signal=${signal})`)
      }
    })

    const baseUrl = `http://127.0.0.1:${port}`
    const healthy = await this.waitForHealth(baseUrl, token)
    if (!healthy) {
      await this.killChild()
      const errDetail =
        [...launchLogs]
          .reverse()
          .find((line) => /error|invalid|failed|cannot|unable/i.test(line)) ??
        launchLogs[launchLogs.length - 1]
      const msg = errDetail
        ? `llama-server failed health check before timeout: ${errDetail}`
        : 'llama-server failed health check before timeout.'
      this.setState('error', msg)
      throw new Error(msg)
    }

    const info: LocalLlmEndpointInfo = {
      baseUrl,
      token,
      modelId: params.modelId,
      contextLength
    }
    this.endpointInfo = info
    this.lastActivityAt = Date.now()
    this.lastHealthCheckAt = Date.now()
    this.setState('running', null)
    this.startIdleWatcher()
    return { ...info }
  }

  private async waitForHealth(baseUrl: string, token: string): Promise<boolean> {
    const deadline = Date.now() + this.healthTimeoutMs
    while (Date.now() < deadline) {
      if (this.stopping || !this.child) return false
      try {
        const res = await this.fetchFn(`${baseUrl}/health`, {
          method: 'GET',
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(1500)
        })
        if (res.ok) {
          this.lastHealthCheckAt = Date.now()
          return true
        }
      } catch {
        // Server still warming up
      }
      await new Promise((resolve) => setTimeout(resolve, this.healthPollMs))
    }
    return false
  }

  async checkHealth(): Promise<boolean> {
    if (!this.endpointInfo || this.state !== 'running') return false
    try {
      const res = await this.fetchFn(`${this.endpointInfo.baseUrl}/health`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${this.endpointInfo.token}` },
        signal: AbortSignal.timeout(1500)
      })
      this.lastHealthCheckAt = Date.now()
      return res.ok
    } catch {
      return false
    }
  }

  private startIdleWatcher(): void {
    this.stopIdleWatcher()
    if (this.activeIdleUnloadMs <= 0) return
    const checkEvery = Math.max(100, Math.min(30_000, Math.floor(this.activeIdleUnloadMs / 4)))
    this.idleTimer = setInterval(() => {
      if (this.state !== 'running' || !this.lastActivityAt) return
      if (Date.now() - this.lastActivityAt >= this.activeIdleUnloadMs) {
        log.info('Idle timeout reached; unloading local llama-server', {
          idleUnloadMs: this.activeIdleUnloadMs
        })
        this.emit('idle-unload')
        void this.stop()
      }
    }, checkEvery)
    this.idleTimer.unref?.()
  }

  private stopIdleWatcher(): void {
    if (this.idleTimer) {
      clearInterval(this.idleTimer)
      this.idleTimer = null
    }
  }

  private async killChild(): Promise<void> {
    const child = this.child
    this.child = null
    if (!child || child.exitCode !== null || child.killed) return
    await new Promise<void>((resolve) => {
      const forceTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          // ignore
        }
        resolve()
      }, 3000)
      forceTimer.unref?.()
      child.once('exit', () => {
        clearTimeout(forceTimer)
        resolve()
      })
      try {
        child.kill('SIGTERM')
      } catch {
        clearTimeout(forceTimer)
        resolve()
      }
    })
  }

  async stop(): Promise<void> {
    this.stopping = true
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
    this.stopIdleWatcher()
    if (this.child) {
      this.setState('unloading', null)
      await this.killChild()
    }
    this.endpointInfo = null
    if (this.state !== 'stopped') {
      this.setState('stopped', null)
    }
  }
}
