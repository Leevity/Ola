import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { IPC, isKnownIpcTransportChannel } from '../../src/shared/ipc/contract'
import { redactLlamaLogLine } from '../../src/shared/local-llm/contracts'
import { LlamaLauncher } from '../../src/main/local-llm/llama-launcher'
import { LocalModelManager } from '../../src/main/local-llm/model-manager'
import { LocalLlmService } from '../../src/main/local-llm/service'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function createFakeChild(pid = 44444) {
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

describe('WP-BL-3: local-llm debug panel, redacted logs, and dry-run inference', () => {
  it('registers all debug IPC channels in the known IPC transport allowlist', () => {
    expect(isKnownIpcTransportChannel(IPC.LOCAL_LLM_GET_CONFIG)).toBe(true)
    expect(isKnownIpcTransportChannel(IPC.LOCAL_LLM_UPDATE_CONFIG)).toBe(true)
    expect(isKnownIpcTransportChannel(IPC.LOCAL_LLM_GET_LOGS)).toBe(true)
    expect(isKnownIpcTransportChannel(IPC.LOCAL_LLM_DEBUG_INFER)).toBe(true)
  })

  it('redacts --api-key, Bearer tokens, and API keys from llama-server logs and caps ring buffer at 200', async () => {
    const dir = makeTempDir('ola-bl3-logs-')
    const binaryPath = path.join(dir, 'llama-server')
    const ggufPath = path.join(dir, 'sample.gguf')
    fs.writeFileSync(binaryPath, '#!/bin/sh\n', 'utf8')
    fs.writeFileSync(ggufPath, Buffer.from('GGUF-LOG-TEST'))

    const fakeChild = createFakeChild()
    const launcher = new LlamaLauncher({
      binaryPathOverride: binaryPath,
      healthPollMs: 10,
      findFreePortFn: async () => 18301,
      spawnFn: (() => fakeChild) as never,
      fetchFn: (async () => new Response('ok', { status: 200 })) as typeof fetch
    })

    await launcher.start({ modelId: 'log-test', modelPath: ggufPath })

    fakeChild.stderr.emit(
      'data',
      Buffer.from(
        'starting llama-server --api-key super_secret_token_123456\n' +
          'Authorization: Bearer my_bearer_secret_token_987654\n' +
          'provider key=sk-live-secretkey1234567890\n'
      )
    )

    const logs = launcher.getRecentLogs(10)
    expect(logs.length).toBe(3)
    const joined = logs.join('\n')
    expect(joined).not.toContain('super_secret_token_123456')
    expect(joined).not.toContain('my_bearer_secret_token_987654')
    expect(joined).not.toContain('sk-live-secretkey1234567890')
    expect(joined).toContain('[REDACTED')

    // Ring buffer capacity cap (200 entries)
    for (let i = 0; i < 250; i += 1) {
      fakeChild.stdout.emit('data', Buffer.from(`line-${i}\n`))
    }
    const capped = launcher.getRecentLogs(500)
    expect(capped.length).toBe(200)
    expect(capped[capped.length - 1]).toContain('line-249')

    expect(redactLlamaLogLine('--api-key=abc1234567890 Bearer xyz9876543210')).not.toContain(
      'abc1234567890'
    )
    expect(redactLlamaLogLine('--api-key=abc1234567890 Bearer xyz9876543210')).not.toContain(
      'xyz9876543210'
    )

    await launcher.stop()
  })

  it('runs debugInfer in dryRun mode, returns full metrics and parsed tool call without executing write tools', async () => {
    const dir = makeTempDir('ola-bl3-debug-')
    const modelsDir = path.join(dir, 'models')
    const binaryPath = path.join(dir, 'llama-server')
    const ggufPath = path.join(dir, 'qwen2.5-3b-instruct-q4_k_m.gguf')
    fs.writeFileSync(binaryPath, '#!/bin/sh\n', 'utf8')
    fs.writeFileSync(ggufPath, Buffer.from('GGUF-DEBUG'))

    const requestedUrls: string[] = []
    let receivedBody: Record<string, unknown> | null = null

    const launcher = new LlamaLauncher({
      binaryPathOverride: binaryPath,
      healthPollMs: 10,
      findFreePortFn: async () => 18302,
      spawnFn: (() => createFakeChild()) as never,
      fetchFn: (async () => new Response('ok', { status: 200 })) as typeof fetch
    })
    const modelManager = new LocalModelManager({ modelsDir })
    const service = new LocalLlmService({ launcher, modelManager })
    await service.importGguf(ggufPath, 'Qwen 3B Debug', { startEngine: true })

    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      requestedUrls.push(String(url))
      if (init?.body) {
        receivedBody = JSON.parse(String(init.body)) as Record<string, unknown>
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  '<tool_call>{"name":"settings_update","arguments":{"key":"theme","value":"dark"}}</tool_call>'
              }
            }
          ],
          usage: { completion_tokens: 24 },
          timings: { prompt_ms: 42, predicted_per_second: 58.6 }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }) as typeof fetch

    const result = await service.debugInfer(
      {
        prompt: '把主题切换成深色',
        mode: 'skill',
        overrides: { temperature: 0.1, topP: 0.85, maxTokens: 256 }
      },
      {
        fetchFn: fakeFetch,
        resolveSkillPrompt: () => ({
          matchedSkills: [{ id: 'app-settings-config', title: '应用配置查询与修改', score: 0.92 }],
          systemPrompt: 'SKILL_SYSTEM_PROMPT'
        })
      }
    )

    expect(result.ok).toBe(true)
    expect(result.dryRun).toBe(true)
    expect(result.mode).toBe('skill')
    expect(result.engineModelId).toBe('qwen2.5-3b-instruct-q4_k_m')
    expect(result.modelProfile).toBe('general-instruct')
    expect(result.assembledSystemPrompt).toBe('SKILL_SYSTEM_PROMPT')
    expect(result.matchedSkills).toHaveLength(1)
    expect(result.parsedToolCall).toEqual({
      name: 'settings_update',
      args: { key: 'theme', value: 'dark' }
    })
    expect(result.ttftMs).toBe(42)
    expect(result.tokensPerSec).toBe(58.6)
    expect(result.totalMs).toBeGreaterThanOrEqual(1)
    expect(requestedUrls).toEqual(['http://127.0.0.1:18302/v1/chat/completions'])
    const body = receivedBody as Record<string, unknown> | null
    expect(body?.temperature).toBe(0.1)
    expect(body?.top_p).toBe(0.85)
    expect(body?.max_tokens).toBe(256)

    await service.stop()
  })

  it('returns ok=false without calling any network URL when local engine is stopped', async () => {
    const dir = makeTempDir('ola-bl3-stopped-')
    const modelManager = new LocalModelManager({ modelsDir: path.join(dir, 'models') })
    const service = new LocalLlmService({ modelManager })

    let fetchCalled = false
    const result = await service.debugInfer(
      { prompt: 'hello' },
      {
        fetchFn: (async () => {
          fetchCalled = true
          return new Response('should not be called')
        }) as typeof fetch
      }
    )

    expect(result.ok).toBe(false)
    expect(result.dryRun).toBe(true)
    expect(result.error).toContain('not running')
    expect(fetchCalled).toBe(false)
  })
})
