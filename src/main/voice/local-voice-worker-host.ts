import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { createLogger } from '../../shared/logger'
import type { VoiceErrorCode } from '../../shared/voice'
import type { WorkerRequestMessage, WorkerResponseMessage } from './local-voice-worker'

const log = createLogger('local-voice-worker-host')

export const DEFAULT_IDLE_UNLOAD_MS = 300_000
export const DEFAULT_ASR_TIMEOUT_MS = 30_000
export const DEFAULT_TTS_TIMEOUT_MS = 45_000
const DEFAULT_CONTROL_TIMEOUT_MS = 10_000

export class LocalVoiceWorkerError extends Error {
  readonly code: VoiceErrorCode

  constructor(code: VoiceErrorCode, message: string) {
    super(message)
    this.name = 'LocalVoiceWorkerError'
    this.code = code
  }
}

export interface LocalVoiceRuntimeHealth {
  available: boolean
  loadedModels: string[]
  error?: string
}

export interface LocalVoiceWorkerLike {
  postMessage(value: unknown): void
  on(event: 'message', listener: (msg: WorkerResponseMessage) => void): this
  on(event: 'error', listener: (err: Error) => void): this
  on(event: 'exit', listener: (code: number) => void): this
  terminate(): Promise<number>
}

export interface LocalVoiceWorkerHostOptions {
  workerFactory?: (scriptPath: string) => LocalVoiceWorkerLike
  workerScriptPath?: string
  idleUnloadMs?: number
  asrTimeoutMs?: number
  ttsTimeoutMs?: number
}

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (reason: Error) => void
  timer: ReturnType<typeof setTimeout>
}

function resolveDefaultWorkerScriptPath(): string {
  const candidates = [
    join(__dirname, 'local-voice-worker.js'),
    join(__dirname, 'local-voice-worker.mjs'),
    join(__dirname, 'voice', 'local-voice-worker.js'),
    join(__dirname, 'voice', 'local-voice-worker.mjs')
  ]

  for (const candidate of candidates) {
    const unpacked = candidate.includes('app.asar')
      ? candidate.replace('app.asar', 'app.asar.unpacked')
      : candidate
    if (existsSync(unpacked)) return unpacked
    if (existsSync(candidate)) return candidate
  }

  // Return unpacked primary candidate as fallback so error message is informative
  const fallback = candidates[0]
  return fallback.includes('app.asar')
    ? fallback.replace('app.asar', 'app.asar.unpacked')
    : fallback
}

export class LocalVoiceWorkerHost {
  private readonly workerFactory: (scriptPath: string) => LocalVoiceWorkerLike
  private readonly explicitScriptPath?: string
  private idleUnloadMs: number
  private readonly asrTimeoutMs: number
  private readonly ttsTimeoutMs: number

  private worker: LocalVoiceWorkerLike | null = null
  private pending = new Map<string, PendingRequest>()
  private nextRequestId = 1
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private disposed = false

  constructor(options: LocalVoiceWorkerHostOptions = {}) {
    this.workerFactory =
      options.workerFactory ??
      ((scriptPath: string) => new Worker(scriptPath) as unknown as LocalVoiceWorkerLike)
    this.explicitScriptPath = options.workerScriptPath
    this.idleUnloadMs = options.idleUnloadMs ?? DEFAULT_IDLE_UNLOAD_MS
    this.asrTimeoutMs = options.asrTimeoutMs ?? DEFAULT_ASR_TIMEOUT_MS
    this.ttsTimeoutMs = options.ttsTimeoutMs ?? DEFAULT_TTS_TIMEOUT_MS
  }

  isWorkerActive(): boolean {
    return this.worker !== null
  }

  setIdleUnloadMs(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return
    this.idleUnloadMs = Math.round(ms)
    if (this.worker) {
      this.resetIdleTimer()
    }
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
  }

  private resetIdleTimer(): void {
    this.clearIdleTimer()
    if (this.idleUnloadMs <= 0 || !this.worker) return
    this.idleTimer = setTimeout(() => {
      void this.unloadAndTerminateForIdle()
    }, this.idleUnloadMs)
    if (typeof this.idleTimer.unref === 'function') {
      this.idleTimer.unref()
    }
  }

  private async unloadAndTerminateForIdle(): Promise<void> {
    this.clearIdleTimer()
    if (!this.worker || this.pending.size > 0) {
      if (this.worker && this.pending.size > 0) {
        this.resetIdleTimer()
      }
      return
    }
    try {
      await this.sendRequest('runtime:unload', {}, 3000)
    } catch {
      // Ignore unload errors during idle shutdown
    }
    await this.terminateWorker('idle auto-unload')
  }

