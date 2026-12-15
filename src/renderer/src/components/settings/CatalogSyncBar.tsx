import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Check,
  CloudDownload,
  Megaphone,
  MessageSquarePlus,
  RefreshCw,
  Search,
  X
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@renderer/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@renderer/components/ui/dialog'
import { Input } from '@renderer/components/ui/input'
import { Switch } from '@renderer/components/ui/switch'
import type { AIModelConfig, AIProvider } from '@renderer/lib/api/types'
import {
  applySelectedRemoteCatalogSync,
  buildRemoteCatalogSyncPreview,
  convertModelsDevEntriesToManagedModels,
  convertModelsDevEntriesToRemoteProviders,
  extractRemoteCatalogManagedModels,
  fetchRemoteAnnouncements,
  fetchRemoteCatalog,
  markRemoteAnnouncementRead,
  mergeRemoteCatalogProviderLists,
  type CatalogSyncPreview,
  type ModelsDevSyncResponse,
  type RemoteAnnouncement,
  type RemoteCatalogProvider,
  submitCatalogFeedback
} from '@renderer/lib/catalog-sync'
import { IPC } from '@renderer/lib/ipc/channels'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { useProviderStore } from '@renderer/stores/provider-store'
import { useRemoteAccountStore } from '@renderer/stores/remote-account-store'

const CATALOG_VERSION_KEY = 'ola.catalog.version'
const CATALOG_ETAG_KEY = 'ola.catalog.etag'

