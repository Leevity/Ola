import { useCallback, useEffect, useState } from 'react'
import { Code2, Github, Loader2, MessageSquareQuote, MessagesSquare } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { OlaBrand } from '@renderer/components/brand/OlaBrand'
import { Button } from '@renderer/components/ui/button'
import { Separator } from '@renderer/components/ui/separator'
import { Switch } from '@renderer/components/ui/switch'
import { IPC } from '@renderer/lib/ipc/channels'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { useSettingsStore } from '@renderer/stores/settings-store'
import packageJson from '../../../../../package.json'
import {
  SETTINGS_PANEL_CLASS,
  SettingGroup,
  SettingRow,
  SettingsPageHeader
} from './settings-primitives'

function normalizeVersion(version: string | null | undefined): string {
  return (version ?? '').trim().replace(/^v/i, '')
}

function compareVersions(left: string, right: string): number {
  const leftParts = normalizeVersion(left).split('-')[0].split('.')
  const rightParts = normalizeVersion(right).split('-')[0].split('.')
  const length = Math.max(leftParts.length, rightParts.length)

  for (let index = 0; index < length; index += 1) {
    const leftValue = Number.parseInt(leftParts[index] ?? '0', 10)
    const rightValue = Number.parseInt(rightParts[index] ?? '0', 10)
    const safeLeftValue = Number.isFinite(leftValue) ? leftValue : 0
    const safeRightValue = Number.isFinite(rightValue) ? rightValue : 0

    if (safeLeftValue !== safeRightValue) {
      return safeLeftValue > safeRightValue ? 1 : -1
    }
  }

  return 0
}

function isNewerVersion(
  candidate: string | null | undefined,
  current: string | null | undefined
): boolean {
  const normalizedCandidate = normalizeVersion(candidate)
  const normalizedCurrent = normalizeVersion(current)
  if (!normalizedCandidate || !normalizedCurrent) return false
  return compareVersions(normalizedCandidate, normalizedCurrent) > 0
}

