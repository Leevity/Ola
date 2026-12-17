import { describe, expect, it, vi } from 'vitest'
import {
  createFastModelRiskDecider,
  parseRiskScore
} from '../../../src/main/desktop-engine/fast-model-risk-decider'
import type { SharedProviderRecord } from '../../../src/shared/provider-contract'

function mockProvider(type: string, baseUrl: string): SharedProviderRecord {
  return {
    id: 'fast-prov',
    name: 'Fast Provider',
    type,
    baseUrl,
    enabled: true,
    models: [{ id: 'fast-model', name: 'Fast Model', enabled: true }]
  }
}

describe('parseRiskScore', () => {
  it('parses JSON risk/score objects and plain numbers in [0, 1]', () => {
    expect(parseRiskScore('{"risk": 0.85}')).toBe(0.85)
    expect(parseRiskScore('```json\n{"score": 0.25}\n```')).toBe(0.25)
    expect(parseRiskScore('0.42')).toBe(0.42)
    expect(parseRiskScore('1')).toBe(1)
    expect(parseRiskScore('0')).toBe(0)
  })

  it('rejects out-of-range or non-numeric responses', () => {
    expect(parseRiskScore('')).toBeNull()
    expect(parseRiskScore('{"risk": 1.5}')).toBeNull()
    expect(parseRiskScore('{"risk": -0.2}')).toBeNull()
    expect(parseRiskScore('cannot evaluate')).toBeNull()
  })
})

describe('createFastModelRiskDecider', () => {
  it('returns null gracefully when no fast model is configured', async () => {
    const decider = createFastModelRiskDecider({
      resolveModel: () => null
    })
    const score = await decider({
      action: 'click 100 200',
      targetDescription: '',
      context: ''
    })
    expect(score).toBeNull()
  })

  it('scores via openai-chat protocol and extracts JSON risk', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: '{"risk": 0.78}' } }]
      })
    })) as unknown as typeof fetch

    const provider = mockProvider('openai-chat', 'https://api.example.com/v1')
    const decider = createFastModelRiskDecider({
      resolveModel: () => ({ provider, model: provider.models[0] }),
      resolveAuth: async () => ({ apiKey: 'sk-test' }),
      resolveHeaders: () => ({ 'X-Custom': '1' }),
      fetchFn: fetchMock
    })

    const score = await decider({
      action: 'click 320 480',
      targetDescription: 'AXButton "Checkout"',
      context: 'Safari'
    })
    expect(score).toBe(0.78)
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.example.com/v1/chat/completions',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer sk-test',
          'X-Custom': '1'
        })
      })
    )
  })

  it('scores via anthropic and gemini protocols', async () => {
    const anthropicFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        content: [{ type: 'text', text: '{"risk": 0.15}' }]
      })
    })) as unknown as typeof fetch

    const anthropicProv = mockProvider('anthropic', 'https://api.anthropic.com')
    const anthropicDecider = createFastModelRiskDecider({
      resolveModel: () => ({ provider: anthropicProv, model: anthropicProv.models[0] }),
      resolveAuth: async () => ({ apiKey: 'ant-key' }),
      resolveHeaders: () => undefined,
      fetchFn: anthropicFetch
    })
    expect(
      await anthropicDecider({ action: 'click 10 10', targetDescription: '', context: '' })
    ).toBe(0.15)

    const geminiFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: '{"risk": 0.92}' }] } }]
      })
    })) as unknown as typeof fetch

    const geminiProv = mockProvider('gemini', 'https://generativelanguage.googleapis.com/v1beta')
    const geminiDecider = createFastModelRiskDecider({
      resolveModel: () => ({ provider: geminiProv, model: geminiProv.models[0] }),
      resolveAuth: async () => ({ apiKey: 'gem-key' }),
      resolveHeaders: () => undefined,
      fetchFn: geminiFetch
    })
    expect(await geminiDecider({ action: 'click 10 10', targetDescription: '', context: '' })).toBe(
      0.92
    )
  })

  it('returns null on HTTP error or network timeout so SafetyGate falls back locally', async () => {
    const errorFetch = vi.fn(async () => ({
      ok: false,
      status: 503,
      json: async () => ({})
    })) as unknown as typeof fetch

    const provider = mockProvider('openai-chat', 'https://api.example.com/v1')
    const decider = createFastModelRiskDecider({
      resolveModel: () => ({ provider, model: provider.models[0] }),
      resolveAuth: async () => ({ apiKey: 'sk-test' }),
      resolveHeaders: () => undefined,
      fetchFn: errorFetch
    })

    expect(await decider({ action: 'click 10 10', targetDescription: '', context: '' })).toBeNull()
  })
})
