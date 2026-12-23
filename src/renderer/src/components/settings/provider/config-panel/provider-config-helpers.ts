import { seedanceTaskCollectionUrls } from '../../../../../../shared/seedance-video-endpoint'
import type { TFunction } from 'i18next'
import type { AIProvider } from '@renderer/lib/api/types'
import type { CodexQuota } from '@renderer/stores/quota-store'
import { normalizeProviderBaseUrl } from '@renderer/stores/provider-store'
import { resolveProviderUserAgent } from '@renderer/lib/api/api-user-agent'
import { buildMoonshotCommonHeaders, isMoonshotProviderConfig } from '@renderer/lib/auth/oauth'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'

export interface ProviderApiRequestArgs {
  url: string
  method: string
  headers: Record<string, string>
  body?: string
  useSystemProxy?: boolean
}

export interface ProviderApiRequestResult {
  statusCode?: number
  body?: string
  error?: string
}

export function formatPercent(value?: number): string | null {
  if (value === undefined || Number.isNaN(value)) return null
  const rounded = Math.round(value * 10) / 10
  return `${rounded % 1 === 0 ? rounded.toFixed(0) : rounded.toFixed(1)}%`
}

export function formatDurationMinutes(value?: number): string | null {
  if (value === undefined || Number.isNaN(value)) return null
  const minutes = Math.max(0, Math.round(value))
  if (minutes < 60) return `${minutes}m`

  const days = Math.floor(minutes / 1440)
  const remMinutes = minutes % 1440
  const hours = Math.floor(remMinutes / 60)
  const mins = remMinutes % 60

  if (days > 0) {
    return hours > 0 ? `${days}d ${hours}h` : `${days}d`
  }

  if (hours > 0 && mins > 0) return `${hours}h ${mins}m`
  return `${hours}h`
}

export function formatResetAt(value?: string): string | null {
  if (!value) return null
  const trimmed = value.trim()
  if (!trimmed) return null
  if (['invalid date', 'null', 'undefined', 'nan'].includes(trimmed.toLowerCase())) return null

  const tryParse = (input: string | number): Date | null => {
    const candidate = new Date(input)
    return Number.isNaN(candidate.getTime()) ? null : candidate
  }

  let parsed: Date | null = null

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const numericValue = Number(trimmed)
    if (Number.isFinite(numericValue)) {
      const timestamp = numericValue < 1e12 ? numericValue * 1000 : numericValue
      parsed = tryParse(timestamp)
    }
  }

  if (!parsed) {
    const normalized = trimmed
      .replace(/\[(?:[^\]]+)\]$/, '')
      .replace(
        /^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)$/,
        '$1T$2'
      )
      .replace(/(\.\d{3})\d+(?=(?:Z|[+-]\d{2}:?\d{2})$)/i, '$1')
      .replace(/ UTC$/i, 'Z')

    parsed = tryParse(trimmed) ?? (normalized !== trimmed ? tryParse(normalized) : null)
  }

  if (!parsed) return null

  const year = parsed.getFullYear()
  const month = String(parsed.getMonth() + 1).padStart(2, '0')
  const day = String(parsed.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function formatBalance(value?: number): string | null {
  if (value === undefined || Number.isNaN(value)) return null
  const rounded = Math.round(value * 100) / 100
  return String(rounded)
}

export function formatCredits(quota: CodexQuota | null, t: TFunction<'settings'>): string {
  if (!quota?.credits) return '-'
  if (quota.credits.unlimited) return t('provider.codexQuotaUnlimited')
  const balance = formatBalance(quota.credits.balance)
  if (balance) return t('provider.codexQuotaBalance', { balance })
  if (quota.credits.hasCredits === false) return t('provider.codexQuotaNone')
  return '-'
}

export function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError'
}

export function resolveManualOAuthError(err: unknown, t: TFunction<'settings'>): string {
  const code = err instanceof Error ? err.message : ''
  if (code === 'invalid_json') return t('provider.oauthManualInvalidJson')
  if (code === 'invalid_json_object') return t('provider.oauthManualInvalidJsonObj')
  if (code === 'missing_access_token') return t('provider.oauthManualMissingAccessToken')
  return t('provider.oauthManualApplyFailed')
}

export function buildAccountJsonPayload(provider: AIProvider): Record<string, unknown> | null {
  const authMode = provider.authMode ?? 'apiKey'
  if (authMode === 'oauth' && provider.oauth?.accessToken) {
    const payload: Record<string, unknown> = { access_token: provider.oauth.accessToken }
    if (provider.oauth.refreshToken) payload.refresh_token = provider.oauth.refreshToken
    if (provider.oauth.expiresAt)
      payload.expires_at = new Date(provider.oauth.expiresAt).toISOString()
    if (provider.oauth.idToken) payload.id_token = provider.oauth.idToken
    if (provider.oauth.accountId) payload.account_id = provider.oauth.accountId
    if (provider.oauth.copilotAccessToken)
      payload.copilot_access_token = provider.oauth.copilotAccessToken
    if (provider.oauth.copilotExpiresAt)
      payload.copilot_expires_at = new Date(provider.oauth.copilotExpiresAt).toISOString()
    if (provider.oauth.copilotApiUrl) payload.copilot_api_url = provider.oauth.copilotApiUrl
    if (provider.oauth.copilotSku) payload.sku = provider.oauth.copilotSku
    if (provider.oauth.copilotTelemetry) payload.telemetry = provider.oauth.copilotTelemetry
    if (provider.oauth.copilotChatEnabled !== undefined)
      payload.chat_enabled = provider.oauth.copilotChatEnabled
    return payload
  }
  if (authMode === 'channel' && provider.channel?.accessToken) {
    return { access_token: provider.channel.accessToken }
  }
  return null
}

