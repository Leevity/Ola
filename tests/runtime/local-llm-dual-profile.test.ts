import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  resolveLocalModelCategory,
  resolveLocalModelProfile,
  shouldUseRouterTemplate,
  validateLocalModelManifest
} from '../../src/shared/local-llm/contracts'
import bundledManifest from '../../src/shared/local-llm/models-manifest.json'
import { LlamaLauncher } from '../../src/main/local-llm/llama-launcher'
import { LocalModelManager } from '../../src/main/local-llm/model-manager'
import { LocalLlmService } from '../../src/main/local-llm/service'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function createFakeChild(pid = 43434) {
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

describe('WP-BL-2: dual-profile model catalog & template isolation', () => {
  it('validates bundled dual-track models-manifest.json with ola-native and general-edge models', () => {
    const res = validateLocalModelManifest(bundledManifest, { allowPlaceholderSha: true })
    expect(res.ok).toBe(true)
    expect(res.errors).toEqual([])
    const models = res.manifest!.models

    const olaNative = models.filter((m) => resolveLocalModelCategory(m) === 'ola-native')
    const generalEdge = models.filter((m) => resolveLocalModelCategory(m) === 'general-edge')

    expect(olaNative.map((m) => m.id)).toEqual([
      'ola-butler-0.5b-q4_k_m',
      'ola-butler-0.5b-q8_0'
    ])
    expect(generalEdge.map((m) => m.id)).toEqual([
      'qwen2.5-1.5b-instruct-q4_k_m',
      'qwen2.5-3b-instruct-q4_k_m',
      'qwen2.5-7b-instruct-q4_k_m'
    ])

    for (const m of olaNative) {
      expect(resolveLocalModelProfile(m)).toBe('ola-router')
      expect(shouldUseRouterTemplate(m)).toBe(true)
    }
    for (const m of generalEdge) {
      expect(resolveLocalModelProfile(m)).toBe('general-instruct')
      expect(shouldUseRouterTemplate(m)).toBe(false)
      expect(m.supportedPlatforms).toEqual(['desktop'])
      expect(m.urls.length).toBeGreaterThanOrEqual(2)
    }
  })

  it('passes --chat-template-file and --skip-chat-parsing for ola-router, but omits them for general-instruct while passing -ngl', async () => {
    const dir = makeTempDir('ola-bl2-templates-')
    const binaryPath = path.join(dir, 'llama-server')
    const templatePath = path.join(dir, 'qwen-tool-router.jinja')
    const routerModel = path.join(dir, 'ola-butler-0.5b-q8_0.gguf')
    const generalModel = path.join(dir, 'qwen2.5-3b-instruct-q4_k_m.gguf')
    fs.writeFileSync(binaryPath, '#!/bin/sh\n', 'utf8')
    fs.writeFileSync(templatePath, '{{ messages }}', 'utf8')
    fs.writeFileSync(routerModel, Buffer.from('GGUF-ROUTER'))
    fs.writeFileSync(generalModel, Buffer.from('GGUF-GENERAL'))

    const calls: string[][] = []
    const launcher = new LlamaLauncher({
      binaryPathOverride: binaryPath,
      routerTemplatePathOverride: templatePath,
      skipChatParsingSupported: true,
      healthPollMs: 10,
      findFreePortFn: async () => 18201,
      spawnFn: ((_bin: string, args: string[]) => {
        calls.push(args)
        return createFakeChild(43500 + calls.length)
      }) as never,
      fetchFn: (async () => new Response('ok', { status: 200 })) as typeof fetch
    })

    // 1. ola-router profile with supported binary -> MUST include --skip-chat-parsing and --chat-template-file
    await launcher.start({
      modelId: 'ola-butler-0.5b-q8_0',
      modelPath: routerModel,
      gpuLayers: -1,
      useRouterTemplate: true
    })
    expect(calls[0]).toContain('--skip-chat-parsing')
    expect(calls[0]).toContain('--jinja')
    expect(calls[0]).toContain('--chat-template-file')
    expect(calls[0]).toContain(templatePath)
    expect(calls[0]).toContain('-ngl')
    expect(calls[0]).toContain('-1')

    // 2. general-instruct profile -> MUST NOT include router template or --skip-chat-parsing, MUST include -ngl
    await launcher.start({
      modelId: 'qwen2.5-3b-instruct-q4_k_m',
      modelPath: generalModel,
      gpuLayers: 32,
      useRouterTemplate: false
    })
    expect(calls[1]).not.toContain('--skip-chat-parsing')
    expect(calls[1]).not.toContain('--jinja')
    expect(calls[1]).not.toContain('--chat-template-file')
    expect(calls[1]).toContain('-ngl')
    expect(calls[1]).toContain('32')

    await launcher.stop()

    // 3. ola-router profile on older llama-server (e.g. b5126) without --skip-chat-parsing ->
    //    omits --skip-chat-parsing while still passing --jinja and --chat-template-file
    const legacyCalls: string[][] = []
    const legacyLauncher = new LlamaLauncher({
      binaryPathOverride: binaryPath,
      routerTemplatePathOverride: templatePath,
      skipChatParsingSupported: false,
      healthPollMs: 10,
      findFreePortFn: async () => 18202,
      spawnFn: ((_bin: string, args: string[]) => {
        legacyCalls.push(args)
        return createFakeChild(43600 + legacyCalls.length)
      }) as never,
      fetchFn: (async () => new Response('ok', { status: 200 })) as typeof fetch
    })
    await legacyLauncher.start({
      modelId: 'ola-butler-0.5b-q8_0',
      modelPath: routerModel,
      gpuLayers: -1,
      useRouterTemplate: true
    })
    expect(legacyCalls[0]).not.toContain('--skip-chat-parsing')
    expect(legacyCalls[0]).toContain('--jinja')
    expect(legacyCalls[0]).toContain('--chat-template-file')
    await legacyLauncher.stop()
  })

  it('merges bundled general-edge models when remote manifest only lists ola-native models', async () => {
    const dir = makeTempDir('ola-bl2-merge-')
    const modelsDir = path.join(dir, 'models')
    const mockOrigin = ['http:', '//', '127.0.0.1:18999'].join('')
    const remoteOnlyOla = {
      schemaVersion: 1,
      toolContractVersion: 'v5',
      models: [
        {
          id: 'ola-butler-0.5b-q8_0',
          displayName: 'Ola Butler 0.5B (Remote)',
          tier: 'standard',
          quant: 'Q8_0',
          sizeBytes: 530_000_000,
          sha256: 'a'.repeat(64),
          minRamGB: 8,
          minVramGB: 0,
          supportedPlatforms: ['desktop'],
          urls: [`${mockOrigin}/ola-butler-0.5b-q8_0.gguf`],
          contextLength: 4096
        }
      ]
    }
    const modelManager = new LocalModelManager({
      modelsDir,
      manifestUrl: `${mockOrigin}/api/local-models/manifest`,
      fetchFn: (async () =>
        new Response(JSON.stringify(remoteOnlyOla), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })) as typeof fetch
    })

    await modelManager.refreshManifest(true)
    const listed = modelManager.listModels()
    const ids = listed.map((m) => m.id)
    expect(ids).toContain('ola-butler-0.5b-q8_0')
    expect(listed.find((m) => m.id === 'ola-butler-0.5b-q8_0')?.displayName).toBe(
      'Ola Butler 0.5B (Remote)'
    )
    expect(ids).toContain('qwen2.5-1.5b-instruct-q4_k_m')
    expect(ids).toContain('qwen2.5-3b-instruct-q4_k_m')
    expect(ids).toContain('qwen2.5-7b-instruct-q4_k_m')
  })

  it('defaults imported GGUF models to general-instruct and records actual SHA-256 on placeholder catalog downloads', async () => {
    const dir = makeTempDir('ola-bl2-import-')
    const modelsDir = path.join(dir, 'models')
    const importedFile = path.join(dir, 'custom-qwen3-4b.gguf')
    fs.writeFileSync(importedFile, Buffer.from('GGUF-CUSTOM-4B'))

    const payload = Buffer.from('GGUF-GENERAL-1.5B-BYTES')
    const expectedDigest = createHash('sha256').update(payload).digest('hex')

    const modelManager = new LocalModelManager({
      modelsDir,
      fetchFn: (async () =>
        new Response(payload, {
          status: 200,
          headers: { 'content-length': String(payload.length) }
        })) as typeof fetch
    })
    const service = new LocalLlmService({ modelManager })

    const imported = await service.importGguf(importedFile, 'Custom Qwen3 4B', {
      startEngine: false
    })
    expect(imported.modelProfile).toBe('general-instruct')
    expect(imported.category).toBe('general-edge')
    expect(imported.useRouterTemplate).toBe(false)

    // Allow toggling profile on installed model
    const toggled = modelManager.setModelProfile(imported.id, 'ola-router')
    expect(toggled.modelProfile).toBe('ola-router')
    expect(toggled.useRouterTemplate).toBe(true)

    // Download general-edge catalog model with placeholder sha -> computes and records real sha256
    const downloaded = await service.downloadModel('qwen2.5-1.5b-instruct-q4_k_m')
    expect(downloaded.modelProfile).toBe('general-instruct')
    expect(downloaded.category).toBe('general-edge')
    expect(downloaded.useRouterTemplate).toBe(false)
    expect(downloaded.sha256).toBe(expectedDigest)
  })
})
