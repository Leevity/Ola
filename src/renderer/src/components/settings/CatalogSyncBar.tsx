import { useCallback, useEffect, useState } from 'react'
import { Check, CloudDownload, Megaphone, MessageSquarePlus, RefreshCw, X } from 'lucide-react'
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
import type { AIProvider } from '@renderer/lib/api/types'
import {
  fetchRemoteAnnouncements,
  fetchRemoteCatalog,
  markRemoteAnnouncementRead,
  mergeRemoteCatalogIntoProviders,
  type RemoteAnnouncement,
  submitCatalogFeedback
} from '@renderer/lib/catalog-sync'
import { useProviderStore } from '@renderer/stores/provider-store'
import { useRemoteAccountStore } from '@renderer/stores/remote-account-store'

const CATALOG_VERSION_KEY = 'ola.catalog.version'
const CATALOG_ETAG_KEY = 'ola.catalog.etag'

export function CatalogSyncBar(): React.JSX.Element {
  const { t } = useTranslation('settings')
  const apiBaseUrl = useRemoteAccountStore((s) => s.apiBaseUrl)
  const token = useRemoteAccountStore((s) => s.token)
  const providers = useProviderStore((s) => s.providers)
  const addProvider = useProviderStore((s) => s.addProvider)
  const setProviderModels = useProviderStore((s) => s.setProviderModels)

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

  const applyCatalogSync = useCallback(
    async (silent = false): Promise<void> => {
      setSyncing(true)
      try {
        const etag = silent
          ? (window.localStorage.getItem(CATALOG_ETAG_KEY) ?? undefined)
          : undefined
        const res = await fetchRemoteCatalog(apiBaseUrl, etag)
        if (res.notModified) {
          if (!silent) {
            toast.success(
              t('provider.catalogUpToDate', { defaultValue: 'Provider catalog is up to date.' })
            )
          }
          return
        }
        const merged = mergeRemoteCatalogIntoProviders(providers, res.providers)
        const existingIds = new Set(providers.map((p) => p.id))
        for (const p of merged.providers) {
          if (!existingIds.has(p.id)) {
            addProvider(p as AIProvider)
          } else {
            const orig = providers.find((item) => item.id === p.id)
            if (orig && orig.models.length !== p.models.length) {
              setProviderModels(p.id, p.models as AIProvider['models'])
            }
          }
        }
        if (res.version) {
          const ver = String(res.version)
          window.localStorage.setItem(CATALOG_VERSION_KEY, ver)
          setCatalogVersion(ver)
        }
        if (res.etag) {
          window.localStorage.setItem(CATALOG_ETAG_KEY, res.etag)
        }
        if (!silent) {
          toast.success(
            t('provider.catalogSynced', {
              providers: merged.addedProviders,
              models: merged.addedModels,
              defaultValue: 'Catalog synced (+{{providers}} providers, +{{models}} models)'
            })
          )
        }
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
    [addProvider, apiBaseUrl, providers, setProviderModels, t]
  )

  useEffect(() => {
    void applyCatalogSync(true)
  }, [applyCatalogSync])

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

  return (
    <div className="flex flex-col border-b bg-muted/10">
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
                className="h-6 gap-1 px-2 text-[11px]"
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
              className="h-6 px-1.5 text-[11px]"
              onClick={() => void dismissAnnouncement(item.id, false)}
            >
              <X className="size-3" />
            </Button>
          </div>
        </div>
      ))}

      <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
          <span>
            {catalogVersion
              ? t('provider.catalogVersionLabel', {
                  version: catalogVersion,
                  defaultValue: 'Dynamic catalog v{{version}} (local keys never leave this device)'
                })
              : t('provider.catalogFallbackLabel', {
                  defaultValue: 'Using built-in catalog (sync with Ola-admin anytime)'
                })}
          </span>
          <span className="rounded-full border bg-background px-2 py-0.5 text-[11px] text-foreground">
            {t('provider.modeApiKey', { defaultValue: 'API Key' })}
          </span>
          <span className="rounded-full border bg-background px-2 py-0.5 text-[11px] text-foreground">
            {t('provider.modeOAuth', { defaultValue: 'OAuth Login' })}
          </span>
          <span className="rounded-full border bg-background px-2 py-0.5 text-[11px] text-foreground">
            {t('provider.modeCloud', { defaultValue: 'Ola Cloud Account' })}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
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

      <Dialog open={feedbackOpen} onOpenChange={setFeedbackOpen}>
        <DialogContent className="sm:max-w-md">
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
