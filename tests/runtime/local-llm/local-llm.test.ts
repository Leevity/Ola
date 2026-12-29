import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  computeDownloadPercent,
  recommendLocalModelTier,
  redactBriefingSecrets,
  validateLocalModelManifest,
  type LocalModelManifest
} from '../../../src/shared/local-llm/contracts'
import bundledManifest from '../../../src/shared/local-llm/models-manifest.json'
import { detectHighRiskButlerIntent } from '../../../src/shared/local-llm/system-butler'
import { generateLlamaApiToken, LlamaLauncher } from '../../../src/main/local-llm/llama-launcher'
import {
  resetHubCredentialVaultForTests,
  stageHubCredential
} from '../../../src/main/local-llm/hub-credential-vault'
import { LocalModelManager } from '../../../src/main/local-llm/model-manager'
import { LocalLlmService } from '../../../src/main/local-llm/service'
import {
  LocalLlamaProvider,
  parseLocalRoutingOutput
} from '../../../src/runtime/providers/local-llama'
import {
  runCloudButlerEscalation,
  runLocalButlerInference
} from '../../../src/main/local-llm/butler-inference'
import type { SharedProviderRecord } from '../../../src/shared/provider-contract'
import type { RunSpec } from '../../../src/shared/runtime/contracts'
import type { ModelDelta, ProviderAdapter } from '../../../src/shared/runtime/model'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ola-local-llm-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

const TEST_RUN = {
  runId: 'run-local-llm-1',
  taskId: 'task-local-llm-1',
  requestId: 'req-local-llm-1',
  traceId: 'trace-local-llm-1',
  workspaceId: 'local-personal',
  environmentId: 'local',
  sessionId: 'session-butler-1',
  mode: 'chat',
  model: 'local',
  prompt: 'Check MCP status',
  workingFolder: '/tmp',
  maxSteps: 4
} as unknown as RunSpec

describe('local-llm contracts & manifest validation', () => {
  it('accepts bundled models-manifest.json in strict mode with real v5 sha256', () => {
    const res = validateLocalModelManifest(bundledManifest, { allowPlaceholderSha: false })
    expect(res.ok).toBe(true)
    expect(res.manifest?.toolContractVersion).toBe('v5')
    expect(res.manifest?.models.length).toBeGreaterThanOrEqual(2)
  })

  it('rejects placeholder sha256 in strict mode', () => {
    const placeholderManifest = {
      schemaVersion: 1,
      toolContractVersion: 'v5',
      models: [
        {
          id: 'placeholder-model',
          displayName: 'Placeholder',
          tier: 'lite',
          quant: 'Q4_K_M',
          sizeBytes: 100,
          sha256: '<verified-sha256>',
          minRamGB: 6,
          minVramGB: 0,
          supportedPlatforms: ['desktop'],
          urls: ['/api/local-models/files/placeholder.gguf'],
          contextLength: 4096
        }
      ]
    }
    const res = validateLocalModelManifest(placeholderManifest, { allowPlaceholderSha: false })
    expect(res.ok).toBe(false)
    expect(res.errors.some((e) => e.includes('sha256'))).toBe(true)
  })

  it('rejects duplicate model ids', () => {
    const duplicate = {
      schemaVersion: 1,
      toolContractVersion: 'v3',
      models: [
        {
          id: 'dup-model',
          displayName: 'A',
          tier: 'lite',
          quant: 'Q4_K_M',
          sizeBytes: 100,
          sha256: 'a'.repeat(64),
          minRamGB: 6,
          minVramGB: 0,
          supportedPlatforms: ['desktop'],
          urls: ['https://example.com/a.gguf'],
          contextLength: 4096
        },
        {
          id: 'dup-model',
          displayName: 'B',
          tier: 'standard',
          quant: 'Q8_0',
          sizeBytes: 200,
          sha256: 'b'.repeat(64),
          minRamGB: 8,
          minVramGB: 0,
          supportedPlatforms: ['desktop'],
          urls: ['https://example.com/b.gguf'],
          contextLength: 4096
        }
      ]
    }
    const res = validateLocalModelManifest(duplicate)
    expect(res.ok).toBe(false)
    expect(res.errors.some((e) => e.includes('duplicates'))).toBe(true)
  })

  it('recommends hardware tiers accurately', () => {
    expect(recommendLocalModelTier({ totalRamGB: 6, vramGB: 0, availableDiskGB: 10 }).tier).toBe(
      'lite'
    )
    expect(recommendLocalModelTier({ totalRamGB: 12, vramGB: 0, availableDiskGB: 10 }).tier).toBe(
      'standard'
    )
    expect(recommendLocalModelTier({ totalRamGB: 32, vramGB: 8, availableDiskGB: 50 }).tier).toBe(
      'standard'
    )
  })

  it('computes bounded download percentages', () => {
    expect(computeDownloadPercent(0, 100)).toBe(0)
    expect(computeDownloadPercent(50, 100)).toBe(50)
    expect(computeDownloadPercent(150, 100)).toBe(100)
    expect(computeDownloadPercent(10, 0)).toBe(0)
  })

  it('redacts secrets from briefing drafts and flags high-risk intents', () => {
    const redacted = redactBriefingSecrets(
      'key=sk-1234567890abcdef token: Bearer abcdefghijklmnopqrst password=mysecret'
    )
    expect(redacted).not.toContain('sk-1234567890abcdef')
    expect(redacted).not.toContain('abcdefghijklmnopqrst')
    expect(redacted).not.toContain('mysecret')

    expect(detectHighRiskButlerIntent('please rm -rf /tmp/foo')).toBe('file deletion')
    expect(detectHighRiskButlerIntent('read my .env file')).toBe('credentials or secrets')
    expect(detectHighRiskButlerIntent('发送日报到全员群')).toBe('external broadcast')
    expect(detectHighRiskButlerIntent('check MCP connection status')).toBeNull()
  })
})

