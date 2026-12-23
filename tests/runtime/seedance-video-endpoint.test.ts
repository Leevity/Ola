import { describe, expect, it } from 'vitest'
import {
  isMissingRouteResponse,
  isSeedanceVideoModelId,
  resolveVideoRequestType,
  seedanceTaskCollectionUrls
} from '../../src/shared/seedance-video-endpoint'
import { previewProviderRequestUrl } from '../../src/shared/openai-model-protocol'

describe('seedance video endpoint resolution', () => {
  it('keeps the official Ark /api/v3 base URL behaviour', () => {
    expect(seedanceTaskCollectionUrls('https://ark.cn-beijing.volces.com/api/v3')).toEqual([
      'https://ark.cn-beijing.volces.com/api/v3/contents/generations/tasks'
    ])
    expect(seedanceTaskCollectionUrls('https://ark.cn-beijing.volces.com/api/v3/')).toEqual([
      'https://ark.cn-beijing.volces.com/api/v3/contents/generations/tasks'
    ])
  })

  it('maps an OpenAI-compatible /v1 base URL to the gateway native Ark task route', () => {
    expect(seedanceTaskCollectionUrls('https://gz3.nbotu.com/v1')).toEqual([
      'https://gz3.nbotu.com/api/v3/contents/generations/tasks',
      'https://gz3.nbotu.com/doubao/api/v3/contents/generations/tasks'
    ])
    expect(seedanceTaskCollectionUrls('https://gateway.example.test/proxy/v1')).toEqual([
      'https://gateway.example.test/proxy/api/v3/contents/generations/tasks',
      'https://gateway.example.test/proxy/doubao/api/v3/contents/generations/tasks'
    ])
  })

  it('never produces the /v1/contents/generations/tasks path rejected by new-api gateways', () => {
    for (const base of ['https://gz3.nbotu.com/v1', 'https://gz3.nbotu.com/v1/']) {
      for (const url of seedanceTaskCollectionUrls(base)) {
        expect(url).not.toContain('/v1/contents/generations/tasks')
      }
    }
  })

  it('previews the same URL the adapter calls first', () => {
    expect(previewProviderRequestUrl('https://gz3.nbotu.com/v1', 'seedance-video')).toBe(
      'https://gz3.nbotu.com/api/v3/contents/generations/tasks'
    )
    expect(
      previewProviderRequestUrl('https://ark.cn-beijing.volces.com/api/v3', 'seedance-video')
    ).toBe('https://ark.cn-beijing.volces.com/api/v3/contents/generations/tasks')
  })

  it('rejects non-HTTPS remote base URLs', () => {
    expect(() => seedanceTaskCollectionUrls('http://example.com/v1')).toThrow(/HTTPS/)
    expect(() => seedanceTaskCollectionUrls('http://127.0.0.1:8080/v1')).not.toThrow()
  })

  it('recognises missing-route responses', () => {
    expect(isMissingRouteResponse(404, '')).toBe(true)
    expect(
      isMissingRouteResponse(
        400,
        '{"error":{"message":"Invalid URL (POST /v1/contents/generations/tasks)"}}'
      )
    ).toBe(true)
    expect(isMissingRouteResponse(401, 'invalid key')).toBe(false)
  })
})

describe('seedance model classification', () => {
  it('detects seedance ids but not seedream image ids or doubao chat ids', () => {
    expect(isSeedanceVideoModelId('doubao-seedance-2.0')).toBe(true)
    expect(isSeedanceVideoModelId('doubao-seedance-2-0-fast-260128')).toBe(true)
    expect(isSeedanceVideoModelId('bytedance/seedance-2.5')).toBe(true)
    expect(isSeedanceVideoModelId('doubao-seedream-5-0-pro-260628')).toBe(false)
    expect(isSeedanceVideoModelId('doubao-seed-2.1-lite')).toBe(false)
  })

  it('treats pulled seedance models without an override as seedance-video', () => {
    expect(
      resolveVideoRequestType({ modelId: 'doubao-seedance-2.0-fast', providerType: 'openai-chat' })
    ).toBe('seedance-video')
    expect(resolveVideoRequestType({ modelId: 'gpt-4o', providerType: 'openai-chat' })).toBe(
      'openai-chat'
    )
  })

  it('lets an explicit per-model protocol override win', () => {
    expect(
      resolveVideoRequestType({
        modelId: 'doubao-seedance-2.0',
        modelType: 'openai-chat',
        providerType: 'openai-chat'
      })
    ).toBe('openai-chat')
    expect(
      resolveVideoRequestType({
        modelId: 'custom-video',
        modelType: 'seedance-video',
        providerType: 'openai-chat'
      })
    ).toBe('seedance-video')
  })
})

import {
  applySelectedImportModels,
  buildImportModelRows
} from '../../src/renderer/src/components/settings/provider/import-models'

describe('importing pulled seedance models', () => {
  it('classifies newly imported seedance models as video with the seedance-video protocol', () => {
    const rows = buildImportModelRows(
      [
        { id: 'doubao-seedance-2.0-mini', name: 'doubao-seedance-2.0-mini', enabled: true },
        { id: 'doubao-seedream-5-0-pro-260628', name: 'seedream', enabled: true }
      ],
      []
    )
    const applied = applySelectedImportModels(rows, new Set(rows.map((row) => row.key)))
    const seedance = applied.find((model) => model.id === 'doubao-seedance-2.0-mini')
    const seedream = applied.find((model) => model.id === 'doubao-seedream-5-0-pro-260628')
    expect(seedance?.category).toBe('video')
    expect(seedance?.type).toBe('seedance-video')
    expect(seedream?.type).toBeUndefined()
    expect(seedream?.category).toBeUndefined()
  })

  it('keeps an existing local configuration untouched', () => {
    const rows = buildImportModelRows(
      [{ id: 'doubao-seedance-2.0', name: 'doubao-seedance-2.0', enabled: true }],
      [{ id: 'doubao-seedance-2.0', name: 'mine', enabled: false, type: 'openai-chat' }]
    )
    const applied = applySelectedImportModels(rows, new Set(rows.map((row) => row.key)))
    expect(applied[0].type).toBe('openai-chat')
    expect(applied[0].enabled).toBe(false)
  })
})