export function CatalogSyncBar({
  compact = false,
  syncTrigger = 0,
  onSyncingChange,
  onVersionChange
}: {
  compact?: boolean
  syncTrigger?: number
  onSyncingChange?: (syncing: boolean) => void
  onVersionChange?: (version: string) => void
} = {}): React.JSX.Element {
  const { t } = useTranslation('settings')
  const apiBaseUrl = useRemoteAccountStore((s) => s.apiBaseUrl)
  const token = useRemoteAccountStore((s) => s.token)
  const addProvider = useProviderStore((s) => s.addProvider)
  const setProviderModels = useProviderStore((s) => s.setProviderModels)
  const syncManagedModelsFromCatalog = useProviderStore((s) => s.syncManagedModelsFromCatalog)

  const [catalogVersion, setCatalogVersion] = useState<string>(
    () => window.localStorage.getItem(CATALOG_VERSION_KEY) ?? ''
  )
  const [syncing, setSyncing] = useState(false)
  const [announcements, setAnnouncements] = useState<RemoteAnnouncement[]>([])
  const [feedbackOpen, setFeedbackOpen] = useState(false)
  const [kind, setKind] = useState<'provider' | 'model'>('model')
  const [providerName, setProviderName] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [protocol, setProtocol] = useState('openai-chat')
  const [modelIdsRaw, setModelIdsRaw] = useState('')
  const [notes, setNotes] = useState('')
  const [submitting, setSubmitting] = useState(false)

  // Selective catalog sync preview state (aligned with NextCoWork)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [pendingRemoteProviders, setPendingRemoteProviders] = useState<RemoteCatalogProvider[]>([])
  const [preview, setPreview] = useState<CatalogSyncPreview | null>(null)
  const [selectedModelKeys, setSelectedModelKeys] = useState<Set<string>>(new Set())
  const [selectedProviderIds, setSelectedProviderIds] = useState<Set<string>>(new Set())
  const [applyMetadataUpdates, setApplyMetadataUpdates] = useState(true)
  const [previewSearch, setPreviewSearch] = useState('')

  const commitMergedProviders = useCallback(
    (
      remoteProviders: RemoteCatalogProvider[],
      selection: {
        selectedProviderIds?: ReadonlySet<string>
        selectedModelKeys?: ReadonlySet<string>
        applyMetadataUpdates?: boolean
      }
    ) => {
      const currentProviders = useProviderStore.getState().providers
      const merged = applySelectedRemoteCatalogSync(currentProviders, remoteProviders, selection)
      const existingById = new Map(currentProviders.map((p) => [p.id, p] as const))
      for (const p of merged.providers) {
        const orig = existingById.get(p.id)
        if (!orig) {
          addProvider(p as AIProvider)
        } else if (JSON.stringify(orig.models) !== JSON.stringify(p.models)) {
          setProviderModels(p.id, p.models as AIProvider['models'])
        }
      }
      return merged
    },
    [addProvider, setProviderModels]
  )

  const applyCatalogSync = useCallback(
    async (silent = false): Promise<void> => {
      setSyncing(true)
      try {
        const etag = silent
          ? (window.localStorage.getItem(CATALOG_ETAG_KEY) ?? undefined)
          : undefined

        // Sync from BOTH live models.dev (via main-process IPC) and Ola-admin remote catalog.
        // Either source succeeding is enough to update the global model library & provider previews.
        const [modelsDevSettled, remoteSettled] = await Promise.allSettled([
          ipcClient.invoke(IPC.PROVIDER_CATALOG_SYNC, {
            force: !silent
          }) as Promise<ModelsDevSyncResponse>,
          fetchRemoteCatalog(apiBaseUrl, etag)
        ])

        const modelsDevRes =
          modelsDevSettled.status === 'fulfilled' && modelsDevSettled.value?.success
            ? modelsDevSettled.value
            : null
        const remoteRes = remoteSettled.status === 'fulfilled' ? remoteSettled.value : null

        if (!modelsDevRes && !remoteRes) {
          if (!silent) {
            const errMsg =
              (modelsDevSettled.status === 'fulfilled' && modelsDevSettled.value?.error) ||
              (modelsDevSettled.status === 'rejected' && modelsDevSettled.reason instanceof Error
                ? modelsDevSettled.reason.message
                : '') ||
              (remoteSettled.status === 'rejected' && remoteSettled.reason instanceof Error
                ? remoteSettled.reason.message
                : '') ||
              t('provider.catalogSyncFailed', { defaultValue: '同步模型目录失败，请检查网络连接' })
            toast.error(errMsg)
          }
          return
        }

        const modelsDevEntries = modelsDevRes?.catalogEntries ?? []
        const modelsDevManaged = convertModelsDevEntriesToManagedModels(modelsDevEntries)
        const modelsDevProviders = convertModelsDevEntriesToRemoteProviders(modelsDevEntries)
        const adminProviders = remoteRes && !remoteRes.notModified ? remoteRes.providers : []
        const adminManaged = extractRemoteCatalogManagedModels(adminProviders)

        // Merge into the global managed model catalog (Ola-admin overrides models.dev on conflicts).
        const beforeManaged = useProviderStore.getState().managedModels
        const beforeByKey = new Map(
          beforeManaged.map((item) => [item.normalizedKey, JSON.stringify(item)] as const)
        )
        if (modelsDevManaged.length > 0) {
          syncManagedModelsFromCatalog(modelsDevManaged as AIModelConfig[])
        }
        if (adminManaged.length > 0) {
          syncManagedModelsFromCatalog(adminManaged as AIModelConfig[])
        }
        const afterManaged = useProviderStore.getState().managedModels
        let addedManagedCount = 0
        let updatedManagedCount = 0
        for (const item of afterManaged) {
          const prevJson = beforeByKey.get(item.normalizedKey)
          if (!prevJson) {
            addedManagedCount += 1
          } else if (prevJson !== JSON.stringify(item)) {
            updatedManagedCount += 1
          }
        }

        if (remoteRes?.version) {
          const ver = String(remoteRes.version)
          window.localStorage.setItem(CATALOG_VERSION_KEY, ver)
          setCatalogVersion(ver)
        } else if (modelsDevRes && modelsDevEntries.length > 0) {
          const ver = `models.dev (${new Date(modelsDevRes.updatedAt || Date.now()).toISOString().slice(0, 10)})`
          window.localStorage.setItem(CATALOG_VERSION_KEY, ver)
          setCatalogVersion(ver)
        }
        if (remoteRes?.etag) {
          window.localStorage.setItem(CATALOG_ETAG_KEY, remoteRes.etag)
        }

        const combinedProviders = mergeRemoteCatalogProviderLists(
          modelsDevProviders,
          adminProviders
        )

        if (silent) {
          // Silent background sync only updates protocol/capability metadata on models
          // the user already has — never silently dumps unwanted new models.
          if (combinedProviders.length > 0) {
            commitMergedProviders(combinedProviders, {
              applyMetadataUpdates: true
            })
          }
          return
        }

        if (addedManagedCount > 0 || updatedManagedCount > 0) {
          toast.success(
            t('provider.catalogManagedSynced', {
              added: addedManagedCount,
              updated: updatedManagedCount,
              defaultValue: '已同步最新目录：模型库新增 {{added}} 个模型、更新 {{updated}} 项规格'
            })
          )
        }

        const nextPreview = buildRemoteCatalogSyncPreview(
          useProviderStore.getState().providers,
          combinedProviders
        )
        const hasChanges =
          nextPreview.metadataUpdates.length > 0 ||
          nextPreview.newModels.length > 0 ||
          nextPreview.newProviders.length > 0

        if (!hasChanges) {
          if (addedManagedCount === 0 && updatedManagedCount === 0) {
            toast.success(
              t('provider.catalogUpToDate', { defaultValue: '模型目录与适配已是最新。' })
            )
          }
          return
        }

        setPendingRemoteProviders(combinedProviders)
        setPreview(nextPreview)
        setSelectedModelKeys(new Set())
        setSelectedProviderIds(new Set())
        setApplyMetadataUpdates(nextPreview.metadataUpdates.length > 0)
        setPreviewSearch('')
        setPreviewOpen(true)
      } catch (err) {
        if (!silent) {
          toast.error(
            err instanceof Error
              ? err.message
              : t('provider.catalogSyncFailed', { defaultValue: 'Failed to sync catalog' })
          )
        }
      } finally {
        setSyncing(false)
      }
    },
    [apiBaseUrl, commitMergedProviders, syncManagedModelsFromCatalog, t]
  )

  useEffect(() => {
    void applyCatalogSync(true)
    // Run once per apiBaseUrl change rather than re-running on every provider edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiBaseUrl])

  useEffect(() => {
    onSyncingChange?.(syncing)
  }, [onSyncingChange, syncing])

  useEffect(() => {
    onVersionChange?.(catalogVersion)
  }, [onVersionChange, catalogVersion])

  useEffect(() => {
    if (syncTrigger > 0) {
      void applyCatalogSync(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncTrigger])

  useEffect(() => {
    if (!token) {
      setAnnouncements([])
      return
    }
    let active = true
    void fetchRemoteAnnouncements(apiBaseUrl, token)
      .then((res) => {
        if (active) setAnnouncements(res.announcements.filter((a) => !a.read))
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [apiBaseUrl, token])

  const filteredPreviewModels = useMemo(() => {
    if (!preview) return []
    const q = previewSearch.trim().toLowerCase()
    if (!q) return preview.newModels
    return preview.newModels.filter(
      (item) =>
        item.model.id.toLowerCase().includes(q) ||
        item.model.name.toLowerCase().includes(q) ||
        item.providerName.toLowerCase().includes(q)
    )
  }, [preview, previewSearch])

  const handleApplyPreview = (): void => {
    const merged = commitMergedProviders(pendingRemoteProviders, {
      selectedProviderIds,
      selectedModelKeys,
      applyMetadataUpdates
    })
    setPreviewOpen(false)
    toast.success(
      t('provider.catalogSelectiveSynced', {
        providers: merged.addedProviders,
        models: merged.addedModels,
        updated: merged.updatedModels,
        defaultValue:
          '目录同步完成（更新 {{updated}} 项适配，新增 {{providers}} 个供应商、{{models}} 个模型）'
      })
    )
  }

  const dismissAnnouncement = async (id: string, syncFirst: boolean): Promise<void> => {
    if (syncFirst) {
      await applyCatalogSync(false)
    }
    if (token) {
      await markRemoteAnnouncementRead(apiBaseUrl, token, id).catch(() => undefined)
    }
    setAnnouncements((prev) => prev.filter((item) => item.id !== id))
  }

  const handleFeedbackSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (!token) {
      toast.error(
        t('provider.feedbackLoginRequired', {
          defaultValue: 'Please sign in to your Ola account to submit a request.'
        })
      )
      return
    }
    if (!providerName.trim()) return
    setSubmitting(true)
    try {
      const modelIds = modelIdsRaw
        .split(/[\s,]+/)
        .map((item) => item.trim())
        .filter(Boolean)
      await submitCatalogFeedback(apiBaseUrl, token, {
        kind,
        providerName: providerName.trim(),
        baseUrl: baseUrl.trim() || undefined,
        protocol: protocol.trim() || undefined,
        modelIds,
        notes: notes.trim() || undefined
      })
      toast.success(
        t('provider.feedbackSubmitted', {
          defaultValue: 'Request submitted. Admins will review and update the catalog.'
        })
      )
      setFeedbackOpen(false)
      setProviderName('')
      setBaseUrl('')
      setModelIdsRaw('')
      setNotes('')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  const canConfirmPreview =
    (applyMetadataUpdates && (preview?.metadataUpdates.length ?? 0) > 0) ||
    selectedModelKeys.size > 0 ||
    selectedProviderIds.size > 0

  return (
    <div
      className={compact && announcements.length === 0 ? '' : 'flex flex-col border-b bg-muted/10'}
    >
      {announcements.slice(0, 1).map((item) => (
        <div
          key={item.id}
          className="flex flex-wrap items-center justify-between gap-2 border-b bg-gradient-to-r from-primary/10 via-primary/5 to-transparent px-5 py-2 text-xs"
        >
          <div className="flex min-w-0 items-center gap-2">
            <Megaphone className="size-3.5 shrink-0 text-primary" />
            <span className="font-medium text-foreground">{item.title}</span>
            <span className="truncate text-muted-foreground">{item.body}</span>
          </div>
          <div className="flex items-center gap-1.5">
            {item.action === 'sync_catalog' && (
              <Button
                size="sm"
                variant="default"
                className="h-6 gap-1 px-2 text-xs"
                disabled={syncing}
                onClick={() => void dismissAnnouncement(item.id, true)}
              >
                <CloudDownload className="size-3" />
                {t('provider.syncAndAck', { defaultValue: 'Sync Catalog' })}
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-1.5 text-xs"
              onClick={() => void dismissAnnouncement(item.id, false)}
            >
              <X className="size-3" />
            </Button>
          </div>
        </div>
      ))}

      {!compact && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs sm:px-4">
          <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
            <span>
              {catalogVersion
                ? t('provider.catalogVersionLabel', {
                    version: catalogVersion,
                    defaultValue:
                      'Dynamic catalog v{{version}} (local keys never leave this device)'
                  })
                : t('provider.catalogFallbackLabel', {
                    defaultValue: 'Using built-in catalog (sync with Ola-admin anytime)'
                  })}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              variant="outline"
              className="h-7 gap-1 px-2.5 text-xs"
              disabled={syncing}
              onClick={() => void applyCatalogSync(false)}
            >
              <RefreshCw className={`size-3 ${syncing ? 'animate-spin' : ''}`} />
              {t('provider.syncCatalog', { defaultValue: 'Sync Catalog' })}
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="h-7 gap-1 px-2.5 text-xs"
              onClick={() => setFeedbackOpen(true)}
            >
              <MessageSquarePlus className="size-3" />
              {t('provider.requestAdaptation', { defaultValue: 'Request Provider / Model' })}
            </Button>
          </div>
        </div>
      )}

      {/* Selective catalog sync preview dialog */}
      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
        <DialogContent className="settings-dialog max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {t('provider.catalogPreviewTitle', { defaultValue: '同步服务端模型目录与适配' })}
            </DialogTitle>
            <DialogDescription>
              {t('provider.catalogPreviewDesc', {
                defaultValue:
                  '服务端模型库元数据已更新。请按需勾选要添加到供应商列表的新模型或新供应商。'
              })}
            </DialogDescription>
          </DialogHeader>

          {preview && (
            <div className="space-y-4">
              {preview.metadataUpdates.length > 0 && (
                <div className="rounded-lg border border-border/60 bg-muted/20 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <p className="text-xs font-medium text-foreground">
                        {t('provider.catalogMetaUpdatesTitle', {
                          count: preview.metadataUpdates.length,
                          defaultValue: '更新已有模型的协议与能力适配 ({{count}})'
                        })}
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        {t('provider.catalogMetaUpdatesHint', {
                          defaultValue: '仅同步协议、上下文窗口与能力标记，保留本地密钥与开关状态。'
                        })}
                      </p>
                    </div>
                    <Switch
                      checked={applyMetadataUpdates}
                      onCheckedChange={setApplyMetadataUpdates}
                    />
                  </div>
                  <ul className="max-h-28 overflow-y-auto space-y-1 text-[11px] text-muted-foreground">
                    {preview.metadataUpdates.map((item) => (
                      <li
                        key={`${item.providerId}-${item.modelId}`}
                        className="flex items-center justify-between gap-2"
                      >
                        <span className="truncate font-mono text-foreground">
                          {item.providerName} / {item.modelId}
                        </span>
                        <span className="shrink-0 text-sky-600 dark:text-sky-400">
                          {item.changes.join(' · ')}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {preview.newModels.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium">
                      {t('provider.catalogNewModelsTitle', {
                        count: preview.newModels.length,
                        defaultValue: '可选新增模型 ({{count}})'
                      })}
                    </span>
                    <span className="text-[11px] text-muted-foreground">
                      {t('provider.importModelsSelected', {
                        count: selectedModelKeys.size,
                        defaultValue: '已选 {{count}}'
                      })}
                    </span>
                  </div>
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      value={previewSearch}
                      onChange={(e) => setPreviewSearch(e.target.value)}
                      placeholder={t('provider.importModelsSearch', {
                        defaultValue: '搜索模型 ID 或名称…'
                      })}
                      className="h-8 pl-8 text-xs"
                    />
                  </div>
                  <ul className="max-h-48 overflow-y-auto rounded-md border divide-y divide-border/60">
                    {filteredPreviewModels.map((item) => {
                      const checked = selectedModelKeys.has(item.key)
                      return (
                        <li key={item.key}>
                          <button
                            type="button"
                            role="checkbox"
                            aria-checked={checked}
                            onClick={() =>
                              setSelectedModelKeys((prev) => {
                                const next = new Set(prev)
                                if (next.has(item.key)) next.delete(item.key)
                                else next.add(item.key)
                                return next
                              })
                            }
                            className="flex w-full items-center gap-2.5 px-3 py-2 text-left transition-colors hover:bg-muted/40"
                          >
                            <span
                              className={`flex size-4 shrink-0 items-center justify-center rounded border ${
                                checked
                                  ? 'border-primary bg-primary text-primary-foreground'
                                  : 'border-border bg-background'
                              }`}
                            >
                              {checked && <Check className="size-3" strokeWidth={3} />}
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate font-mono text-xs text-foreground">
                                {item.model.id}
                              </span>
                              <span className="block truncate text-[11px] text-muted-foreground">
                                {item.providerName} · {item.model.name}
                              </span>
                            </span>
                            {item.model.type && (
                              <span className="shrink-0 rounded bg-sky-500/10 px-1.5 py-0.5 text-[10px] text-sky-600 dark:text-sky-400">
                                {item.model.type === 'openai-responses'
                                  ? 'Responses'
                                  : item.model.type}
                              </span>
                            )}
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                </div>
              )}

              {preview.newProviders.length > 0 && (
                <div className="space-y-2">
                  <span className="text-xs font-medium">
                    {t('provider.catalogNewProvidersTitle', {
                      count: preview.newProviders.length,
                      defaultValue: '可选新增供应商 ({{count}})'
                    })}
                  </span>
                  <ul className="max-h-36 overflow-y-auto rounded-md border divide-y divide-border/60">
                    {preview.newProviders.map((item) => {
                      const checked = selectedProviderIds.has(item.builtinId)
                      return (
                        <li key={item.builtinId}>
                          <button
                            type="button"
                            role="checkbox"
                            aria-checked={checked}
                            onClick={() =>
                              setSelectedProviderIds((prev) => {
                                const next = new Set(prev)
                                if (next.has(item.builtinId)) next.delete(item.builtinId)
                                else next.add(item.builtinId)
                                return next
                              })
                            }
                            className="flex w-full items-center gap-2.5 px-3 py-2 text-left transition-colors hover:bg-muted/40"
                          >
                            <span
                              className={`flex size-4 shrink-0 items-center justify-center rounded border ${
                                checked
                                  ? 'border-primary bg-primary text-primary-foreground'
                                  : 'border-border bg-background'
                              }`}
                            >
                              {checked && <Check className="size-3" strokeWidth={3} />}
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-xs font-medium text-foreground">
                                {item.name}
                              </span>
                              <span className="block truncate text-[11px] text-muted-foreground">
                                {item.defaultBaseUrl} · {item.defaultModels.length} 个默认模型
                              </span>
                            </span>
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <Button variant="ghost" size="sm" onClick={() => setPreviewOpen(false)}>
                  {t('action.cancel', { ns: 'common', defaultValue: '取消' })}
                </Button>
                <Button size="sm" disabled={!canConfirmPreview} onClick={handleApplyPreview}>
                  {t('provider.catalogApplySelected', { defaultValue: '应用所选更新' })}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={feedbackOpen} onOpenChange={setFeedbackOpen}>
        <DialogContent className="settings-dialog sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {t('provider.feedbackDialogTitle', {
                defaultValue: 'Request New Provider or Model'
              })}
            </DialogTitle>
            <DialogDescription>
              {t('provider.feedbackDialogDesc', {
                defaultValue:
                  'Submit missing AI providers or models to Ola-admin. Once adapted, you will be notified via announcement.'
              })}
            </DialogDescription>
          </DialogHeader>
          <form className="space-y-3" onSubmit={(e) => void handleFeedbackSubmit(e)}>
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                variant={kind === 'model' ? 'default' : 'outline'}
                onClick={() => setKind('model')}
              >
                {t('provider.feedbackKindModel', { defaultValue: 'New Model' })}
              </Button>
              <Button
                type="button"
                size="sm"
                variant={kind === 'provider' ? 'default' : 'outline'}
                onClick={() => setKind('provider')}
              >
                {t('provider.feedbackKindProvider', { defaultValue: 'New Provider' })}
              </Button>
            </div>
            <Input
              required
              placeholder={t('provider.feedbackProviderPlaceholder', {
                defaultValue: 'Provider name (e.g. OpenAI, Moonshot Kimi)'
              })}
              value={providerName}
              onChange={(e) => setProviderName(e.target.value)}
            />
            <Input
              placeholder={t('provider.feedbackBaseUrlPlaceholder', {
                defaultValue: 'API Base URL (optional, e.g. https://api.example.com/v1)'
              })}
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
            />
            <Input
              placeholder={t('provider.feedbackProtocolPlaceholder', {
                defaultValue: 'Protocol (openai-chat / openai-responses / anthropic / gemini)'
              })}
              value={protocol}
              onChange={(e) => setProtocol(e.target.value)}
            />
            <Input
              placeholder={t('provider.feedbackModelsPlaceholder', {
                defaultValue: 'Model IDs separated by comma (e.g. gpt-6, kimi-k2.5)'
              })}
              value={modelIdsRaw}
              onChange={(e) => setModelIdsRaw(e.target.value)}
            />
            <Input
              placeholder={t('provider.feedbackNotesPlaceholder', {
                defaultValue: 'Notes or official docs link (optional)'
              })}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setFeedbackOpen(false)}>
                {t('provider.cancel', { defaultValue: 'Cancel' })}
              </Button>
              <Button type="submit" disabled={submitting || !providerName.trim()}>
                <Check className="mr-1 size-3.5" />
                {t('provider.submitFeedback', { defaultValue: 'Submit Request' })}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )
}
