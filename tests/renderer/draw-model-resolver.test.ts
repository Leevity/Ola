import { describe, expect, it, vi } from 'vitest'
import type {
  AIModelConfig,
  AIProvider,
  ProviderConfig
} from '../../src/renderer/src/lib/api/types'
import {
  resolveDrawGenerationTarget,
  resolveDrawProviderConfig
} from '../../src/renderer/src/lib/draw-model-resolver'

function makeModel(overrides: Partial<AIModelConfig> & { id: string }): AIModelConfig {
  return {
    name: overrides.id,
    enabled: true,
    category: 'image',
    ...overrides
  } as AIModelConfig
}

function makeProvider(overrides: Partial<AIProvider> & { id: string }): AIProvider {
  return {
    name: overrides.id,
    type: 'openai-images',
    enabled: true,
    apiKey: 'sk-test',
    baseUrl: 'https://api.example.com/v1',
    models: [],
    ...overrides
  } as AIProvider
}

function makeConfig(providerId: string, model: string): ProviderConfig {
  return {
    type: 'openai-images',
    providerId,
    model,
    apiKey: 'sk-test',
    baseUrl: 'https://api.example.com/v1'
  } as ProviderConfig
}

describe('draw-model-resolver', () => {
  it('routes local providers to local resolver and ola-managed:* providers to managed resolver', () => {
    const getLocal = vi.fn((pid: string, mid: string) => makeConfig(pid, mid))
    const getManaged = vi.fn((pid: string, mid: string) => makeConfig(pid, mid))

    const localCfg = resolveDrawProviderConfig('openai-local', 'gpt-image-1', {
      isManagedProvider: (id) => id.startsWith('ola-managed:'),
      getLocalProviderConfig: getLocal,
      getManagedProviderConfig: getManaged
    })
    expect(localCfg?.providerId).toBe('openai-local')
    expect(getLocal).toHaveBeenCalledWith('openai-local', 'gpt-image-1')
    expect(getManaged).not.toHaveBeenCalled()

    const managedCfg = resolveDrawProviderConfig('ola-managed:team-1', 'gemini-image', {
      isManagedProvider: (id) => id.startsWith('ola-managed:'),
      getLocalProviderConfig: getLocal,
      getManagedProviderConfig: getManaged
    })
    expect(managedCfg?.providerId).toBe('ola-managed:team-1')
    expect(getManaged).toHaveBeenCalledWith('ola-managed:team-1', 'gemini-image')
  })

  it('returns null when providerId or modelId is empty', () => {
    expect(resolveDrawProviderConfig('', 'gpt-image-1')).toBeNull()
    expect(resolveDrawProviderConfig('openai', '')).toBeNull()
  })

  it('resolves explicit managed provider + model from workspace provider list', () => {
    const localProvider = makeProvider({
      id: 'local-1',
      models: [makeModel({ id: 'local-img', category: 'image' })]
    })
    const managedProvider = makeProvider({
      id: 'ola-managed:ws-2',
      models: [makeModel({ id: 'managed-img', category: 'image' })]
    })

    const target = resolveDrawGenerationTarget(
      [localProvider, managedProvider],
      {
        providerId: 'ola-managed:ws-2',
        modelId: 'managed-img',
        category: 'image'
      },
      {
        isManagedProvider: (id) => id.startsWith('ola-managed:'),
        getLocalProviderConfig: () => null,
        getManagedProviderConfig: (pid, mid) => makeConfig(pid, mid)
      }
    )

    expect(target).not.toBeNull()
    expect(target?.provider.id).toBe('ola-managed:ws-2')
    expect(target?.model.id).toBe('managed-img')
    expect(target?.config.providerId).toBe('ola-managed:ws-2')
  })

  it('falls back to first available enabled image provider when no explicit IDs are given', () => {
    const chatOnlyProvider = makeProvider({
      id: 'chat-only',
      models: [makeModel({ id: 'gpt-4o', category: 'chat' })]
    })
    const disabledProvider = makeProvider({
      id: 'disabled-img',
      enabled: false,
      models: [makeModel({ id: 'disabled-model', category: 'image' })]
    })
    const readyProvider = makeProvider({
      id: 'ready-img',
      enabled: true,
      models: [
        makeModel({ id: 'disabled-first', category: 'image', enabled: false }),
        makeModel({ id: 'active-image-model', category: 'image', enabled: true })
      ]
    })

    const target = resolveDrawGenerationTarget(
      [chatOnlyProvider, disabledProvider, readyProvider],
      { category: 'image' },
      {
        isManagedProvider: () => false,
        getLocalProviderConfig: (pid, mid) => makeConfig(pid, mid),
        getManagedProviderConfig: () => null
      }
    )

    expect(target?.provider.id).toBe('ready-img')
    expect(target?.model.id).toBe('active-image-model')
  })
})
