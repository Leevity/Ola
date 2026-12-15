import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { confirm } from '@renderer/components/ui/confirm-dialog'
import {
  Plus,
  Search,
  Eye,
  EyeOff,
  Loader2,
  Trash2,
  RefreshCw,
  Brain,
  ExternalLink,
  Pencil,
  Code2,
  Image as ImageIcon,
  Mic,
  Shapes,
  Video,
  Sparkles,
  Copy,
  MonitorSmartphone,
  ChevronDown
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import { Switch } from '@renderer/components/ui/switch'
import { Separator } from '@renderer/components/ui/separator'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@renderer/components/ui/select'
import {
  useProviderStore,
  builtinProviderPresets,
  modelSupportsComputerUse,
  modelSupportsVision,
  normalizeProviderBaseUrl
} from '@renderer/stores/provider-store'
import {
  useQuotaStore,
  type CodexQuota,
  type CodexQuotaWindow,
  type CopilotQuota
} from '@renderer/stores/quota-store'
import {
  startProviderOAuth,
  disconnectProviderOAuth,
  refreshProviderOAuth,
  applyManualProviderOAuth,
  ensureProviderAuthReady,
  sendProviderChannelCode,
  verifyProviderChannelCode,
  refreshProviderChannelUserInfo,
  clearProviderChannelAuth
} from '@renderer/lib/auth/provider-auth'
import {
  buildMoonshotCommonHeaders,
  isMoonshotProviderConfig,
  type OAuthDeviceCodeInfo
} from '@renderer/lib/auth/oauth'
import { clearCopilotQuota, exchangeCopilotToken } from '@renderer/lib/auth/copilot'
import { AccountListEditor } from '../AccountListEditor'
import type { ProviderType, AIModelConfig, AIProvider } from '@renderer/lib/api/types'
import { resolveProviderUserAgent } from '@renderer/lib/api/api-user-agent'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { ProviderIcon, ModelIcon } from '../provider-icons'
import { previewProviderRequestUrl } from '../../../../../shared/openai-model-protocol'
import { ImportModelsDialog } from './ImportModelsDialog'
import { ModelFormDialog } from './ModelFormDialog'
import { ThinkingConfigDialog } from './ThinkingConfigDialog'

export function ProviderConfigPanel({ provider }: { provider: AIProvider }): React.JSX.Element {
  const { t } = useTranslation('settings')
  const updateProvider = useProviderStore((s) => s.updateProvider)
  const removeProvider = useProviderStore((s) => s.removeProvider)
  const toggleProviderEnabled = useProviderStore((s) => s.toggleProviderEnabled)
  const addModel = useProviderStore((s) => s.addModel)
  const removeModel = useProviderStore((s) => s.removeModel)
  const updateModel = useProviderStore((s) => s.updateModel)
  const toggleModelEnabled = useProviderStore((s) => s.toggleModelEnabled)
  const setProviderModels = useProviderStore((s) => s.setProviderModels)
  const getManagedModelById = useProviderStore((s) => s.getManagedModelById)
  const activeProviderId = useProviderStore((s) => s.activeProviderId)
  const activeModelId = useProviderStore((s) => s.activeModelId)
  const activeFastProviderId = useProviderStore((s) => s.activeFastProviderId)
  const activeFastModelId = useProviderStore((s) => s.activeFastModelId)
  const setActiveProvider = useProviderStore((s) => s.setActiveProvider)
  const setActiveModel = useProviderStore((s) => s.setActiveModel)
  const setActiveFastProvider = useProviderStore((s) => s.setActiveFastProvider)
  const setActiveFastModel = useProviderStore((s) => s.setActiveFastModel)
  const quotaByKey = useQuotaStore((s) => s.quotaByKey)
  const clearQuota = useQuotaStore((s) => s.clearQuota)

  const authMode = provider.authMode ?? 'apiKey'
  const isApiKeyAuth = authMode === 'apiKey'
  const isOAuthAuth = authMode === 'oauth'
  const isChannelAuth = authMode === 'channel'
  const isCodexProvider = provider.builtinId === 'codex-oauth'
  const isCopilotProvider = provider.builtinId === 'copilot-oauth'
  const supportsManualOAuth = isCodexProvider || isCopilotProvider

  const [showKey, setShowKey] = useState(false)
  const [showChannelToken, setShowChannelToken] = useState(false)
  const [oauthConnecting, setOauthConnecting] = useState(false)
  const [oauthRefreshing, setOauthRefreshing] = useState(false)
  const [manualOAuthJson, setManualOAuthJson] = useState('')
  const [manualOAuthError, setManualOAuthError] = useState('')
  const [channelSending, setChannelSending] = useState(false)
  const [channelVerifying, setChannelVerifying] = useState(false)
  const [channelRefreshing, setChannelRefreshing] = useState(false)
  const [channelType, setChannelType] = useState<'sms' | 'email'>(
    provider.channel?.channelType ?? provider.channelConfig?.defaultChannelType ?? 'sms'
  )
  const [channelMobile, setChannelMobile] = useState('')
  const [channelEmail, setChannelEmail] = useState('')
  const [channelCode, setChannelCode] = useState('')
  const [addModelOpen, setAddModelOpen] = useState(false)
  const [editingModel, setEditingModel] = useState<AIModelConfig | null>(null)
  const [importModelsOpen, setImportModelsOpen] = useState(false)
  const [testing, setTesting] = useState(false)
  const [modelSearch, setModelSearch] = useState('')
  const [showDisabledModels, setShowDisabledModels] = useState(false)
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [editingThinkingModel, setEditingThinkingModel] = useState<AIModelConfig | null>(null)
  const [testModelId, setTestModelId] = useState(
    provider.models.find((m) => m.enabled)?.id ?? provider.models[0]?.id ?? ''
  )
  const [oauthLoginTab, setOauthLoginTab] = useState<'connect' | 'manual'>('connect')
  const [oauthDeviceInfo, setOauthDeviceInfo] = useState<OAuthDeviceCodeInfo | null>(null)
  const [fetchingQuota, setFetchingQuota] = useState(false)
  const builtinPreset = useMemo(
    () =>
      provider.builtinId
        ? builtinProviderPresets.find((p) => p.builtinId === provider.builtinId)
        : undefined,
    [provider.builtinId]
  )
  const oauthAbortRef = useRef<AbortController | null>(null)
  const codexQuota = useMemo(() => {
    if (!isCodexProvider) return null
    const quota =
      quotaByKey[provider.id] ||
      (provider.builtinId ? quotaByKey[provider.builtinId] : undefined) ||
      quotaByKey['codex'] ||
      null
    return quota?.type === 'codex' ? quota : null
  }, [isCodexProvider, provider.id, provider.builtinId, quotaByKey])
  const copilotQuota = useMemo(() => {
    if (!isCopilotProvider) return null
    const quota =
      quotaByKey[provider.id] ||
      (provider.builtinId ? quotaByKey[provider.builtinId] : undefined) ||
      quotaByKey['copilot'] ||
      null
    return quota?.type === 'copilot' ? (quota as CopilotQuota) : null
  }, [isCopilotProvider, provider.id, provider.builtinId, quotaByKey])
  const formatPercent = (value?: number): string | null => {
    if (value === undefined || Number.isNaN(value)) return null
    const rounded = Math.round(value * 10) / 10
    return `${rounded % 1 === 0 ? rounded.toFixed(0) : rounded.toFixed(1)}%`
  }
  const formatDurationMinutes = (value?: number): string | null => {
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

  const handleDeleteProvider = async (): Promise<void> => {
    if (provider.builtinId) return
    const ok = await confirm({
      title: t('provider.deleteProvider'),
      description: t('provider.deleteProviderConfirm', { name: provider.name }),
      confirmLabel: t('provider.deleteProvider'),
      variant: 'destructive'
    })
    if (!ok) return
    removeProvider(provider.id)
    toast.success(t('provider.providerDeleted'))
  }
  const formatResetAt = (value?: string): string | null => {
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

  const QuotaProgressBar = ({
    label,
    window
  }: {
    label: string
    window?: CodexQuotaWindow
  }): React.JSX.Element | null => {
    if (!window) return null
    const percent = window.usedPercent ?? 0
    const resetAt = formatResetAt(window.resetAt)
    const windowMinutes = formatDurationMinutes(window.windowMinutes)

    let remainingText = ''
    if (window.resetAfterSeconds !== undefined && Number.isFinite(window.resetAfterSeconds)) {
      const minutes = Math.max(1, Math.ceil(window.resetAfterSeconds / 60))
      if (minutes < 60) {
        remainingText = t('provider.codexQuotaResetIn', { time: `${minutes}m` })
      } else if (minutes < 1440) {
        remainingText = t('provider.codexQuotaResetIn', { time: `${Math.floor(minutes / 60)}h` })
      } else {
        remainingText = t('provider.codexQuotaResetIn', { time: `${Math.floor(minutes / 1440)}d` })
      }
    }

    return (
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-xs">
          <span className="font-medium text-foreground/90">{label}</span>
          <div className="flex items-center gap-2">
            <span className="font-bold">{Math.round(percent)}%</span>
            {(resetAt || remainingText) && (
              <span className="text-muted-foreground/60">{resetAt || remainingText}</span>
            )}
          </div>
        </div>
        <div className="h-2 w-full bg-muted/50 rounded-full overflow-hidden">
          <div
            className={`h-full transition-all duration-500 rounded-full ${
              percent >= 100 ? 'bg-destructive' : percent >= 80 ? 'bg-amber-500' : 'bg-emerald-500'
            }`}
            style={{ width: `${Math.min(100, percent)}%` }}
          />
        </div>
        {windowMinutes && (
          <div className="text-xs text-muted-foreground/50 text-right">
            {t('provider.codexQuotaWindow', { time: windowMinutes })}
          </div>
        )}
      </div>
    )
  }
  const formatBalance = (value?: number): string | null => {
    if (value === undefined || Number.isNaN(value)) return null
    const rounded = Math.round(value * 100) / 100
    return String(rounded)
  }
  const formatCredits = (quota: CodexQuota | null): string => {
    if (!quota?.credits) return '-'
    if (quota.credits.unlimited) return t('provider.codexQuotaUnlimited')
    const balance = formatBalance(quota.credits.balance)
    if (balance) return t('provider.codexQuotaBalance', { balance })
    if (quota.credits.hasCredits === false) return t('provider.codexQuotaNone')
    return '-'
  }
  const apiKeyUrl = builtinPreset?.apiKeyUrl
  const canOpenApiKeyUrl = isApiKeyAuth && provider.requiresApiKey !== false && !!apiKeyUrl

  useEffect(() => {
    return () => {
      oauthAbortRef.current?.abort()
    }
  }, [provider.id])

  useEffect(() => {
    const nextType =
      provider.channel?.channelType ?? provider.channelConfig?.defaultChannelType ?? 'sms'
    setChannelType(nextType)
    setChannelMobile('')
    setChannelEmail('')
    setChannelCode('')
    setManualOAuthJson('')
    setManualOAuthError('')
    setOauthDeviceInfo(null)
    setOauthLoginTab('connect')
  }, [provider.id, provider.channel?.channelType, provider.channelConfig?.defaultChannelType])

  const oauthConfig = provider.oauthConfig ?? { authorizeUrl: '', tokenUrl: '', clientId: '' }
  const oauthClientIdLocked = oauthConfig.clientIdLocked === true
  const hideOAuthSettings = provider.ui?.hideOAuthSettings === true
  const oauthConfigReady =
    oauthConfig.flowType === 'device_code'
      ? !!(oauthConfig.deviceCodeUrl && oauthConfig.tokenUrl && oauthConfig.clientId)
      : !!(oauthConfig.authorizeUrl && oauthConfig.tokenUrl && oauthConfig.clientId)
  const channelRequiresAppToken = provider.channelConfig?.requiresAppToken !== false
  const channelAppIdLocked = provider.channelConfig?.appIdLocked === true
  const channelAppIdValue = channelAppIdLocked
    ? provider.channelConfig?.defaultAppId || provider.channel?.appId || ''
    : (provider.channel?.appId ?? '')
  const authReadyForUi = isApiKeyAuth
    ? provider.requiresApiKey === false || !!provider.apiKey
    : isOAuthAuth
      ? !!provider.oauth?.accessToken
      : isChannelAuth
        ? !!provider.channel?.accessToken
        : true

  const updateOAuthConfig = (patch: Partial<NonNullable<AIProvider['oauthConfig']>>): void => {
    const current = provider.oauthConfig ?? { authorizeUrl: '', tokenUrl: '', clientId: '' }
    const nextPatch = oauthClientIdLocked ? { ...patch, clientId: current.clientId } : patch
    updateProvider(provider.id, { oauthConfig: { ...current, ...nextPatch } })
  }

  const handleChannelCredentialChange = (field: 'appId' | 'appToken', value: string): void => {
    if (field === 'appId' && channelAppIdLocked) return
    const current = provider.channel ?? { appId: '', appToken: '' }
    const next = { ...current, [field]: value }
    if (current[field] !== value) {
      next.accessToken = undefined
      next.userInfo = undefined
    }
    updateProvider(provider.id, { channel: next })
  }

  const handleChannelTypeChange = (value: 'sms' | 'email'): void => {
    setChannelType(value)
    const current = provider.channel ?? { appId: '', appToken: '' }
    updateProvider(provider.id, { channel: { ...current, channelType: value } })
  }

  const enabledModelCount = provider.models.filter((model) => model.enabled).length
  const hasDisabledModels = enabledModelCount < provider.models.length

  const filteredModels = useMemo(() => {
    const q = modelSearch.trim().toLowerCase()
    if (q) {
      return provider.models.filter(
        (m) => m.name.toLowerCase().includes(q) || m.id.toLowerCase().includes(q)
      )
    }
    if (!showDisabledModels && enabledModelCount > 0) {
      return provider.models.filter((model) => model.enabled)
    }
    return provider.models
  }, [provider.models, modelSearch, showDisabledModels, enabledModelCount])

  const getLatestProvider = (): AIProvider =>
    useProviderStore.getState().providers.find((p) => p.id === provider.id) ?? provider

  const ensureAuthForRequest = async (): Promise<AIProvider | null> => {
    const latest = getLatestProvider()
    const mode = latest.authMode ?? 'apiKey'
    if (mode === 'apiKey') {
      if (!latest.apiKey && latest.requiresApiKey !== false) {
        toast.error(t('provider.noApiKey'))
        return null
      }
      return latest
    }

    const ready = await ensureProviderAuthReady(latest.id)
    if (!ready) {
      toast.error(mode === 'oauth' ? t('provider.oauthRequired') : t('provider.channelRequired'))
      return null
    }
    return getLatestProvider()
  }

  const isAbortError = (err: unknown): boolean => err instanceof Error && err.name === 'AbortError'

  const handleOAuthConnect = async (): Promise<void> => {
    if (!oauthConfigReady && !hideOAuthSettings) {
      toast.error(t('provider.oauthConfigMissing'))
      return
    }
    if (oauthConnecting) return
    const controller = new AbortController()
    oauthAbortRef.current?.abort()
    oauthAbortRef.current = controller
    setOauthDeviceInfo(null)
    setOauthConnecting(true)
    try {
      await startProviderOAuth(provider.id, {
        signal: controller.signal,
        onDeviceCode: (info) => setOauthDeviceInfo(info)
      })
      setOauthDeviceInfo(null)
      toast.success(t('provider.oauthConnected'))
    } catch (err) {
      if (!isAbortError(err)) {
        toast.error(t('provider.oauthConnectFailed'), {
          description: err instanceof Error ? err.message : String(err)
        })
      }
    } finally {
      if (oauthAbortRef.current === controller) {
        oauthAbortRef.current = null
      }
      setOauthConnecting(false)
    }
  }

  const handleOAuthCancel = (): void => {
    oauthAbortRef.current?.abort()
    setOauthDeviceInfo(null)
  }

  const handleOAuthRefresh = async (): Promise<void> => {
    setOauthRefreshing(true)
    try {
      const refreshed = await refreshProviderOAuth(provider.id, true)
      if (refreshed) {
        toast.success(t('provider.oauthRefreshed'))
      } else {
        toast.error(t('provider.oauthRefreshFailed'))
      }
    } catch (err) {
      toast.error(t('provider.oauthRefreshFailed'), {
        description: err instanceof Error ? err.message : String(err)
      })
    } finally {
      setOauthRefreshing(false)
    }
  }

  const handleOAuthDisconnect = (): void => {
    disconnectProviderOAuth(provider.id)
    setOauthDeviceInfo(null)
    if (isCodexProvider) {
      clearQuota(provider.id)
      if (provider.builtinId) clearQuota(provider.builtinId)
      clearQuota('codex')
    }
    if (isCopilotProvider) {
      clearCopilotQuota(provider)
    }
    toast.success(t('provider.oauthDisconnected'))
  }

  const resolveManualOAuthError = (err: unknown): string => {
    const code = err instanceof Error ? err.message : ''
    if (code === 'invalid_json') return t('provider.oauthManualInvalidJson')
    if (code === 'invalid_json_object') return t('provider.oauthManualInvalidJsonObj')
    if (code === 'missing_access_token') return t('provider.oauthManualMissingAccessToken')
    return t('provider.oauthManualApplyFailed')
  }

  const handleManualOAuthApply = async (): Promise<void> => {
    setManualOAuthError('')
    try {
      await applyManualProviderOAuth(provider.id, manualOAuthJson)
      setManualOAuthJson('')
      setOauthDeviceInfo(null)
      toast.success(t('provider.oauthManualApplied'))
    } catch (err) {
      const message = resolveManualOAuthError(err)
      setManualOAuthError(message)
      toast.error(message)
    }
  }

  const handleChannelSendCode = async (): Promise<void> => {
    setChannelSending(true)
    try {
      await sendProviderChannelCode({
        providerId: provider.id,
        channelType,
        mobile: channelMobile.trim() || undefined,
        email: channelEmail.trim() || undefined
      })
      toast.success(t('provider.channelCodeSent'))
    } catch (err) {
      toast.error(t('provider.channelSendFailed'), {
        description: err instanceof Error ? err.message : String(err)
      })
    } finally {
      setChannelSending(false)
    }
  }

  const handleChannelVerify = async (): Promise<void> => {
    setChannelVerifying(true)
    try {
      await verifyProviderChannelCode({
        providerId: provider.id,
        channelType,
        code: channelCode.trim(),
        mobile: channelMobile.trim() || undefined,
        email: channelEmail.trim() || undefined
      })
      setChannelCode('')
      toast.success(t('provider.channelVerified'))
    } catch (err) {
      toast.error(t('provider.channelVerifyFailed'), {
        description: err instanceof Error ? err.message : String(err)
      })
    } finally {
      setChannelVerifying(false)
    }
  }

  const handleChannelRefreshUser = async (): Promise<void> => {
    setChannelRefreshing(true)
    try {
      await refreshProviderChannelUserInfo(provider.id)
      toast.success(t('provider.channelUserRefreshed'))
    } catch (err) {
      toast.error(t('provider.channelUserRefreshFailed'), {
        description: err instanceof Error ? err.message : String(err)
      })
    } finally {
      setChannelRefreshing(false)
    }
  }

  const handleChannelDisconnect = (): void => {
    clearProviderChannelAuth(provider.id)
    toast.success(t('provider.channelDisconnected'))
  }

  const openExternal = async (url: string): Promise<void> => {
    await ipcClient.invoke('shell:openExternal', url)
  }

  const invokeApiRequest = async (args: {
    url: string
    method: string
    headers: Record<string, string>
    body?: string
    useSystemProxy?: boolean
  }): Promise<{ statusCode?: number; body?: string; error?: string }> => {
    return (await ipcClient.invoke('api:request', args)) as {
      statusCode?: number
      body?: string
      error?: string
    }
  }

  const handleFetchQuota = async (): Promise<void> => {
    if (!isCodexProvider && !isCopilotProvider) return
    setFetchingQuota(true)
    try {
      const activeProvider = await ensureAuthForRequest()
      if (!activeProvider) return

      if (isCopilotProvider) {
        if (!activeProvider.oauth?.accessToken) {
          throw new Error('Missing GitHub OAuth token')
        }
        await exchangeCopilotToken(activeProvider, activeProvider.oauth)
        toast.success(t('provider.quotaFetched'))
        return
      }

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
      const overrides = activeProvider.requestOverrides?.headers
      if (overrides) {
        const sid = `quota-${Date.now()}`
        for (const [key, raw] of Object.entries(overrides)) {
          const val = String(raw)
            .replace(/\{\{\s*sessionId\s*\}\}/g, sid)
            .replace(/\{\{\s*model\s*\}\}/g, activeProvider.models[0]?.id ?? '')
            .trim()
          if (val) headers[key] = val
        }
      }
      const result = await invokeApiRequest({
        url: `${baseUrl}/models`,
        method: 'GET',
        headers,
        useSystemProxy: activeProvider.useSystemProxy
      })
      if (result?.error) {
        throw new Error(result.error)
      }
      const status = result?.statusCode ?? 0
      if (status >= 200 && status < 300) {
        toast.success(t('provider.quotaFetched'))
      } else {
        throw new Error(`HTTP ${status}: ${result?.body?.slice(0, 200) ?? ''}`)
      }
    } catch (err) {
      toast.error(t('provider.quotaFetchFailed'), {
        description: err instanceof Error ? err.message : String(err)
      })
    } finally {
      setFetchingQuota(false)
    }
  }

  const handleCopyAccountJson = async (): Promise<void> => {
    let payload: Record<string, unknown>
    if (isOAuthAuth && provider.oauth?.accessToken) {
      payload = { access_token: provider.oauth.accessToken }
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
    } else if (isChannelAuth && provider.channel?.accessToken) {
      payload = { access_token: provider.channel.accessToken }
    } else {
      toast.error(t('provider.copyAccountJsonNoToken'))
      return
    }
    try {
      await navigator.clipboard.writeText(JSON.stringify(payload, null, 2))
      toast.success(t('provider.copyAccountJsonSuccess'))
    } catch {
      toast.error(t('provider.copyAccountJsonFailed'))
    }
  }

  const handleTestConnection = async (): Promise<void> => {
    setTesting(true)
    try {
      const activeProvider = await ensureAuthForRequest()
      if (!activeProvider) return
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
      const applyHeaderOverrides = (modelId: string): void => {
        const overrides = activeProvider.requestOverrides?.headers
        if (!overrides) return
        const sid = `test-${Date.now()}`
        for (const [key, raw] of Object.entries(overrides)) {
          const val = String(raw)
            .replace(/\{\{\s*sessionId\s*\}\}/g, sid)
            .replace(/\{\{\s*model\s*\}\}/g, modelId)
            .trim()
          if (val) headers[key] = val
        }
      }
      let url: string
      let method = 'POST'
      let body: string | undefined
      if (isSeedanceVideo) {
        url = `${baseUrl.replace(/\/(chat\/completions|responses)$/i, '')}/contents/generations/tasks?page_size=1`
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
        applyHeaderOverrides(model)
      } else if (isResponses) {
        url = `${baseUrl}/models`
        method = 'GET'
        if (authToken) headers['Authorization'] = `Bearer ${authToken}`
        if (activeProvider.oauth?.accountId) {
          headers['Chatgpt-Account-Id'] = activeProvider.oauth.accountId
        }
        applyHeaderOverrides(model)
      } else {
        url = `${baseUrl}/chat/completions`
        if (authToken) headers['Authorization'] = `Bearer ${authToken}`
        applyHeaderOverrides(model)
        body = JSON.stringify({
          model,
          max_completion_tokens: 1,
          messages: [{ role: 'user', content: 'Hi' }],
          ...(activeProvider.requestOverrides?.body ?? {})
        })
      }
      let result = await invokeApiRequest({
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
        result = await invokeApiRequest({
          url,
          method,
          headers,
          body,
          useSystemProxy: activeProvider.useSystemProxy
        })
      }
      if (result?.error) {
        toast.error(t('provider.connectionFailed'), { description: result.error })
      } else {
        const status = result?.statusCode ?? 0
        if (status >= 200 && status < 300) toast.success(t('provider.connectionSuccess'))
        else if (status === 401 || status === 403)
          toast.error(t('provider.invalidApiKey'), { description: `HTTP ${status}` })
        else
          toast.warning(t('provider.abnormalStatus', { status }), {
            description: result?.body?.slice(0, 200)
          })
      }
    } catch (err) {
      toast.error(t('provider.connectionFailed'), {
        description: err instanceof Error ? err.message : String(err)
      })
    } finally {
      setTesting(false)
    }
  }

  const isOpenAiFamily = provider.type === 'openai-chat' || provider.type === 'openai-responses'
  const actualRequestUrl = useMemo(
    () =>
      previewProviderRequestUrl(provider.baseUrl || builtinPreset?.defaultBaseUrl, provider.type),
    [provider.baseUrl, builtinPreset?.defaultBaseUrl, provider.type]
  )

  return (
    <div className="w-full min-w-0">
      {/* Header */}
      <div className="flex items-center justify-between gap-3 border-b px-4 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <ProviderIcon builtinId={provider.builtinId} size={24} />
          <div className="min-w-0">
            <h3 className="text-sm font-semibold [overflow-wrap:anywhere]">{provider.name}</h3>
            <p className="text-xs text-muted-foreground">
              {provider.type === 'anthropic'
                ? 'Anthropic Messages API'
                : provider.type === 'openai-responses'
                  ? 'OpenAI Responses API'
                  : t('provider.openaiChatCompat')}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {!provider.builtinId && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
              title={t('provider.deleteProvider')}
              onClick={() => void handleDeleteProvider()}
            >
              <Trash2 className="size-3.5" />
            </Button>
          )}
          <Switch
            checked={provider.enabled}
            onCheckedChange={() => toggleProviderEnabled(provider.id)}
          />
        </div>
      </div>

      {/* Config body */}
      <div className="flex min-w-0 flex-col px-3 py-4 sm:px-4">
        {isApiKeyAuth && (
          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-sm font-medium">{t('provider.apiKey')}</label>
              {canOpenApiKeyUrl && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 gap-1 px-2 text-xs text-muted-foreground"
                  onClick={() => void openExternal(apiKeyUrl)}
                >
                  <ExternalLink className="size-3" />
                  {t('provider.getApiKey')}
                </Button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Input
                  type={showKey ? 'text' : 'password'}
                  placeholder={t('provider.apiKeyPlaceholder')}
                  value={provider.apiKey}
                  onChange={(e) => updateProvider(provider.id, { apiKey: e.target.value })}
                  className="pr-9 text-xs"
                />
                <button
                  type="button"
                  onClick={() => setShowKey((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                  tabIndex={-1}
                >
                  {showKey ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                </button>
              </div>
            </div>
          </section>
        )}

        {isOAuthAuth && (
          <section className="space-y-2">
            {supportsManualOAuth && (
              <div className="flex gap-1 p-0.5 rounded-md bg-muted/50 w-fit">
                <button
                  type="button"
                  onClick={() => setOauthLoginTab('connect')}
                  className={`px-2.5 py-1 text-xs rounded transition-colors ${oauthLoginTab === 'connect' ? 'bg-background shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
                >
                  {t('provider.oauthTabConnect')}
                </button>
                <button
                  type="button"
                  onClick={() => setOauthLoginTab('manual')}
                  className={`px-2.5 py-1 text-xs rounded transition-colors ${oauthLoginTab === 'manual' ? 'bg-background shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
                >
                  {t('provider.oauthTabManual')}
                </button>
              </div>
            )}
            <div className="flex items-center justify-between">
              <label className="text-sm font-medium">{t('provider.oauthLogin')}</label>
              <div className="flex items-center gap-2">
                <span
                  className={`text-xs ${provider.oauth?.accessToken ? 'text-emerald-600' : 'text-muted-foreground'}`}
                >
                  {provider.oauth?.accessToken
                    ? t('provider.oauthConnected')
                    : t('provider.oauthNotConnected')}
                </span>
                {provider.oauth?.accessToken && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 gap-1 px-1.5 text-xs"
                    onClick={() => void handleCopyAccountJson()}
                  >
                    <Copy className="size-3" />
                    {t('provider.copyAccountJson')}
                  </Button>
                )}
              </div>
            </div>
            {provider.oauth?.accountId && (
              <p className="text-xs text-muted-foreground">
                {t('provider.oauthAccount', { account: provider.oauth.accountId })}
              </p>
            )}
            {oauthConnecting && oauthDeviceInfo && (
              <div className="rounded-md border bg-muted/30 px-3 py-2 space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs text-muted-foreground">
                    {t('provider.oauthVerificationUrl')}
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 gap-1 px-1.5 text-xs"
                    onClick={() =>
                      void openExternal(
                        oauthDeviceInfo.verificationUriComplete || oauthDeviceInfo.verificationUri
                      )
                    }
                  >
                    <ExternalLink className="size-3" />
                    {t('provider.openLink')}
                  </Button>
                </div>
                <div className="text-xs font-mono break-all">{oauthDeviceInfo.verificationUri}</div>
                <div className="flex items-center justify-between gap-3 pt-1 border-t">
                  <span className="text-xs text-muted-foreground">
                    {t('provider.oauthDeviceCode')}
                  </span>
                  <span className="text-sm font-mono font-semibold tracking-widest">
                    {oauthDeviceInfo.userCode}
                  </span>
                </div>
              </div>
            )}
            {(!supportsManualOAuth || oauthLoginTab === 'connect') && (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  {!provider.oauth?.accessToken && (
                    <>
                      <Button
                        size="sm"
                        className="h-8 gap-1 text-xs"
                        disabled={oauthConnecting || (!oauthConfigReady && !hideOAuthSettings)}
                        onClick={handleOAuthConnect}
                      >
                        {oauthConnecting && <Loader2 className="size-3 animate-spin" />}
                        {oauthConnecting
                          ? t('provider.oauthConnecting')
                          : t('provider.oauthConnect')}
                      </Button>
                      {oauthConnecting && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-8 text-xs"
                          onClick={handleOAuthCancel}
                        >
                          {t('action.cancel', { ns: 'common' })}
                        </Button>
                      )}
                    </>
                  )}
                  {provider.oauth?.accessToken && (
                    <>
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-8 gap-1 text-xs"
                        disabled={oauthRefreshing}
                        onClick={handleOAuthRefresh}
                      >
                        {oauthRefreshing ? (
                          <Loader2 className="size-3 animate-spin" />
                        ) : (
                          <RefreshCw className="size-3" />
                        )}
                        {oauthRefreshing
                          ? t('provider.oauthRefreshing')
                          : t('provider.oauthRefresh')}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-8 text-xs"
                        onClick={handleOAuthDisconnect}
                      >
                        {t('provider.oauthDisconnect')}
                      </Button>
                    </>
                  )}
                </div>
                {!hideOAuthSettings && !oauthConfigReady && (
                  <p className="text-xs text-muted-foreground">
                    {t('provider.oauthConfigMissing')}
                  </p>
                )}
              </>
            )}
            <AccountListEditor provider={provider} />
          </section>
        )}

        {isOAuthAuth && supportsManualOAuth && oauthLoginTab === 'manual' && (
          <section className="space-y-2">
            <label className="text-sm font-medium">{t('provider.oauthManualTitle')}</label>
            <p className="text-xs text-muted-foreground">{t('provider.oauthManualDesc')}</p>
            <textarea
              value={manualOAuthJson}
              onChange={(e) => {
                setManualOAuthJson(e.target.value)
                if (manualOAuthError) setManualOAuthError('')
              }}
              placeholder={t('provider.oauthManualPlaceholder')}
              className="w-full h-28 rounded-md border bg-muted/30 px-3 py-2 font-mono text-xs resize-none focus:outline-none focus:ring-1 focus:ring-ring"
              spellCheck={false}
            />
            {manualOAuthError && <p className="text-xs text-destructive">{manualOAuthError}</p>}
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                className="h-8 text-xs"
                disabled={!manualOAuthJson.trim()}
                onClick={handleManualOAuthApply}
              >
                {t('provider.oauthManualApply')}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-8 text-xs"
                onClick={() => {
                  setManualOAuthJson('')
                  setManualOAuthError('')
                }}
              >
                {t('action.clear', { ns: 'common' })}
              </Button>
            </div>
          </section>
        )}

        {isOAuthAuth && isCodexProvider && (
          <section className="space-y-4 pt-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <label className="text-sm font-medium">{t('provider.codexQuotaTitle')}</label>
                {codexQuota && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button className="text-muted-foreground hover:text-foreground transition-colors">
                        <MonitorSmartphone className="size-3.5" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="right" className="p-3 max-w-xs space-y-2">
                      <div className="flex items-center justify-between gap-4">
                        <span className="text-xs text-muted-foreground">
                          {t('provider.codexQuotaPlan')}
                        </span>
                        <span className="text-xs font-semibold">{codexQuota.planType || '-'}</span>
                      </div>
                      <div className="flex items-center justify-between gap-4 border-t pt-2">
                        <span className="text-xs text-muted-foreground">
                          {t('provider.codexQuotaCredits')}
                        </span>
                        <span className="text-xs font-mono">{formatCredits(codexQuota)}</span>
                      </div>
                      {codexQuota.primaryOverSecondaryLimitPercent !== undefined && (
                        <div className="text-xs text-muted-foreground border-t pt-2">
                          {t('provider.codexQuotaLimitOver', {
                            percent:
                              formatPercent(codexQuota.primaryOverSecondaryLimitPercent) ?? '-'
                          })}
                        </div>
                      )}
                    </TooltipContent>
                  </Tooltip>
                )}
              </div>
              <Button
                variant="outline"
                size="sm"
                className="h-7 gap-1 text-xs"
                disabled={!authReadyForUi || fetchingQuota}
                onClick={() => void handleFetchQuota()}
              >
                {fetchingQuota ? (
                  <Loader2 className="size-3 animate-spin" />
                ) : (
                  <RefreshCw className="size-3" />
                )}
                {fetchingQuota ? t('provider.fetchingQuota') : t('provider.fetchQuota')}
              </Button>
            </div>
            {codexQuota ? (
              <div className="space-y-4">
                <QuotaProgressBar
                  label={t('provider.codexQuotaPrimary')}
                  window={codexQuota.primary}
                />
                <QuotaProgressBar
                  label={t('provider.codexQuotaSecondary')}
                  window={codexQuota.secondary}
                />
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">{t('provider.codexQuotaUnavailable')}</p>
            )}
          </section>
        )}

        {isOAuthAuth && isCopilotProvider && (
          <section className="space-y-4 pt-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <label className="text-sm font-medium">{t('provider.copilotStatusTitle')}</label>
                {copilotQuota && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button className="text-muted-foreground hover:text-foreground transition-colors">
                        <MonitorSmartphone className="size-3.5" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="right" className="p-3 max-w-xs space-y-2">
                      <div className="flex items-center justify-between gap-4">
                        <span className="text-xs text-muted-foreground">
                          {t('provider.copilotQuotaSku')}
                        </span>
                        <span className="text-xs font-semibold">{copilotQuota.sku || '-'}</span>
                      </div>
                      <div className="flex items-center justify-between gap-4 border-t pt-2">
                        <span className="text-xs text-muted-foreground">
                          {t('provider.copilotQuotaChat')}
                        </span>
                        <span className="text-xs font-semibold">
                          {copilotQuota.chatEnabled
                            ? t('provider.copilotChatEnabled')
                            : t('provider.copilotChatDisabled')}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-4 border-t pt-2">
                        <span className="text-xs text-muted-foreground">
                          {t('provider.copilotQuotaTelemetry')}
                        </span>
                        <span className="text-xs font-semibold">
                          {copilotQuota.telemetry || '-'}
                        </span>
                      </div>
                    </TooltipContent>
                  </Tooltip>
                )}
              </div>
              <Button
                variant="outline"
                size="sm"
                className="h-7 gap-1 text-xs"
                disabled={!authReadyForUi || fetchingQuota}
                onClick={() => void handleFetchQuota()}
              >
                {fetchingQuota ? (
                  <Loader2 className="size-3 animate-spin" />
                ) : (
                  <RefreshCw className="size-3" />
                )}
                {fetchingQuota ? t('provider.fetchingQuota') : t('provider.fetchQuota')}
              </Button>
            </div>
            {copilotQuota ? (
              <div className="rounded-md border bg-muted/20 px-3 py-3 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-muted-foreground">{t('provider.copilotQuotaSku')}</span>
                  <span className="font-semibold">{copilotQuota.sku || '-'}</span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-muted-foreground">{t('provider.copilotQuotaChat')}</span>
                  <span className="font-semibold">
                    {copilotQuota.chatEnabled
                      ? t('provider.copilotChatEnabled')
                      : t('provider.copilotChatDisabled')}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-muted-foreground">
                    {t('provider.copilotQuotaTelemetry')}
                  </span>
                  <span className="font-semibold">{copilotQuota.telemetry || '-'}</span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-muted-foreground">
                    {t('provider.copilotQuotaTokenExpires')}
                  </span>
                  <span className="font-semibold">
                    {copilotQuota.tokenExpiresAt
                      ? new Date(copilotQuota.tokenExpiresAt).toLocaleString()
                      : '-'}
                  </span>
                </div>
                <div className="space-y-1 pt-1 border-t">
                  <div className="text-muted-foreground">{t('provider.copilotQuotaApiBase')}</div>
                  <div className="font-mono break-all text-xs">
                    {copilotQuota.apiBaseUrl || '-'}
                  </div>
                </div>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">{t('provider.codexQuotaUnavailable')}</p>
            )}
          </section>
        )}

        {isOAuthAuth && !hideOAuthSettings && (
          <section className="space-y-2 mt-4">
            <label className="text-sm font-medium">{t('provider.oauthSettings')}</label>
            <div className="grid gap-3">
              {!oauthClientIdLocked ? (
                <div className="space-y-1.5">
                  <label className="text-xs font-medium">{t('provider.oauthClientId')}</label>
                  <Input
                    placeholder={t('provider.oauthClientIdPlaceholder')}
                    value={oauthConfig.clientId}
                    onChange={(e) => updateOAuthConfig({ clientId: e.target.value })}
                    className="text-xs"
                  />
                </div>
              ) : (
                <div className="text-xs text-muted-foreground">
                  {t('provider.oauthClientIdLocked')}
                </div>
              )}
              <div className="space-y-1.5">
                <label className="text-xs font-medium">{t('provider.oauthAuthorizeUrl')}</label>
                <Input
                  placeholder="https://example.com/oauth/authorize"
                  value={oauthConfig.authorizeUrl}
                  onChange={(e) => updateOAuthConfig({ authorizeUrl: e.target.value })}
                  className="text-xs"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium">{t('provider.oauthTokenUrl')}</label>
                <Input
                  placeholder="https://example.com/oauth/token"
                  value={oauthConfig.tokenUrl}
                  onChange={(e) => updateOAuthConfig({ tokenUrl: e.target.value })}
                  className="text-xs"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium">{t('provider.oauthScope')}</label>
                <Input
                  placeholder={t('provider.oauthScopePlaceholder')}
                  value={oauthConfig.scope ?? ''}
                  onChange={(e) => updateOAuthConfig({ scope: e.target.value })}
                  className="text-xs"
                />
              </div>
              {isCopilotProvider && (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium">{t('provider.oauthHost')}</label>
                      <Input
                        placeholder="https://github.com"
                        value={oauthConfig.host ?? ''}
                        onChange={(e) => updateOAuthConfig({ host: e.target.value || undefined })}
                        className="text-xs"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium">{t('provider.oauthApiHost')}</label>
                      <Input
                        placeholder="https://api.github.com"
                        value={oauthConfig.apiHost ?? ''}
                        onChange={(e) =>
                          updateOAuthConfig({ apiHost: e.target.value || undefined })
                        }
                        className="text-xs"
                      />
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium">
                      {t('provider.oauthDeviceCodeUrl')}
                    </label>
                    <Input
                      placeholder="https://github.com/login/device/code"
                      value={oauthConfig.deviceCodeUrl ?? ''}
                      onChange={(e) =>
                        updateOAuthConfig({ deviceCodeUrl: e.target.value || undefined })
                      }
                      className="text-xs"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium">
                      {t('provider.oauthTokenExchangeUrl')}
                    </label>
                    <Input
                      placeholder="https://api.github.com/copilot_internal/v2/token"
                      value={oauthConfig.tokenExchangeUrl ?? ''}
                      onChange={(e) =>
                        updateOAuthConfig({ tokenExchangeUrl: e.target.value || undefined })
                      }
                      className="text-xs"
                    />
                  </div>
                </>
              )}
              {oauthConfig.flowType !== 'device_code' && (
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium">{t('provider.oauthRedirectPath')}</label>
                    <Input
                      placeholder="/auth/callback"
                      value={oauthConfig.redirectPath ?? ''}
                      onChange={(e) =>
                        updateOAuthConfig({ redirectPath: e.target.value || undefined })
                      }
                      className="text-xs"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium">{t('provider.oauthRedirectPort')}</label>
                    <Input
                      type="number"
                      placeholder="0"
                      value={oauthConfig.redirectPort?.toString() ?? ''}
                      onChange={(e) => {
                        const value = e.target.value.trim()
                        const nextPort = value ? Number(value) : undefined
                        updateOAuthConfig({
                          redirectPort: Number.isFinite(nextPort) ? nextPort : undefined
                        })
                      }}
                      className="text-xs"
                    />
                  </div>
                </div>
              )}
              {oauthConfig.flowType !== 'device_code' && (
                <div className="flex items-center justify-between">
                  <span className="text-xs text-muted-foreground">
                    {t('provider.oauthUsePkce')}
                  </span>
                  <Switch
                    checked={oauthConfig.usePkce !== false}
                    onCheckedChange={(checked) => updateOAuthConfig({ usePkce: checked })}
                  />
                </div>
              )}
            </div>
          </section>
        )}

        {isChannelAuth && (
          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-sm font-medium">{t('provider.channelLogin')}</label>
              <div className="flex items-center gap-2">
                <span
                  className={`text-xs ${provider.channel?.accessToken ? 'text-emerald-600' : 'text-muted-foreground'}`}
                >
                  {provider.channel?.accessToken
                    ? t('provider.channelConnected')
                    : t('provider.channelNotConnected')}
                </span>
                {provider.channel?.accessToken && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 gap-1 px-1.5 text-xs"
                    onClick={() => void handleCopyAccountJson()}
                  >
                    <Copy className="size-3" />
                    {t('provider.copyAccountJson')}
                  </Button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-xs font-medium">{t('provider.channelAppId')}</label>
                <Input
                  placeholder={t('provider.channelAppIdPlaceholder')}
                  value={channelAppIdValue}
                  onChange={(e) => handleChannelCredentialChange('appId', e.target.value)}
                  className="text-xs"
                  disabled={channelAppIdLocked}
                />
                {channelAppIdLocked && (
                  <p className="text-xs text-muted-foreground">
                    {t('provider.channelAppIdLocked')}
                  </p>
                )}
              </div>
              {channelRequiresAppToken ? (
                <div className="space-y-1.5">
                  <label className="text-xs font-medium">{t('provider.channelAppToken')}</label>
                  <div className="relative w-full sm:w-auto">
                    <Input
                      type={showChannelToken ? 'text' : 'password'}
                      placeholder={t('provider.channelAppTokenPlaceholder')}
                      value={provider.channel?.appToken ?? ''}
                      onChange={(e) => handleChannelCredentialChange('appToken', e.target.value)}
                      className="pr-9 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => setShowChannelToken((v) => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                      tabIndex={-1}
                    >
                      {showChannelToken ? (
                        <EyeOff className="size-3.5" />
                      ) : (
                        <Eye className="size-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex items-end text-xs text-muted-foreground">
                  {t('provider.channelAppTokenOptional')}
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-xs font-medium">{t('provider.channelType')}</label>
                <Select
                  value={channelType}
                  onValueChange={(v) => handleChannelTypeChange(v as 'sms' | 'email')}
                >
                  <SelectTrigger className="text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="sms" className="text-xs">
                      {t('provider.channelSms')}
                    </SelectItem>
                    <SelectItem value="email" className="text-xs">
                      {t('provider.channelEmail')}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium">
                  {channelType === 'sms'
                    ? t('provider.channelMobile')
                    : t('provider.channelEmailAddress')}
                </label>
                <Input
                  placeholder={
                    channelType === 'sms'
                      ? t('provider.channelMobilePlaceholder')
                      : t('provider.channelEmailPlaceholder')
                  }
                  value={channelType === 'sms' ? channelMobile : channelEmail}
                  onChange={(e) => {
                    if (channelType === 'sms') setChannelMobile(e.target.value)
                    else setChannelEmail(e.target.value)
                  }}
                  className="text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-xs font-medium">{t('provider.channelCode')}</label>
                <Input
                  placeholder={t('provider.channelCodePlaceholder')}
                  value={channelCode}
                  onChange={(e) => setChannelCode(e.target.value)}
                  className="text-xs"
                />
              </div>
              <div className="flex items-end">
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 w-full gap-1 text-xs"
                  disabled={channelSending}
                  onClick={handleChannelSendCode}
                >
                  {channelSending && <Loader2 className="size-3 animate-spin" />}
                  {channelSending ? t('provider.channelSending') : t('provider.channelSendCode')}
                </Button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                className="h-8 gap-1 text-xs"
                disabled={channelVerifying}
                onClick={handleChannelVerify}
              >
                {channelVerifying && <Loader2 className="size-3 animate-spin" />}
                {channelVerifying ? t('provider.channelVerifying') : t('provider.channelVerify')}
              </Button>
              {provider.channel?.accessToken && (
                <>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 gap-1 text-xs"
                    disabled={channelRefreshing}
                    onClick={handleChannelRefreshUser}
                  >
                    {channelRefreshing ? (
                      <Loader2 className="size-3 animate-spin" />
                    ) : (
                      <RefreshCw className="size-3" />
                    )}
                    {channelRefreshing
                      ? t('provider.channelRefreshing')
                      : t('provider.channelRefreshUser')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 text-xs"
                    onClick={handleChannelDisconnect}
                  >
                    {t('provider.channelDisconnect')}
                  </Button>
                </>
              )}
            </div>

            {provider.channel?.accessToken && provider.channel?.userInfo && (
              <div className="rounded-md border bg-muted/30 p-2 text-xs font-mono whitespace-pre-wrap">
                {JSON.stringify(provider.channel.userInfo, null, 2)}
              </div>
            )}
          </section>
        )}

        {/* Base URL, Request Preview & Responses API switch (aligned with NextCoWork) */}
        <section className="space-y-2.5 mt-5">
          <div className="flex items-center justify-between">
            <label className="text-sm font-medium">{t('provider.proxyUrl')}</label>
            {builtinPreset && provider.baseUrl !== builtinPreset.defaultBaseUrl && (
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-xs text-muted-foreground"
                onClick={() => {
                  updateProvider(provider.id, { baseUrl: builtinPreset.defaultBaseUrl })
                  toast.success(
                    t('provider.resetToDefaultSuccess', { field: t('provider.proxyUrl') })
                  )
                }}
              >
                {t('provider.resetToDefault', { defaultValue: '恢复默认' })}
              </Button>
            )}
          </div>
          <Input
            placeholder={builtinPreset?.defaultBaseUrl || 'https://api.example.com/v1'}
            value={provider.baseUrl}
            onChange={(e) => updateProvider(provider.id, { baseUrl: e.target.value })}
            className="text-xs font-mono"
          />
          <p className="text-xs text-muted-foreground break-all">
            {t('provider.actualRequestUrl', { defaultValue: '实际会请求' })}{' '}
            <code className="rounded bg-muted/60 px-1.5 py-0.5 font-mono text-[11px] text-foreground">
              {actualRequestUrl}
            </code>
          </p>

          {/* API format segmented pill (custom providers) */}
          {!provider.builtinId && !isOAuthAuth && (
            <div className="space-y-1.5 pt-1">
              <label className="text-xs font-medium text-foreground">
                {t('provider.apiFormatLabel', { defaultValue: 'API 格式' })}
              </label>
              <div className="inline-flex flex-wrap items-center gap-0.5 rounded-full border border-border/70 bg-muted/30 p-0.5">
                {(
                  [
                    { id: 'openai', label: 'OpenAI 格式', active: isOpenAiFamily },
                    {
                      id: 'anthropic',
                      label: 'Anthropic 格式',
                      active: provider.type === 'anthropic'
                    },
                    { id: 'gemini', label: 'Gemini', active: provider.type === 'gemini' }
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={item.active}
                    onClick={() => {
                      if (item.id === 'openai') {
                        if (!isOpenAiFamily) {
                          updateProvider(provider.id, { type: 'openai-chat' })
                        }
                      } else {
                        updateProvider(provider.id, { type: item.id })
                      }
                    }}
                    className={`rounded-full px-3 py-1 text-xs transition-colors ${
                      item.active
                        ? 'bg-background font-medium text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {!isOAuthAuth && isOpenAiFamily && (
            <div className="flex items-start justify-between gap-4 rounded-xl border border-border/60 bg-muted/15 px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="text-xs font-medium text-foreground">
                  {t('provider.useResponsesApi', { defaultValue: '使用 Responses API' })}
                </p>
                <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
                  {t('provider.useResponsesApiHint', {
                    defaultValue:
                      '强制走 /v1/responses。仅当供应商支持 Responses 端点时开启，否则会 404。'
                  })}
                </p>
              </div>
              <div className="shrink-0 pt-0.5">
                <Switch
                  checked={provider.type === 'openai-responses'}
                  onCheckedChange={(checked) =>
                    updateProvider(provider.id, {
                      type: checked ? 'openai-responses' : 'openai-chat'
                    })
                  }
                />
              </div>
            </div>
          )}

          {/* Anthropic prompt cache TTL pill (inline in main form) */}
          {provider.type === 'anthropic' && (
            <div className="space-y-1.5 pt-1">
              <label className="text-xs font-medium text-foreground">
                {t('provider.promptCacheLabel', { defaultValue: '提示缓存' })}
              </label>
              <div className="inline-flex items-center gap-0.5 rounded-full border border-border/70 bg-muted/30 p-0.5">
                {(
                  [
                    { value: '5m', label: t('provider.cacheTtl5m', { defaultValue: '5 分钟' }) },
                    { value: '1h', label: t('provider.cacheTtl1h', { defaultValue: '1 小时' }) }
                  ] as const
                ).map((opt) => {
                  const active = (provider.cacheTtl ?? '5m') === opt.value
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => updateProvider(provider.id, { cacheTtl: opt.value })}
                      className={`rounded-full px-3 py-1 text-xs transition-colors ${
                        active
                          ? 'bg-background font-medium text-foreground shadow-xs'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      {opt.label}
                    </button>
                  )
                })}
              </div>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                {t('provider.cacheTtlHint')}
              </p>
            </div>
          )}
        </section>

        {/* Connection check */}
        <section className="space-y-2 mt-5">
          <label className="text-sm font-medium">{t('provider.connectionCheck')}</label>
          <div className="flex items-center gap-2">
            <Select value={testModelId} onValueChange={(v) => setTestModelId(v)}>
              <SelectTrigger className="flex-1 text-xs">
                <SelectValue
                  placeholder={provider.models[0]?.id || t('provider.noAvailableModels')}
                />
              </SelectTrigger>
              <SelectContent>
                {(provider.models.some((m) => m.enabled)
                  ? provider.models.filter((m) => m.enabled)
                  : provider.models
                ).map((m) => (
                  <SelectItem key={m.id} value={m.id} className="text-xs">
                    {m.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              variant="outline"
              size="sm"
              className="h-9 shrink-0 gap-1.5 text-xs"
              disabled={!authReadyForUi || testing}
              onClick={handleTestConnection}
            >
              {testing && <Loader2 className="size-3 animate-spin" />}
              {testing ? t('provider.checking') : t('provider.check')}
            </Button>
          </div>
        </section>

        {/* Advanced provider config (collapsed by default) */}
        <div className="mt-5">
          <button
            type="button"
            aria-expanded={showAdvanced}
            onClick={() => setShowAdvanced((prev) => !prev)}
            className="flex w-full items-center justify-between rounded-lg border border-border/60 bg-muted/20 px-3 py-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground"
          >
            <span>
              {t('provider.advancedConnectionSettingsSlim', {
                defaultValue: !provider.builtinId
                  ? '高级设置（User-Agent / 特殊协议）'
                  : '高级设置（User-Agent）'
              })}
            </span>
            <ChevronDown
              className={`size-3.5 transition-transform duration-150 ${showAdvanced ? 'rotate-180' : ''}`}
            />
          </button>
        </div>

        {showAdvanced && (
          <>
            {/* User-Agent */}
            <section className="space-y-2 mt-4">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium">
                  {t('provider.userAgent', { defaultValue: 'User-Agent' })}
                </label>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-xs"
                  disabled={!provider.userAgent}
                  onClick={() => {
                    updateProvider(provider.id, { userAgent: undefined })
                    toast.success(
                      t('provider.resetToDefaultSuccess', {
                        field: t('provider.userAgent', { defaultValue: 'User-Agent' })
                      })
                    )
                  }}
                >
                  {t('provider.resetToDefault', { defaultValue: '恢复默认' })}
                </Button>
              </div>
              <Input
                placeholder={resolveProviderUserAgent(undefined)}
                value={provider.userAgent ?? ''}
                onChange={(e) => updateProvider(provider.id, { userAgent: e.target.value })}
                className="text-xs font-mono"
              />
              <p className="text-[11px] text-muted-foreground">
                {t('provider.userAgentHint', {
                  defaultValue:
                    'Leave empty to use {{defaultUserAgent}}. Set a custom value to simulate another client.',
                  defaultUserAgent: resolveProviderUserAgent(undefined)
                })}
              </p>
            </section>

            {/* Rare protocol override (e.g. seedance-video) for custom providers */}
            {!provider.builtinId && (
              <section className="space-y-2 mt-4">
                <label className="text-xs font-medium">{t('provider.protocolType')}</label>
                <Select
                  value={provider.type}
                  onValueChange={(v) => updateProvider(provider.id, { type: v as ProviderType })}
                >
                  <SelectTrigger className="text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="openai-chat" className="text-xs">
                      {t('provider.openaiChatCompat')}
                    </SelectItem>
                    <SelectItem value="openai-responses" className="text-xs">
                      {t('provider.openaiResponses')}
                    </SelectItem>
                    <SelectItem value="anthropic" className="text-xs">
                      Anthropic
                    </SelectItem>
                    <SelectItem value="gemini" className="text-xs">
                      Gemini
                    </SelectItem>
                    <SelectItem value="seedance-video" className="text-xs">
                      {t('provider.seedanceVideo')}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </section>
            )}
          </>
        )}

        <Separator className="my-5" />

        {/* Models */}
        <section className="flex flex-col space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-baseline gap-2">
              <label className="text-sm font-medium">{t('provider.modelList')}</label>
              <span className="text-xs tabular-nums text-muted-foreground">
                {enabledModelCount} / {provider.models.length}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {provider.models.length > 0 &&
                hasDisabledModels &&
                enabledModelCount > 0 &&
                !modelSearch.trim() && (
                  <Button
                    variant={showDisabledModels ? 'secondary' : 'outline'}
                    size="sm"
                    className="h-7 rounded-full px-2.5 text-xs"
                    onClick={() => setShowDisabledModels((prev) => !prev)}
                  >
                    {showDisabledModels
                      ? t('provider.hideDisabledModels', { defaultValue: '隐藏已禁用' })
                      : t('provider.showDisabledModels', {
                          count: provider.models.length - enabledModelCount,
                          defaultValue: '显示已禁用 ({{count}})'
                        })}
                  </Button>
                )}
              <Button
                variant="outline"
                size="sm"
                className="h-7 gap-1 rounded-full px-2.5 text-xs"
                onClick={() => setImportModelsOpen(true)}
              >
                <RefreshCw className="size-3" />
                {t('provider.fetchModels')}
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="h-7 w-7 rounded-full p-0"
                onClick={() => setAddModelOpen(true)}
              >
                <Plus className="size-3.5" />
              </Button>
            </div>
          </div>

          {provider.models.length > 3 && (
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                placeholder={t('provider.searchModels')}
                value={modelSearch}
                onChange={(e) => setModelSearch(e.target.value)}
                className="h-8 bg-muted/20 pl-8 text-xs"
              />
            </div>
          )}

          <div className="rounded-xl border bg-background">
            {filteredModels.length === 0 ? (
              <div className="flex flex-1 items-center justify-center p-6 text-center text-xs text-muted-foreground">
                {provider.models.length === 0
                  ? t('provider.noModels')
                  : t('provider.noMatchResults')}
              </div>
            ) : (
              <div>
                {filteredModels.map((model) => {
                  const capabilityIndicators: Array<{
                    key: string
                    icon: React.ComponentType<{ className?: string }>
                    label: string
                  }> = []
                  if (model.category === 'image') {
                    capabilityIndicators.push({
                      key: 'category-image',
                      icon: ImageIcon,
                      label: t('provider.modelCategoryImage')
                    })
                  } else if (model.category === 'video') {
                    capabilityIndicators.push({
                      key: 'category-video',
                      icon: Video,
                      label: t('provider.modelCategoryVideo')
                    })
                  } else if (model.category === 'speech') {
                    capabilityIndicators.push({
                      key: 'category-speech',
                      icon: Mic,
                      label: t('provider.modelCategorySpeech')
                    })
                  } else if (model.category === 'embedding') {
                    capabilityIndicators.push({
                      key: 'category-embedding',
                      icon: Shapes,
                      label: t('provider.modelCategoryEmbedding')
                    })
                  }
                  if (modelSupportsVision(model, provider.type)) {
                    capabilityIndicators.push({
                      key: 'vision',
                      icon: Eye,
                      label: t('provider.supportsVision')
                    })
                  }
                  if (model.supportsFunctionCall !== false) {
                    capabilityIndicators.push({
                      key: 'function',
                      icon: Code2,
                      label: t('provider.supportsFunctionCall')
                    })
                  }
                  if (modelSupportsComputerUse(model, provider.type)) {
                    capabilityIndicators.push({
                      key: 'computer-use',
                      icon: MonitorSmartphone,
                      label: model.enableComputerUse
                        ? t('provider.computerUseEnabled')
                        : t('provider.supportsComputerUse')
                    })
                  }
                  if (model.supportsThinking) {
                    capabilityIndicators.push({
                      key: 'thinking',
                      icon: Sparkles,
                      label: t('provider.supportsThinking')
                    })
                  }

                  return (
                    <div
                      key={model.id}
                      data-provider-model-row
                      className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-2 border-b border-border/60 px-3 py-3 transition-colors last:border-b-0 hover:bg-muted/30"
                    >
                      <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted/50 ring-1 ring-border/50">
                        <ModelIcon
                          icon={model.icon}
                          modelId={model.id}
                          providerBuiltinId={provider.builtinId}
                          size={18}
                          className="shrink-0 opacity-70"
                        />
                      </div>
                      <div className="min-w-0 space-y-1">
                        <p className="text-sm font-medium [overflow-wrap:anywhere]">{model.name}</p>
                        {model.name !== model.id && (
                          <p className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">
                            {model.id}
                          </p>
                        )}
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground/70">
                          {model.type && model.type !== provider.type && (
                            <span className="rounded-full bg-sky-500/10 px-2 py-0.5 text-sky-600 dark:text-sky-400">
                              {model.type === 'openai-responses'
                                ? 'Responses API'
                                : model.type === 'openai-chat'
                                  ? 'Chat Completions'
                                  : model.type === 'anthropic'
                                    ? 'Anthropic'
                                    : model.type}
                            </span>
                          )}
                          {model.contextLength && (
                            <span className="rounded-full bg-muted/45 px-2 py-0.5">
                              {t('provider.modelMetaContext', {
                                count: Math.round(model.contextLength / 1024)
                              })}
                            </span>
                          )}
                          {model.maxOutputTokens && (
                            <span className="rounded-full bg-muted/45 px-2 py-0.5">
                              {t('provider.modelMetaOutput', {
                                count: Math.round(model.maxOutputTokens / 1024)
                              })}
                            </span>
                          )}
                          {(model.inputPrice != null || model.outputPrice != null) && (
                            <span className="rounded-full bg-muted/45 px-2 py-0.5">
                              {t('provider.modelMetaPricing', {
                                input: model.inputPrice ?? '?',
                                output: model.outputPrice ?? '?'
                              })}
                            </span>
                          )}
                          {(model.cacheCreationPrice != null || model.cacheHitPrice != null) && (
                            <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-emerald-600 dark:text-emerald-400">
                              {model.cacheCreationPrice != null && model.cacheHitPrice != null
                                ? t('provider.modelMetaCachePair', {
                                    write: model.cacheCreationPrice,
                                    read: model.cacheHitPrice
                                  })
                                : model.cacheCreationPrice != null
                                  ? t('provider.modelMetaCacheWrite', {
                                      write: model.cacheCreationPrice
                                    })
                                  : t('provider.modelMetaCacheRead', {
                                      read: model.cacheHitPrice
                                    })}
                            </span>
                          )}
                          {(model.premiumRequestMultiplier != null ||
                            model.availablePlans?.length) && (
                            <span className="rounded-full bg-sky-500/10 px-2 py-0.5 text-sky-600 dark:text-sky-400">
                              {model.premiumRequestMultiplier != null
                                ? t('provider.modelMetaPremium', {
                                    multiplier: model.premiumRequestMultiplier
                                  })
                                : t('provider.availablePlans')}
                              {model.availablePlans?.length
                                ? ` · ${model.availablePlans.join('/')}`
                                : ''}
                            </span>
                          )}
                          {capabilityIndicators.length > 0 && (
                            <span className="flex items-center gap-1 text-muted-foreground/60">
                              {capabilityIndicators.map(({ key, icon: Icon, label }) => (
                                <Tooltip key={`${model.id}-${key}`}>
                                  <TooltipTrigger asChild>
                                    <span className="inline-flex size-5 items-center justify-center rounded-full bg-muted/60 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
                                      <Icon className="size-3" />
                                    </span>
                                  </TooltipTrigger>
                                  <TooltipContent side="top" className="text-xs">
                                    {label}
                                  </TooltipContent>
                                </Tooltip>
                              ))}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="col-span-2 flex flex-wrap items-center justify-end gap-1.5">
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <button
                              type="button"
                              className="flex size-7 items-center justify-center rounded-full border border-transparent text-muted-foreground/40 transition-all hover:border-border hover:bg-background hover:text-foreground"
                              onClick={() => setEditingModel(model)}
                            >
                              <Pencil className="size-3.5" />
                            </button>
                          </TooltipTrigger>
                          <TooltipContent side="top" className="text-xs">
                            {t('provider.editModel')}
                          </TooltipContent>
                        </Tooltip>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <button
                              type="button"
                              className={`flex size-7 items-center justify-center rounded-full border border-transparent transition-all hover:border-border hover:bg-background ${
                                model.supportsThinking
                                  ? 'text-violet-500 hover:text-violet-500'
                                  : 'text-muted-foreground/40 hover:text-foreground'
                              }`}
                              onClick={() => setEditingThinkingModel(model)}
                            >
                              <Brain className="size-3.5" />
                            </button>
                          </TooltipTrigger>
                          <TooltipContent side="top" className="text-xs">
                            {model.supportsThinking
                              ? t('provider.editThinkConfig')
                              : t('provider.configThinkSupport')}
                          </TooltipContent>
                        </Tooltip>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 w-7 rounded-full p-0 text-muted-foreground/40 transition-all hover:bg-background hover:text-destructive"
                          onClick={() => removeModel(provider.id, model.id)}
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                        <div className="flex items-center gap-1">
                          {model.enabled && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  if (!provider.enabled) toggleProviderEnabled(provider.id)
                                  setActiveProvider(provider.id)
                                  setActiveModel(model.id)
                                  toast.success(
                                    t('provider.setAsMainModelDone', {
                                      defaultValue: 'Set {{model}} as default main model',
                                      model: model.name || model.id
                                    })
                                  )
                                }}
                                className={`rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                                  activeProviderId === provider.id && activeModelId === model.id
                                    ? 'border-primary/40 bg-primary/15 text-primary'
                                    : 'border-border/60 bg-background text-muted-foreground hover:border-foreground/30 hover:text-foreground'
                                }`}
                              >
                                {activeProviderId === provider.id && activeModelId === model.id
                                  ? t('provider.currentMainModel', { defaultValue: 'Main' })
                                  : t('provider.setAsMainModel', { defaultValue: 'Set Main' })}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  if (!provider.enabled) toggleProviderEnabled(provider.id)
                                  setActiveFastProvider(provider.id)
                                  setActiveFastModel(model.id)
                                  toast.success(
                                    t('provider.setAsFastModelDone', {
                                      defaultValue: 'Set {{model}} as fast model',
                                      model: model.name || model.id
                                    })
                                  )
                                }}
                                className={`rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                                  activeFastProviderId === provider.id &&
                                  activeFastModelId === model.id
                                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                                    : 'border-border/60 bg-background text-muted-foreground hover:border-foreground/30 hover:text-foreground'
                                }`}
                              >
                                {activeFastProviderId === provider.id &&
                                activeFastModelId === model.id
                                  ? t('provider.currentFastModel', { defaultValue: 'Fast' })
                                  : t('provider.setAsFastModel', { defaultValue: 'Set Fast' })}
                              </button>
                            </>
                          )}
                        </div>
                        <div className="rounded-full border bg-background px-1.5 py-1">
                          <Switch
                            checked={model.enabled}
                            onCheckedChange={() => toggleModelEnabled(provider.id, model.id)}
                          />
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Add model dialog */}
      <ModelFormDialog
        open={addModelOpen}
        onOpenChange={setAddModelOpen}
        providerType={provider.type}
        resolveManagedModel={getManagedModelById}
        onSave={(model) => addModel(provider.id, model)}
      />

      {/* Edit model dialog */}
      {editingModel && (
        <ModelFormDialog
          open={!!editingModel}
          onOpenChange={(v) => {
            if (!v) setEditingModel(null)
          }}
          providerType={provider.type}
          initial={editingModel}
          onSave={(model) => {
            updateModel(provider.id, editingModel.id, model)
            setEditingModel(null)
          }}
        />
      )}

      {/* Thinking config dialog */}
      {editingThinkingModel && (
        <ThinkingConfigDialog
          model={editingThinkingModel}
          open={!!editingThinkingModel}
          onOpenChange={(v) => {
            if (!v) setEditingThinkingModel(null)
          }}
          onSave={(supportsThinking, thinkingConfig) => {
            updateModel(provider.id, editingThinkingModel.id, {
              supportsThinking,
              thinkingConfig: supportsThinking ? thinkingConfig : undefined
            })
            setEditingThinkingModel(null)
          }}
        />
      )}

      {/* Selective fetch/import models dialog */}
      <ImportModelsDialog
        open={importModelsOpen}
        onOpenChange={setImportModelsOpen}
        provider={provider}
        ensureAuth={ensureAuthForRequest}
        resolveManagedModel={getManagedModelById}
        onSwitchBaseUrl={(nextBaseUrl) => {
          updateProvider(provider.id, { baseUrl: nextBaseUrl })
          toast.success(
            t('provider.switchedBaseUrlToast', {
              url: nextBaseUrl,
              defaultValue: '已切换接口地址为 {{url}}，正在重试拉取…'
            })
          )
        }}
        onApply={(models) => {
          setProviderModels(provider.id, models)
          toast.success(
            t('provider.importModelsApplied', {
              count: models.length,
              defaultValue: '已更新模型列表（共 {{count}} 个模型）'
            })
          )
        }}
      />
    </div>
  )
}
