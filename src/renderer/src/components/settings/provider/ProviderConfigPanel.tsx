import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { confirm } from '@renderer/components/ui/confirm-dialog'
import {
  Eye,
  EyeOff,
  Loader2,
  Trash2,
  RefreshCw,
  ExternalLink,
  Copy,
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
import { useProviderStore, builtinProviderPresets } from '@renderer/stores/provider-store'
import { useQuotaStore, type CopilotQuota } from '@renderer/stores/quota-store'
import {
  startProviderOAuth,
  disconnectProviderOAuth,
  refreshProviderOAuth,
  applyManualProviderOAuth,
  ensureProviderAuthReady
} from '@renderer/lib/auth/provider-auth'
import type { OAuthDeviceCodeInfo } from '@renderer/lib/auth/oauth'
import { clearCopilotQuota, exchangeCopilotToken } from '@renderer/lib/auth/copilot'
import { AccountListEditor } from '../AccountListEditor'
import type { ProviderType, AIModelConfig, AIProvider } from '@renderer/lib/api/types'
import { resolveProviderUserAgent } from '@renderer/lib/api/api-user-agent'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { ProviderIcon } from '../provider-icons'
import { previewProviderRequestUrl } from '../../../../../shared/openai-model-protocol'
import { ImportModelsDialog } from './ImportModelsDialog'
import { ModelFormDialog } from './ModelFormDialog'
import { ThinkingConfigDialog } from './ThinkingConfigDialog'
import {
  buildAccountJsonPayload,
  fetchCodexQuotaRequest,
  isAbortError,
  resolveManualOAuthError,
  testProviderConnectionRequest
} from './config-panel/provider-config-helpers'
import { CodexQuotaSection, CopilotQuotaSection } from './config-panel/ProviderQuotaSections'
import { ProviderChannelAuthSection } from './config-panel/ProviderChannelAuthSection'
import { ProviderModelListSection } from './config-panel/ProviderModelListSection'

export function ProviderConfigPanel({ provider }: { provider: AIProvider }): React.JSX.Element {
  const { t } = useTranslation('settings')
  const updateProvider = useProviderStore((s) => s.updateProvider)
  const removeProvider = useProviderStore((s) => s.removeProvider)
  const toggleProviderEnabled = useProviderStore((s) => s.toggleProviderEnabled)
  const addModel = useProviderStore((s) => s.addModel)
  const updateModel = useProviderStore((s) => s.updateModel)
  const setProviderModels = useProviderStore((s) => s.setProviderModels)
  const getManagedModelById = useProviderStore((s) => s.getManagedModelById)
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
  const [oauthConnecting, setOauthConnecting] = useState(false)
  const [oauthRefreshing, setOauthRefreshing] = useState(false)
  const [manualOAuthJson, setManualOAuthJson] = useState('')
  const [manualOAuthError, setManualOAuthError] = useState('')
  const [addModelOpen, setAddModelOpen] = useState(false)
  const [editingModel, setEditingModel] = useState<AIModelConfig | null>(null)
  const [importModelsOpen, setImportModelsOpen] = useState(false)
  const [testing, setTesting] = useState(false)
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

  const apiKeyUrl = builtinPreset?.apiKeyUrl
  const canOpenApiKeyUrl = isApiKeyAuth && provider.requiresApiKey !== false && !!apiKeyUrl

  useEffect(() => {
    return () => {
      oauthAbortRef.current?.abort()
    }
  }, [])

  useEffect(() => {
    setManualOAuthJson('')
    setManualOAuthError('')
    setOauthDeviceInfo(null)
    setOauthLoginTab('connect')
  }, [])

  const oauthConfig = provider.oauthConfig ?? { authorizeUrl: '', tokenUrl: '', clientId: '' }
  const oauthClientIdLocked = oauthConfig.clientIdLocked === true
  const hideOAuthSettings = provider.ui?.hideOAuthSettings === true
  const oauthConfigReady =
    oauthConfig.flowType === 'device_code'
      ? !!(oauthConfig.deviceCodeUrl && oauthConfig.tokenUrl && oauthConfig.clientId)
      : !!(oauthConfig.authorizeUrl && oauthConfig.tokenUrl && oauthConfig.clientId)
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

  const handleManualOAuthApply = async (): Promise<void> => {
    setManualOAuthError('')
    try {
      await applyManualProviderOAuth(provider.id, manualOAuthJson)
      setManualOAuthJson('')
      setOauthDeviceInfo(null)
      toast.success(t('provider.oauthManualApplied'))
    } catch (err) {
      const message = resolveManualOAuthError(err, t)
      setManualOAuthError(message)
      toast.error(message)
    }
  }

  const openExternal = async (url: string): Promise<void> => {
    await ipcClient.invoke('shell:openExternal', url)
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

      const result = await fetchCodexQuotaRequest(activeProvider)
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
    const payload = buildAccountJsonPayload(provider)
    if (!payload) {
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
      const result = await testProviderConnectionRequest(activeProvider, testModelId)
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
          <CodexQuotaSection
            codexQuota={codexQuota}
            authReadyForUi={authReadyForUi}
            fetchingQuota={fetchingQuota}
            onFetchQuota={() => void handleFetchQuota()}
          />
        )}

        {isOAuthAuth && isCopilotProvider && (
          <CopilotQuotaSection
            copilotQuota={copilotQuota}
            authReadyForUi={authReadyForUi}
            fetchingQuota={fetchingQuota}
            onFetchQuota={() => void handleFetchQuota()}
          />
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
          <ProviderChannelAuthSection
            provider={provider}
            onCopyAccountJson={() => void handleCopyAccountJson()}
          />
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

        <ProviderModelListSection
          provider={provider}
          onOpenImportModels={() => setImportModelsOpen(true)}
          onOpenAddModel={() => setAddModelOpen(true)}
          onEditModel={setEditingModel}
          onEditThinkingModel={setEditingThinkingModel}
        />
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
