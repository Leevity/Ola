import * as React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Database,
  Download,
  FolderOpen,
  HardDrive,
  MessageSquare,
  Paperclip,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@renderer/components/ui/button'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@renderer/components/ui/alert-dialog'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { IPC } from '@renderer/lib/ipc/channels'
import { useSettingsStore } from '@renderer/stores/settings-store'
import { useWorkspaceStore } from '@renderer/stores/workspace-store'
import { SETTINGS_PANEL_CLASS, SettingGroup, SettingRow } from './settings-primitives'
import { AccountSyncSettingsCard } from './AccountSyncSettingsCard'

interface DataStorageStats {
  dataDir: string
  dbSizeBytes: number
  walSizeBytes: number
  attachmentsSizeBytes: number
  attachmentFileCount: number
  sessionCount: number
  messageCount: number
  activeRuns: number
}

interface DataVacuumResult {
  ok: boolean
  beforeBytes: number
  afterBytes: number
  reclaimedBytes: number
  error?: string
}

interface DataCleanupPreview {
  kind: 'age' | 'orphans' | 'history'
  sessionCount: number
  messageCount: number
  orphanFileCount: number
  reclaimableBytes: number
}

interface DataCleanupExecuteResult {
  ok: boolean
  deletedSessions: number
  deletedMessages: number
  deletedFiles: number
  reclaimedBytes: number
  error?: string
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let idx = 0
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024
    idx += 1
  }
  return `${value >= 100 || idx === 0 ? Math.round(value) : value.toFixed(1)} ${units[idx]}`
}

const SAFE_BACKUP_KEYS = [
  'theme',
  'language',
  'accentColor',
  'autoApprove',
  'soundEnabled',
  'notificationSounds',
  'customShortcuts',
  'systemProxyUrl',
  'systemProxyBypassRules',
  'shellEndpoint',
  'shellEnvironmentVariablesText',
  'autoCompactEnabled',
  'compactThresholdPercent',
  'maxSubAgentConcurrency',
  'maxActiveTasks',
  'maxConcurrentRuns',
  'showToolDetails',
  'compactMode',
  'sidebarCollapsed',
  'enterToSend',
  'memoryAutoExtract',
  'memoryInjectionEnabled',
  'memoryMaxInjectedItems',
  'devMode',
  'experimentalFeatures'
] as const

const AGE_PRESETS = [30, 60, 90] as const

export function DataStoragePanel(): React.JSX.Element {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-5 py-5">
        <StorageMaintenanceTab />
      </div>
    </div>
  )
}

