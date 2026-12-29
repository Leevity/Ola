import { describe, expect, it } from 'vitest'
import {
  compressButlerHistory,
  runLocalButlerInference
} from '../../src/main/local-llm/butler-inference'
import { detectButlerReadOnlySystemIntent } from '../../src/main/local-llm/butler-local-tools'
import { ButlerSkillRegistry } from '../../src/main/local-llm/butler-skill-registry'
import { normalizeLocalLlmRuntimeConfig } from '../../src/shared/local-llm/contracts'
import type { ButlerInferStreamEvent } from '../../src/shared/local-llm/butler-skill-contracts'

describe('Ola-AI System Butler: context compression & cloud-selected Skill pipeline', () => {
  it('compresses long multi-turn history into summary + recent 6 messages while preserving short history', () => {
    const shortHistory = Array.from({ length: 6 }, (_, i) => ({
      role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `短消息 ${i + 1}`
    }))
    const shortRes = compressButlerHistory(shortHistory)
    expect(shortRes.compressed).toBe(false)
    expect(shortRes.messages).toHaveLength(6)

    const longHistory = Array.from({ length: 12 }, (_, i) => ({
      role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `第 ${i + 1} 条历史对话内容，用于测试多轮任务上下文自动压缩机制`
    }))
    const longRes = compressButlerHistory(longHistory)
    expect(longRes.compressed).toBe(true)
    expect(longRes.messages).toHaveLength(7) // 1 summary + 6 recent
    expect(longRes.messages[0].content).toContain('[历史对话摘要')
    expect(longRes.messages[6].content).toContain('第 12 条')
  })

  it('matches "我已经配置了哪些模型服务商" on read-only fast-path', () => {
    const intent = detectButlerReadOnlySystemIntent('我已经配置了哪些模型服务商')
    expect(intent).not.toBeNull()
    expect(intent?.toolName).toBe('provider_list')
  })

  it('executes full Skill + Tool pipeline on a user-selected cloudTarget model', async () => {
    const events: ButlerInferStreamEvent[] = []
    const stubService = {
      getActiveEndpointInfo: () => null,
      recordMetrics: () => undefined
    }
    const fakeProvider = {
      id: 'test-cloud-provider',
      name: 'TestCloud',
      type: 'openai-chat',
      baseUrl: ['https:', '//', 'api.example.test/v1'].join(''),
      enabled: true,
      apiKey: 'sk-test-fake',
      models: [{ id: 'gpt-test', name: 'gpt-test', enabled: true }]
    }

    const fakeFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  '<tool_call>{"name":"settings_update","arguments":{"key":"language","value":"en"}}</tool_call>'
              }
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )

    const result = await runLocalButlerInference(stubService, '把软件语言改成英文', {
      cloudTarget: { providerId: 'test-cloud-provider', modelId: 'gpt-test' },
      resolveSpecificCloudModel: (providerId, modelId) =>
        providerId === 'test-cloud-provider' && modelId === 'gpt-test'
          ? { provider: fakeProvider, model: fakeProvider.models[0] }
          : null,
      resolveCloudAuth: async () => ({ apiKey: 'sk-test-fake' }),
      resolveCloudHeaders: () => undefined,
      fetchFn: fakeFetch,
      skillRegistry: new ButlerSkillRegistry(),
      requestId: 'req-cloud-skill-1',
      onStreamEvent: (ev) => events.push(ev)
    })

    expect(result.engine).toBe('cloud')
    expect(result.modelId).toBe('gpt-test')
    expect(result.decision.outcome).toBe('acted')
    expect(result.toolName).toBe('settings_update')
    expect(result.pendingAction).toBeDefined()
    expect(result.matchedSkillIds).toContain('app-settings-config')
    expect(events.some((e) => e.phase === 'skill')).toBe(true)
    expect(events.some((e) => e.phase === 'tool' && e.toolStatus === 'done')).toBe(true)
    expect(events.some((e) => e.phase === 'done')).toBe(true)
  })

  it('synthesizes read-only tool results with cloudTarget instead of dumping raw output', async () => {
    const events: ButlerInferStreamEvent[] = []
    const stubService = {
      getActiveEndpointInfo: () => null,
      recordMetrics: () => undefined
    }
    const fakeProvider = {
      id: 'test-cloud-provider',
      name: 'Tokens',
      type: 'openai-chat',
      baseUrl: ['https:', '//', 'api.example.test/v1'].join(''),
      enabled: true,
      apiKey: 'sk-test-fake',
      models: [{ id: 'deepseek-v4.1-flash', name: 'deepseek-v4.1-flash', enabled: true }]
    }

    let seenRequestBody = ''
    const fakeFetch: typeof fetch = async (_url, init) => {
      seenRequestBody = typeof init?.body === 'string' ? init.body : ''
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: '当前后台已启用 1 个服务商（Tokens），可用模型为 deepseek-v4.1-flash。'
              }
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    const result = await runLocalButlerInference(
      stubService,
      '帮我看一下我后台配置了哪些可以用的模型',
      {
        cloudTarget: { providerId: 'test-cloud-provider', modelId: 'deepseek-v4.1-flash' },
        resolveSpecificCloudModel: (providerId, modelId) =>
          providerId === 'test-cloud-provider' && modelId === 'deepseek-v4.1-flash'
            ? { provider: fakeProvider, model: fakeProvider.models[0] }
            : null,
        resolveCloudAuth: async () => ({ apiKey: 'sk-test-fake' }),
        resolveCloudHeaders: () => undefined,
        fetchFn: fakeFetch,
        skillRegistry: new ButlerSkillRegistry(),
        requestId: 'req-cloud-synth-1',
        onStreamEvent: (ev) => events.push(ev)
      }
    )

    expect(result.engine).toBe('cloud')
    expect(result.toolName).toBe('provider_list')
    expect(result.text).toBe(
      '当前后台已启用 1 个服务商（Tokens），可用模型为 deepseek-v4.1-flash。'
    )
    expect(seenRequestBody).toContain('provider_list')
    expect(events.some((e) => e.phase === 'tool' && e.toolStatus === 'done')).toBe(true)
    expect(events.some((e) => e.phase === 'token')).toBe(true)
    expect(events.some((e) => e.phase === 'done')).toBe(true)
  })

  it('normalizes enabledCloudModels and activeButlerModel in LocalLlmRuntimeConfig', () => {
    const normalized = normalizeLocalLlmRuntimeConfig({
      enabledCloudModels: [
        { providerId: 'p1', modelId: 'm1' },
        { providerId: 'p1', modelId: 'm1' },
        { providerId: '', modelId: 'm2' }
      ],
      activeButlerModel: {
        kind: 'cloud',
        providerId: 'p1',
        modelId: 'm1',
        label: 'P1 / m1'
      }
    })
    expect(normalized.enabledCloudModels).toEqual([{ providerId: 'p1', modelId: 'm1' }])
    expect(normalized.activeButlerModel).toEqual({
      kind: 'cloud',
      providerId: 'p1',
      modelId: 'm1',
      label: 'P1 / m1'
    })
  })
})