  private ensureWorker(): LocalVoiceWorkerLike {
    if (this.disposed) {
      throw new LocalVoiceWorkerError(
        'LOCAL_RUNTIME_UNAVAILABLE',
        'Local voice worker host has been disposed'
      )
    }
    if (this.worker) {
      return this.worker
    }

    const scriptPath = this.explicitScriptPath ?? resolveDefaultWorkerScriptPath()
    if (!this.explicitScriptPath && !existsSync(scriptPath)) {
      throw new LocalVoiceWorkerError(
        'LOCAL_RUNTIME_UNAVAILABLE',
        `Local voice worker script not found at ${scriptPath}`
      )
    }

    let spawned: LocalVoiceWorkerLike
    try {
      spawned = this.workerFactory(scriptPath)
    } catch (error) {
      throw new LocalVoiceWorkerError(
        'LOCAL_RUNTIME_UNAVAILABLE',
        `Failed to spawn local voice worker: ${error instanceof Error ? error.message : String(error)}`
      )
    }

    this.worker = spawned

    spawned.on('message', (msg: WorkerResponseMessage) => {
      const pending = this.pending.get(msg.id)
      if (!pending) return
      clearTimeout(pending.timer)
      this.pending.delete(msg.id)

      if (msg.ok) {
        pending.resolve(msg.data)
      } else {
        pending.reject(
          new LocalVoiceWorkerError(
            msg.errorCode ?? 'LOCAL_INFERENCE_FAILED',
            msg.errorMessage ?? 'Local voice worker returned an error'
          )
        )
      }
    })

    spawned.on('error', (err: Error) => {
      if (this.worker !== spawned) return
      log.warn('Local voice worker emitted error', { error: err.message })
      this.handleWorkerFailure(
        spawned,
        new LocalVoiceWorkerError(
          'LOCAL_INFERENCE_FAILED',
          `Local voice worker error: ${err.message}`
        )
      )
    })

    spawned.on('exit', (code: number) => {
      if (this.worker !== spawned) return
      log.info('Local voice worker exited', { code })
      this.handleWorkerFailure(
        spawned,
        new LocalVoiceWorkerError(
          'LOCAL_INFERENCE_FAILED',
          `Local voice worker exited unexpectedly (code ${code})`
        )
      )
    })

    return spawned
  }

  private handleWorkerFailure(failedWorker: LocalVoiceWorkerLike, error: Error): void {
    if (this.worker === failedWorker) {
      this.worker = null
    }
    this.clearIdleTimer()
    const entries = Array.from(this.pending.values())
    this.pending.clear()
    for (const entry of entries) {
      clearTimeout(entry.timer)
      entry.reject(error)
    }
  }

  private async terminateWorker(reason: string): Promise<void> {
    this.clearIdleTimer()
    const current = this.worker
    this.worker = null
    if (!current) return
    try {
      await current.terminate()
    } catch (error) {
      log.warn('Failed to terminate local voice worker', {
        reason,
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }

  private sendRequest<T>(
    type: WorkerRequestMessage['type'],
    payload: unknown,
    timeoutMs: number
  ): Promise<T> {
    const worker = this.ensureWorker()
    const id = `req_${this.nextRequestId++}`
    this.resetIdleTimer()

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return
        this.pending.delete(id)
        const timeoutErr = new LocalVoiceWorkerError(
          'LOCAL_INFERENCE_FAILED',
          `Local voice worker timed out after ${timeoutMs}ms (${type})`
        )
        // Reject all other pending requests and terminate broken worker so next call respawns cleanly
        this.handleWorkerFailure(worker, timeoutErr)
        void worker.terminate().catch(() => {})
        reject(timeoutErr)
      }, timeoutMs)

      if (typeof timer.unref === 'function') {
        timer.unref()
      }

      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer
      })

      try {
        worker.postMessage({ id, type, payload } satisfies WorkerRequestMessage)
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        const postErr = new LocalVoiceWorkerError(
          'LOCAL_INFERENCE_FAILED',
          `Failed to post message to local voice worker: ${error instanceof Error ? error.message : String(error)}`
        )
        this.handleWorkerFailure(worker, postErr)
        void worker.terminate().catch(() => {})
        reject(postErr)
      }
    })
  }

  async checkHealth(): Promise<LocalVoiceRuntimeHealth> {
    try {
      return await this.sendRequest<LocalVoiceRuntimeHealth>(
        'runtime:health',
        {},
        DEFAULT_CONTROL_TIMEOUT_MS
      )
    } catch (error) {
      return {
        available: false,
        loadedModels: [],
        error: error instanceof Error ? error.message : String(error)
      }
    }
  }

  async unload(kind?: 'asr' | 'tts'): Promise<void> {
    if (!this.worker) return
    try {
      await this.sendRequest('runtime:unload', { kind }, DEFAULT_CONTROL_TIMEOUT_MS)
    } catch {
      // Ignore unload error
    }
  }

  async transcribePcm16(
    pcmBytes: Uint8Array,
    sampleRate: number,
    modelDir: string,
    language?: string
  ): Promise<{ text: string; elapsedMs: number }> {
    return this.sendRequest<{ text: string; elapsedMs: number }>(
      'asr:transcribe',
      { pcmBytes, sampleRate, modelDir, language },
      this.asrTimeoutMs
    )
  }

  async synthesize(params: {
    text: string
    modelDir: string
    modelId: string
    speakerId: number
    speed: number
  }): Promise<{ samples: Float32Array; sampleRate: number }> {
    return this.sendRequest<{ samples: Float32Array; sampleRate: number }>(
      'tts:synthesize',
      params,
      this.ttsTimeoutMs
    )
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.clearIdleTimer()
    const worker = this.worker
    if (worker) {
      this.handleWorkerFailure(
        worker,
        new LocalVoiceWorkerError('LOCAL_RUNTIME_UNAVAILABLE', 'Local voice worker host disposed')
      )
      await worker.terminate().catch(() => {})
    }
  }
}

let singletonHost: LocalVoiceWorkerHost | null = null

export function getLocalVoiceWorkerHost(): LocalVoiceWorkerHost {
  if (!singletonHost) {
    singletonHost = new LocalVoiceWorkerHost()
  }
  return singletonHost
}

export function resetLocalVoiceWorkerHostForTests(): void {
  if (singletonHost) {
    void singletonHost.dispose()
    singletonHost = null
  }
}
