/**
 * Deterministic Main-process handlers for testing and saving System Butler
 * provider configuration drafts.
 *
 * Security invariants:
 * - API keys are NEVER logged, returned, or stored inside `ButlerConfigDraft`.
 * - `saveProviderDraft()` writes API keys exclusively to `ProviderSecretStore`.
 */

import type { ButlerConfigDraftTestResult } from '../../shared/local-llm/butler-skill-contracts'
import { redactBriefingSecrets } from '../../shared/local-llm/contracts'
import { matchProviderPreset } from '../../shared/local-llm/provider-presets-catalog'
import {
  ButlerConfigDraftStore,
  getButlerConfigDraftStore
} from './butler-config-draft-store'

export interface ProviderDraftPayload {
  draftId?: string
  presetId?: string
  providerId?: string
  protocol?: string
  displayName: string
  baseUrl: string
  modelId: string
  apiKey?: string
  setAsDefault?: boolean
  requiresApiKey?: boolean
}

export interface ProviderDraftSaveResult {
  ok: boolean
  providerId: string
  activeProviderId?: string | null
  activeModelId?: string
  maskedKeyHint?: string
  message: string
}

export interface TestProviderDraftDeps {
  fetchFn?: typeof fetch
  timeoutMs?: number
  draftStore?: ButlerConfigDraftStore
  resolveExistingSecret?: (providerId: string) => Promise<string>
}

export interface SaveProviderDraftDeps {
  draftStore?: ButlerConfigDraftStore
  upsertProvider?: (input: {
    providerId?: string
    presetId?: string
    displayName: string
    protocol: string
    baseUrl: string
    modelId: string
    apiKey?: string
    setAsDefault?: boolean
    requiresApiKey?: boolean
  }) => Promise<{
    provider: { id: string }
    activeProviderId?: string | null
    activeModelId?: string
  }>
  onProvidersUpdated?: (payload: {
    providerId: string
    activeProviderId?: string | null
    activeModelId?: string
    updatedAt: number
  }) => void
}

function maskSecretTail(secret: string): string {
  const trimmed = secret.trim()
  if (!trimmed) return ''
  if (trimmed.length <= 4) return '****'
  return `****${trimmed.slice(-4)}`
}

function normalizeUrlBase(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '')
  const parsed = new URL(trimmed)
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('接口地址必须使用 http:// 或 https:// 协议。')
  }
  return trimmed
}

