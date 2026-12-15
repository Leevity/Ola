import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { nanoid } from 'nanoid'
import {
  ArrowLeft,
  Check,
  CloudDownload,
  ExternalLink,
  Loader2,
  Plus,
  Search,
  SlidersHorizontal,
  X
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import { Switch } from '@renderer/components/ui/switch'
import type { ProviderType } from '@renderer/lib/api/types'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { builtinProviderPresets, useProviderStore } from '@renderer/stores/provider-store'
import { previewProviderRequestUrl } from '../../../../../shared/openai-model-protocol'
import { ProviderIcon } from '../provider-icons'
import {
  buildCatalogPresetEntries,
  filterCatalogPresets,
  getCatalogPresetsForTab,
  getCatalogTabCounts,
  isPresetEnabledInProviders,
  PROVIDER_CATALOG_TABS,
  type CatalogPresetEntry,
  type ProviderCatalogTab
} from './provider-catalog'

type PickerView = 'catalog' | 'custom'
type CustomProtocolFamily = 'openai' | 'anthropic' | 'gemini' | 'seedance-video'

export function ProviderCatalogPicker({
  onClose,
  onAdded,
  onSyncRemoteCatalog,
  syncingRemoteCatalog = false
}: {
  onClose: () => void
  onAdded: (providerId: string) => void
  onSyncRemoteCatalog?: () => void
  syncingRemoteCatalog?: boolean
}): React.JSX.Element {
  const { t } = useTranslation('settings')
  const providers = useProviderStore((s) => s.providers)
  const addProvider = useProviderStore((s) => s.addProvider)
  const updateProvider = useProviderStore((s) => s.updateProvider)

  const [view, setView] = useState<PickerView>('catalog')
  const [activeTab, setActiveTab] = useState<ProviderCatalogTab>('recommended')
  const [query, setQuery] = useState('')

  // Custom provider inline form state
  const [customName, setCustomName] = useState('')
  const [customBaseUrl, setCustomBaseUrl] = useState('')
  const [customFamily, setCustomFamily] = useState<CustomProtocolFamily>('openai')
  const [customResponses, setCustomResponses] = useState(false)
  const [customError, setCustomError] = useState<string | null>(null)

  const entries = useMemo(() => buildCatalogPresetEntries(builtinProviderPresets), [])
  const tabCounts = useMemo(() => getCatalogTabCounts(entries), [entries])

  const visibleEntries = useMemo(() => {
    if (query.trim()) {
      return filterCatalogPresets(entries, query)
    }
    return getCatalogPresetsForTab(entries, activeTab)
  }, [entries, activeTab, query])

  const customProtocolType: ProviderType =
    customFamily === 'openai'
      ? customResponses
        ? 'openai-responses'
        : 'openai-chat'
      : customFamily

  const customPreviewUrl = useMemo(() => {
    if (!customBaseUrl.trim()) return ''
    return previewProviderRequestUrl(customBaseUrl, customProtocolType)
  }, [customBaseUrl, customProtocolType])

  const handleEnablePreset = (entry: CatalogPresetEntry): void => {
    const { preset } = entry
    const existing = providers.find((p) => p.builtinId === preset.builtinId)
    if (existing) {
      if (!existing.enabled) {
        updateProvider(existing.id, { enabled: true })
      }
      toast.success(
        t('provider.presetEnabled', {
          name: existing.name,
          defaultValue: '已添加 {{name}}，可在右侧填写密钥'
        })
      )
      onAdded(existing.id)
      return
    }

    const newId = nanoid()
    addProvider({
      id: newId,
      name: preset.name,
      builtinId: preset.builtinId,
      type: preset.type,
      apiKey: '',
      baseUrl: preset.defaultBaseUrl,
      enabled: true,
      requiresApiKey: preset.requiresApiKey,
      useSystemProxy: preset.useSystemProxy,
      userAgent: preset.userAgent,
      authMode: preset.authMode,
      oauthConfig: preset.oauthConfig,
      channelConfig: preset.channelConfig,
      requestOverrides: preset.requestOverrides,
      instructionsPrompt: preset.instructionsPrompt,
      ui: preset.ui,
      websocketUrl: preset.websocketUrl,
      websocketMode: preset.websocketMode,
      models: preset.defaultModels.map((m) => ({ ...m })),
      createdAt: Date.now()
    })
    toast.success(
      t('provider.presetEnabled', {
        name: preset.name,
        defaultValue: '已添加 {{name}}，可在右侧填写密钥'
      })
    )
    onAdded(newId)
  }

  const handleAddCustom = (): void => {
    const trimmedName = customName.trim()
    const trimmedUrl = customBaseUrl.trim()
    if (!trimmedName) {
      setCustomError(t('provider.customNameRequired', { defaultValue: '请填写供应商名称' }))
      return
    }
    if (trimmedUrl && !/^https?:\/\//i.test(trimmedUrl)) {
      setCustomError(
        t('provider.customUrlInvalid', { defaultValue: 'API 地址需以 http:// 或 https:// 开头' })
      )
      return
    }
    const newId = nanoid()
    addProvider({
      id: newId,
      name: trimmedName,
      type: customProtocolType,
      apiKey: '',
      baseUrl: trimmedUrl,
      enabled: true,
      models: [],
      createdAt: Date.now()
    })
    toast.success(t('provider.addedProvider', { name: trimmedName }))
    setCustomName('')
    setCustomBaseUrl('')
    setCustomError(null)
    onAdded(newId)
  }

  const openExternal = (url: string): void => {
    void ipcClient.invoke('shell:openExternal', url)
  }

  const showQuickActionCards =
    !query.trim() ||
    visibleEntries.length === 0 ||
    'custom 自定义 同步 sync'.includes(query.trim().toLowerCase())

  return (
    <div className="min-w-0 flex-1 rounded-2xl border border-border/70 bg-background">
      {/* Header */}
      <div className="flex items-center gap-2 border-b border-border/60 px-4 py-3">
        {view !== 'catalog' && (
          <button
            type="button"
            onClick={() => {
              setView('catalog')
              setCustomError(null)
            }}
            aria-label={t('provider.backToPresets', { defaultValue: '返回预设目录' })}
            className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <ArrowLeft className="size-3.5" />
          </button>
        )}
        <span className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">
          {view === 'custom'
            ? t('provider.addCustomProvider', { defaultValue: '自定义供应商' })
            : t('provider.addProviderCatalogTitle', { defaultValue: '添加供应商' })}
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label={t('page.close', { defaultValue: '关闭' })}
          className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <X className="size-4" />
        </button>
      </div>

      {view === 'custom' ? (
        <div className="space-y-4 px-5 py-4">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground">
              {t('provider.providerName', { defaultValue: '供应商名称' })}
            </label>
            <Input
              value={customName}
              onChange={(e) => {
                setCustomName(e.target.value)
                setCustomError(null)
              }}
              placeholder={t('provider.providerNamePlaceholder', {
                defaultValue: '例如：公司中转 / New API'
              })}
              className="h-9 text-xs"
              autoFocus
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground">
              {t('provider.baseUrl', { defaultValue: 'API 地址（Base URL）' })}
            </label>
            <Input
              value={customBaseUrl}
              onChange={(e) => {
                setCustomBaseUrl(e.target.value)
                setCustomError(null)
              }}
              placeholder="https://api.example.com/v1"
              className="h-9 font-mono text-xs"
            />
            {customPreviewUrl && (
              <p className="truncate font-mono text-[11px] text-muted-foreground">
                {t('provider.actualRequestUrl', { defaultValue: '实际会请求' })} {customPreviewUrl}
              </p>
            )}
          </div>

          <div className="space-y-2">
            <label className="text-xs font-medium text-muted-foreground">
              {t('provider.protocolType', { defaultValue: 'API 格式' })}
            </label>
            <div className="inline-flex flex-wrap gap-1 rounded-lg border border-border/70 bg-muted/30 p-1">
              {(
                [
                  { id: 'openai', label: 'OpenAI 格式' },
                  { id: 'anthropic', label: 'Anthropic 格式' },
                  { id: 'gemini', label: 'Gemini' },
                  { id: 'seedance-video', label: 'Seedance 视频' }
                ] as const
              ).map((option) => (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => setCustomFamily(option.id)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    customFamily === option.id
                      ? 'bg-background text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>

            {customFamily === 'openai' && (
              <div className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-muted/15 px-3 py-2">
                <div className="min-w-0">
                  <p className="text-xs font-medium text-foreground">
                    {t('provider.useResponsesApi', { defaultValue: '使用 Responses API' })}
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    {t('provider.useResponsesApiHint', {
                      defaultValue:
                        '强制走 /v1/responses。仅当供应商支持 Responses 端点时开启，否则会 404。'
                    })}
                  </p>
                </div>
                <Switch checked={customResponses} onCheckedChange={setCustomResponses} />
              </div>
            )}
          </div>

          {customError && <p className="text-xs text-destructive">{customError}</p>}

          <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-3">
            <p className="text-[11px] text-muted-foreground">
              {t('provider.customAddHint', {
                defaultValue: '添加后在右侧填写 API 密钥，并可从服务商按需拉取模型列表。'
              })}
            </p>
            <Button size="sm" onClick={handleAddCustom} disabled={!customName.trim()}>
              <Plus className="mr-1 size-3.5" />
              {t('provider.add', { defaultValue: '添加' })}
            </Button>
          </div>
        </div>
      ) : (
        <div className="px-4 py-3.5">
          <p className="pb-3 text-xs text-muted-foreground">
            {t('provider.catalogSubtitle', {
              count: entries.length,
              defaultValue: '内置 {{count}} 家预设，点击 + 启用后在右侧填写密钥即可使用'
            })}
          </p>

          {/* Category pills + search */}
          <div className="flex flex-wrap items-center gap-2 pb-3">
            <div className="inline-flex flex-wrap items-center gap-0.5 rounded-full border border-border/70 bg-muted/30 p-0.5">
              {PROVIDER_CATALOG_TABS.map((tab) => {
                const active = !query.trim() && activeTab === tab.id
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(tab.id)
                      setQuery('')
                    }}
                    className={`rounded-full px-2.5 py-1 text-xs transition-colors ${
                      active
                        ? 'bg-background font-medium text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {t(tab.labelKey, { defaultValue: tab.defaultLabel })}{' '}
                    <span className="text-[11px] opacity-65">{tabCounts[tab.id]}</span>
                  </button>
                )
              })}
            </div>

            <div className="relative min-w-[140px] flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('provider.searchProviders', { defaultValue: '搜索供应商或域名…' })}
                className="h-8 rounded-full bg-muted/20 pl-8 text-xs shadow-none"
              />
            </div>
          </div>

          {query.trim() && (
            <p className="pb-2 text-[11px] text-muted-foreground">
              {t('provider.catalogSearchSummary', {
                total: entries.length,
                count: visibleEntries.length,
                defaultValue: '在全部 {{total}} 家预设中找到 {{count}} 家匹配'
              })}
            </p>
          )}

          {/* 2-column card grid */}
          <div className="grid gap-2 sm:grid-cols-2">
            {showQuickActionCards && (
              <button
                type="button"
                onClick={() => setView('custom')}
                className="min-w-0 rounded-xl border border-border/70 bg-background px-3 py-2.5 text-left transition-colors hover:border-foreground/25 hover:bg-muted/30"
              >
                <div className="flex items-center gap-2">
                  <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                    <SlidersHorizontal className="size-3" />
                  </span>
                  <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                    {t('provider.addCustomProvider', { defaultValue: '自定义供应商' })}
                  </span>
                  <Plus className="size-3.5 shrink-0 text-muted-foreground" />
                </div>
                <p className="mt-1.5 truncate text-[11px] text-muted-foreground">
                  {t('provider.customCardDesc1', {
                    defaultValue: '配置自定义 OpenAI / Anthropic 兼容服务'
                  })}
                </p>
                <p className="mt-0.5 truncate text-[11px] text-muted-foreground/75">
                  {t('provider.customCardDesc2', {
                    defaultValue: '适合自建中转、私有部署或未收录的网关'
                  })}
                </p>
              </button>
            )}

            {showQuickActionCards && onSyncRemoteCatalog && (
              <button
                type="button"
                disabled={syncingRemoteCatalog}
                onClick={onSyncRemoteCatalog}
                className="min-w-0 rounded-xl border border-border/70 bg-background px-3 py-2.5 text-left transition-colors hover:border-foreground/25 hover:bg-muted/30 disabled:opacity-60"
              >
                <div className="flex items-center gap-2">
                  <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                    {syncingRemoteCatalog ? (
                      <Loader2 className="size-3 animate-spin" />
                    ) : (
                      <CloudDownload className="size-3" />
                    )}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                    {t('provider.syncCatalogCardTitle', { defaultValue: '同步服务端目录' })}
                  </span>
                  <Plus className="size-3.5 shrink-0 text-muted-foreground" />
                </div>
                <p className="mt-1.5 truncate text-[11px] text-muted-foreground">
                  {t('provider.syncCatalogCardDesc1', {
                    defaultValue: '从 Ola 服务端按需拉取最新模型适配与协议'
                  })}
                </p>
                <p className="mt-0.5 truncate text-[11px] text-muted-foreground/75">
                  {t('provider.syncCatalogCardDesc2', {
                    defaultValue: '可勾选需要的模型，不会覆盖本地 API 密钥'
                  })}
                </p>
              </button>
            )}

            {visibleEntries.map((entry) => {
              const { preset, requestUrl, note } = entry
              const enabled = isPresetEnabledInProviders(preset.builtinId, providers)
              const docsUrl = preset.apiKeyUrl || preset.homepage
              return (
                <div
                  key={preset.builtinId}
                  title={`${preset.name}\n${requestUrl}\n${note}`}
                  className="min-w-0 rounded-xl border border-border/70 bg-background px-3 py-2.5 transition-colors hover:border-foreground/20"
                >
                  <div className="flex items-center gap-2">
                    <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-muted/50">
                      <ProviderIcon builtinId={preset.builtinId} size={14} />
                    </span>
                    <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                      {preset.name}
                    </span>
                    {docsUrl && (
                      <button
                        type="button"
                        onClick={() => openExternal(docsUrl)}
                        title={docsUrl}
                        aria-label={t('provider.openDocs', { defaultValue: '打开官网或密钥页' })}
                        className="flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      >
                        <ExternalLink className="size-3" />
                      </button>
                    )}
                    {enabled ? (
                      <span
                        className="flex size-5 shrink-0 items-center justify-center text-primary"
                        title={t('provider.alreadyEnabled', { defaultValue: '已启用' })}
                      >
                        <Check className="size-3.5" />
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleEnablePreset(entry)}
                        aria-label={t('provider.enablePreset', {
                          name: preset.name,
                          defaultValue: '添加 {{name}}'
                        })}
                        className="flex size-5 shrink-0 items-center justify-center rounded-md bg-muted text-foreground transition-colors hover:bg-primary hover:text-primary-foreground"
                      >
                        <Plus className="size-3" />
                      </button>
                    )}
                  </div>
                  <code className="mt-1.5 block truncate font-mono text-[10.5px] text-muted-foreground/80">
                    {requestUrl}
                  </code>
                  <p className="mt-0.5 truncate text-[11px] text-muted-foreground/75">{note}</p>
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
