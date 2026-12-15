import { describe, expect, it } from 'vitest'
import {
  isGpt5Or6Model,
  previewProviderRequestUrl,
  resolveOpenAiModelProtocol
} from '../../src/shared/openai-model-protocol'

describe('openai-model-protocol', () => {
  it('detects GPT-5 and GPT-6 model names with optional provider prefix', () => {
    expect(isGpt5Or6Model('gpt-6.1-terra')).toBe(true)
    expect(isGpt5Or6Model('openai/gpt-6.1-terra')).toBe(true)
    expect(isGpt5Or6Model('gpt-5.4')).toBe(true)
    expect(isGpt5Or6Model('gpt-4.1')).toBe(false)
    expect(isGpt5Or6Model('claude-sonnet-4-6')).toBe(false)
  })

  it('routes GPT-6 models inheriting openai-chat under OpenAI to openai-responses', () => {
    expect(
      resolveOpenAiModelProtocol({
        modelId: 'gpt-6.1-terra',
        providerType: 'openai-chat',
        providerBuiltinId: 'openai',
        baseUrl: 'https://api.openai.com/v1'
      })
    ).toBe('openai-responses')
  })

  it('respects explicit per-model protocol override over heuristics (NextCoWork precedence)', () => {
    expect(
      resolveOpenAiModelProtocol({
        modelId: 'gpt-6.1-terra',
        modelType: 'openai-chat',
        providerType: 'openai-responses',
        providerBuiltinId: 'openai',
        baseUrl: 'https://api.openai.com/v1'
      })
    ).toBe('openai-chat')

    expect(
      resolveOpenAiModelProtocol({
        modelId: 'gpt-6.1-terra',
        modelType: 'openai-responses',
        providerType: 'openai-chat',
        baseUrl: 'https://proxy.example.com/v1'
      })
    ).toBe('openai-responses')
  })

  it('does not silently force third-party OpenAI-compatible proxies to responses', () => {
    expect(
      resolveOpenAiModelProtocol({
        modelId: 'gpt-6.1-terra',
        providerType: 'openai-chat',
        providerBuiltinId: 'openrouter',
        baseUrl: 'https://openrouter.ai/api/v1'
      })
    ).toBe('openai-chat')
  })

  it('preserves image/speech categories and non-openai-chat protocols', () => {
    expect(
      resolveOpenAiModelProtocol({
        modelId: 'gpt-6-image',
        providerType: 'openai-chat',
        providerBuiltinId: 'openai',
        category: 'image'
      })
    ).toBe('openai-chat')
    expect(
      resolveOpenAiModelProtocol({
        modelId: 'claude-opus-4-6',
        providerType: 'anthropic',
        providerBuiltinId: 'anthropic'
      })
    ).toBe('anthropic')
  })

  it('builds accurate actual request URL previews for each protocol', () => {
    expect(previewProviderRequestUrl('https://api.openai.com/v1', 'openai-responses')).toBe(
      'https://api.openai.com/v1/responses'
    )
    expect(previewProviderRequestUrl('https://api.openai.com/v1/', 'openai-chat')).toBe(
      'https://api.openai.com/v1/chat/completions'
    )
    expect(previewProviderRequestUrl('https://api.anthropic.com/v1', 'anthropic')).toBe(
      'https://api.anthropic.com/v1/messages'
    )
    expect(previewProviderRequestUrl('https://nextco.work/v1', 'openai-responses')).toBe(
      'https://nextco.work/v1/responses'
    )
  })
})
