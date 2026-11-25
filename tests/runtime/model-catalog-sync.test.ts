import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseModelsDevCatalog, syncModelsDevCatalog } from '../../src/main/lib/model-catalog-sync'

const cleanup: string[] = []
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('models.dev catalog sync', () => {
  it('parses capabilities and only adopts USD pricing from first-party USD vendors', () => {
    const parsed = parseModelsDevCatalog({
      anthropic: {
        models: {
          'claude-sonnet-4-5': {
            limit: { context: 200000, output: 16384 },
            modalities: { input: ['text', 'image'] },
            tool_call: true,
            reasoning: true,
            cost: { input: 3, output: 15 }
          }
        }
      },
      deepseek: {
        models: {
          'deepseek-reasoner': {
            limit: { context: 128000, output: 8192 },
            tool_call: true,
            reasoning: true,
            cost: { input: 4, output: 16 }
          }
        }
      }
    })
    expect(parsed['claude-sonnet-4-5']).toEqual({
      contextLength: 200000,
      maxOutputTokens: 16384,
      supportsVision: true,
      supportsFunctionCall: true,
      supportsThinking: true,
      inputPricePerMillion: 3,
      outputPricePerMillion: 15
    })
    expect(parsed['deepseek-reasoner']).toEqual({
      contextLength: 128000,
      maxOutputTokens: 8192,
      supportsFunctionCall: true,
      supportsThinking: true
    })
  })

  it('caches remote responses and falls back to cache on ETag 304 or network failure', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ola-models-dev-'))
    cleanup.push(dir)
    const cachePath = join(dir, 'cache.json')

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            openai: {
              models: {
                'gpt-5': {
                  limit: { context: 256000, output: 32768 },
                  modalities: { input: ['text', 'image'] },
                  tool_call: true,
                  reasoning: true
                }
              }
            }
          }),
          { status: 200, headers: { etag: '"v1"' } }
        )
      )
      .mockResolvedValueOnce(new Response(null, { status: 304 }))
      .mockRejectedValueOnce(new Error('offline'))

    const first = await syncModelsDevCatalog({
      force: true,
      cachePath,
      fetchImpl: fetchMock as unknown as typeof fetch
    })
    expect(first.success).toBe(true)
    expect(first.source).toBe('remote')
    expect(first.models['gpt-5']?.contextLength).toBe(256000)

    const second = await syncModelsDevCatalog({
      force: true,
      cachePath,
      fetchImpl: fetchMock as unknown as typeof fetch
    })
    expect(second.success).toBe(true)
    expect(second.source).toBe('not-modified')
    expect(second.models['gpt-5']?.supportsVision).toBe(true)

    const third = await syncModelsDevCatalog({
      force: true,
      cachePath,
      fetchImpl: fetchMock as unknown as typeof fetch
    })
    expect(third.success).toBe(true)
    expect(third.source).toBe('cache')
    expect(third.error).toBe('offline')
  })
})
