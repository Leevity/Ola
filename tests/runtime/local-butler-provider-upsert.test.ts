import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PROVIDER_STORE_KEY, type PersistedProviderState } from '../../src/shared/provider-contract'

const mockState = vi.hoisted(() => ({
  readConfig: vi.fn(),
  setConfigValue: vi.fn()
}))

vi.mock('../../src/main/ipc/secure-key-store', () => ({
  readConfig: mockState.readConfig,
  setConfigValue: mockState.setConfigValue
}))

import {
  updateProviderMainMirror,
  upsertMainProviderRecord
} from '../../src/main/providers/provider-main-store'

describe('upsertMainProviderRecord persistence & builtinId deduplication', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    updateProviderMainMirror(PROVIDER_STORE_KEY, { state: { providers: [] }, version: 0 })
  })

  it('hydrates from readConfig when mirror is empty, updates existing builtin provider in place via setConfigValue, and never returns plaintext apiKey', async () => {
    const initialPersisted: PersistedProviderState = {
      providers: [
        {
          id: 'nanoid-deepseek-123',
          builtinId: 'deepseek',
          name: 'DeepSeek',
          type: 'openai-chat',
          baseUrl: 'https://api.deepseek.com/v1',
          enabled: false,
          apiKey: '',
          models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat', enabled: true }]
        },
        {
          id: 'nanoid-openai-456',
          builtinId: 'openai',
          name: 'OpenAI',
          type: 'openai-chat',
          baseUrl: 'https://api.openai.com/v1',
          enabled: true,
          apiKey: 'sk-existing-openai',
          models: [{ id: 'gpt-4o', name: 'GPT-4o', enabled: true }]
        }
      ],
      activeProviderId: 'nanoid-openai-456',
      activeModelId: 'gpt-4o'
    }

    mockState.readConfig.mockImplementation(async () => {
      updateProviderMainMirror(PROVIDER_STORE_KEY, { state: initialPersisted, version: 0 })
      return { [PROVIDER_STORE_KEY]: { state: initialPersisted, version: 0 } }
    })
    mockState.setConfigValue.mockResolvedValue({ success: true })

    const secret = 'sk-new-deepseek-secret-9999'
    const res = await upsertMainProviderRecord({
      presetId: 'deepseek',
      displayName: 'DeepSeek',
      protocol: 'openai-chat',
      baseUrl: 'https://api.deepseek.com/v1/',
      modelId: 'deepseek-reasoner',
      apiKey: secret,
      setAsDefault: true
    })

    // 1. Hydrated from config.json before mutating
    expect(mockState.readConfig).toHaveBeenCalledTimes(1)

    // 2. Persisted via setConfigValue(PROVIDER_STORE_KEY, { state, version: 0 })
    expect(mockState.setConfigValue).toHaveBeenCalledTimes(1)
    const [key, payload] = mockState.setConfigValue.mock.calls[0] as [
      string,
      { state: PersistedProviderState; version: number }
    ]
    expect(key).toBe(PROVIDER_STORE_KEY)
    expect(payload.version).toBe(0)

    // 3. Reused existing builtin provider id (no duplicate created) and kept unrelated providers intact
    expect(payload.state.providers).toHaveLength(2)
    const ds = payload.state.providers.find((p) => p.id === 'nanoid-deepseek-123')
    expect(ds).toBeDefined()
    expect(ds?.builtinId).toBe('deepseek')
    expect(ds?.enabled).toBe(true)
    expect(ds?.baseUrl).toBe('https://api.deepseek.com/v1')
    expect(ds?.apiKey).toBe(secret)
    expect(ds?.models.map((m) => m.id)).toEqual(['deepseek-chat', 'deepseek-reasoner'])
    expect(payload.state.activeProviderId).toBe('nanoid-deepseek-123')
    expect(payload.state.activeModelId).toBe('deepseek-reasoner')

    // 4. Never returns plaintext apiKey to callers
    expect(res.provider.id).toBe('nanoid-deepseek-123')
    expect(res.provider.apiKey).toBe('')
    expect(JSON.stringify(res)).not.toContain(secret)
  })
})
