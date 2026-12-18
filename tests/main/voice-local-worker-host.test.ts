import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  WorkerRequestMessage,
  WorkerResponseMessage
} from '../../src/main/voice/local-voice-worker'
import {
  LocalVoiceWorkerError,
  LocalVoiceWorkerHost,
  type LocalVoiceWorkerLike
} from '../../src/main/voice/local-voice-worker-host'

class FakeWorker extends EventEmitter implements LocalVoiceWorkerLike {
  readonly messages: WorkerRequestMessage[] = []
  terminated = false
  handler?: (msg: WorkerRequestMessage, worker: FakeWorker) => void

  postMessage(value: unknown): void {
    const msg = value as WorkerRequestMessage
    this.messages.push(msg)
    this.handler?.(msg, this)
  }

  async terminate(): Promise<number> {
    this.terminated = true
    return 0
  }

  reply(response: WorkerResponseMessage): void {
    this.emit('message', response)
  }
}

describe('voice local-voice-worker-host', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('lazily spawns worker on first request and checks health', async () => {
    const spawned: FakeWorker[] = []
    const host = new LocalVoiceWorkerHost({
      workerScriptPath: '/fake/local-voice-worker.js',
      workerFactory: () => {
        const w = new FakeWorker()
        w.handler = (msg, worker) => {
          if (msg.type === 'runtime:health') {
            worker.reply({
              id: msg.id,
              ok: true,
              data: { available: true, loadedModels: [] }
            })
          }
        }
        spawned.push(w)
        return w
      }
    })

    expect(host.isWorkerActive()).toBe(false)
    expect(spawned).toHaveLength(0)

    const health = await host.checkHealth()
    expect(health.available).toBe(true)
    expect(host.isWorkerActive()).toBe(true)
    expect(spawned).toHaveLength(1)

    await host.dispose()
  })

  it('auto-unloads and terminates worker after idleUnloadMs', async () => {
    vi.useFakeTimers()
    const spawned: FakeWorker[] = []

    const host = new LocalVoiceWorkerHost({
      workerScriptPath: '/fake/local-voice-worker.js',
      idleUnloadMs: 1000,
      workerFactory: () => {
        const w = new FakeWorker()
        w.handler = (msg, worker) => {
          if (msg.type === 'runtime:health') {
            worker.reply({ id: msg.id, ok: true, data: { available: true, loadedModels: [] } })
          } else if (msg.type === 'runtime:unload') {
            worker.reply({ id: msg.id, ok: true, data: { unloaded: true } })
          }
        }
        spawned.push(w)
        return w
      }
    })

    await host.checkHealth()
    expect(host.isWorkerActive()).toBe(true)

    await vi.advanceTimersByTimeAsync(1100)

    expect(spawned[0].messages.some((m) => m.type === 'runtime:unload')).toBe(true)
    expect(spawned[0].terminated).toBe(true)
    expect(host.isWorkerActive()).toBe(false)

    await host.dispose()
  })

  it('rejects on timeout, terminates broken worker, and recovers on next request', async () => {
    vi.useFakeTimers()
    let callCount = 0
    const spawned: FakeWorker[] = []

    const host = new LocalVoiceWorkerHost({
      workerScriptPath: '/fake/local-voice-worker.js',
      asrTimeoutMs: 500,
      idleUnloadMs: 0,
      workerFactory: () => {
        callCount += 1
        const idx = callCount
        const w = new FakeWorker()
        w.handler = (msg, worker) => {
          if (idx === 1) {
            // Simulate hung worker on first spawn
            return
          }
          if (msg.type === 'asr:transcribe') {
            worker.reply({
              id: msg.id,
              ok: true,
              data: { text: 'recovered text', elapsedMs: 12 }
            })
          }
        }
        spawned.push(w)
        return w
      }
    })

    const firstPromise = host.transcribePcm16(new Uint8Array(320), 16000, '/tmp/model')
    const assertion = expect(firstPromise).rejects.toMatchObject({
      code: 'LOCAL_INFERENCE_FAILED'
    })

    await vi.advanceTimersByTimeAsync(600)
    await assertion

    expect(spawned[0].terminated).toBe(true)
    expect(host.isWorkerActive()).toBe(false)

    // Next call should cleanly respawn a new worker and succeed
    const secondResult = await host.transcribePcm16(new Uint8Array(320), 16000, '/tmp/model')
    expect(secondResult.text).toBe('recovered text')
    expect(spawned).toHaveLength(2)

    await host.dispose()
  })

  it('recovers cleanly after worker crash / unexpected exit', async () => {
    let callCount = 0
    const spawned: FakeWorker[] = []

    const host = new LocalVoiceWorkerHost({
      workerScriptPath: '/fake/local-voice-worker.js',
      idleUnloadMs: 0,
      workerFactory: () => {
        callCount += 1
        const idx = callCount
        const w = new FakeWorker()
        w.handler = (msg, worker) => {
          if (idx === 1) {
            queueMicrotask(() => worker.emit('exit', 139))
            return
          }
          worker.reply({
            id: msg.id,
            ok: true,
            data: { samples: new Float32Array([0.1, 0.2]), sampleRate: 24000 }
          })
        }
        spawned.push(w)
        return w
      }
    })

    await expect(
      host.synthesize({
        text: 'crash test',
        modelDir: '/tmp/kokoro',
        modelId: 'kokoro-multi-lang-v1-int8',
        speakerId: 0,
        speed: 1.0
      })
    ).rejects.toBeInstanceOf(LocalVoiceWorkerError)

    expect(host.isWorkerActive()).toBe(false)

    const recovered = await host.synthesize({
      text: 'after crash',
      modelDir: '/tmp/kokoro',
      modelId: 'kokoro-multi-lang-v1-int8',
      speakerId: 0,
      speed: 1.0
    })

    expect(recovered.sampleRate).toBe(24000)
    expect(recovered.samples.length).toBe(2)
    expect(spawned).toHaveLength(2)

    await host.dispose()
  })
})
