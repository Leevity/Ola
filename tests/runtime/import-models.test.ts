import { describe, expect, it } from 'vitest'
import type { AIModelConfig } from '../../src/renderer/src/lib/api/types'
import {
  applySelectedImportModels,
  buildImportModelRows,
  extractSuggestedBaseUrlFromError,
  filterImportRows,
  initialImportSelection,
  toggleAllImportRows,
  toggleImportRow
} from '../../src/renderer/src/components/settings/provider/import-models'

describe('selective import-models logic', () => {
  const existing: AIModelConfig[] = [
    {
      id: 'gpt-5.4',
      name: 'GPT 5.4',
      enabled: true,
      type: 'openai-responses'
    },
    {
      id: 'my-private-finetune',
      name: 'My Private Model',
      enabled: true
    }
  ]

  const fetched: AIModelConfig[] = [
    { id: 'gpt-5.4', name: 'gpt-5.4', enabled: true },
    { id: 'gpt-6.1-terra', name: 'gpt-6.1-terra', enabled: true },
    { id: 'gpt-4o-mini', name: 'gpt-4o-mini', enabled: true },
    { id: 'text-embedding-3-small', name: 'text-embedding-3-small', enabled: true }
  ]

  it('preserves local-only models at the end and pre-checks only already-added models', () => {
    const rows = buildImportModelRows(fetched, existing)
    expect(rows.map((r) => ({ id: r.id, added: r.added, fromUpstream: r.fromUpstream }))).toEqual([
      { id: 'gpt-5.4', added: true, fromUpstream: true },
      { id: 'gpt-6.1-terra', added: false, fromUpstream: true },
      { id: 'gpt-4o-mini', added: false, fromUpstream: true },
      { id: 'text-embedding-3-small', added: false, fromUpstream: true },
      { id: 'my-private-finetune', added: true, fromUpstream: false }
    ])

    const initial = initialImportSelection(rows)
    expect(Array.from(initial)).toEqual(['gpt-5.4', 'my-private-finetune'])
  })

  it('scopes select-all/clear-all strictly to visible search results', () => {
    const rows = buildImportModelRows(fetched, existing)
    const initial = initialImportSelection(rows)
    const gptVisible = filterImportRows(rows, 'gpt-6')
    expect(gptVisible.map((r) => r.id)).toEqual(['gpt-6.1-terra'])

    const afterSelectVisible = toggleAllImportRows(initial, gptVisible)
    expect(afterSelectVisible.has('gpt-6.1-terra')).toBe(true)
    expect(afterSelectVisible.has('gpt-5.4')).toBe(true)
    expect(afterSelectVisible.has('gpt-4o-mini')).toBe(false)

    const afterClearVisible = toggleAllImportRows(afterSelectVisible, gptVisible)
    expect(afterClearVisible.has('gpt-6.1-terra')).toBe(false)
    expect(afterClearVisible.has('gpt-5.4')).toBe(true)
  })

  it('imports ONLY selected models and enriches them with managed catalog metadata', () => {
    const rows = buildImportModelRows(fetched, existing)
    let selected = initialImportSelection(rows)
    selected = toggleImportRow(selected, 'gpt-6.1-terra')
    // Uncheck local-only model to verify replacement semantics
    selected = toggleImportRow(selected, 'my-private-finetune')

    const applied = applySelectedImportModels(rows, selected, (modelId) =>
      modelId === 'gpt-6.1-terra'
        ? {
            id: 'gpt-6.1-terra',
            normalizedKey: 'gpt-6.1-terra',
            name: 'GPT-6.1 Terra',
            enabled: true,
            type: 'openai-responses',
            contextLength: 1050000,
            maxOutputTokens: 128000,
            supportsThinking: true
          }
        : null
    )

    expect(applied.map((m) => m.id)).toEqual(['gpt-5.4', 'gpt-6.1-terra'])
    const terra = applied.find((m) => m.id === 'gpt-6.1-terra')!
    expect(terra.type).toBe('openai-responses')
    expect(terra.contextLength).toBe(1050000)
    expect(terra.supportsThinking).toBe(true)
    expect(terra.enabled).toBe(true)
  })

  it('extracts suggested alternate Base URLs from upstream region-mismatch errors', () => {
    const escapedHost = ['https:\\/\\/', 'example.com'].join('')
    expect(
      extractSuggestedBaseUrlFromError(
        `HTTP 403: {"error":{"code":"base_url_region_mismatch","message":"base url does not serve your region. The available base url is ${escapedHost}"}}`
      )
    ).toBe(['https://', 'example.com'].join(''))

    const plainEndpoint = ['https://', 'example.com', '/v1'].join('')
    expect(
      extractSuggestedBaseUrlFromError(`Please switch your endpoint to ${plainEndpoint}.`)
    ).toBe(plainEndpoint)

    expect(extractSuggestedBaseUrlFromError('HTTP 401: Invalid API key')).toBeNull()
  })
})
