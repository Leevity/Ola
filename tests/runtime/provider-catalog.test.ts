import { describe, expect, it } from 'vitest'
import { builtinProviderPresets } from '../../src/renderer/src/stores/providers'
import type { AIProvider } from '../../src/renderer/src/lib/api/types'
import {
  buildCatalogPresetEntries,
  filterCatalogPresets,
  getCatalogPresetsForTab,
  getCatalogTabCounts,
  getModalityProviderGroups,
  getPrimaryModelLabelForProvider,
  inferModelVendor,
  isPresetEnabledInProviders
} from '../../src/renderer/src/components/settings/provider/provider-catalog'

describe('provider-catalog helpers', () => {
  const entries = buildCatalogPresetEntries(builtinProviderPresets)

  it('categorizes all builtin presets across the five catalog tabs with request URL previews', () => {
    expect(entries.length).toBe(builtinProviderPresets.length)
    const counts = getCatalogTabCounts(entries)
    expect(counts.recommended).toBeGreaterThan(0)
    expect(counts.domestic).toBeGreaterThan(0)
    expect(counts.aggregator).toBeGreaterThan(0)
    expect(counts.overseas).toBeGreaterThan(0)
    expect(counts.local).toBeGreaterThan(0)

    const openai = entries.find((e) => e.preset.builtinId === 'openai')
    expect(openai?.tabs).toContain('recommended')
    expect(openai?.requestUrl).toContain('api.openai.com')

    const ollama = getCatalogPresetsForTab(entries, 'local')
    expect(ollama.some((e) => e.preset.builtinId === 'ollama')).toBe(true)
  })

  it('searches across all categories by name, id, url, or note', () => {
    const byName = filterCatalogPresets(entries, 'openrouter')
    expect(byName.map((e) => e.preset.builtinId)).toContain('openrouter')

    const byDomain = filterCatalogPresets(entries, 'anthropic.com')
    expect(byDomain.map((e) => e.preset.builtinId)).toContain('anthropic')
  })

  it('detects enabled presets and computes primary model label for sidebar display', () => {
    const provider: AIProvider = {
      id: 'p1',
      builtinId: 'openai',
      name: 'OpenAI',
      type: 'openai-responses',
      apiKey: 'sk-test',
      baseUrl: 'https://api.openai.com/v1',
      enabled: true,
      createdAt: 1,
      models: [
        { id: 'gpt-5', name: 'GPT-5', enabled: false },
        { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', enabled: true }
      ]
    }
    expect(isPresetEnabledInProviders('openai', [provider])).toBe(true)
    expect(isPresetEnabledInProviders('anthropic', [provider])).toBe(false)
    expect(getPrimaryModelLabelForProvider(provider, 'p1', 'gpt-6.1-terra')).toBe('gpt-6.1-terra')
    expect(getPrimaryModelLabelForProvider(provider, 'other', 'foo')).toBe('gpt-6.1-terra')
  })

  it('groups enabled providers by secondary modality (image / video / speech)', () => {
    const providers: AIProvider[] = [
      {
        id: 'p-img',
        name: 'OpenAI',
        type: 'openai-chat',
        apiKey: 'k',
        baseUrl: 'https://api.openai.com/v1',
        enabled: true,
        createdAt: 1,
        models: [
          { id: 'gpt-4o', name: 'GPT-4o', enabled: true, category: 'chat' },
          { id: 'gpt-image-1', name: 'GPT Image 1', enabled: true, category: 'image' },
          { id: 'whisper-1', name: 'Whisper', enabled: false, category: 'speech' }
        ]
      },
      {
        id: 'p-disabled',
        name: 'Disabled',
        type: 'openai-chat',
        apiKey: '',
        baseUrl: 'https://example.com/v1',
        enabled: false,
        createdAt: 1,
        models: [{ id: 'img-x', name: 'Img X', enabled: true, category: 'image' }]
      }
    ]

    const imageGroups = getModalityProviderGroups(providers, 'image')
    expect(imageGroups).toHaveLength(1)
    expect(imageGroups[0].provider.id).toBe('p-img')
    expect(imageGroups[0].enabledModels.map((m) => m.id)).toEqual(['gpt-image-1'])

    const speechGroups = getModalityProviderGroups(providers, 'speech')
    expect(speechGroups).toHaveLength(1)
    expect(speechGroups[0].models.map((m) => m.id)).toEqual(['whisper-1'])
    expect(speechGroups[0].enabledModels).toHaveLength(0)
  })

  it('lists uncategorized Seedance models in the settings video tab', () => {
    const providers = [
      {
        id: 'agg',
        name: 'Aggregator',
        type: 'openai-chat',
        apiKey: 'k',
        baseUrl: 'https://example.com/v1',
        enabled: true,
        createdAt: 1,
        models: [
          { id: 'doubao-seedance-2.0', name: 'a', enabled: true, category: 'video' },
          { id: 'doubao-seedance-2.0-fast', name: 'b', enabled: true },
          { id: 'doubao-seedance-2.0-mini', name: 'c', enabled: true },
          { id: 'doubao-seedance-2.5', name: 'd', enabled: false },
          { id: 'doubao-seedream-5-0-flash', name: 'e', enabled: true },
          { id: 'deepseek-chat', name: 'f', enabled: true }
        ]
      }
    ] as unknown as AIProvider[]
    const groups = getModalityProviderGroups(providers, 'video')
    expect(groups).toHaveLength(1)
    expect(groups[0].models.map((m) => m.id)).toEqual([
      'doubao-seedance-2.0',
      'doubao-seedance-2.0-fast',
      'doubao-seedance-2.0-mini',
      'doubao-seedance-2.5'
    ])
    expect(groups[0].enabledModels.map((m) => m.id)).toEqual([
      'doubao-seedance-2.0',
      'doubao-seedance-2.0-fast',
      'doubao-seedance-2.0-mini'
    ])
  })

  it('infers model vendors from prefixed ids, model families, display names, and builtin source ids', () => {
    expect(inferModelVendor('anthropic/claude-haiku-4.5', 'Claude Haiku 4.5')).toBe('anthropic')
    expect(inferModelVendor('openai/gpt-6.1-terra', 'GPT-6.1 Terra')).toBe('openai')
    expect(inferModelVendor('gpt-5.4-mini', 'GPT-5.4 Mini')).toBe('openai')
    expect(inferModelVendor('o3-mini', 'o3-mini')).toBe('openai')
    expect(inferModelVendor('gemini-2.5-pro', 'Gemini 2.5 Pro')).toBe('google')
    expect(inferModelVendor('deepseek-r1', 'DeepSeek R1')).toBe('deepseek')
    expect(inferModelVendor('qwen3-coder-plus', 'Qwen3 Coder')).toBe('qwen')
    expect(inferModelVendor('glm-4.7', 'GLM-4.7')).toBe('zhipu')
    expect(inferModelVendor('kimi-k2-thinking', 'Kimi K2')).toBe('moonshot')
    expect(inferModelVendor('MiniMax-M2.5', 'MiniMax M2.5')).toBe('minimax')
    expect(inferModelVendor('doubao-seed-1.6', 'Doubao Seed')).toBe('doubao')
    expect(inferModelVendor('grok-3', 'Grok 3')).toBe('xai')
    expect(inferModelVendor('llama-3.3-70b-instruct', 'Llama 3.3')).toBe('meta')
    expect(inferModelVendor('mistral-large-latest', 'Mistral Large')).toBe('mistral')
    expect(inferModelVendor('custom-endpoint-v1', 'Custom Model', ['deepseek'])).toBe('deepseek')
    expect(inferModelVendor('unknown-private-v1', 'Private Finetune')).toBe('other')
  })
})
