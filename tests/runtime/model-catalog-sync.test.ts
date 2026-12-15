import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  parseModelsDevCatalog,
  parseModelsDevCatalogEntries,
  syncModelsDevCatalog
} from '../../src/main/lib/model-catalog-sync'
import {
  convertModelsDevEntriesToManagedModels,
  convertModelsDevEntriesToRemoteProviders,
  mergeRemoteCatalogProviderLists
} from '../../src/renderer/src/lib/catalog-sync'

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

  it('extracts first-party catalog entries and converts them for managed catalog & provider sync', () => {
    const entries = parseModelsDevCatalogEntries({
      openai: {
        models: {
          'gpt-6.3': {
            name: 'GPT-6.3',
            limit: { context: 1050000, output: 128000 },
            modalities: { input: ['text', 'image'], output: ['text'] },
            tool_call: true,
            reasoning: true,
            cost: { input: 2.5, output: 15 }
          },
          'gpt-old-deprecated': {
            name: 'Deprecated',
            status: 'deprecated',
            limit: { context: 8192, output: 2048 }
          }
        }
      },
      openrouter: {
        models: {
          'openai/gpt-6.3': {
            name: 'Aggregator Duplicate',
            limit: { context: 128000, output: 4096 }
          }
        }
      }
    })

    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      id: 'gpt-6.3',
      name: 'GPT-6.3',
      vendor: 'openai',
      contextLength: 1050000,
      maxOutputTokens: 128000,
      supportsVision: true,
      supportsFunctionCall: true,
      supportsThinking: true,
      inputPricePerMillion: 2.5,
      outputPricePerMillion: 15
    })

    const managed = convertModelsDevEntriesToManagedModels(entries)
    expect(managed).toHaveLength(1)
    expect(managed[0]).toMatchObject({
      id: 'gpt-6.3',
      name: 'GPT-6.3',
      icon: 'openai',
      type: 'openai-responses',
      inputPrice: 2.5,
      outputPrice: 15
    })

    const providers = convertModelsDevEntriesToRemoteProviders(entries)
    expect(providers).toHaveLength(1)
    expect(providers[0].builtinId).toBe('openai')
    expect(providers[0].defaultModels[0].id).toBe('gpt-6.3')

    const merged = mergeRemoteCatalogProviderLists(providers, [
      {
        builtinId: 'openai',
        name: 'OpenAI',
        type: 'openai-chat',
        defaultBaseUrl: 'https://api.openai.com/v1',
        defaultModels: [
          { id: 'gpt-6.3', name: 'GPT-6.3 Official', enabled: true, contextLength: 2000000 }
        ]
      }
    ])
    expect(merged[0].defaultModels[0].contextLength).toBe(2000000)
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
                  name: 'GPT-5',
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
    expect(first.catalogEntries).toHaveLength(1)
    expect(first.catalogEntries[0]?.id).toBe('gpt-5')

    const second = await syncModelsDevCatalog({
      force: true,
      cachePath,
      fetchImpl: fetchMock as unknown as typeof fetch
    })
    expect(second.success).toBe(true)
    expect(second.source).toBe('not-modified')
    expect(second.models['gpt-5']?.supportsVision).toBe(true)
    expect(second.catalogEntries).toHaveLength(1)

    const third = await syncModelsDevCatalog({
      force: true,
      cachePath,
      fetchImpl: fetchMock as unknown as typeof fetch
    })
    expect(third.success).toBe(true)
    expect(third.source).toBe('cache')
    expect(third.error).toBe('offline')
    expect(third.catalogEntries).toHaveLength(1)
  })
})