function StorageMaintenanceTab(): React.JSX.Element {
  const { t } = useTranslation('settings')
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId)
  const [stats, setStats] = useState<DataStorageStats | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [vacuuming, setVacuuming] = useState(false)
  const [selectedDays, setSelectedDays] = useState<number>(30)
  const [confirmCleanup, setConfirmCleanup] = useState<{
    kind: 'age' | 'orphans' | 'history'
    olderThanDays?: number
    preview: DataCleanupPreview
  } | null>(null)
  const [executingCleanup, setExecutingCleanup] = useState(false)
  const [confirmReset, setConfirmReset] = useState(false)
  const [accountSyncState, setAccountSyncState] = useState<{
    enabled: boolean
    lastSyncAt: number | null
    lastCursor: number
  }>({ enabled: false, lastSyncAt: null, lastCursor: 0 })
  const [accountSyncBusy, setAccountSyncBusy] = useState(false)
  const importInputRef = useRef<HTMLInputElement>(null)

  const loadAccountSyncState = useCallback(async () => {
    try {
      const res = (await ipcClient.invoke('sync:account:get')) as {
        enabled?: boolean
        lastSyncAt?: number | null
        lastCursor?: number
      }
      if (res && typeof res === 'object') {
        setAccountSyncState({
          enabled: Boolean(res.enabled),
          lastSyncAt: typeof res.lastSyncAt === 'number' ? res.lastSyncAt : null,
          lastCursor: typeof res.lastCursor === 'number' ? res.lastCursor : 0
        })
      }
    } catch {
      // Keep default OFF state when main process handler is unavailable.
    }
  }, [])

  useEffect(() => {
    void loadAccountSyncState()
  }, [loadAccountSyncState])

  const handleToggleAccountSync = async (enabled: boolean): Promise<void> => {
    setAccountSyncBusy(true)
    try {
      const next = (await ipcClient.invoke('sync:account:set-enabled', { enabled })) as {
        enabled?: boolean
        lastSyncAt?: number | null
        lastCursor?: number
      }
      setAccountSyncState({
        enabled: Boolean(next?.enabled),
        lastSyncAt: typeof next?.lastSyncAt === 'number' ? next.lastSyncAt : null,
        lastCursor: typeof next?.lastCursor === 'number' ? next.lastCursor : 0
      })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '更新账号同步状态失败')
    } finally {
      setAccountSyncBusy(false)
    }
  }

  const handleRunAccountSync = async (): Promise<void> => {
    setAccountSyncBusy(true)
    try {
      await ipcClient.invoke('sync:account:run', { mode: 'sync' })
      await loadAccountSyncState()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '账号同步失败')
    } finally {
      setAccountSyncBusy(false)
    }
  }

  const loadStats = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const result = (await ipcClient.invoke(IPC.DATA_STORAGE_STATS, {
        workspaceId: activeWorkspaceId || undefined
      })) as DataStorageStats
      setStats(result)
    } catch (error) {
      const msg = error instanceof Error ? error.message : t('data.loadError')
      setLoadError(msg)
    } finally {
      setLoading(false)
    }
  }, [activeWorkspaceId, t])

  useEffect(() => {
    void loadStats()
  }, [loadStats])

  const handleOpenDataDir = async (): Promise<void> => {
    const res = (await ipcClient.invoke(IPC.DATA_OPEN_DIRECTORY)) as {
      ok: boolean
      error?: string
    }
    if (!res?.ok) {
      toast.error(res?.error || t('data.openDirFailed'))
    }
  }

  const handleVacuum = async (): Promise<void> => {
    setVacuuming(true)
    try {
      const res = (await ipcClient.invoke(IPC.DATA_VACUUM)) as DataVacuumResult
      if (!res?.ok) {
        toast.error(
          res?.error === 'ACTIVE_RUNS_IN_PROGRESS'
            ? t('data.activeRunsBlocked')
            : res?.error || t('data.vacuumFailed')
        )
        return
      }
      toast.success(
        t('data.vacuumSuccess', {
          reclaimed: formatBytes(res.reclaimedBytes),
          after: formatBytes(res.afterBytes)
        })
      )
      await loadStats()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('data.vacuumFailed'))
    } finally {
      setVacuuming(false)
    }
  }

  const handlePreviewCleanup = async (
    kind: 'age' | 'orphans' | 'history',
    olderThanDays?: number
  ): Promise<void> => {
    try {
      const preview = (await ipcClient.invoke(IPC.DATA_CLEANUP_PREVIEW, {
        kind,
        olderThanDays,
        workspaceId: activeWorkspaceId || undefined
      })) as DataCleanupPreview
      if (
        (kind === 'orphans' && preview.orphanFileCount === 0) ||
        (kind !== 'orphans' && preview.sessionCount === 0)
      ) {
        toast.info(t('data.nothingToClean'))
        return
      }
      setConfirmCleanup({ kind, olderThanDays, preview })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('data.cleanupFailed'))
    }
  }

  const handleExecuteCleanup = async (): Promise<void> => {
    if (!confirmCleanup) return
    setExecutingCleanup(true)
    try {
      const res = (await ipcClient.invoke(IPC.DATA_CLEANUP_EXECUTE, {
        kind: confirmCleanup.kind,
        olderThanDays: confirmCleanup.olderThanDays,
        workspaceId: activeWorkspaceId || undefined
      })) as DataCleanupExecuteResult
      if (!res?.ok) {
        toast.error(
          res?.error === 'ACTIVE_RUNS_IN_PROGRESS'
            ? t('data.activeRunsBlocked')
            : res?.error || t('data.cleanupFailed')
        )
        return
      }
      if (confirmCleanup.kind === 'orphans') {
        toast.success(
          t('data.orphansCleaned', {
            files: res.deletedFiles,
            bytes: formatBytes(res.reclaimedBytes)
          })
        )
      } else {
        toast.success(
          t('data.sessionsCleaned', {
            sessions: res.deletedSessions,
            messages: res.deletedMessages
          })
        )
      }
      setConfirmCleanup(null)
      await loadStats()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('data.cleanupFailed'))
    } finally {
      setExecutingCleanup(false)
    }
  }

  const handleExportSettings = (): void => {
    const state = useSettingsStore.getState() as unknown as Record<string, unknown>
    const payload: Record<string, unknown> = {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      settings: {}
    }
    const target = payload.settings as Record<string, unknown>
    for (const key of SAFE_BACKUP_KEYS) {
      if (state[key] !== undefined) {
        target[key] = state[key]
      }
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `ola-settings-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    URL.revokeObjectURL(url)
    toast.success(t('data.exportSuccess'))
  }

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    try {
      const text = await file.text()
      const parsed = JSON.parse(text) as { settings?: Record<string, unknown> }
      const incoming = parsed?.settings
      if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
        toast.error(t('data.importInvalid'))
        return
      }
      const patch: Record<string, unknown> = {}
      let appliedCount = 0
      for (const key of SAFE_BACKUP_KEYS) {
        if (Object.prototype.hasOwnProperty.call(incoming, key)) {
          patch[key] = incoming[key]
          appliedCount += 1
        }
      }
      if (appliedCount === 0) {
        toast.error(t('data.importInvalid'))
        return
      }
      useSettingsStore.setState(patch)
      toast.success(t('data.importSuccess', { count: appliedCount }))
    } catch {
      toast.error(t('data.importInvalid'))
    }
  }

  const handleResetDefaults = (): void => {
    useSettingsStore.getState().updateSettings({
      theme: 'system',
      systemProxyUrl: '',
      systemProxyBypassRules: 'localhost,127.0.0.1,<local>',
      notificationSounds: {
        taskComplete: false,
        permissionApproval: true,
        planApproval: false
      },
      customShortcuts: {
        openSettings: 'Mod+,'
      }
    })
    setConfirmReset(false)
    toast.success(t('data.resetSuccess'))
  }

  const totalDbBytes = (stats?.dbSizeBytes ?? 0) + (stats?.walSizeBytes ?? 0)

  return (
    <div className={SETTINGS_PANEL_CLASS}>
      {/* Storage Overview Cards */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-[13.5px] font-semibold text-foreground">
              {t('data.overview.title')}
            </h3>
            {stats?.dataDir ? (
              <p className="mt-0.5 max-w-md truncate font-mono text-[11.5px] text-muted-foreground">
                {stats.dataDir}
              </p>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => void loadStats()}
              disabled={loading}
              className="h-8 gap-1.5 text-xs"
            >
              <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} />
              {t('data.refresh')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void handleOpenDataDir()}
              className="h-8 gap-1.5 text-xs"
            >
              <FolderOpen className="size-3.5" />
              {t('data.openDirectory')}
            </Button>
          </div>
        </div>

        {loadError ? (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-700 dark:text-amber-300">
            {loadError.includes('No handler registered')
              ? t('data.restartRequired', {
                  defaultValue:
                    'Storage maintenance service is not active in the current main process. Restart the app to enable storage stats and cleanup.'
                })
              : loadError}
          </div>
        ) : null}

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-xl border border-border/60 bg-muted/20 px-3.5 py-3">
            <div className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
              <Database className="size-3.5 shrink-0 opacity-80" />
              <span className="truncate">{t('data.stats.database')}</span>
            </div>
            <div className="mt-1.5 text-lg font-semibold tracking-tight tabular-nums">
              {stats ? formatBytes(totalDbBytes) : '—'}
            </div>
          </div>

          <div className="rounded-xl border border-border/60 bg-muted/20 px-3.5 py-3">
            <div className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
              <Paperclip className="size-3.5 shrink-0 opacity-80" />
              <span className="truncate">{t('data.stats.attachments')}</span>
            </div>
            <div className="mt-1.5 text-lg font-semibold tracking-tight tabular-nums">
              {stats ? formatBytes(stats.attachmentsSizeBytes) : '—'}
            </div>
            {stats && stats.attachmentFileCount > 0 ? (
              <div className="mt-0.5 text-[11px] text-muted-foreground">
                {t('data.stats.fileCount', { count: stats.attachmentFileCount })}
              </div>
            ) : null}
          </div>

          <div className="rounded-xl border border-border/60 bg-muted/20 px-3.5 py-3">
            <div className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
              <HardDrive className="size-3.5 shrink-0 opacity-80" />
              <span className="truncate">{t('data.stats.sessions')}</span>
            </div>
            <div className="mt-1.5 text-lg font-semibold tracking-tight tabular-nums">
              {stats ? stats.sessionCount.toLocaleString() : '—'}
            </div>
          </div>

          <div className="rounded-xl border border-border/60 bg-muted/20 px-3.5 py-3">
            <div className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
              <MessageSquare className="size-3.5 shrink-0 opacity-80" />
              <span className="truncate">{t('data.stats.messages')}</span>
            </div>
            <div className="mt-1.5 text-lg font-semibold tracking-tight tabular-nums">
              {stats ? stats.messageCount.toLocaleString() : '—'}
            </div>
          </div>
        </div>
      </section>

      {/* Maintenance & Cleanup */}
      <SettingGroup title={t('data.maintenance.title')}>
        <SettingRow
          title={t('data.maintenance.vacuumTitle')}
          description={t('data.maintenance.vacuumDesc')}
        >
          <Button
            size="sm"
            variant="outline"
            onClick={() => void handleVacuum()}
            disabled={vacuuming || (stats?.activeRuns ?? 0) > 0}
            className="h-8 gap-1.5"
          >
            <Sparkles className="size-3.5" />
            {vacuuming ? t('data.maintenance.vacuuming') : t('data.maintenance.vacuumAction')}
          </Button>
        </SettingRow>

        <SettingRow
          title={t('data.maintenance.cleanByAgeTitle')}
          description={t('data.maintenance.cleanByAgeDesc')}
        >
          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-md border bg-muted/40 p-0.5">
              {AGE_PRESETS.map((days) => (
                <button
                  key={days}
                  type="button"
                  onClick={() => setSelectedDays(days)}
                  className={`px-2 py-1 text-xs rounded transition-colors ${
                    selectedDays === days
                      ? 'bg-background text-foreground shadow-xs font-medium'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {t('data.maintenance.daysOption', { days })}
                </button>
              ))}
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void handlePreviewCleanup('age', selectedDays)}
              className="h-8"
            >
              {t('data.maintenance.cleanAction')}
            </Button>
          </div>
        </SettingRow>

        <SettingRow
          title={t('data.maintenance.cleanOrphansTitle')}
          description={t('data.maintenance.cleanOrphansDesc')}
          last
        >
          <Button
            size="sm"
            variant="outline"
            onClick={() => void handlePreviewCleanup('orphans')}
            className="h-8"
          >
            {t('data.maintenance.scanAction')}
          </Button>
        </SettingRow>
      </SettingGroup>

      {/* Account Sync (E2EE, default OFF) */}
      <AccountSyncSettingsCard
        enabled={accountSyncState.enabled}
        lastSyncAt={accountSyncState.lastSyncAt}
        lastCursor={accountSyncState.lastCursor}
        disabled={accountSyncBusy}
        onToggle={handleToggleAccountSync}
        onSyncNow={handleRunAccountSync}
      />

      {/* Configuration Backup */}
      <SettingGroup title={t('data.backup.title')}>
        <SettingRow
          title={t('data.backup.exportTitle')}
          description={t('data.backup.exportDesc')}
          last
        >
          <div className="flex items-center gap-2">
            <input
              ref={importInputRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={(e) => void handleImportFile(e)}
            />
            <Button
              size="sm"
              variant="outline"
              onClick={() => importInputRef.current?.click()}
              className="h-8 gap-1.5"
            >
              <Upload className="size-3.5" />
              {t('data.backup.importAction')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={handleExportSettings}
              className="h-8 gap-1.5"
            >
              <Download className="size-3.5" />
              {t('data.backup.exportAction')}
            </Button>
          </div>
        </SettingRow>
      </SettingGroup>

      {/* Danger Zone */}
      <SettingGroup title={t('data.danger.title')}>
        <SettingRow
          title={t('data.danger.clearHistoryTitle')}
          description={t('data.danger.clearHistoryDesc')}
        >
          <Button
            size="sm"
            variant="destructive"
            onClick={() => void handlePreviewCleanup('history')}
            className="h-8 gap-1.5"
          >
            <Trash2 className="size-3.5" />
            {t('data.danger.clearHistoryAction')}
          </Button>
        </SettingRow>
        <SettingRow
          title={t('data.danger.resetTitle')}
          description={t('data.danger.resetDesc')}
          last
        >
          <Button
            size="sm"
            variant="outline"
            onClick={() => setConfirmReset(true)}
            className="h-8 gap-1.5 text-destructive hover:text-destructive"
          >
            <RotateCcw className="size-3.5" />
            {t('data.danger.resetAction')}
          </Button>
        </SettingRow>
      </SettingGroup>

      {/* Cleanup Confirmation Dialog */}
      <AlertDialog
        open={confirmCleanup !== null}
        onOpenChange={(open) => {
          if (!open && !executingCleanup) setConfirmCleanup(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('data.confirm.cleanupTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirmCleanup?.kind === 'orphans'
                ? t('data.confirm.orphansDesc', {
                    files: confirmCleanup.preview.orphanFileCount,
                    bytes: formatBytes(confirmCleanup.preview.reclaimableBytes)
                  })
                : confirmCleanup?.kind === 'age'
                  ? t('data.confirm.ageDesc', {
                      days: confirmCleanup.olderThanDays ?? selectedDays,
                      sessions: confirmCleanup.preview.sessionCount,
                      messages: confirmCleanup.preview.messageCount
                    })
                  : t('data.confirm.historyDesc', {
                      sessions: confirmCleanup?.preview.sessionCount ?? 0,
                      messages: confirmCleanup?.preview.messageCount ?? 0
                    })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={executingCleanup}>
              {t('data.confirm.cancel')}
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault()
                void handleExecuteCleanup()
              }}
              disabled={executingCleanup}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {executingCleanup ? t('data.confirm.cleaning') : t('data.confirm.confirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Reset Settings Confirmation Dialog */}
      <AlertDialog open={confirmReset} onOpenChange={setConfirmReset}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('data.confirm.resetTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('data.confirm.resetDesc')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('data.confirm.cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={handleResetDefaults}>
              {t('data.confirm.confirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