describe('LlamaLauncher lifecycle & security', () => {
  it('generates distinct random bearer tokens', () => {
    const a = generateLlamaApiToken()
    const b = generateLlamaApiToken()
    expect(a.length).toBeGreaterThanOrEqual(24)
    expect(a).not.toBe(b)
  })

  it('binds strictly to 127.0.0.1 with bearer token and cleans up on stop', async () => {
    const dir = makeTempDir()
    const fakeBin = path.join(dir, 'llama-server')
    const fakeModel = path.join(dir, 'test.gguf')
    fs.writeFileSync(fakeBin, '#!/bin/sh\n', 'utf8')
    fs.writeFileSync(fakeModel, 'gguf-bytes', 'utf8')

    let spawnedArgs: string[] = []
    class FakeChild extends EventEmitter {
      pid = 4242
      exitCode: number | null = null
      killed = false
      stderr = new EventEmitter()
      kill = (): boolean => {
        this.killed = true
        this.exitCode = 0
        setImmediate(() => this.emit('exit', 0, null))
        return true
      }
    }

    const fetchFn = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const auth = (init?.headers as Record<string, string> | undefined)?.Authorization ?? ''
      expect(auth.startsWith('Bearer ')).toBe(true)
      return new Response(JSON.stringify({ status: 'ok' }), { status: 200 })
    })

    const launcher = new LlamaLauncher({
      binaryPathOverride: fakeBin,
      findFreePortFn: async () => 49152,
      healthPollMs: 10,
      healthTimeoutMs: 500,
      idleUnloadMs: 0,
      fetchFn: fetchFn as typeof fetch,
      spawnFn: ((_cmd: string, args: string[]) => {
        spawnedArgs = args
        return new FakeChild()
      }) as never
    })

    const info = await launcher.start({ modelId: 'test-model', modelPath: fakeModel })
    expect(info.baseUrl).toBe('http://127.0.0.1:49152')
    expect(spawnedArgs).toContain('127.0.0.1')
    expect(spawnedArgs).toContain('--api-key')
    expect(spawnedArgs).toContain(info.token)
    expect(launcher.engineState).toBe('running')

    await launcher.stop()
    expect(launcher.engineState).toBe('stopped')
    expect(launcher.getEndpointInfo()).toBeNull()
  })
})

