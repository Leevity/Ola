import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { confirm } from '@renderer/components/ui/confirm-dialog'
import { Plus, Search, Trash2, RefreshCw, TriangleAlert, ChevronDown } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from '@renderer/components/ui/context-menu'
import { useProviderStore } from '@renderer/stores/provider-store'
import { useUIStore } from '@renderer/stores/ui-store'
import type { AIModelConfig, AIProvider } from '@renderer/lib/api/types'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { ProviderIcon } from './provider-icons'
import { ProviderHealthPanel } from './ProviderHealthPanel'
import { AddProviderDialog } from './provider/AddProviderDialog'
import { ProviderConfigPanel } from './provider/ProviderConfigPanel'

export { ModelManagementPanel } from './provider/ModelManagementPanel'

export function ProviderPanel({
  initialSelectedProviderId
}: {
  initialSelectedProviderId?: string | null
} = {}): React.JSX.Element {
  const { t } = useTranslation('settings')
  const providers = useProviderStore((s) => s.providers)
  const removeProvider = useProviderStore((s) => s.removeProvider)
  const updateModel = useProviderStore((s) => s.updateModel)
  const activeProviderId = useProviderStore((s) => s.activeProviderId)
  const activeModelId = useProviderStore((s) => s.activeModelId)
  const activeFastProviderId = useProviderStore((s) => s.activeFastProviderId)
  const activeFastModelId = useProviderStore((s) => s.activeFastModelId)

  const [selectedId, setSelectedId] = useState<string | null>(
    () =>
      initialSelectedProviderId ?? providers.find((p) => p.enabled)?.id ?? providers[0]?.id ?? null
  )

  useEffect(() => {
    if (initialSelectedProviderId) {
      setSelectedId(initialSelectedProviderId)
    }
  }, [initialSelectedProviderId])
  const [searchQuery, setSearchQuery] = useState('')
  const [showProviderList, setShowProviderList] = useState(false)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [credentialVaultUnavailable, setCredentialVaultUnavailable] = useState(false)
  const [syncingCatalog, setSyncingCatalog] = useState(false)

  const activeMainLabel = useMemo(() => {
    const provider = providers.find((p) => p.id === activeProviderId)
    const model = provider?.models.find((m) => m.id === activeModelId)
    return provider && model ? `${provider.name} · ${model.name || model.id}` : null
  }, [providers, activeProviderId, activeModelId])

  const activeFastLabel = useMemo(() => {
    const provider = providers.find((p) => p.id === activeFastProviderId)
    const model = provider?.models.find((m) => m.id === activeFastModelId)
    return provider && model ? `${provider.name} · ${model.name || model.id}` : null
  }, [providers, activeFastProviderId, activeFastModelId])

  const handleSyncModelsDevCatalog = async (): Promise<void> => {
    if (syncingCatalog) return
    setSyncingCatalog(true)
    try {
      const result = (await ipcClient.invoke('provider:catalog:sync', { force: true })) as {
        success?: boolean
        modelCount?: number
        models?: Record<
          string,
          {
            contextLength?: number
            maxOutputTokens?: number
            supportsVision?: boolean
            supportsFunctionCall?: boolean
            supportsThinking?: boolean
          }
        >
        error?: string
      }
      if (!result?.success || !result.models) {
        toast.error(
          t('provider.catalogSyncFailed', {
            defaultValue: 'Failed to sync models.dev catalog: {{error}}',
            error: result?.error ?? 'Unknown error'
          })
        )
        return
      }
      let updatedCount = 0
      for (const provider of providers) {
        for (const model of provider.models) {
          const normalized = model.id.trim().toLowerCase()
          const bare = normalized.includes('/')
            ? normalized.slice(normalized.lastIndexOf('/') + 1)
            : normalized
          const meta = result.models[normalized] ?? result.models[bare]
          if (!meta) continue
          const patch: Partial<AIModelConfig> = {}
          if (meta.contextLength && (!model.contextLength || model.contextLength === 128000)) {
            patch.contextLength = meta.contextLength
          }
          if (meta.maxOutputTokens && !model.maxOutputTokens) {
            patch.maxOutputTokens = meta.maxOutputTokens
          }
          if (meta.supportsVision !== undefined && model.supportsVision === undefined) {
            patch.supportsVision = meta.supportsVision
          }
          if (meta.supportsFunctionCall !== undefined && model.supportsFunctionCall === undefined) {
            patch.supportsFunctionCall = meta.supportsFunctionCall
          }
          if (meta.supportsThinking !== undefined && model.supportsThinking === undefined) {
            patch.supportsThinking = meta.supportsThinking
          }
          if (Object.keys(patch).length > 0) {
            updateModel(provider.id, model.id, patch)
            updatedCount += 1
          }
        }
      }
      toast.success(
        t('provider.catalogSyncSuccess', {
          defaultValue: 'Synced models.dev ({{total}} catalog entries, updated {{updated}} models)',
          total: result.modelCount ?? Object.keys(result.models).length,
          updated: updatedCount
        })
      )
    } catch (error) {
      toast.error(
        t('provider.catalogSyncFailed', {
          defaultValue: 'Failed to sync models.dev catalog: {{error}}',
          error: error instanceof Error ? error.message : String(error)
        })
      )
    } finally {
      setSyncingCatalog(false)
    }
  }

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

  const resolvedSelectedId =
    selectedId && providers.some((provider) => provider.id === selectedId)
      ? selectedId
      : (providers.find((provider) => provider.enabled)?.id ?? providers[0]?.id ?? null)

  const selectedProvider = resolvedSelectedId
    ? (providers.find((p) => p.id === resolvedSelectedId) ?? null)
    : null
  const enabledProviders = useMemo(
    () =>
      providers.filter(
        (p) =>
          p.enabled && (!searchQuery || p.name.toLowerCase().includes(searchQuery.toLowerCase()))
      ),
    [providers, searchQuery]
  )
  const disabledProviders = useMemo(
    () =>
      providers.filter(
        (p) =>
          !p.enabled && (!searchQuery || p.name.toLowerCase().includes(searchQuery.toLowerCase()))
      ),
    [providers, searchQuery]
  )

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

  const renderProviderListItem = (provider: AIProvider, muted: boolean): React.JSX.Element => {
    const enabledModelCount = provider.models.filter((model) => model.enabled).length
    const authReady =
      provider.requiresApiKey === false ||
      Boolean(provider.apiKey || provider.oauth?.accessToken || provider.channel?.accessToken)
    const item = (
      <button
        type="button"
        onClick={() => {
          setSelectedId(provider.id)
          setShowProviderList(false)
        }}
        aria-pressed={resolvedSelectedId === provider.id}
        className={`group/provider relative mt-1 flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors ${
          resolvedSelectedId === provider.id
            ? 'bg-primary/10 text-foreground ring-1 ring-primary/15'
            : muted
              ? 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
              : 'text-foreground/85 hover:bg-muted/60'
        }`}
      >
        <span
          className={`absolute bottom-2 left-0 top-2 w-0.5 rounded-full ${
            resolvedSelectedId === provider.id ? 'bg-primary' : 'bg-transparent'
          }`}
        />
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-background ring-1 ring-border/60">
          <ProviderIcon
            builtinId={provider.builtinId}
            size={18}
            className={muted ? 'opacity-50' : undefined}
          />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-xs font-medium">{provider.name}</span>
          <span className="mt-0.5 block truncate text-xs text-muted-foreground/70">
            {t('provider.providerModelSummary', {
              enabled: enabledModelCount,
              total: provider.models.length
            })}
          </span>
        </span>
        <span
          className={`size-2 shrink-0 rounded-full ${
            provider.enabled && authReady
              ? 'bg-emerald-500'
              : provider.enabled
                ? 'bg-amber-500'
                : 'bg-muted-foreground/30'
          }`}
        />
      </button>
    )

    return (
      <ContextMenu key={provider.id}>
        <ContextMenuTrigger asChild>{item}</ContextMenuTrigger>
        <ContextMenuContent className="settings-menu w-44">
          <ContextMenuItem
            className="gap-2 text-xs text-destructive focus:text-destructive"
            disabled={Boolean(provider.builtinId)}
            onSelect={() => void handleDeleteProvider(provider)}
          >
            <Trash2 className="size-3.5" />
            {t('provider.deleteProvider')}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    )
  }

  return (
    <div className="provider-settings-container min-w-0 bg-background">
      {credentialVaultUnavailable && (
        <div
          role="alert"
          className="flex items-start gap-2 border-b border-destructive/30 bg-destructive/10 px-4 py-3 text-sm"
        >
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" />
          <div>
            <p className="font-medium">{t('provider.credentialVaultUnavailable.title')}</p>
            <p className="mt-1 text-muted-foreground">
              {t('provider.credentialVaultUnavailable.description')}
            </p>
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-background/80 px-4 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-3 min-w-0">
          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
            <span className="font-medium text-foreground">
              {t('provider.activeMainSummary', { defaultValue: 'Main:' })}
            </span>
            <span className="truncate font-mono">
              {activeMainLabel ?? t('provider.notConfigured', { defaultValue: 'Not set' })}
            </span>
          </span>
          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
            <span className="font-medium text-foreground">
              {t('provider.activeFastSummary', { defaultValue: 'Fast:' })}
            </span>
            <span className="truncate font-mono">
              {activeFastLabel ?? t('provider.notConfigured', { defaultValue: 'Not set' })}
            </span>
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            variant="outline"
            size="sm"
            className="h-7 gap-1.5 px-2.5 text-xs"
            disabled={syncingCatalog}
            onClick={() => void handleSyncModelsDevCatalog()}
          >
            <RefreshCw className={`size-3 ${syncingCatalog ? 'animate-spin' : ''}`} />
            {t('provider.syncModelsDev', { defaultValue: 'Sync models.dev' })}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
            onClick={() => useUIStore.getState().openSettingsPage('model')}
          >
            {t('provider.openModelRouting', { defaultValue: 'Routing & Auxiliary' })}
          </Button>
        </div>
      </div>
      <div
        className="provider-settings-panels flex min-w-0"
        // Credentials are unreadable, so any edit here would drop the stored secrets.
        inert={credentialVaultUnavailable}
      >
        <div className="provider-settings-picker flex flex-wrap items-center gap-2 border-b px-3 py-2">
          <Button type="button" variant="outline" size="sm" aria-expanded={showProviderList} aria-controls="settings-provider-list" onClick={() => setShowProviderList((shown) => !shown)}>
            {t('provider.searchProviders').replace(/(?:\.{3}|…)$/, '')}
            <ChevronDown className={`size-3.5 ${showProviderList ? 'rotate-180' : ''}`} />
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => setDialogOpen(true)}>
            <Plus className="size-3.5" />
            {t('provider.addCustomProvider')}
          </Button>
        </div>
        <div id="settings-provider-list" data-expanded={showProviderList} className="provider-settings-list min-w-0 shrink-0 flex-col bg-muted/10">
          {/* Search + Add */}
          <div className="flex items-center gap-1.5 border-b p-2.5">
            <div className="relative flex-1">
              <Search className="absolute left-2 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground/50" />
              <Input
                placeholder={t('provider.searchProviders')}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="h-8 bg-background pl-7 text-xs shadow-none"
              />
            </div>
            <Button
              variant="outline"
              size="sm"
              className="h-8 w-8 shrink-0 rounded-lg p-0 text-muted-foreground hover:text-foreground"
              onClick={() => setDialogOpen(true)}
              title={t('provider.addCustomProvider')}
            >
              <Plus className="size-4" />
            </Button>
          </div>

          {/* List */}
          <div className="max-h-72 overflow-y-auto py-2">
            <div className="pb-2">
              {enabledProviders.length > 0 && (
                <div className="px-2 pb-1 pt-1">
                  <p className="px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground/55">
                    {t('provider.enabled')}
                  </p>
                  {enabledProviders.map((p) => renderProviderListItem(p, false))}
                </div>
              )}

              {disabledProviders.length > 0 && (
                <div className="px-2 pb-1 pt-3">
                  <p className="px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground/55">
                    {t('provider.disabled')}
                  </p>
                  {disabledProviders.map((p) => renderProviderListItem(p, true))}
                </div>
              )}
              {enabledProviders.length === 0 && disabledProviders.length === 0 && (
                <div className="px-4 py-8 text-center text-xs text-muted-foreground">
                  {t('provider.providerNoSearchResults')}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Right: Config panel */}
        <div className="flex min-h-0 min-w-0 flex-1">
          {selectedProvider ? (
            <ProviderConfigPanel key={selectedProvider.id} provider={selectedProvider} />
          ) : (
            <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
              {t('provider.selectToConfig')}
            </div>
          )}
        </div>
      </div>

      <ProviderHealthPanel />
      {/* Add provider dialog */}
      <AddProviderDialog open={dialogOpen} onOpenChange={setDialogOpen} />
    </div>
  )
}
