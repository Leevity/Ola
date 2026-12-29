import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_LOCAL_LLM_RUNTIME_CONFIG,
  normalizeLocalLlmRuntimeConfig
} from '../../src/shared/local-llm/contracts'
import { LlamaLauncher } from '../../src/main/local-llm/llama-launcher'
import { LocalModelManager } from '../../src/main/local-llm/model-manager'
import { LocalLlmService } from '../../src/main/local-llm/service'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function createFakeChild(pid = 42424) {
  const child = new EventEmitter() as EventEmitter & {
    pid: number
    stdout: EventEmitter
    stderr: EventEmitter
    exitCode: number | null
    killed: boolean
    kill: (signal?: string) => boolean
  }
  child.pid = pid
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.exitCode = null
  child.killed = false
  child.kill = () => {
    if (child.killed) return true
    child.killed = true
    child.exitCode = 0
    queueMicrotask(() => child.emit('exit', 0, null))
    return true
  }
  return child
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('WP-BL-1: local-llm warmup & runtime config', () => {
  it('normalizes and clamps LocalLlmRuntimeConfig safely', () => {
    const normalized = normalizeLocalLlmRuntimeConfig({
      autoStartOnLaunch: false,
      strictLocalOnly: true,
      idleUnloadMs: -500,
      ctxSize: 999999,
      threads: -4,
      gpuLayers: 9999,
      temperature: 5,
      topP: 0.01,
      maxTokens: 10
    })

    expect(normalized.autoStartOnLaunch).toBe(false)
    expect(normalized.strictLocalOnly).toBe(true)
    expect(normalized.idleUnloadMs).toBe(0)
    expect(normalized.ctxSize).toBe(32768)
    expect(normalized.threads).toBe(0)
    expect(normalized.gpuLayers).toBe(999)
    expect(normalized.temperature).toBe(1.5)
    expect(normalized.topP).toBe(0.1)
    expect(normalized.maxTokens).toBe(64)
    expect(DEFAULT_LOCAL_LLM_RUNTIME_CONFIG.autoStartOnLaunch).toBe(true)
    expect(DEFAULT_LOCAL_LLM_RUNTIME_CONFIG.strictLocalOnly).toBe(true)
  })

  it('silently starts llama-server on warmupOnAppLaunch when binary and active model are ready', async () => {
    const dir = makeTempDir('ola-bl1-warmup-')
    const modelsDir = path.join(dir, 'models')
    const binaryPath = path.join(dir, 'llama-server')
    const ggufPath = path.join(dir, 'sample.gguf')
    fs.writeFileSync(binaryPath, '#!/bin/sh\n', 'utf8')
    fs.writeFileSync(ggufPath, Buffer.from('GGUF-TEST-DATA'))

    const spawnedArgs: string[][] = []
    const launcher = new LlamaLauncher({
      binaryPathOverride: binaryPath,
      healthPollMs: 10,
      healthTimeoutMs: 1000,
      findFreePortFn: async () => 18101,
      spawnFn: ((_bin: string, args: string[]) => {
        spawnedArgs.push(args)
        return createFakeChild()
      }) as never,
      fetchFn: (async () => new Response('ok', { status: 200 })) as typeof fetch
    })

    const modelManager = new LocalModelManager({ modelsDir })
    const service = new LocalLlmService({ launcher, modelManager })
    await service.importGguf(ggufPath, 'Test Model', { startEngine: false })

    const status = await service.warmupOnAppLaunch()
    expect(status.engineState).toBe('running')
    expect(status.endpoint).toBe('http://127.0.0.1:18101')
    expect(spawnedArgs).toHaveLength(1)
    expect(spawnedArgs[0]).toContain('-ngl')
    expect(spawnedArgs[0]).toContain('-1')

    await service.stop()
  })

  it('does not throw when binary or active model is missing during warmupOnAppLaunch', async () => {
    const dir = makeTempDir('ola-bl1-missing-')
    const modelsDir = path.join(dir, 'models')
    const missingBinary = path.join(dir, 'non-existent-llama-server')
    const launcher = new LlamaLauncher({
      binaryPathOverride: missingBinary,
      resourcesPath: dir,
      repoRoot: dir
    })
    const modelManager = new LocalModelManager({ modelsDir })
    const service = new LocalLlmService({ launcher, modelManager })

    // No model installed
    const status1 = await service.warmupOnAppLaunch()
    expect(status1.engineState).toBe('stopped')

    // Model installed, binary still missing
    const ggufPath = path.join(dir, 'model.gguf')
    fs.writeFileSync(ggufPath, Buffer.from('GGUF-TEST'))
    await service.importGguf(ggufPath, 'No Binary Model', { startEngine: false })
    const status2 = await service.warmupOnAppLaunch()
    expect(status2.engineState).toBe('stopped')
  })

  it('does not start engine during warmupOnAppLaunch when autoStartOnLaunch is false', async () => {
    const dir = makeTempDir('ola-bl1-autostart-off-')
    const modelsDir = path.join(dir, 'models')
    const binaryPath = path.join(dir, 'llama-server')
    const ggufPath = path.join(dir, 'sample.gguf')
    fs.writeFileSync(binaryPath, '#!/bin/sh\n', 'utf8')
    fs.writeFileSync(ggufPath, Buffer.from('GGUF-TEST'))

    let spawnCount = 0
    const launcher = new LlamaLauncher({
      binaryPathOverride: binaryPath,
      findFreePortFn: async () => 18102,
      spawnFn: (() => {
        spawnCount += 1
        return createFakeChild()
      }) as never,
      fetchFn: (async () => new Response('ok', { status: 200 })) as typeof fetch
    })
    const modelManager = new LocalModelManager({ modelsDir })
    const service = new LocalLlmService({ launcher, modelManager })
    await service.importGguf(ggufPath, 'Disabled Warmup Model', { startEngine: false })
    await service.updateRuntimeConfig({ autoStartOnLaunch: false })

    const status = await service.warmupOnAppLaunch()
    expect(status.engineState).toBe('stopped')
    expect(spawnCount).toBe(0)

    // Verify persisted in isolated modelsDir/runtime-config.json
    const persisted = JSON.parse(
      fs.readFileSync(path.join(modelsDir, 'runtime-config.json'), 'utf8')
    )
    expect(persisted.autoStartOnLaunch).toBe(false)
  })

  it('does not trigger idle unload when idleUnloadMs is 0', async () => {
    const dir = makeTempDir('ola-bl1-no-idle-')
    const binaryPath = path.join(dir, 'llama-server')
    const ggufPath = path.join(dir, 'sample.gguf')
    fs.writeFileSync(binaryPath, '#!/bin/sh\n', 'utf8')
    fs.writeFileSync(ggufPath, Buffer.from('GGUF-TEST'))

    let idleUnloaded = false
    const launcher = new LlamaLauncher({
      binaryPathOverride: binaryPath,
      idleUnloadMs: 120,
      healthPollMs: 10,
      findFreePortFn: async () => 18103,
      spawnFn: (() => createFakeChild()) as never,
      fetchFn: (async () => new Response('ok', { status: 200 })) as typeof fetch
    })
    launcher.on('idle-unload', () => {
      idleUnloaded = true
    })

    await launcher.start({
      modelId: 'resident-model',
      modelPath: ggufPath,
      idleUnloadMs: 0
    })

    await new Promise((r) => setTimeout(r, 250))
    expect(idleUnloaded).toBe(false)
    expect(launcher.engineState).toBe('running')
    await launcher.stop()
  })

  it('restarts running engine on updateRuntimeConfig when restartIfRunning is true and launch args change', async () => {
    const dir = makeTempDir('ola-bl1-restart-')
    const modelsDir = path.join(dir, 'models')
    const binaryPath = path.join(dir, 'llama-server')
    const ggufPath = path.join(dir, 'sample.gguf')
    fs.writeFileSync(binaryPath, '#!/bin/sh\n', 'utf8')
    fs.writeFileSync(ggufPath, Buffer.from('GGUF-TEST'))

    const spawnedArgs: string[][] = []
    const launcher = new LlamaLauncher({
      binaryPathOverride: binaryPath,
      healthPollMs: 10,
      findFreePortFn: async () => 18104,
      spawnFn: ((_bin: string, args: string[]) => {
        spawnedArgs.push(args)
        return createFakeChild(42500 + spawnedArgs.length)
      }) as never,
      fetchFn: (async () => new Response('ok', { status: 200 })) as typeof fetch
    })
    const modelManager = new LocalModelManager({ modelsDir })
    const service = new LocalLlmService({ launcher, modelManager })
    await service.importGguf(ggufPath, 'Restart Test', { startEngine: true })
    expect(spawnedArgs).toHaveLength(1)

    const updated = await service.updateRuntimeConfig(
      { ctxSize: 8192, gpuLayers: 0, threads: 4 },
      { restartIfRunning: true }
    )
    expect(updated.restarted).toBe(true)
    expect(updated.status.engineState).toBe('running')
    expect(spawnedArgs).toHaveLength(2)
    expect(spawnedArgs[1]).toContain('8192')
    expect(spawnedArgs[1]).toContain('-ngl')
    expect(spawnedArgs[1]).toContain('0')
    expect(spawnedArgs[1]).toContain('--threads')
    expect(spawnedArgs[1]).toContain('4')

    await service.stop()
  })
})