export async function testProviderDraft(
  payload: ProviderDraftPayload,
  deps: TestProviderDraftDeps = {}
): Promise<ButlerConfigDraftTestResult> {
  const startedAt = Date.now()
  const draftStore = deps.draftStore ?? getButlerConfigDraftStore()
  const fetchFn = deps.fetchFn ?? fetch
  const timeoutMs = deps.timeoutMs ?? 10_000

  let baseUrl: string
  try {
    baseUrl = normalizeUrlBase(payload.baseUrl)
  } catch (err) {
    const result: ButlerConfigDraftTestResult = {
      ok: false,
      message: err instanceof Error ? err.message : '接口地址格式无效。'
    }
    if (payload.draftId) draftStore.markStatus(payload.draftId, 'collecting', result)
    return result
  }

  const preset = matchProviderPreset(payload.presetId || payload.displayName)
  const protocol = payload.protocol || preset.protocol
  const requiresApiKey =
    typeof payload.requiresApiKey === 'boolean' ? payload.requiresApiKey : preset.requiresApiKey

  let apiKey = payload.apiKey?.trim() ?? ''
  if (!apiKey && payload.providerId) {
    try {
      if (deps.resolveExistingSecret) {
        apiKey = (await deps.resolveExistingSecret(payload.providerId)).trim()
      } else {
        const { getProviderSecretStore } = await import('../providers/provider-secret-store')
        apiKey = (await getProviderSecretStore().get(payload.providerId))?.trim() ?? ''
      }
    } catch {
      apiKey = ''
    }
  }

  if (requiresApiKey && !apiKey) {
    const result: ButlerConfigDraftTestResult = {
      ok: false,
      message: '请先填入 API Key 再测试连接。'
    }
    if (payload.draftId) draftStore.markStatus(payload.draftId, 'collecting', result)
    return result
  }

  if (payload.draftId) {
    draftStore.markStatus(payload.draftId, 'testing')
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    let url: string
    const headers: Record<string, string> = {}
    let method: 'GET' | 'POST' = 'GET'
    let body: string | undefined

    if (protocol === 'anthropic') {
      url = baseUrl.endsWith('/v1') ? `${baseUrl}/messages` : `${baseUrl}/v1/messages`
      method = 'POST'
      headers['Content-Type'] = 'application/json'
      headers['anthropic-version'] = '2023-06-01'
      if (apiKey) headers['x-api-key'] = apiKey
      body = JSON.stringify({
        model: payload.modelId.trim() || preset.defaultModelId,
        max_tokens: 1,
        messages: [{ role: 'user', content: 'ping' }]
      })
    } else if (protocol === 'gemini') {
      url = `${baseUrl}/models`
      if (apiKey) headers['x-goog-api-key'] = apiKey
    } else {
      url = baseUrl.endsWith('/models') ? baseUrl : `${baseUrl}/models`
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`
    }

    const res = await fetchFn(url, {
      method,
      headers,
      ...(body ? { body } : {}),
      signal: controller.signal
    })
    const latencyMs = Date.now() - startedAt

    if (!res.ok) {
      let detail = `HTTP ${res.status}`
      if (res.status === 401 || res.status === 403) detail = `鉴权失败 (${res.status})，请检查 API Key`
      else if (res.status === 404) detail = `端点不存在 (404)，请检查 Base URL`
      else if (res.status === 402) detail = `账户余额不足 (402)`
      else if (res.status === 429) detail = `请求受限 (429)`

      const result: ButlerConfigDraftTestResult = {
        ok: false,
        latencyMs,
        message: redactBriefingSecrets(`连接测试失败：${detail}`)
      }
      if (payload.draftId) draftStore.markStatus(payload.draftId, 'ready', result)
      return result
    }

    let discoveredModels: string[] | undefined
    try {
      const json = (await res.json()) as {
        data?: Array<{ id?: unknown }>
        models?: Array<{ name?: unknown; id?: unknown }>
      }
      if (Array.isArray(json?.data)) {
        discoveredModels = json.data
          .map((item) => (typeof item?.id === 'string' ? item.id : ''))
          .filter(Boolean)
          .slice(0, 30)
      } else if (Array.isArray(json?.models)) {
        discoveredModels = json.models
          .map((item) =>
            typeof item?.id === 'string'
              ? item.id
              : typeof item?.name === 'string'
                ? item.name.replace(/^models\//, '')
                : ''
          )
          .filter(Boolean)
          .slice(0, 30)
      }
    } catch {
      // Some endpoints return empty or non-JSON bodies on minimal probes
    }

    const modelCount = discoveredModels?.length
    const result: ButlerConfigDraftTestResult = {
      ok: true,
      latencyMs,
      ...(typeof modelCount === 'number' && modelCount > 0
        ? { modelCount, discoveredModels }
        : {}),
      message:
        typeof modelCount === 'number' && modelCount > 0
          ? `连接成功（${latencyMs}ms，发现 ${modelCount} 个可用模型）`
          : `连接成功（${latencyMs}ms）`
    }
    if (payload.draftId) draftStore.markStatus(payload.draftId, 'ready', result)
    return result
  } catch (err) {
    const latencyMs = Date.now() - startedAt
    const rawMsg = err instanceof Error ? err.message : String(err)
    const isTimeout = /abort/i.test(rawMsg)
    const result: ButlerConfigDraftTestResult = {
      ok: false,
      latencyMs,
      message: redactBriefingSecrets(
        isTimeout ? `连接超时（>${Math.round(timeoutMs / 1000)}s），请检查网络或代理设置。` : `连接失败：${rawMsg}`
      )
    }
    if (payload.draftId) draftStore.markStatus(payload.draftId, 'ready', result)
    return result
  } finally {
    clearTimeout(timer)
  }
}

export async function saveProviderDraft(
  payload: ProviderDraftPayload,
  deps: SaveProviderDraftDeps = {}
): Promise<ProviderDraftSaveResult> {
  const draftStore = deps.draftStore ?? getButlerConfigDraftStore()
  const baseUrl = normalizeUrlBase(payload.baseUrl)
  const displayName = payload.displayName.trim()
  const modelId = payload.modelId.trim()
  if (!displayName) throw new Error('服务商显示名称不能为空。')
  if (!modelId) throw new Error('默认模型 ID 不能为空。')

  const preset = matchProviderPreset(payload.presetId || displayName)
  const protocol = payload.protocol || preset.protocol
  const apiKey = payload.apiKey?.trim() ?? ''
  const maskedKeyHint = apiKey ? maskSecretTail(apiKey) : undefined

  const upsertFn =
    deps.upsertProvider ?? (await import('../providers/provider-main-store')).upsertMainProviderRecord
  const saved = await upsertFn({
    providerId: payload.providerId,
    presetId: payload.presetId || preset.id,
    displayName,
    protocol,
    baseUrl,
    modelId,
    ...(apiKey ? { apiKey } : {}),
    setAsDefault: payload.setAsDefault !== false,
    requiresApiKey:
      typeof payload.requiresApiKey === 'boolean' ? payload.requiresApiKey : preset.requiresApiKey
  })

  if (payload.draftId) {
    draftStore.markStatus(payload.draftId, 'saved', {
      ok: true,
      message: maskedKeyHint
        ? `已保存并启用（凭据尾号 ${maskedKeyHint}）`
        : '已保存并启用'
    })
  }

  deps.onProvidersUpdated?.({
    providerId: saved.provider.id,
    activeProviderId: saved.activeProviderId,
    activeModelId: saved.activeModelId,
    updatedAt: Date.now()
  })

  return {
    ok: true,
    providerId: saved.provider.id,
    activeProviderId: saved.activeProviderId,
    activeModelId: saved.activeModelId,
    ...(maskedKeyHint ? { maskedKeyHint } : {}),
    message: maskedKeyHint
      ? `已保存「${displayName}」（模型：${modelId}，API Key 已加密存储：${maskedKeyHint}）`
      : `已保存「${displayName}」（模型：${modelId}）`
  }
}
