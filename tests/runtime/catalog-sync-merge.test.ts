import { expect, it } from 'vitest'
import {
  type MergeableProvider,
  applySelectedRemoteCatalogSync,
  buildRemoteCatalogSyncPreview,
  catalogModelSelectionKey,
  extractRemoteCatalogManagedModels,
  mergeRemoteCatalogIntoProviders
} from '../../src/renderer/src/lib/catalog-sync'

it('losslessly merges remote providers/models while preserving local keys and toggles', () => {
  const local: MergeableProvider[] = [
    {
      id: 'builtin-openai',
      builtinId: 'openai',
      name: 'OpenAI',
      type: 'openai-chat',
      apiKey: 'sk-user-secret',
      baseUrl: 'https://custom-proxy.example.com/v1',
      enabled: true,
      models: [
        { id: 'gpt-5.4', name: 'GPT 5.4', enabled: false },
        { id: 'my-custom-model', name: 'Custom', enabled: true }
      ]
    }
  ]

  const remote = [
    {
      builtinId: 'openai',
      name: 'OpenAI',
      type: 'openai-chat',
      defaultBaseUrl: 'https://api.openai.com/v1',
      homepage: 'https://openai.com',
      defaultModels: [
        { id: 'gpt-5.4', name: 'GPT 5.4', enabled: true },
        { id: 'gpt-6', name: 'GPT-6', enabled: true }
      ]
    },
    {
      builtinId: 'moonshot',
      name: 'Moonshot Kimi',
      type: 'openai-chat',
      defaultBaseUrl: 'https://api.moonshot.cn/v1',
      defaultModels: [{ id: 'kimi-k2.5', name: 'Kimi K2.5', enabled: true }]
    }
  ]

  const first = mergeRemoteCatalogIntoProviders(local, remote)
  expect(first.addedProviders).toBe(1)
  expect(first.addedModels).toBe(2)

  const openai = first.providers.find((p) => p.builtinId === 'openai')!
  expect(openai.apiKey).toBe('sk-user-secret')
  expect(openai.baseUrl).toBe('https://custom-proxy.example.com/v1')
  expect(openai.enabled).toBe(true)
  expect(openai.models.find((m) => m.id === 'gpt-5.4')?.enabled).toBe(false)
  expect(openai.models.find((m) => m.id === 'my-custom-model')).toBeDefined()
  expect(openai.models.find((m) => m.id === 'gpt-6')?.enabled).toBe(true)

  const moonshot = first.providers.find((p) => p.builtinId === 'moonshot')!
  expect(moonshot.enabled).toBe(false)
  expect(moonshot.apiKey).toBe('')
  expect(moonshot.models[0].id).toBe('kimi-k2.5')

  // Idempotent on repeat sync
  const second = mergeRemoteCatalogIntoProviders(first.providers, remote)
  expect(second.addedProviders).toBe(0)
  expect(second.addedModels).toBe(0)
})

it('previews and selectively applies protocol adaptations without dumping unwanted models', () => {
  const local: MergeableProvider[] = [
    {
      id: 'builtin-openai',
      builtinId: 'openai',
      name: 'OpenAI',
      type: 'openai-chat',
      apiKey: 'sk-test',
      baseUrl: 'https://api.openai.com/v1',
      enabled: true,
      models: [{ id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', enabled: true, type: 'openai-chat' }]
    }
  ]

  const remote = [
    {
      builtinId: 'openai',
      name: 'OpenAI',
      type: 'openai-chat',
      defaultBaseUrl: 'https://api.openai.com/v1',
      defaultModels: [
        {
          id: 'gpt-6.1-terra',
          name: 'GPT-6.1 Terra',
          enabled: true,
          type: 'openai-responses',
          contextLength: 1050000,
          supportsThinking: true
        },
        { id: 'gpt-6-mini', name: 'GPT-6 Mini', enabled: true, type: 'openai-responses' },
        { id: 'unwanted-model', name: 'Unwanted', enabled: true }
      ]
    }
  ]

  const preview = buildRemoteCatalogSyncPreview(local, remote)
  expect(preview.metadataUpdates).toHaveLength(1)
  expect(preview.metadataUpdates[0].modelId).toBe('gpt-6.1-terra')
  expect(preview.metadataUpdates[0].changes).toContain('协议 → openai-responses')
  expect(preview.newModels.map((m) => m.model.id)).toEqual(['gpt-6-mini', 'unwanted-model'])

  // User only selects gpt-6-mini and accepts metadata updates
  const applied = applySelectedRemoteCatalogSync(local, remote, {
    selectedModelKeys: new Set([catalogModelSelectionKey('openai', 'gpt-6-mini')]),
    applyMetadataUpdates: true
  })

  expect(applied.updatedModels).toBe(1)
  expect(applied.addedModels).toBe(1)
  const openai = applied.providers[0]
  expect(openai.models.map((m) => m.id)).toEqual(['gpt-6.1-terra', 'gpt-6-mini'])
  expect(openai.models[0].type).toBe('openai-responses')
  expect(openai.models[0].contextLength).toBe(1050000)

  // Managed catalog library still receives all remote definitions for future imports
  const managed = extractRemoteCatalogManagedModels(remote)
  expect(managed.map((m) => m.id)).toEqual(['gpt-6.1-terra', 'gpt-6-mini', 'unwanted-model'])
})