export function AboutAndUpdatesPanel(): React.JSX.Element {
  const { t } = useTranslation('settings')
  const autoUpdateEnabled = useSettingsStore((s) => s.autoUpdateEnabled)
  const updateSettings = useSettingsStore((s) => s.updateSettings)

  const currentVersion = normalizeVersion(packageJson.version ?? '0.0.0')
  const [latestVersion, setLatestVersion] = useState<string | null>(null)
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  const [updateError, setUpdateError] = useState<string | null>(null)
  const [downloadingUpdate, setDownloadingUpdate] = useState(false)
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null)
  const [downloadedVersion, setDownloadedVersion] = useState<string | null>(null)
  const [installingUpdate, setInstallingUpdate] = useState(false)

  const checkForUpdates = useCallback(async () => {
    setCheckingUpdate(true)
    setUpdateError(null)
    setDownloadedVersion(null)
    try {
      const result = (await ipcClient.invoke(IPC.UPDATE_CHECK)) as
        | {
            success: true
            available: boolean
            currentVersion: string
            latestVersion: string | null
          }
        | { success: false; error: string }

      if (!result.success) {
        setUpdateError(result.error)
        setLatestVersion(null)
        return
      }

      setLatestVersion(normalizeVersion(result.latestVersion))
    } catch (err) {
      setUpdateError(err instanceof Error ? err.message : String(err))
    } finally {
      setCheckingUpdate(false)
    }
  }, [])

  useEffect(() => {
    if (!autoUpdateEnabled) return
    void checkForUpdates()
  }, [autoUpdateEnabled, checkForUpdates])

  const updateAvailable = isNewerVersion(latestVersion, currentVersion)

  useEffect(() => {
    const offAvailable = ipcClient.on(IPC.UPDATE_AVAILABLE, (data: unknown) => {
      const d = data as { currentVersion: string; newVersion: string; releaseNotes: string }
      setLatestVersion(normalizeVersion(d.newVersion))
      setUpdateError(null)
    })

    const offProgress = ipcClient.on(IPC.UPDATE_DOWNLOAD_PROGRESS, (data: unknown) => {
      const d = data as { percent: number }
      setDownloadedVersion(null)
      setDownloadingUpdate(true)
      setDownloadProgress(typeof d.percent === 'number' ? d.percent : null)
    })

    const offDownloaded = ipcClient.on(IPC.UPDATE_DOWNLOADED, (data: unknown) => {
      const d = data as { version: string }
      setDownloadingUpdate(false)
      setDownloadProgress(null)
      setInstallingUpdate(false)
      setDownloadedVersion(normalizeVersion(d.version) || d.version)
    })

    const offError = ipcClient.on(IPC.UPDATE_ERROR, (data: unknown) => {
      const d = data as { error: string }
      setDownloadingUpdate(false)
      setDownloadProgress(null)
      setInstallingUpdate(false)
      setUpdateError(d.error)
    })

    void (async () => {
      const result = (await ipcClient.invoke(IPC.UPDATE_STATUS)) as
        | { success: true; downloadedVersion: string | null }
        | { success: false; error: string }
      if (result.success && result.downloadedVersion) {
        setDownloadedVersion(normalizeVersion(result.downloadedVersion) || result.downloadedVersion)
      }
    })()

    return () => {
      offAvailable()
      offProgress()
      offDownloaded()
      offError()
    }
  }, [])

  const handleUpdateNow = useCallback(async () => {
    setUpdateError(null)
    setDownloadingUpdate(true)
    setDownloadProgress(null)
    setDownloadedVersion(null)
    setInstallingUpdate(false)

    const result = (await ipcClient.invoke(IPC.UPDATE_DOWNLOAD)) as
      | { success: true }
      | { success: false; error: string }

    if (!result.success) {
      setDownloadingUpdate(false)
      setUpdateError(result.error)
    }
  }, [])

  const handleInstallDownloadedUpdate = useCallback(async () => {
    if (!downloadedVersion || installingUpdate) return
    setInstallingUpdate(true)
    setUpdateError(null)

    const result = (await ipcClient.invoke(IPC.UPDATE_INSTALL)) as
      | { success: true }
      | { success: false; error: string }

    if (!result.success) {
      setInstallingUpdate(false)
      setUpdateError(result.error)
    }
  }, [downloadedVersion, installingUpdate])

  const meta = [
    { label: t('about.version'), value: currentVersion },
    { label: t('about.framework'), value: 'Electron · React · TypeScript' },
    { label: t('about.ui'), value: 'shadcn/ui · TailwindCSS' },
    { label: t('about.license'), value: 'Apache 2.0' }
  ]

  const capabilityCards = [
    {
      icon: MessagesSquare,
      title: t('about.featureCards.chat.title'),
      desc: t('about.featureCards.chat.desc')
    },
    {
      icon: MessageSquareQuote,
      title: t('about.featureCards.clarify.title'),
      desc: t('about.featureCards.clarify.desc')
    },
    {
      icon: Code2,
      title: t('about.featureCards.execute.title'),
      desc: t('about.featureCards.execute.desc')
    }
  ]

  return (
    <div className={SETTINGS_PANEL_CLASS}>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <SettingsPageHeader title={t('about.title')} description={t('about.subtitle')} />
        <Button
          variant="outline"
          size="sm"
          className="gap-1.5 text-sm"
          onClick={() => window.open('https://github.com/Leevity/Ola', '_blank', 'noopener')}
        >
          <Github className="size-3.5" /> GitHub
        </Button>
      </div>

      {/* Software Updates */}
      <SettingGroup title={t('general.update.status')}>
        <SettingRow
          title={t('general.update.currentVersion', { version: currentVersion })}
          description={
            latestVersion
              ? t('general.update.latestVersion', { version: latestVersion })
              : t('general.autoUpdateDesc')
          }
        >
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              className="h-8 text-xs"
              onClick={() => void checkForUpdates()}
              disabled={checkingUpdate}
            >
              {checkingUpdate && <Loader2 className="mr-1 size-3 animate-spin" />}
              {checkingUpdate ? t('general.update.checking') : t('general.update.checkForUpdates')}
            </Button>
            {updateAvailable && !downloadedVersion && (
              <Button
                size="sm"
                className="h-8 text-xs"
                onClick={() => void handleUpdateNow()}
                disabled={downloadingUpdate}
              >
                {downloadingUpdate && <Loader2 className="mr-1 size-3 animate-spin" />}
                {downloadingUpdate ? t('general.update.updating') : t('general.update.updateNow')}
              </Button>
            )}
            {downloadedVersion && (
              <Button
                size="sm"
                className="h-8 text-xs"
                onClick={() => void handleInstallDownloadedUpdate()}
                disabled={installingUpdate}
              >
                {installingUpdate && <Loader2 className="mr-1 size-3 animate-spin" />}
                {installingUpdate ? t('general.update.installing') : t('general.update.installNow')}
              </Button>
            )}
          </div>
        </SettingRow>

        <SettingRow
          title={t('general.autoUpdate')}
          description={t('general.autoUpdateDesc')}
          last
        >
          <Switch
            id="settings-auto-update"
            checked={autoUpdateEnabled}
            onCheckedChange={(checked) => updateSettings({ autoUpdateEnabled: checked })}
          />
        </SettingRow>

        {updateError && (
          <p className="mt-2 text-xs text-destructive">
            {t('general.update.failedToCheck', { error: updateError })}
          </p>
        )}
        {!updateError && !updateAvailable && latestVersion && !checkingUpdate && (
          <p className="mt-2 rounded-md bg-emerald-500/10 px-3 py-2 text-xs text-emerald-500">
            {t('general.update.upToDate')}
          </p>
        )}
        {updateAvailable && !downloadingUpdate && !downloadedVersion && (
          <p className="mt-2 rounded-md bg-amber-500/10 px-3 py-2 text-xs text-amber-500">
            {t('general.update.newVersionAvailable', { version: latestVersion })}
          </p>
        )}
        {downloadingUpdate && (
          <p className="mt-2 rounded-md bg-amber-500/10 px-3 py-2 text-xs text-amber-500">
            {typeof downloadProgress === 'number'
              ? t('general.update.downloadingWithProgress', {
                  progress: Math.round(downloadProgress)
                })
              : t('general.update.downloading')}
          </p>
        )}
        {downloadedVersion && (
          <p className="mt-2 rounded-md bg-emerald-500/10 px-3 py-2 text-xs text-emerald-500">
            {t('general.update.downloadedReady', { version: downloadedVersion })}
          </p>
        )}
      </SettingGroup>

      {/* Brand & Product Info */}
      <section className="min-w-0 rounded-xl border border-border/60 bg-card p-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
          <OlaBrand compact className="shrink-0 [&_img]:size-16 [&_img]:rounded-xl" />
          <div className="space-y-1">
            <p className="text-xs uppercase tracking-[0.2em] text-muted-foreground">
              {t('about.heroTagline')}
            </p>
            <h3 className="text-2xl font-semibold text-foreground">Ola</h3>
            <p className="text-sm text-muted-foreground">{t('about.heroDescription')}</p>
          </div>
        </div>
        <Separator className="my-5 border-border/40" />
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {meta.map((item) => (
            <div key={item.label} className="min-w-0 text-sm">
              <p className="text-xs uppercase text-muted-foreground/70">{item.label}</p>
              <p className="mt-1 break-words font-medium text-foreground">{item.value}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="min-w-0 space-y-4">
        <div>
          <h4 className="text-base font-semibold">{t('about.workflowTitle')}</h4>
          <p className="mt-1 text-sm text-muted-foreground">{t('about.workflowDescription')}</p>
        </div>
        <div className="grid gap-3 md:grid-cols-3">
          {capabilityCards.map((card) => (
            <div
              key={card.title}
              className="flex min-w-0 gap-3 rounded-xl border border-border/60 bg-card p-4"
            >
              <card.icon className="mt-0.5 size-4 shrink-0 text-primary" />
              <div className="min-w-0">
                <p className="text-sm font-medium">{card.title}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">{card.desc}</p>
              </div>
            </div>
          ))}
        </div>
        <Button
          className="h-8 text-xs"
          variant="secondary"
          onClick={() =>
            window.open('https://github.com/Leevity/Ola/releases', '_blank', 'noopener')
          }
        >
          {t('about.workflowCta')}
        </Button>
      </section>

      <section className="border-t border-border/60 pt-4">
        <p className="text-xs text-muted-foreground">{t('about.summary')}</p>
      </section>
    </div>
  )
}