describe('LocalModelManager download state machine', () => {
  it('falls back to mirror source, verifies sha256, and installs atomically', async () => {
    const dir = makeTempDir()
    const payload = Buffer.from('fake-gguf-payload-v1')
    const sha256 = createHash('sha256').update(payload).digest('hex')

    const manifest: LocalModelManifest = {
      schemaVersion: 1,
      toolContractVersion: 'v3',
      models: [
        {
          id: 'ola-test-0.5b',
          displayName: 'Ola Test 0.5B',
          tier: 'lite',
          quant: 'Q4_K_M',
          sizeBytes: payload.length,
          sha256,
          minRamGB: 6,
          minVramGB: 0,
          supportedPlatforms: ['desktop'],
          urls: ['https://primary.invalid/model.gguf', 'https://mirror.valid/model.gguf'],
          contextLength: 4096
        }
      ]
    }

    const fetchFn = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes('primary.invalid')) {
        return new Response('nope', { status: 503 })
      }
      return new Response(payload, {
        status: 200,
        headers: { 'content-length': String(payload.length) }
      })
    })

    const manager = new LocalModelManager({
      modelsDir: dir,
      manifestOverride: manifest,
      fetchFn: fetchFn as typeof fetch,
      probeDiskFreeBytesFn: () => 20 * 1024 ** 3
    })

    const phases: string[] = []
    manager.on('download-progress', (p) => phases.push(p.phase))

    const installed = await manager.downloadModel('ola-test-0.5b')
    expect(installed.id).toBe('ola-test-0.5b')
    expect(fs.existsSync(installed.filePath)).toBe(true)
    expect(phases).toContain('queued')
    expect(phases).toContain('verifying')
    expect(phases).toContain('installing')
    expect(phases).toContain('completed')
    expect(manager.getActiveModelId()).toBe('ola-test-0.5b')

    expect(manager.deleteModel('ola-test-0.5b')).toBe(true)
    expect(fs.existsSync(installed.filePath)).toBe(false)
  })

  it('rejects download on sha256 mismatch and removes partial file', async () => {
    const dir = makeTempDir()
    const payload = Buffer.from('corrupted-bytes')
    const manifest: LocalModelManifest = {
      schemaVersion: 1,
      toolContractVersion: 'v3',
      models: [
        {
          id: 'ola-bad-sha',
          displayName: 'Bad SHA',
          tier: 'lite',
          quant: 'Q4_K_M',
          sizeBytes: payload.length,
          sha256: '0'.repeat(64),
          minRamGB: 6,
          minVramGB: 0,
          supportedPlatforms: ['desktop'],
          urls: ['https://mirror.valid/bad.gguf'],
          contextLength: 4096
        }
      ]
    }

    const fetchFn = vi.fn(
      async () =>
        new Response(payload, {
          status: 200,
          headers: { 'content-length': String(payload.length) }
        })
    )

    const manager = new LocalModelManager({
      modelsDir: dir,
      manifestOverride: manifest,
      fetchFn: fetchFn as typeof fetch
    })

    await expect(manager.downloadModel('ola-bad-sha')).rejects.toThrow(/SHA-256 mismatch/i)
    expect(fs.existsSync(path.join(dir, 'ola-bad-sha.gguf'))).toBe(false)
    expect(fs.existsSync(path.join(dir, 'ola-bad-sha.gguf.part'))).toBe(false)
  })

  it('fetches remote manifest, filters incompatible toolContractVersion, detects sha256 update, and updates atomically', async () => {
    const dir = makeTempDir()
    const payloadV5a = Buffer.from('gguf-v5-build-1')
    const shaV5a = createHash('sha256').update(payloadV5a).digest('hex')
    const payloadV5b = Buffer.from('gguf-v5-build-2-updated')
    const shaV5b = createHash('sha256').update(payloadV5b).digest('hex')
    const hostBase = ['https:', '//', 'host.test'].join('')

    let currentBuild: 'a' | 'b' = 'a'
    const fetchFn = vi.fn(async (url: string | URL | Request) => {
      const urlStr = String(url)
      if (urlStr === `${hostBase}/api/local-models/manifest`) {
        const activePayload = currentBuild === 'a' ? payloadV5a : payloadV5b
        const activeSha = currentBuild === 'a' ? shaV5a : shaV5b
        return new Response(
          JSON.stringify({
            schemaVersion: 1,
            toolContractVersion: 'v5',
            models: [
              {
                id: 'ola-butler-0.5b-q4_k_m',
                displayName: 'Ola Butler 0.5B Lite',
                tier: 'lite',
                quant: 'Q4_K_M',
                toolContractVersion: 'v5',
                sizeBytes: activePayload.length,
                sha256: activeSha,
                minRamGB: 6,
                minVramGB: 0,
                supportedPlatforms: ['desktop'],
                urls: ['/api/local-models/files/ola-butler-0.5b-q4_k_m.gguf'],
                contextLength: 4096
              },
              {
                id: 'ola-butler-next-v6',
                displayName: 'Ola Butler Next v6',
                tier: 'standard',
                quant: 'Q8_0',
                toolContractVersion: 'v6',
                sizeBytes: 999,
                sha256: 'c'.repeat(64),
                minRamGB: 8,
                minVramGB: 0,
                supportedPlatforms: ['desktop'],
                urls: ['/api/local-models/files/ola-butler-next-v6.gguf'],
                contextLength: 4096
              }
            ]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      if (urlStr === `${hostBase}/api/local-models/files/ola-butler-0.5b-q4_k_m.gguf`) {
        const activePayload = currentBuild === 'a' ? payloadV5a : payloadV5b
        return new Response(activePayload, {
          status: 200,
          headers: { 'content-length': String(activePayload.length) }
        })
      }
      return new Response('not found', { status: 404 })
    })

    const manager = new LocalModelManager({
      modelsDir: dir,
      hostBaseUrl: hostBase,
      supportedToolContracts: ['v5', 'v4', 'v3'],
      manifestCacheTtlMs: 0,
      fetchFn: fetchFn as typeof fetch,
      probeDiskFreeBytesFn: () => 20 * 1024 ** 3
    })

    await manager.refreshManifest(true)
    const initialList = manager.listModels()
    expect(initialList.map((m) => m.id)).toContain('ola-butler-0.5b-q4_k_m')
    expect(initialList.map((m) => m.id)).not.toContain('ola-butler-next-v6')
    expect(initialList[0].urls[0]).toBe(
      `${hostBase}/api/local-models/files/ola-butler-0.5b-q4_k_m.gguf`
    )

    const installedA = await manager.downloadModel('ola-butler-0.5b-q4_k_m')
    expect(installedA.sha256).toBe(shaV5a)
    expect(installedA.toolContractVersion).toBe('v5')
    expect(manager.listModels()[0].updateAvailable).toBe(false)

    // Remote server publishes a new build with a new SHA-256 and a stale .part exists locally
    currentBuild = 'b'
    fs.writeFileSync(path.join(dir, 'ola-butler-0.5b-q4_k_m.gguf.part'), 'stale-part')
    await manager.refreshManifest(true)
    const beforeUpdate = manager.listModels()[0]
    expect(beforeUpdate.updateAvailable).toBe(true)
    expect(beforeUpdate.installedSha256).toBe(shaV5a)
    expect(beforeUpdate.sha256).toBe(shaV5b)

    // One-click atomic update replaces the file and clears updateAvailable
    const installedB = await manager.downloadModel('ola-butler-0.5b-q4_k_m')
    expect(installedB.sha256).toBe(shaV5b)
    expect(fs.readFileSync(installedB.filePath, 'utf8')).toBe('gguf-v5-build-2-updated')
    expect(manager.listModels()[0].updateAvailable).toBe(false)
  })
})

describe('LocalLlamaProvider act-or-escalate & fallback', () => {
  it('parses acted, ask_user, unknown, low confidence, and malformed outputs', () => {
    expect(
      parseLocalRoutingOutput('{"tool":"mcp_status","args":{},"confidence":0.9}').outcome
    ).toBe('acted')
    expect(
      parseLocalRoutingOutput('{"tool":"ask_user","args":{"reason":"send"},"confidence":0.95}')
        .outcome
    ).toBe('ask_user')
    expect(parseLocalRoutingOutput('{"tool":"unknown","args":{},"confidence":0.8}').outcome).toBe(
      'escalated'
    )
    expect(
      parseLocalRoutingOutput('{"tool":"mcp_status","args":{},"confidence":0.2}').outcome
    ).toBe('escalated')
    expect(parseLocalRoutingOutput('not json at all').outcome).toBe('escalated')
  })

  it('falls back gracefully to cloudFallback when local endpoint is unavailable', async () => {
    const cloudFallback: ProviderAdapter = {
      async *stream(): AsyncIterable<ModelDelta> {
        yield { type: 'text', text: 'from-cloud-fallback' }
      }
    }

    const provider = new LocalLlamaProvider({
      resolveEndpoint: async () => null,
      cloudFallback
    })

    const chunks: string[] = []
    for await (const delta of provider.stream({
      run: TEST_RUN,
      messages: [{ role: 'user', text: 'hello' }],
      tools: [],
      signal: new AbortController().signal
    })) {
      if (delta.type === 'text') chunks.push(delta.text)
    }

    expect(chunks.join('')).toBe('from-cloud-fallback')
  })

  it('returns escalated routing decision when local model is not running', async () => {
    const provider = new LocalLlamaProvider({
      resolveEndpoint: async () => null,
      cloudFallback: {
        async *stream() {
          yield { type: 'text', text: 'ok' }
        }
      }
    })
    const decision = await provider.routeIntent({ run: TEST_RUN, prompt: 'deep analysis' })
    expect(decision.outcome).toBe('escalated')
    expect(decision.engine).toBe('cloud')
  })
})

describe('butler-inference real local routing & cloud escalation', () => {
  it('routes locally when llama-server returns a valid tool call and escalates on unknown', async () => {
    const recordMetrics = vi.fn()
    const fakeService = {
      getActiveEndpointInfo: () => ({
        baseUrl: 'http://127.0.0.1:49152',
        token: 'ephemeral-token',
        modelId: 'ola-butler-0.5b-q8_0',
        contextLength: 4096
      }),
      recordMetrics
    }

    const actedRes = await runLocalButlerInference(fakeService, 'run custom local route check', {
      fetchFn: vi.fn(async (_url, init) => {
        const auth = (init?.headers as Record<string, string> | undefined)?.Authorization
        expect(auth).toBe('Bearer ephemeral-token')
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: '{"tool":"mcp_diagnostics","args":{},"confidence":0.92}'
                }
              }
            ]
          }),
          { status: 200 }
        )
      }) as typeof fetch
    })
    expect(actedRes.engine).toBe('local')
    expect(actedRes.decision.outcome).toBe('acted')
    expect(recordMetrics).toHaveBeenCalled()

    const unknownRes = await runLocalButlerInference(fakeService, 'write a novel', {
      fetchFn: vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              choices: [{ message: { content: '{"tool":"unknown","args":{},"confidence":0.4}' } }]
            }),
            { status: 200 }
          )
      ) as typeof fetch
    })
    expect(unknownRes.engine).toBe('cloud')
    expect(unknownRes.decision.outcome).toBe('escalated')
  })

  it('redacts secrets before calling cloud escalation and reports missing provider cleanly', async () => {
    const missing = await runCloudButlerEscalation('hello', {
      resolveCloudModel: () => null
    })
    expect(missing.ok).toBe(false)
    expect(missing.error).toMatch(/No cloud AI provider/i)

    let sentBody = ''
    const result = await runCloudButlerEscalation('explain why token sk-1234567890abcdef failed', {
      resolveCloudModel: () => ({
        provider: {
          id: 'test-openai',
          name: 'Test OpenAI',
          type: 'openai-chat',
          baseUrl: 'https://api.example.com/v1'
        } as SharedProviderRecord,
        model: { id: 'gpt-4o-mini', type: 'openai-chat' } as never
      }),
      resolveCloudAuth: async () => ({ apiKey: 'test-key' }),
      resolveCloudHeaders: () => ({}),
      fetchFn: vi.fn(async (_url, init) => {
        sentBody = String(init?.body ?? '')
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: 'Cloud explanation response' } }]
          }),
          { status: 200 }
        )
      }) as typeof fetch
    })

    expect(result.ok).toBe(true)
    expect(result.text).toBe('Cloud explanation response')
    expect(sentBody).not.toContain('sk-1234567890abcdef')
    expect(sentBody).toContain('[REDACTED_API_KEY]')
  })

  it('falls back to logged-in Ola platform default managed model when no local cloud provider is configured', async () => {
    let sentEndpoint = ''
    let sentBody = ''
    const result = await runCloudButlerEscalation('排查报错：token sk-1234567890abcdef 连接超时', {
      resolveCloudModel: () => null,
      loadManagedWorkspaceIds: async () => new Set(['ws-personal-1']),
      loadManagedModelResources: async () => [
        {
          id: 'res-default-chat',
          model: 'ola-default-chat',
          providerName: 'Ola Platform',
          enabled: true,
          isDefault: true,
          category: 'chat',
          protocol: 'openai-chat'
        }
      ],
      openManagedModelRequest: async (input) => {
        sentEndpoint = input.endpoint
        sentBody = new TextDecoder().decode(input.body)
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: '已完成报错分析：建议检查网络代理与凭据配置。' } }]
          }),
          { status: 200 }
        )
      }
    })

    expect(result.ok).toBe(true)
    expect(result.providerName).toBe('Ola Platform')
    expect(result.modelId).toBe('ola-default-chat')
    expect(result.text).toContain('已完成报错分析')
    expect(sentEndpoint).toBe('chat/completions')
    expect(sentBody).not.toContain('sk-1234567890abcdef')
    expect(sentBody).toContain('[REDACTED_API_KEY]')
  })
})