export async function invokeProviderApiRequest(
  args: ProviderApiRequestArgs
): Promise<ProviderApiRequestResult> {
  return (await ipcClient.invoke('api:request', args)) as ProviderApiRequestResult
}

function applyProviderHeaderOverrides(
  headers: Record<string, string>,
  overrides: Record<string, unknown> | undefined,
  sessionPrefix: string,
  modelId: string
): void {
  if (!overrides) return
  const sid = `${sessionPrefix}-${Date.now()}`
  for (const [key, raw] of Object.entries(overrides)) {
    const val = String(raw)
      .replace(/\{\{\s*sessionId\s*\}\}/g, sid)
      .replace(/\{\{\s*model\s*\}\}/g, modelId)
      .trim()
    if (val) headers[key] = val
  }
}

export async function fetchCodexQuotaRequest(
  activeProvider: AIProvider
): Promise<ProviderApiRequestResult> {
  const baseUrl = normalizeProviderBaseUrl(
    activeProvider.baseUrl?.trim() || 'https://chatgpt.com/backend-api/codex',
    'openai-responses'
  )
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  headers['User-Agent'] = resolveProviderUserAgent(activeProvider.userAgent)
  if (activeProvider.oauth?.accessToken) {
    headers['Authorization'] = `Bearer ${activeProvider.oauth.accessToken}`
  }
  if (activeProvider.oauth?.accountId) {
    headers['Chatgpt-Account-Id'] = activeProvider.oauth.accountId
  }
  applyProviderHeaderOverrides(
    headers,
    activeProvider.requestOverrides?.headers,
    'quota',
    activeProvider.models[0]?.id ?? ''
  )
  return invokeProviderApiRequest({
    url: `${baseUrl}/models`,
    method: 'GET',
    headers,
    useSystemProxy: activeProvider.useSystemProxy
  })
}

export async function testProviderConnectionRequest(
  activeProvider: AIProvider,
  testModelId: string
): Promise<ProviderApiRequestResult> {
  const model = testModelId || activeProvider.models[0]?.id || 'mimo-v2-flash'
  const modelConfig = activeProvider.models.find((m) => m.id === model)
  const requestType = modelConfig?.type ?? activeProvider.type
  const isAnthropic = requestType === 'anthropic'
  const isResponses = requestType === 'openai-responses'
  const isSeedanceVideo = requestType === 'seedance-video'
  const defaultBaseUrl = isAnthropic
    ? 'https://api.anthropic.com'
    : isSeedanceVideo
      ? 'https://ark.cn-beijing.volces.com/api/v3'
      : 'https://api.openai.com/v1'
  const baseUrl = normalizeProviderBaseUrl(
    activeProvider.baseUrl?.trim() || defaultBaseUrl,
    requestType
  )
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  headers['User-Agent'] = resolveProviderUserAgent(activeProvider.userAgent)
  if (isMoonshotProviderConfig(activeProvider)) {
    Object.assign(headers, await buildMoonshotCommonHeaders(activeProvider.oauth?.deviceId))
  }
  const authToken = activeProvider.apiKey || activeProvider.oauth?.accessToken || ''
  const useAnthropicCompatAuth = activeProvider.builtinId === 'longcat'

  let url: string
  let method = 'POST'
  let body: string | undefined

  if (isSeedanceVideo) {
    url = `${seedanceTaskCollectionUrls(baseUrl)[0]}?page_size=1`
    method = 'GET'
    if (authToken) headers['Authorization'] = `Bearer ${authToken}`
  } else if (isAnthropic) {
    url = `${baseUrl}/v1/models`
    method = 'GET'
    if (useAnthropicCompatAuth) {
      headers['Authorization'] = `Bearer ${activeProvider.apiKey}`
      headers['x-api-key'] = activeProvider.apiKey
    } else {
      headers['x-api-key'] = activeProvider.apiKey
    }
    headers['anthropic-version'] = '2023-06-01'
    applyProviderHeaderOverrides(headers, activeProvider.requestOverrides?.headers, 'test', model)
  } else if (isResponses) {
    url = `${baseUrl}/models`
    method = 'GET'
    if (authToken) headers['Authorization'] = `Bearer ${authToken}`
    if (activeProvider.oauth?.accountId) {
      headers['Chatgpt-Account-Id'] = activeProvider.oauth.accountId
    }
    applyProviderHeaderOverrides(headers, activeProvider.requestOverrides?.headers, 'test', model)
  } else {
    url = `${baseUrl}/chat/completions`
    if (authToken) headers['Authorization'] = `Bearer ${authToken}`
    applyProviderHeaderOverrides(headers, activeProvider.requestOverrides?.headers, 'test', model)
    body = JSON.stringify({
      model,
      max_completion_tokens: 1,
      messages: [{ role: 'user', content: 'Hi' }],
      ...(activeProvider.requestOverrides?.body ?? {})
    })
  }

  let result = await invokeProviderApiRequest({
    url,
    method,
    headers,
    ...(body ? { body } : {}),
    useSystemProxy: activeProvider.useSystemProxy
  })

  if (
    method === 'POST' &&
    !isAnthropic &&
    !isResponses &&
    !isSeedanceVideo &&
    result?.statusCode === 400 &&
    /max_completion_tokens/i.test(result.body ?? '')
  ) {
    body = JSON.stringify({
      model,
      max_tokens: 1,
      messages: [{ role: 'user', content: 'Hi' }],
      ...(activeProvider.requestOverrides?.body ?? {})
    })
    result = await invokeProviderApiRequest({
      url,
      method,
      headers,
      body,
      useSystemProxy: activeProvider.useSystemProxy
    })
  }

  return result
}
