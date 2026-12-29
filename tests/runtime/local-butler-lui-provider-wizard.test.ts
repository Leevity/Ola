import { describe, expect, it, vi } from 'vitest'
import { ButlerConfigDraftStore } from '../../src/main/local-llm/butler-config-draft-store'
import { executeButlerLocalTool } from '../../src/main/local-llm/butler-local-tools'
import {
  saveProviderDraft,
  testProviderDraft
} from '../../src/main/local-llm/butler-provider-draft'
import { matchProviderPreset } from '../../src/shared/local-llm/provider-presets-catalog'

describe('WP-LUI-2/3: Butler multi-turn provider wizard and zero-leak secret handling', () => {
  it('matches major presets and falls back to custom', () => {
    expect(matchProviderPreset('深度求索').id).toBe('deepseek')
    expect(matchProviderPreset('deepseek').baseUrl).toBe('https://api.deepseek.com/v1')
    expect(matchProviderPreset('通义千问').id).toBe('qwen')
    expect(matchProviderPreset('kimi').id).toBe('moonshot')
    expect(matchProviderPreset('本地 ollama').requiresApiKey).toBe(false)
    expect(matchProviderPreset('my-unknown-gateway').id).toBe('custom')
  })

  it('creates a prefilled draft and supports multi-turn incremental updates without storing secrets', async () => {
    const draftStore = new ButlerConfigDraftStore()

    // Turn 1: user says "configure DeepSeek"
    const turn1 = await executeButlerLocalTool(
      'provider_prepare_config',
      { providerQuery: 'DeepSeek' },
      '/tmp',
      {
        draftStore,
        getProvidersSnapshot: () => ({ providers: [], activeProviderId: null, activeModelId: null })
      }
    )

    expect(turn1.handled).toBe(true)
    expect(turn1.configDraft).toBeDefined()
    expect(turn1.configDraft?.presetId).toBe('deepseek')
    expect(turn1.configDraft?.status).toBe('collecting')

    const baseUrlField = turn1.configDraft?.fields.find((f) => f.key === 'baseUrl')
    const modelField = turn1.configDraft?.fields.find((f) => f.key === 'modelId')
    const keyField = turn1.configDraft?.fields.find((f) => f.key === 'apiKey')
    expect(baseUrlField?.value).toBe('https://api.deepseek.com/v1')
    expect(baseUrlField?.autoFilled).toBe(true)
    expect(modelField?.value).toBe('deepseek-chat')
    expect(keyField?.required).toBe(true)
    expect(keyField?.missing).toBe(true)
    expect(keyField?.value).toBeUndefined()

    // Turn 2: user says "switch model to deepseek-reasoner"
    const turn2 = await executeButlerLocalTool(
      'provider_prepare_config',
      {
        providerQuery: 'DeepSeek',
        modelId: 'deepseek-reasoner',
        draftId: turn1.configDraft!.draftId
      },
      '/tmp',
      {
        draftStore,
        getProvidersSnapshot: () => ({ providers: [], activeProviderId: null, activeModelId: null })
      }
    )

    expect(turn2.configDraft?.draftId).toBe(turn1.configDraft?.draftId)
    expect(turn2.configDraft?.fields.find((f) => f.key === 'modelId')?.value).toBe(
      'deepseek-reasoner'
    )
    expect(turn2.configDraft?.fields.find((f) => f.key === 'baseUrl')?.value).toBe(
      'https://api.deepseek.com/v1'
    )

    // Summary injected into LLM prompt never contains secrets
    const summary = draftStore.buildDraftContextSummary(turn2.configDraft!.draftId)
    expect(summary).toContain('deepseek-reasoner')
    expect(summary).toContain('禁止在对话中索要明文密钥')
  })

  it('supports zero-key Ollama draft ready immediately', async () => {
    const draftStore = new ButlerConfigDraftStore()
    const res = await executeButlerLocalTool(
      'provider_prepare_config',
      { providerQuery: 'ollama' },
      '/tmp',
      {
        draftStore,
        getProvidersSnapshot: () => ({ providers: [], activeProviderId: null, activeModelId: null })
      }
    )
    expect(res.configDraft?.presetId).toBe('ollama')
    expect(res.configDraft?.requiresApiKey).toBe(false)
    expect(res.configDraft?.status).toBe('ready')
  })

  it('matches existing builtin provider by builtinId and recognizes stored secret', async () => {
    const draftStore = new ButlerConfigDraftStore()
    const res = await executeButlerLocalTool(
      'provider_prepare_config',
      { providerQuery: 'DeepSeek' },
      '/tmp',
      {
        draftStore,
        getProvidersSnapshot: () => ({
          providers: [
            {
              id: 'rnd-nanoid-ds-01',
              builtinId: 'deepseek',
              name: '我的深度求索',
              baseUrl: 'https://api.deepseek.com/v1',
              enabled: true,
              hasSecret: true,
              modelIds: ['deepseek-chat']
            }
          ],
          activeProviderId: 'rnd-nanoid-ds-01',
          activeModelId: 'deepseek-chat'
        })
      }
    )
    expect(res.configDraft?.existingProviderId).toBe('rnd-nanoid-ds-01')
    expect(res.configDraft?.status).toBe('ready')
    const keyField = res.configDraft?.fields.find((f) => f.key === 'apiKey')
    expect(keyField?.configured).toBe(true)
    expect(keyField?.missing).toBe(false)
    expect(keyField?.required).toBe(false)
  })

  it('tests and saves provider draft without leaking plaintext apiKey into draft or response', async () => {
    const draftStore = new ButlerConfigDraftStore()
    const secret = 'sk-super-secret-value-9876'
    const draft = draftStore.createOrUpdateDraft({
      kind: 'provider',
      title: '配置 DeepSeek',
      presetId: 'deepseek',
      protocol: 'openai-chat',
      requiresApiKey: true,
      fields: [
        {
          key: 'displayName',
          label: '显示名称',
          type: 'text',
          value: 'DeepSeek',
          required: true,
          autoFilled: true,
          missing: false
        },
        {
          key: 'baseUrl',
          label: '接口地址',
          type: 'url',
          value: 'https://api.deepseek.com/v1',
          required: true,
          autoFilled: true,
          missing: false
        },
        {
          key: 'modelId',
          label: '模型 ID',
          type: 'text',
          value: 'deepseek-chat',
          required: true,
          autoFilled: true,
          missing: false
        },
        {
          key: 'apiKey',
          label: 'API Key',
          type: 'secret',
          required: true,
          autoFilled: false,
          missing: true
        }
      ]
    })

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: [{ id: 'deepseek-chat' }, { id: 'deepseek-reasoner' }] })
    }) as unknown as typeof fetch

    const testRes = await testProviderDraft(
      {
        draftId: draft.draftId,
        presetId: 'deepseek',
        displayName: 'DeepSeek',
        baseUrl: 'https://api.deepseek.com/v1',
        modelId: 'deepseek-chat',
        apiKey: secret
      },
      { draftStore, fetchFn: mockFetch }
    )
    expect(testRes.ok).toBe(true)
    expect(testRes.modelCount).toBe(2)
    expect(JSON.stringify(testRes)).not.toContain(secret)

    const capturedSecret: string[] = []
    const onUpdated = vi.fn()
    const saveRes = await saveProviderDraft(
      {
        draftId: draft.draftId,
        presetId: 'deepseek',
        displayName: 'DeepSeek',
        baseUrl: 'https://api.deepseek.com/v1',
        modelId: 'deepseek-chat',
        apiKey: secret,
        setAsDefault: true
      },
      {
        draftStore,
        upsertProvider: async (input) => {
          if (input.apiKey) capturedSecret.push(input.apiKey)
          return {
            provider: { id: 'deepseek' },
            activeProviderId: 'deepseek',
            activeModelId: 'deepseek-chat'
          }
        },
        onProvidersUpdated: onUpdated
      }
    )

    expect(saveRes.ok).toBe(true)
    expect(saveRes.maskedKeyHint).toBe('****9876')
    expect(capturedSecret).toEqual([secret])
    expect(JSON.stringify(saveRes)).not.toContain(secret)
    expect(JSON.stringify(draftStore.getDraft(draft.draftId))).not.toContain(secret)
    expect(onUpdated).toHaveBeenCalledTimes(1)
  })
})
