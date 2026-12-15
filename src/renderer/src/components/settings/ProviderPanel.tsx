import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { confirm } from '@renderer/components/ui/confirm-dialog'
import {
  Activity,
  ChevronDown,
  Cloud,
  PowerOff,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  TriangleAlert
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@renderer/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from '@renderer/components/ui/context-menu'
import { useProviderStore } from '@renderer/stores/provider-store'
import { useRemoteAccountStore } from '@renderer/stores/remote-account-store'
import type { AIProvider } from '@renderer/lib/api/types'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { CatalogSyncBar } from './CatalogSyncBar'
import { OlaAccountPanel } from './OlaAccountPanel'
import { ProviderIcon } from './provider-icons'
import { ProviderHealthPanel } from './ProviderHealthPanel'
import { ModalityModelsView } from './provider/ModalityModelsView'
import { ModelManagementPanel } from './provider/ModelManagementPanel'
import { ModelRoutingPanel } from './provider/ModelRoutingPanel'
import { ProviderCatalogPicker } from './provider/ProviderCatalogPicker'
import { ProviderConfigPanel } from './provider/ProviderConfigPanel'
import {
  getPrimaryModelLabelForProvider,
  isProviderAuthReady,
  type ModelSettingsTab
} from './provider/provider-catalog'

export { ModelManagementPanel } from './provider/ModelManagementPanel'

const MODALITY_TABS: ReadonlyArray<{
  id: Exclude<ModelSettingsTab, 'account' | 'routing'>
  labelKey: string
  defaultLabel: string
}> = [
  { id: 'chat', labelKey: 'provider.tabs.text', defaultLabel: '文本生成' },
  { id: 'image', labelKey: 'provider.tabs.image', defaultLabel: '图像生成' },
  { id: 'video', labelKey: 'provider.tabs.video', defaultLabel: '视频生成' },
  { id: 'speech', labelKey: 'provider.tabs.speech', defaultLabel: '语音识别' },
  { id: 'management', labelKey: 'provider.tabs.management', defaultLabel: '模型管理' }
]

export function ProviderPanel({
  initialSelectedProviderId,
  initialTab
}: {
  initialSelectedProviderId?: string | null
  initialTab?: ModelSettingsTab
} = {}): React.JSX.Element {
  const { t } = useTranslation('settings')
  const providers = useProviderStore((s) => s.providers)
  const removeProvider = useProviderStore((s) => s.removeProvider)
  const toggleProviderEnabled = useProviderStore((s) => s.toggleProviderEnabled)
  const activeProviderId = useProviderStore((s) => s.activeProviderId)
  const activeModelId = useProviderStore((s) => s.activeModelId)
  const account = useRemoteAccountStore((s) => s.account)

  const [activeTab, setActiveTab] = useState<ModelSettingsTab>(initialTab ?? 'chat')
  const [selectedId, setSelectedId] = useState<string | null>(
    () =>
      initialSelectedProviderId ??
      (activeProviderId && providers.some((p) => p.id === activeProviderId && p.enabled)
        ? activeProviderId
        : (providers.find((p) => p.enabled)?.id ?? null))
  )
  const [catalogOpen, setCatalogOpen] = useState(false)
  const [showDiagnostics, setShowDiagnostics] = useState(false)
  const [credentialVaultUnavailable, setCredentialVaultUnavailable] = useState(false)
  const [catalogSyncTrigger, setCatalogSyncTrigger] = useState(0)
  const [syncingRemoteCatalog, setSyncingRemoteCatalog] = useState(false)
  const [catalogVersion, setCatalogVersion] = useState('')

  useEffect(() => {
    if (initialTab) {
      setActiveTab(initialTab)
    }
  }, [initialTab])

  useEffect(() => {
    if (initialSelectedProviderId) {
      setSelectedId(initialSelectedProviderId)
      setActiveTab('chat')
      setCatalogOpen(false)
    }
  }, [initialSelectedProviderId])

  useEffect(() => {
    let active = true
    void ipcClient
      .invoke('provider:mirror-snapshot')
      .then((snapshot) => {
        if (active) {
          setCredentialVaultUnavailable(
            Boolean(
              (snapshot as { credentialVaultUnavailable?: boolean })?.credentialVaultUnavailable
            )
          )
        }
      })
      .catch(() => {
        if (active) setCredentialVaultUnavailable(true)
      })
    return () => {
      active = false
    }
  }, [])

  const enabledProviders = useMemo(() => {
    const list = providers.filter((p) => p.enabled)
    return list.sort((a, b) => {
      if (a.id === activeProviderId && b.id !== activeProviderId) return -1
      if (b.id === activeProviderId && a.id !== activeProviderId) return 1
      return 0
    })
  }, [providers, activeProviderId])

  const resolvedSelectedId =
    selectedId && enabledProviders.some((provider) => provider.id === selectedId)
      ? selectedId
      : (enabledProviders[0]?.id ?? null)

  const selectedProvider = resolvedSelectedId
    ? (enabledProviders.find((p) => p.id === resolvedSelectedId) ?? null)
    : null

  const handleDisableProvider = (provider: AIProvider): void => {
    toggleProviderEnabled(provider.id)
    if (selectedId === provider.id) {
      setSelectedId(null)
    }
    toast.success(
      t('provider.providerDisabled', {
        name: provider.name,
        defaultValue: '已停用 {{name}}'
      })
    )
  }

  const handleDeleteProvider = async (provider: AIProvider): Promise<void> => {
    if (provider.builtinId) return
    const ok = await confirm({
      title: t('provider.deleteProvider'),
      description: t('provider.deleteProviderConfirm', { name: provider.name }),
      confirmLabel: t('provider.deleteProvider'),
      variant: 'destructive'
    })
    if (!ok) return
    removeProvider(provider.id)
    if (selectedId === provider.id) {
      setSelectedId(null)
    }
    toast.success(t('provider.providerDeleted'))
  }

  const openProviderConfig = (providerId: string): void => {
    setSelectedId(providerId)
    setCatalogOpen(false)
    setActiveTab('chat')
  }

  const openCatalogPicker = (): void => {
    setActiveTab('chat')
    setCatalogOpen(true)
  }

  return (
    <div className="provider-settings-container flex h-full min-h-0 min-w-0 flex-col bg-background">
      {/* Silent background catalog sync + announcement banner + selective preview dialog */}
      <CatalogSyncBar
        compact
        syncTrigger={catalogSyncTrigger}
        onSyncingChange={setSyncingRemoteCatalog}
        onVersionChange={setCatalogVersion}
      />

      {credentialVaultUnavailable && (
        <div
          role="alert"
          className="flex items-start gap-2 border-b border-destructive/30 bg-destructive/10 px-4 py-3 text-xs"
        >
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" />
          <div>
            <p className="font-medium">{t('provider.credentialVaultUnavailable.title')}</p>
            <p className="mt-0.5 text-muted-foreground">
              {t('provider.credentialVaultUnavailable.description')}
            </p>
          </div>
        </div>
      )}

      {/* Clean single-row modality pill bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/50 px-5 py-2.5">
        <div
          role="tablist"
          aria-label={t('provider.modalityTabsLabel', { defaultValue: '模型分类' })}
          className="inline-flex flex-wrap items-center gap-0.5 rounded-full border border-border/70 bg-muted/30 p-0.5"
        >
          {MODALITY_TABS.map((tab) => {
            const active = activeTab === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(tab.id)}
                className={`rounded-full px-3 py-1 text-xs transition-colors ${
                  active
                    ? 'bg-background font-medium text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {t(tab.labelKey, { defaultValue: tab.defaultLabel })}
              </button>
            )
          })}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setActiveTab(activeTab === 'account' ? 'chat' : 'account')}
            className={`inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors ${
              activeTab === 'account'
                ? 'border-primary/40 bg-primary/10 font-medium text-primary'
                : 'border-border/70 bg-background text-muted-foreground hover:text-foreground'
            }`}
          >
            <span
              className={`size-1.5 rounded-full ${
                account ? 'bg-emerald-500' : 'bg-muted-foreground/40'
              }`}
            />
            <Cloud className="size-3.5" />
            <span>{t('provider.cloudAccountShort', { defaultValue: '云账号' })}</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab(activeTab === 'routing' ? 'chat' : 'routing')}
            className={`inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors ${
              activeTab === 'routing'
                ? 'border-primary/40 bg-primary/10 font-medium text-primary'
                : 'border-border/70 bg-background text-muted-foreground hover:text-foreground'
            }`}
            title={t('provider.openModelRouting', { defaultValue: '路由与参数' })}
          >
            <SlidersHorizontal className="size-3" />
            <span>{t('provider.routingButton', { defaultValue: '路由与参数' })}</span>
          </button>
        </div>
      </div>

      {/* Main body */}
      <div
        className={`min-h-0 min-w-0 flex-1 ${
          activeTab === 'management' ? 'overflow-hidden' : 'overflow-y-auto'
        }`}
        inert={credentialVaultUnavailable}
      >
        {activeTab === 'management' ? (
          <ModelManagementPanel
            onSyncRemoteCatalog={() => setCatalogSyncTrigger((n) => n + 1)}
            syncingRemoteCatalog={syncingRemoteCatalog}
            catalogVersion={catalogVersion}
          />
        ) : activeTab === 'routing' ? (
          <ModelRoutingPanel />
        ) : activeTab === 'account' ? (
          <div className="px-5 py-5">
            <OlaAccountPanel />
          </div>
        ) : activeTab === 'image' || activeTab === 'video' || activeTab === 'speech' ? (
          <ModalityModelsView
            modality={activeTab}
            onConfigureProvider={openProviderConfig}
            onOpenCatalog={openCatalogPicker}
          />
        ) : (
          <div className="flex flex-col gap-4 px-5 py-4 md:flex-row md:items-start">
            {/* Left column: Enabled providers only */}
            <aside className="flex w-full shrink-0 flex-col md:w-[224px]">
              <div className="flex items-start justify-between gap-2 px-1 pb-2">
                <div className="min-w-0">
                  <p className="text-[13px] font-medium text-foreground">
                    {t('provider.enabledModelsHeading', { defaultValue: '启用的模型' })}
                  </p>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    {t('provider.enabledModelsSub', {
                      defaultValue: '点击右侧配置，默认模型带标识'
                    })}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setCatalogOpen(true)}
                  aria-label={t('provider.addProviderCatalogTitle', { defaultValue: '添加供应商' })}
                  title={t('provider.addProviderCatalogTitle', { defaultValue: '添加供应商' })}
                  className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  <Plus className="size-4" />
                </button>
              </div>

              {enabledProviders.length === 0 ? (
                <p className="rounded-xl border border-dashed border-border/70 px-3 py-4 text-xs leading-relaxed text-muted-foreground">
                  {t('provider.noEnabledProvidersHint', {
                    defaultValue: '尚未启用任何供应商。点击右上角 + 从内置预设或自定义添加。'
                  })}
                </p>
              ) : (
                <ul className="space-y-0.5">
                  {enabledProviders.map((provider) => {
                    const selected = !catalogOpen && resolvedSelectedId === provider.id
                    const isDefault = provider.id === activeProviderId
                    const authReady = isProviderAuthReady(provider)
                    const primaryModel = getPrimaryModelLabelForProvider(
                      provider,
                      activeProviderId,
                      activeModelId
                    )

                    const row = (
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedId(provider.id)
                          setCatalogOpen(false)
                        }}
                        aria-current={selected ? 'true' : undefined}
                        className={`group flex w-full items-center gap-2.5 rounded-xl px-2 py-2 text-left transition-colors ${
                          selected
                            ? 'bg-muted text-foreground'
                            : 'text-foreground/85 hover:bg-muted/55'
                        }`}
                      >
                        <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-background ring-1 ring-border/60">
                          <ProviderIcon builtinId={provider.builtinId} size={16} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5">
                            <span className="min-w-0 truncate text-[12.5px] font-medium">
                              {provider.name}
                            </span>
                            {isDefault && (
                              <span className="shrink-0 text-[10.5px] font-medium text-primary">
                                {t('provider.currentDefault', { defaultValue: '默认' })}
                              </span>
                            )}
                          </span>
                          <span className="mt-0.5 block truncate font-mono text-[11px] text-muted-foreground">
                            {primaryModel ??
                              t('provider.noModelsShort', { defaultValue: '未配置模型' })}
                          </span>
                        </span>
                        <span
                          title={
                            authReady
                              ? t('provider.simpleConnected', { defaultValue: '已配置' })
                              : t('provider.needsApiKey', { defaultValue: '待填密钥' })
                          }
                          className={`size-1.5 shrink-0 rounded-full ${
                            authReady ? 'bg-emerald-500' : 'bg-amber-500'
                          }`}
                        />
                      </button>
                    )

                    return (
                      <li key={provider.id}>
                        <ContextMenu>
                          <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
                          <ContextMenuContent className="settings-menu w-40">
                            <ContextMenuItem
                              className="gap-2 text-xs"
                              onSelect={() => handleDisableProvider(provider)}
                            >
                              <PowerOff className="size-3.5" />
                              {t('provider.disableProvider', { defaultValue: '停用供应商' })}
                            </ContextMenuItem>
                            {!provider.builtinId && (
                              <ContextMenuItem
                                className="gap-2 text-xs text-destructive focus:text-destructive"
                                onSelect={() => void handleDeleteProvider(provider)}
                              >
                                <Trash2 className="size-3.5" />
                                {t('provider.deleteProvider')}
                              </ContextMenuItem>
                            )}
                          </ContextMenuContent>
                        </ContextMenu>
                      </li>
                    )
                  })}
                </ul>
              )}

              <button
                type="button"
                onClick={() => setCatalogOpen(true)}
                className="mt-1.5 flex w-full items-center gap-1.5 rounded-xl px-2 py-2 text-xs text-muted-foreground transition-colors hover:bg-muted/55 hover:text-foreground"
              >
                <Plus className="size-3.5 shrink-0" />
                <span>{t('provider.addModelOrProvider', { defaultValue: '添加供应商' })}</span>
              </button>

              {/* Collapsible diagnostics entry */}
              <button
                type="button"
                onClick={() => setShowDiagnostics((prev) => !prev)}
                className="mt-3 flex items-center justify-between rounded-lg px-2 py-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground"
              >
                <span className="inline-flex items-center gap-1.5">
                  <Activity className="size-3" />
                  {t('provider.healthDiagnostics', { defaultValue: '服务商健康诊断' })}
                </span>
                <ChevronDown
                  className={`size-3 transition-transform ${showDiagnostics ? 'rotate-180' : ''}`}
                />
              </button>
            </aside>

            {/* Right column: Inline Catalog Picker OR Selected Provider Config Card */}
            <div className="min-w-0 flex-1 space-y-4">
              {catalogOpen ? (
                <ProviderCatalogPicker
                  onClose={() => setCatalogOpen(false)}
                  onAdded={(id) => {
                    setSelectedId(id)
                    setCatalogOpen(false)
                  }}
                  onSyncRemoteCatalog={() => setCatalogSyncTrigger((n) => n + 1)}
                  syncingRemoteCatalog={syncingRemoteCatalog}
                />
              ) : selectedProvider ? (
                <div className="overflow-hidden rounded-2xl border border-border/70 bg-background">
                  <ProviderConfigPanel key={selectedProvider.id} provider={selectedProvider} />
                </div>
              ) : (
                <div className="rounded-2xl border border-dashed border-border/80 bg-muted/10 px-6 py-16 text-center">
                  <div className="mx-auto flex size-10 items-center justify-center rounded-xl bg-muted/60 text-muted-foreground">
                    <Sparkles className="size-5" />
                  </div>
                  <p className="mt-3 text-sm font-medium text-foreground">
                    {t('provider.emptyTitle', { defaultValue: '还没有启用的模型供应商' })}
                  </p>
                  <p className="mx-auto mt-1 max-w-sm text-xs text-muted-foreground">
                    {t('provider.emptyDesc', {
                      defaultValue: '从内置预设目录一键启用常见服务商，或添加你的自定义 API 中转。'
                    })}
                  </p>
                  <Button
                    size="sm"
                    className="mt-4 gap-1.5 text-xs"
                    onClick={() => setCatalogOpen(true)}
                  >
                    <Plus className="size-3.5" />
                    {t('provider.browseProvidersAction', { defaultValue: '浏览并添加供应商' })}
                  </Button>
                </div>
              )}

              {showDiagnostics && (
                <div className="overflow-hidden rounded-2xl border border-border/70 bg-background">
                  <ProviderHealthPanel />
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