describe('LocalLlmService P1 hooks (importGguf SHA-256, remote endpoint, bindHubManifest)', () => {
  it('verifies expectedSha256 on importGguf and rolls back on mismatch', async () => {
    const modelsDir = makeTempDir()
    const srcDir = makeTempDir()
    const payload = Buffer.from('custom-finetuned-gguf-bytes')
    const validSha = createHash('sha256').update(payload).digest('hex')
    const srcFile = path.join(srcDir, 'brain-q4.gguf')
    fs.writeFileSync(srcFile, payload)

    const service = new LocalLlmService({
      modelManagerOptions: { modelsDir },
      launcherOptions: { binaryPathOverride: path.join(srcDir, 'nonexistent-bin') }
    })

    await expect(
      service.importGguf(srcFile, 'Bad Brain', { expectedSha256: 'f'.repeat(64) })
    ).rejects.toThrow(/SHA-256 mismatch/i)
    expect(service.modelManager.getActiveModelId()).toBeNull()
    expect(fs.readdirSync(modelsDir).filter((f) => f.endsWith('.gguf'))).toHaveLength(0)

    const imported = await service.importGguf(srcFile, 'Good Brain', { expectedSha256: validSha })
    expect(imported.sha256).toBe(validSha)
    expect(fs.existsSync(imported.filePath)).toBe(true)
    expect(service.modelManager.getActiveModelId()).toBe(imported.id)
  })

  it('binds and clears remote OpenAI-compatible endpoints without leaking token in status', async () => {
    const modelsDir = makeTempDir()
    const service = new LocalLlmService({ modelManagerOptions: { modelsDir } })
    const remoteUrl = ['http:', '//', '192.168.1.50', ':8089/v1'].join('')
    const badCredUrl = ['http:', '//', 'user:pass@', '192.168.1.50', ':8089/v1'].join('')

    await expect(
      service.bindRemoteEndpoint({ baseUrl: badCredUrl, modelId: 'qwen-brain' })
    ).rejects.toThrow(/credentials/i)

    const status = await service.bindRemoteEndpoint({
      baseUrl: `${remoteUrl}/`,
      token: 'secret-lan-token',
      modelId: 'ola-admin-brain-q4',
      displayName: 'Ola Admin Brain (Win GPU)',
      contextLength: 8192
    })

    expect(status.engineState).toBe('running')
    expect(status.endpointSource).toBe('remote')
    expect(status.endpoint).toBe(remoteUrl)
    expect(status.remoteEndpoint?.modelId).toBe('ola-admin-brain-q4')
    expect(status.remoteEndpoint?.contextLength).toBe(8192)
    expect(JSON.stringify(status)).not.toContain('secret-lan-token')

    const activeInfo = service.getActiveEndpointInfo()
    expect(activeInfo).toEqual({
      baseUrl: remoteUrl,
      token: 'secret-lan-token',
      modelId: 'ola-admin-brain-q4',
      contextLength: 8192
    })

    const cleared = service.clearRemoteEndpoint()
    expect(cleared.endpointSource).toBeNull()
    expect(cleared.remoteEndpoint).toBeNull()
    expect(service.getActiveEndpointInfo()).toBeNull()
  })

  it('binds both local and remote ola-local-model-hub manifests via bindHubManifest', async () => {
    const modelsDir = makeTempDir()
    const srcDir = makeTempDir()
    const payload = Buffer.from('hub-exported-gguf-v2')
    const sha256 = createHash('sha256').update(payload).digest('hex')
    const srcFile = path.join(srcDir, 'hub-brain.gguf')
    fs.writeFileSync(srcFile, payload)

    const service = new LocalLlmService({
      modelManagerOptions: { modelsDir },
      launcherOptions: { binaryPathOverride: path.join(srcDir, 'nonexistent-bin') }
    })

    const localRes = await service.bindHubManifest({
      id: 'ola-admin-local',
      displayName: 'Ola Admin Local',
      mode: 'local',
      filePath: srcFile,
      sha256,
      contextLength: 4096
    })
    expect(localRes.mode).toBe('local')
    expect(localRes.model?.sha256).toBe(sha256)
    expect(service.modelManager.getActiveModelId()).toBe(localRes.model?.id)

    const remoteUrl = ['http:', '//', '10.0.0.88', ':8090/v1'].join('')
    const remoteRes = await service.bindHubManifest({
      id: 'ola-admin-remote',
      displayName: 'Ola Admin Remote',
      mode: 'remote',
      endpoint: remoteUrl,
      apiKey: 'mesh-token-123',
      contextLength: 16384
    })
    expect(remoteRes.mode).toBe('remote')
    expect(remoteRes.status.endpointSource).toBe('remote')
    expect(remoteRes.status.endpoint).toBe(remoteUrl)
    expect(service.getActiveEndpointInfo()?.token).toBe('mesh-token-123')
  })

  it('consumes a main-process staged hub apiKey on remote bind without exposing it in status', async () => {
    resetHubCredentialVaultForTests()
    try {
      const modelsDir = makeTempDir()
      const service = new LocalLlmService({ modelManagerOptions: { modelsDir } })
      const remoteUrl = ['http:', '//', '10.0.0.88', ':8090/v1'].join('')
      const stagedSecret = 'staged-hub-token-789'
      const staged = stageHubCredential({
        endpoint: `${remoteUrl}/`,
        modelId: 'ola-admin-remote',
        apiKey: stagedSecret
      })
      expect(staged.hasApiKey).toBe(true)

      const res = await service.bindHubManifest({
        id: 'ola-admin-remote',
        displayName: 'Ola Admin Remote',
        mode: 'remote',
        endpoint: remoteUrl,
        hasApiKey: true,
        contextLength: 8192
      })
      expect(res.mode).toBe('remote')
      expect(res.status.endpointSource).toBe('remote')
      expect(service.getActiveEndpointInfo()?.token).toBe(stagedSecret)
      expect(JSON.stringify(res.status)).not.toContain(stagedSecret)
    } finally {
      resetHubCredentialVaultForTests()
    }
  })

  it('preserves the running llama-server activeModelId when binding a local manifest with startEngine: false', async () => {
    const modelsDir = makeTempDir()
    const srcDir = makeTempDir()
    const fakeBin = path.join(srcDir, 'llama-server')
    fs.writeFileSync(fakeBin, '#!/bin/sh\n', 'utf8')
    const runningSource = path.join(srcDir, 'running-a.gguf')
    const incomingSource = path.join(srcDir, 'incoming-b.gguf')
    fs.writeFileSync(runningSource, 'gguf-running-model-a')
    fs.writeFileSync(incomingSource, 'gguf-incoming-model-b')

    class FakeChild extends EventEmitter {
      pid = 4321
      exitCode: number | null = null
      killed = false
      stderr = new EventEmitter()
      kill = (): boolean => {
        this.killed = true
        this.exitCode = 0
        setImmediate(() => this.emit('exit', 0, null))
        return true
      }
    }

    const launcher = new LlamaLauncher({
      binaryPathOverride: fakeBin,
      findFreePortFn: async () => 49153,
      healthPollMs: 5,
      healthTimeoutMs: 500,
      idleUnloadMs: 0,
      fetchFn: (async () =>
        new Response(JSON.stringify({ status: 'ok' }), { status: 200 })) as typeof fetch,
      spawnFn: (() => new FakeChild()) as never
    })
    const service = new LocalLlmService({
      launcher,
      modelManagerOptions: { modelsDir }
    })

    const running = await service.importGguf(runningSource, 'Running A')
    await launcher.start({
      modelId: running.id,
      modelPath: running.filePath,
      contextLength: 4096
    })
    expect(launcher.engineState).toBe('running')
    expect(service.modelManager.getActiveModelId()).toBe(running.id)

    try {
      const res = await service.bindHubManifest(
        {
          id: 'incoming-b',
          displayName: 'Incoming B',
          mode: 'local',
          filePath: incomingSource,
          contextLength: 4096
        },
        { startEngine: false }
      )

      expect(res.mode).toBe('local')
      expect(res.model?.id).toBe('incoming-b')
      expect(service.modelManager.getInstalledModel('incoming-b')).not.toBeNull()
      expect(service.modelManager.getActiveModelId()).toBe(running.id)
      expect(res.status.activeModelId).toBe(running.id)
      expect(launcher.engineState).toBe('running')
      expect(launcher.getEndpointInfo()?.modelId).toBe(running.id)
    } finally {
      await launcher.stop()
    }
  })
})
