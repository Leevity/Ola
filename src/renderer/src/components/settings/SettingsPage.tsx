import { useWorkspaceProviders, useWorkspaceModelRoute } from '@renderer/hooks/use-workspace-models'
import { useEffect, useState, useCallback, useMemo } from 'react'
import {
  Settings,
  Info,
  Server,
  Cable,
  Globe,
  Loader2,
  Github,
  Sparkles,
  HardDriveDownload,
  HardDriveUpload,
  Trash2,
  Wand2,
  BookOpen,
  Save,
  RefreshCw,
  Puzzle,
  Blocks,
  Terminal,
  MessagesSquare,
  MessageSquareQuote,
  Code2,
  Bot,
  Network,
  KeyRound,
  ShieldCheck,
  MousePointer2,
  Search,
  BriefcaseBusiness,
  Layers3,
  Cloud,
  SlidersHorizontal,
  UserRound,
  FlaskConical,
  ChevronDown,
  X
} from 'lucide-react'
import { useTheme } from 'next-themes'
import { useUIStore } from '@renderer/stores/ui-store'
import { useChatStore } from '@renderer/stores/chat-store'
import { useWorkspaceStore } from '@renderer/stores/workspace-store'
import {
  DEFAULT_THEME_MODE,
  DEFAULT_MAX_PARALLEL_TOOL_CALLS,
  DEFAULT_MAX_CONCURRENT_SUB_AGENTS,
  DEFAULT_SHELL_EXECUTION_ENDPOINT,
  resolveShellExecutable,
  type ShellExecutionEndpoint,
  useSettingsStore
} from '@renderer/stores/settings-store'
import { normalizeAssistConsent } from '@renderer/lib/recommendation/consent'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import { confirm } from '@renderer/components/ui/confirm-dialog'
import { LANGUAGE_OPTIONS, resolveIntlLocale } from '@renderer/lib/i18n-language'
import { DEFAULT_MOTION_LEVEL, MOTION_LEVELS } from '@renderer/lib/motion-level'
import { exportSessionSnapshotFromDb } from '@renderer/lib/utils/export-chat'
import { Button } from '@renderer/components/ui/button'
import { Badge } from '@renderer/components/ui/badge'
import { Input } from '@renderer/components/ui/input'
import { Textarea } from '@renderer/components/ui/textarea'
import { Separator } from '@renderer/components/ui/separator'
import { Slider } from '@renderer/components/ui/slider'
import { Switch } from '@renderer/components/ui/switch'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue
} from '@renderer/components/ui/select'
import {
  isProviderAvailableForModelSelection,
  useProviderStore
} from '@renderer/stores/provider-store'
import { ModelManagementPanel, ProviderPanel } from './ProviderPanel'
import { SimpleModelsHub } from './SimpleModelsHub'
import {
  GeneralAndAboutHub,
  PreferencesAndMemoryHub,
  requestSettingsHubSubTab
} from './SettingsHubTabs'
import { AdvancedSettingsPanel } from './AdvancedSettingsPanel'
import { OlaBrand } from '@renderer/components/brand/OlaBrand'
import { SETTINGS_PANEL_CLASS, SettingsPageHeader } from './settings-primitives'

import { GlobalThemePanel } from './GlobalThemePanel'
import { AnalyticsOverview } from './AnalyticsOverview'
import { ModelIcon, ProviderIcon } from './provider-icons'
import { AutoMemoryPanel } from '@renderer/components/memory/AutoMemoryPanel'
import { IPC } from '@renderer/lib/ipc/channels'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { getSettingsWriteStatus, subscribeSettingsWriteStatus } from '@renderer/lib/ipc/ipc-storage'
import {
  joinFsPath,
  readTextFile,
  resolveGlobalMemoryHomePath
} from '@renderer/lib/agent/memory-files'
import packageJson from '../../../../../package.json'
import {
  clearUsageEvents,
  getUsageActivityByModel,
  getUsageActivityByProvider,
  getUsageActivityDaily,
  getUsageActivityOverview,
  getUsageByModel,
  getUsageByProvider,
  getUsageDaily,
  getUsageOverview,
  getUsageTimeline,
  listUsageEvents,
  type UsageTimelineBucket
} from '@renderer/lib/usage-analytics'
import { getCacheReadRatio } from '@renderer/lib/format-tokens'
import {
  getLiveOutputCursorClass,
  getLiveOutputDotClass,
  getLiveOutputSurfaceClass
} from '@renderer/lib/live-output-animation'
import {
  DEFAULT_APP_THEME_PRESET,
  DEFAULT_SSH_TERMINAL_THEME_PRESET
} from '@renderer/lib/theme-presets'
import { isSettingsFullPanelTab } from './settings-nav'
import {
  getPagesForSection,
  getSettingsPage,
  matchSettingsRows,
  SETTINGS_SECTIONS,
  type SettingsIcon,
  type SettingsPageId,
  type SettingsSearchRow
} from './settings-registry'
import { renderSettingsPanel, type SettingsPanelComponent } from './settings-panel-resolver'
import {
  DEFAULT_BUILTIN_SOUL_TEMPLATE_ID,
  type BuiltinSoulTemplateWithContent
} from '../../../../shared/builtin-souls'

const DEFAULT_GLOBAL_MEMORY_TEMPLATES = {
  soul: '',
  user: `# USER.md

This file captures durable user preferences and collaboration style.

## Profile
- Name:
- What to call them:
- Timezone:

## Preferences
- Preferred language:
- Preferred answer style:
- Things to avoid:
`,
  memory: `# MEMORY.md

This file stores global durable memory shared across Ola sessions.

## Stable Preferences
- Add user preferences that should persist across projects.

## Durable Decisions
- Record decisions and workflow habits that should be reused.

## Long-lived Context
- Save long-term facts and defaults (non-sensitive only).

## Do Not Store
- Secrets, API keys, credentials
- Temporary debugging notes or one-off task context
`,
  daily: `# Daily Memory

Use this file for short-term notes for today.

- Decisions made today
- Temporary context worth carrying into the next session
- Follow-ups to review later and distill into MEMORY.md
`
} as const

type GlobalMemoryTabId = keyof typeof DEFAULT_GLOBAL_MEMORY_TEMPLATES

type GlobalMemoryFileState = {
  id: GlobalMemoryTabId
  titleKey: string
  descriptionKey: string
  filename: string
  path: string
  savedContent: string
  draftContent: string
  missingFile: boolean
  lastSavedAt: number | null
}

const GLOBAL_MEMORY_FILE_META: Record<
  GlobalMemoryTabId,
  Pick<GlobalMemoryFileState, 'id' | 'titleKey' | 'descriptionKey'>
> = {
  soul: {
    id: 'soul',
    titleKey: 'memory.tabs.soul',
    descriptionKey: 'memory.tabDescriptions.soul'
  },
  user: {
    id: 'user',
    titleKey: 'memory.tabs.user',
    descriptionKey: 'memory.tabDescriptions.user'
  },
  memory: {
    id: 'memory',
    titleKey: 'memory.tabs.memory',
    descriptionKey: 'memory.tabDescriptions.memory'
  },
  daily: {
    id: 'daily',
    titleKey: 'memory.tabs.daily',
    descriptionKey: 'memory.tabDescriptions.daily'
  }
}

function createInitialGlobalMemoryFiles(): Record<GlobalMemoryTabId, GlobalMemoryFileState> {
  return {
    soul: {
      ...GLOBAL_MEMORY_FILE_META.soul,
      filename: 'SOUL.md',
      path: '',
      savedContent: DEFAULT_GLOBAL_MEMORY_TEMPLATES.soul,
      draftContent: DEFAULT_GLOBAL_MEMORY_TEMPLATES.soul,
      missingFile: true,
      lastSavedAt: null
    },
    user: {
      ...GLOBAL_MEMORY_FILE_META.user,
      filename: 'USER.md',
      path: '',
      savedContent: DEFAULT_GLOBAL_MEMORY_TEMPLATES.user,
      draftContent: DEFAULT_GLOBAL_MEMORY_TEMPLATES.user,
      missingFile: true,
      lastSavedAt: null
    },
    memory: {
      ...GLOBAL_MEMORY_FILE_META.memory,
      filename: 'MEMORY.md',
      path: '',
      savedContent: DEFAULT_GLOBAL_MEMORY_TEMPLATES.memory,
      draftContent: DEFAULT_GLOBAL_MEMORY_TEMPLATES.memory,
      missingFile: true,
      lastSavedAt: null
    },
    daily: {
      ...GLOBAL_MEMORY_FILE_META.daily,
      filename: '',
      path: '',
      savedContent: DEFAULT_GLOBAL_MEMORY_TEMPLATES.daily,
      draftContent: DEFAULT_GLOBAL_MEMORY_TEMPLATES.daily,
      missingFile: true,
      lastSavedAt: null
    }
  }
}

function isMissingFileError(error: string): boolean {
  return /ENOENT|No such file|Could not find/i.test(error)
}

function getSoulLabelTranslationKey(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

function getIpcError(result: unknown): string | null {
  if (!result || typeof result !== 'object') return null
  const error = (result as { error?: unknown }).error
  return typeof error === 'string' && error.trim() ? error : null
}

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

  if (!normalizedCandidate || !normalizedCurrent) {
    return false
  }

  return compareVersions(normalizedCandidate, normalizedCurrent) > 0
}

interface ShellEndpointOption {
  value: ShellExecutionEndpoint
  labelKey: string
  descKey: string
}

const SHELL_ENVIRONMENT_VARIABLE_LINE_RE = /^(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*=.*$/

function getInvalidShellEnvironmentVariablesLine(text: string): number | null {
  const lines = text.split(/\r?\n/)

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]?.trim() ?? ''
    if (!line || line.startsWith('#')) continue
    if (!SHELL_ENVIRONMENT_VARIABLE_LINE_RE.test(line)) {
      return index + 1
    }
  }

  return null
}

function getShellEndpointOptions(platform: string): ShellEndpointOption[] {
  const normalizedPlatform = platform.toLowerCase()
  const base: ShellEndpointOption[] = [
    {
      value: 'auto',
      labelKey: 'system.shell.endpoint.options.auto.label',
      descKey: 'system.shell.endpoint.options.auto.desc'
    }
  ]

  if (normalizedPlatform === 'win32') {
    return [
      ...base,
      {
        value: 'powershell',
        labelKey: 'system.shell.endpoint.options.powershell.label',
        descKey: 'system.shell.endpoint.options.powershell.desc'
      },
      {
        value: 'pwsh',
        labelKey: 'system.shell.endpoint.options.pwsh.label',
        descKey: 'system.shell.endpoint.options.pwsh.desc'
      },
      {
        value: 'cmd',
        labelKey: 'system.shell.endpoint.options.cmd.label',
        descKey: 'system.shell.endpoint.options.cmd.desc'
      },
      {
        value: 'custom',
        labelKey: 'system.shell.endpoint.options.custom.label',
        descKey: 'system.shell.endpoint.options.custom.desc'
      }
    ]
  }

  return [
    ...base,
    {
      value: 'zsh',
      labelKey: 'system.shell.endpoint.options.zsh.label',
      descKey: 'system.shell.endpoint.options.zsh.desc'
    },
    {
      value: 'bash',
      labelKey: 'system.shell.endpoint.options.bash.label',
      descKey: 'system.shell.endpoint.options.bash.desc'
    },
    {
      value: 'sh',
      labelKey: 'system.shell.endpoint.options.sh.label',
      descKey: 'system.shell.endpoint.options.sh.desc'
    },
    {
      value: 'custom',
      labelKey: 'system.shell.endpoint.options.custom.label',
      descKey: 'system.shell.endpoint.options.custom.desc'
    }
  ]
}

const settingsIcons: Record<SettingsIcon, React.ComponentType<{ className?: string }>> = {
  settings: Settings,
  briefcase: BriefcaseBusiness,
  info: Info,
  server: Server,
  cloud: Cloud,
  sliders: SlidersHorizontal,
  layers: Layers3,
  shield: ShieldCheck,
  terminal: Terminal,
  mouse: MousePointer2,
  key: KeyRound,
  puzzle: Puzzle,
  blocks: Blocks,
  refresh: RefreshCw,
  wand: Wand2,
  cable: Cable,
  messages: MessagesSquare,
  globe: Globe,
  network: Network,
  bot: Bot,
  user: UserRound,
  book: BookOpen,
  flask: FlaskConical
}

function GeneralPanel(): React.JSX.Element {
  const { t } = useTranslation('settings')
  const settings = useSettingsStore()
  const { setTheme } = useTheme()
  const currentVersion = normalizeVersion(packageJson.version ?? '0.0.0')
  const [latestVersion, setLatestVersion] = useState<string | null>(null)
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  const [updateError, setUpdateError] = useState<string | null>(null)
  const [downloadingUpdate, setDownloadingUpdate] = useState(false)
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null)
  const [downloadedVersion, setDownloadedVersion] = useState<string | null>(null)
  const [installingUpdate, setInstallingUpdate] = useState(false)
  const [showAdvanced, setShowAdvanced] = useState(false)
  const sessions = useChatStore((s) => s.sessions)
  const clearAllSessions = useChatStore((s) => s.clearAllSessions)
  const effectiveProjectDirectory =
    settings.projectDefaultDirectoryMode === 'custom' && settings.projectDefaultDirectory.trim()
      ? settings.projectDefaultDirectory.trim()
      : settings.lastProjectDirectory.trim()

  const fontOptions = [
    { label: t('general.appearance.fontSystem'), value: '__default__' },
    {
      label: 'Inter',
      value:
        "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, 'Fira Sans', 'Droid Sans', 'Helvetica Neue', sans-serif"
    },
    {
      label: 'Segoe UI',
      value:
        "'Segoe UI', system-ui, -apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif"
    },
    {
      label: 'Noto Sans',
      value: "'Noto Sans', 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif"
    },
    {
      label: 'Source Sans 3',
      value: "'Source Sans 3', system-ui, -apple-system, 'Segoe UI', sans-serif"
    },
    {
      label: 'Monospace',
      value: "ui-monospace, 'SFMono-Regular', Menlo, Consolas, 'Liberation Mono', monospace"
    },
    {
      label: 'PingFang SC',
      value: "'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', system-ui, sans-serif"
    },
    {
      label: 'Microsoft YaHei',
      value: "'Microsoft YaHei', 'PingFang SC', 'Hiragino Sans GB', system-ui, sans-serif"
    }
  ]

  const clampFontSize = (value: number): number => Math.min(20, Math.max(12, value))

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
    if (!settings.autoUpdateEnabled) {
      return
    }

    void checkForUpdates()
  }, [checkForUpdates, settings.autoUpdateEnabled])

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

  const handleBackupSessions = useCallback(async () => {
    if (sessions.length === 0) {
      toast.info(t('general.data.noSessions'))
      return
    }
    const latestSessions = await Promise.all(sessions.map(exportSessionSnapshotFromDb))
    const json = JSON.stringify(latestSessions, null, 2)
    const blob = new Blob([json], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `ola-backup-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    URL.revokeObjectURL(url)
    toast.success(t('general.data.backupSuccess', { count: latestSessions.length }))
  }, [sessions, t])

  const handleImportSessions = useCallback(() => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.json'
    input.onchange = async () => {
      const file = input.files?.[0]
      if (!file) return
      try {
        const text = await file.text()
        const data = JSON.parse(text)
        const list = Array.isArray(data) ? data : [data]
        const store = useChatStore.getState()
        let imported = 0
        for (const session of list) {
          if (session && session.id && Array.isArray(session.messages)) {
            const exists = store.sessions.some((s) => s.id === session.id)
            if (exists) continue
            store.restoreSession(session)
            imported++
          }
        }
        if (imported > 0) {
          toast.success(t('general.data.importSuccess', { count: imported }))
        } else {
          toast.info(t('general.data.importNone'))
        }
      } catch (err) {
        toast.error(
          t('general.data.importFailed', {
            error: err instanceof Error ? err.message : String(err)
          })
        )
      }
    }
    input.click()
  }, [t])

  const handleClearAllSessions = useCallback(async () => {
    const total = useChatStore.getState().sessions.length
    if (total === 0) {
      toast.info(t('general.data.noSessions'))
      return
    }
    const ok = await confirm({
      title: t('general.data.clearConfirm', { count: total }),
      variant: 'destructive'
    })
    if (!ok) return
    clearAllSessions()
    toast.success(t('general.data.cleared', { count: total }))
  }, [clearAllSessions, t])

  const handlePickProjectDefaultDirectory = useCallback(async () => {
    const result = (await ipcClient.invoke(IPC.FS_SELECT_FOLDER, {
      defaultPath: effectiveProjectDirectory || undefined
    })) as { canceled?: boolean; path?: string }
    if (result.canceled || !result.path) return
    settings.updateSettings({
      projectDefaultDirectoryMode: 'custom',
      projectDefaultDirectory: result.path,
      lastProjectDirectory: result.path
    })
  }, [effectiveProjectDirectory, settings])

  return (
    <div className={SETTINGS_PANEL_CLASS}>
      <SettingsPageHeader title={t('general.title')} description={t('general.subtitle')} />

      <section className="space-y-3 rounded-lg border border-border/60 bg-muted/30 p-4">
        <div className="flex flex-col gap-1 text-sm">
          <span className="font-medium">{t('general.update.status')}</span>
          <span className="text-xs text-muted-foreground">
            {t('general.update.currentVersion', { version: currentVersion })}
            {latestVersion && (
              <> · {t('general.update.latestVersion', { version: latestVersion })}</>
            )}
          </span>
        </div>
        <div className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-background/70 px-3 py-2">
          <div>
            <label htmlFor="settings-auto-update" className="text-sm font-medium">
              {t('general.autoUpdate')}
            </label>
            <p
              id="settings-auto-update-description"
              className="text-[0.8125rem] text-muted-foreground"
            >
              {t('general.autoUpdateDesc')}
            </p>
          </div>
          <Switch
            id="settings-auto-update"
            aria-describedby="settings-auto-update-description"
            checked={settings.autoUpdateEnabled}
            onCheckedChange={(checked) => settings.updateSettings({ autoUpdateEnabled: checked })}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            className="h-8 text-sm"
            onClick={() => void checkForUpdates()}
            disabled={checkingUpdate}
          >
            {checkingUpdate && <Loader2 className="mr-1 size-3 animate-spin" />}
            {checkingUpdate ? t('general.update.checking') : t('general.update.checkForUpdates')}
          </Button>
          {updateAvailable && !downloadedVersion && (
            <Button
              size="sm"
              className="h-8 text-sm"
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
              className="h-8 text-sm"
              onClick={() => void handleInstallDownloadedUpdate()}
              disabled={installingUpdate}
            >
              {installingUpdate && <Loader2 className="mr-1 size-3 animate-spin" />}
              {installingUpdate ? t('general.update.installing') : t('general.update.installNow')}
            </Button>
          )}
        </div>
        {updateError && (
          <p className="text-[0.8125rem] text-destructive">
            {t('general.update.failedToCheck', { error: updateError })}
          </p>
        )}
        {!updateError && !updateAvailable && latestVersion && !checkingUpdate && (
          <p className="rounded-md bg-emerald-500/10 px-3 py-2 text-[0.8125rem] text-emerald-500">
            {t('general.update.upToDate')}
          </p>
        )}
        {updateAvailable && !downloadingUpdate && !downloadedVersion && (
          <p className="rounded-md bg-amber-500/10 px-3 py-2 text-[0.8125rem] text-amber-500">
            {t('general.update.newVersionAvailable', { version: latestVersion })}
          </p>
        )}
        {downloadingUpdate && (
          <p className="rounded-md bg-amber-500/10 px-3 py-2 text-[0.8125rem] text-amber-500">
            {typeof downloadProgress === 'number'
              ? t('general.update.downloadingWithProgress', {
                  progress: Math.round(downloadProgress)
                })
              : t('general.update.downloading')}
          </p>
        )}
        {downloadedVersion && (
          <p className="rounded-md bg-emerald-500/10 px-3 py-2 text-[0.8125rem] text-emerald-500">
            {t('general.update.downloadedReady', { version: downloadedVersion })}
          </p>
        )}
      </section>

      <GlobalThemePanel />

      <section className="space-y-3">
        <div>
          <label htmlFor="settings-project-directory" className="text-sm font-medium">
            {t('general.projectDefaultDirectory.title')}
          </label>
          <p className="text-[0.8125rem] text-muted-foreground">
            {t('general.projectDefaultDirectory.desc')}
          </p>
        </div>
        <div className="flex items-center justify-between max-w-lg">
          <div>
            <label htmlFor="settings-project-directory-custom" className="text-sm font-medium">
              {t('general.projectDefaultDirectory.useCustom')}
            </label>
            <p
              id="settings-project-directory-custom-description"
              className="text-[0.8125rem] text-muted-foreground"
            >
              {t('general.projectDefaultDirectory.useCustomDesc')}
            </p>
          </div>
          <Switch
            id="settings-project-directory-custom"
            aria-describedby="settings-project-directory-custom-description"
            checked={settings.projectDefaultDirectoryMode === 'custom'}
            onCheckedChange={(checked) =>
              settings.updateSettings({
                projectDefaultDirectoryMode: checked ? 'custom' : 'last-used'
              })
            }
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            id="settings-project-directory"
            type="text"
            value={settings.projectDefaultDirectory}
            onChange={(e) => settings.updateSettings({ projectDefaultDirectory: e.target.value })}
            onBlur={() => {
              const next = settings.projectDefaultDirectory.trim()
              settings.updateSettings({
                projectDefaultDirectory: next,
                projectDefaultDirectoryMode: next ? 'custom' : 'last-used'
              })
            }}
            placeholder="D:\\code"
            className="max-w-lg text-sm"
            disabled={settings.projectDefaultDirectoryMode !== 'custom'}
          />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 text-sm"
            onClick={() => void handlePickProjectDefaultDirectory()}
            disabled={settings.projectDefaultDirectoryMode !== 'custom'}
          >
            {t('general.projectDefaultDirectory.pickDirectory')}
          </Button>
        </div>
        <p className="text-[0.8125rem] text-muted-foreground break-all">
          {t('general.projectDefaultDirectory.effective', {
            path:
              effectiveProjectDirectory || t('general.projectDefaultDirectory.effectiveFallback')
          })}
        </p>
      </section>

      {/* Appearance */}
      <section className="space-y-4">
        <div>
          <h3 className="text-sm font-medium">{t('general.appearance.title')}</h3>
          <p className="text-[0.8125rem] text-muted-foreground">
            {t('general.appearance.subtitle')}
          </p>
        </div>

        <div className="space-y-2">
          <div>
            <span id="settings-background-label" className="text-sm font-medium">
              {t('general.appearance.background')}
            </span>
            <p
              id="settings-background-description"
              className="text-[0.8125rem] text-muted-foreground"
            >
              {t('general.appearance.backgroundDesc')}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="color"
              aria-labelledby="settings-background-label"
              aria-describedby="settings-background-description"
              value={settings.backgroundColor || '#111111'}
              onChange={(e) => settings.updateSettings({ backgroundColor: e.target.value })}
              className="h-8 w-12 cursor-pointer p-1"
            />
            <Input
              type="text"
              aria-labelledby="settings-background-label"
              aria-describedby="settings-background-description"
              value={settings.backgroundColor}
              onChange={(e) => settings.updateSettings({ backgroundColor: e.target.value.trim() })}
              placeholder={t('general.appearance.backgroundPlaceholder')}
              className="max-w-40 text-sm"
            />
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8 text-sm"
              onClick={() => settings.updateSettings({ backgroundColor: '' })}
            >
              {t('general.appearance.reset')}
            </Button>
          </div>
        </div>

        <div className="space-y-2">
          <div>
            <label htmlFor="settings-font-family" className="text-sm font-medium">
              {t('general.appearance.font')}
            </label>
            <p
              id="settings-font-family-description"
              className="text-[0.8125rem] text-muted-foreground"
            >
              {t('general.appearance.fontDesc')}
            </p>
          </div>
          <Select
            value={settings.fontFamily || '__default__'}
            onValueChange={(value) =>
              settings.updateSettings({ fontFamily: value === '__default__' ? '' : value })
            }
          >
            <SelectTrigger
              id="settings-font-family"
              aria-describedby="settings-font-family-description"
              className="w-full max-w-80 text-sm"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {fontOptions.map((option) => (
                <SelectItem key={option.label} value={option.value} className="text-sm">
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between max-w-lg">
            <div>
              <label htmlFor="settings-font-size" className="text-sm font-medium">
                {t('general.appearance.fontSize')}
              </label>
              <p
                id="settings-font-size-description"
                className="text-[0.8125rem] text-muted-foreground"
              >
                {t('general.appearance.fontSizeDesc')}
              </p>
            </div>
            <span className="text-xs text-muted-foreground">{settings.fontSize}px</span>
          </div>
          <Slider
            aria-label={t('general.appearance.fontSize')}
            aria-describedby="settings-font-size-description"
            value={[settings.fontSize]}
            onValueChange={([value]) => settings.updateSettings({ fontSize: clampFontSize(value) })}
            min={12}
            max={20}
            step={1}
            className="max-w-lg"
          />
          <Input
            id="settings-font-size"
            aria-describedby="settings-font-size-description"
            type="number"
            min={12}
            max={20}
            value={settings.fontSize}
            onChange={(e) => {
              const next = clampFontSize(parseInt(e.target.value, 10) || 16)
              settings.updateSettings({ fontSize: next })
            }}
            className="max-w-32 text-sm"
          />
        </div>
      </section>

      <Separator />

      {/* Motion */}
      <section className="space-y-3">
        <div className="max-w-lg">
          <h2 id="settings-motion-level-label" className="text-sm font-medium">
            {t('general.motionLevel')}
          </h2>
          <p
            id="settings-motion-level-description"
            className="text-[0.8125rem] text-muted-foreground"
          >
            {t('general.motionLevelDesc')}
          </p>
        </div>
        <div
          id="settings-motion-level"
          className="grid max-w-2xl gap-2 sm:grid-cols-3"
          role="radiogroup"
          aria-labelledby="settings-motion-level-label"
          aria-describedby="settings-motion-level-description"
        >
          {MOTION_LEVELS.map((level) => {
            const active = settings.motionLevel === level
            return (
              <button
                key={level}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => settings.updateSettings({ motionLevel: level })}
                className={`rounded-lg border px-3 py-2 text-left transition-colors ${
                  active
                    ? 'border-primary/50 bg-primary/10 text-foreground'
                    : 'border-border/60 bg-background/60 text-muted-foreground hover:bg-background'
                }`}
              >
                <div className="text-sm font-medium">
                  {t(`general.motionLevels.${level}.label`)}
                </div>
                <div className="mt-1 text-[0.8125rem] text-muted-foreground">
                  {t(`general.motionLevels.${level}.desc`)}
                </div>
              </button>
            )
          })}
        </div>
        <div className="max-w-2xl space-y-3 rounded-xl border border-border/60 bg-muted/20 p-4">
          <div>
            <h3 className="text-sm font-medium">{t('general.liveOutputAnimation.title')}</h3>
            <p className="text-[0.8125rem] text-muted-foreground">
              {t('general.liveOutputAnimation.desc')}
            </p>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {(['agile', 'elegant'] as const).map((style) => {
              const active = settings.liveOutputAnimationStyle === style
              return (
                <button
                  key={style}
                  type="button"
                  onClick={() => settings.updateSettings({ liveOutputAnimationStyle: style })}
                  className={`rounded-lg border px-3 py-2 text-left transition-colors ${
                    active
                      ? 'border-primary/50 bg-primary/10 text-foreground'
                      : 'border-border/60 bg-background/60 text-muted-foreground hover:bg-background'
                  }`}
                >
                  <div className="text-sm font-medium">
                    {t(`general.liveOutputAnimation.options.${style}.label`)}
                  </div>
                  <div className="mt-1 text-[0.8125rem] text-muted-foreground">
                    {t(`general.liveOutputAnimation.options.${style}.desc`)}
                  </div>
                </button>
              )
            })}
          </div>
          <div className="rounded-lg border border-border/60 bg-background/70 px-3 py-3">
            <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
              <Sparkles className="size-3.5 text-primary/80" />
              <span>{t('general.liveOutputAnimation.preview')}</span>
            </div>
            <div className="text-sm text-foreground">
              <span
                className={`${getLiveOutputSurfaceClass(settings.liveOutputAnimationStyle)} inline-block max-w-full whitespace-pre-wrap break-words leading-relaxed`}
              >
                {t('general.liveOutputAnimation.previewText')}
              </span>
              <span className={getLiveOutputCursorClass(settings.liveOutputAnimationStyle)} />
            </div>
            <div className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
              <span className="flex gap-1">
                <span
                  className={getLiveOutputDotClass(settings.liveOutputAnimationStyle)}
                  style={{ animationDelay: '0ms' }}
                />
                <span
                  className={getLiveOutputDotClass(settings.liveOutputAnimationStyle)}
                  style={{ animationDelay: '150ms' }}
                />
                <span
                  className={getLiveOutputDotClass(settings.liveOutputAnimationStyle)}
                  style={{ animationDelay: '300ms' }}
                />
              </span>
              <span>{t('general.liveOutputAnimation.previewStatus')}</span>
            </div>
          </div>
        </div>
      </section>

      <Separator />

      {/* Toolbar Default Collapse */}
      <section className="space-y-3">
        <div className="flex items-center justify-between max-w-lg">
          <div>
            <label htmlFor="settings-toolbar-collapsed" className="text-sm font-medium">
              {t('general.toolbarCollapsedByDefault')}
            </label>
            <p
              id="settings-toolbar-collapsed-description"
              className="text-[0.8125rem] text-muted-foreground"
            >
              {t('general.toolbarCollapsedByDefaultDesc')}
            </p>
          </div>
          <Switch
            id="settings-toolbar-collapsed"
            aria-describedby="settings-toolbar-collapsed-description"
            checked={settings.toolbarCollapsedByDefault}
            onCheckedChange={(checked) =>
              settings.updateSettings({ toolbarCollapsedByDefault: checked })
            }
          />
        </div>
        <div className="flex items-center justify-between max-w-lg">
          <div>
            <label htmlFor="settings-runs-collapsed" className="text-sm font-medium">
              {t('general.collapseExecutionRunsByDefault')}
            </label>
            <p
              id="settings-runs-collapsed-description"
              className="text-[0.8125rem] text-muted-foreground"
            >
              {t('general.collapseExecutionRunsByDefaultDesc')}
            </p>
          </div>
          <Switch
            id="settings-runs-collapsed"
            aria-describedby="settings-runs-collapsed-description"
            checked={settings.collapseExecutionRunsByDefault}
            onCheckedChange={(checked) =>
              settings.updateSettings({ collapseExecutionRunsByDefault: checked })
            }
          />
        </div>
        <div className="flex items-center justify-between max-w-lg">
          <div>
            <label htmlFor="settings-tool-density" className="text-sm font-medium">
              {t('general.toolExecutionDensity')}
            </label>
            <p
              id="settings-tool-density-description"
              className="text-[0.8125rem] text-muted-foreground"
            >
              {t('general.toolExecutionDensityDesc')}
            </p>
          </div>
          <Select
            value={settings.toolExecutionDensity}
            onValueChange={(value) =>
              settings.updateSettings({
                toolExecutionDensity: value as typeof settings.toolExecutionDensity
              })
            }
          >
            <SelectTrigger
              id="settings-tool-density"
              aria-describedby="settings-tool-density-description"
              className="w-32 text-sm"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="compact" className="text-sm">
                {t('general.toolExecutionDensityCompact')}
              </SelectItem>
              <SelectItem value="balanced" className="text-sm">
                {t('general.toolExecutionDensityBalanced')}
              </SelectItem>
              <SelectItem value="verbose" className="text-sm">
                {t('general.toolExecutionDensityVerbose')}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
      </section>

      <Separator />

      {/* Language */}
      <section className="space-y-3">
        <div>
          <label htmlFor="settings-language" className="text-sm font-medium">
            {t('general.language')}
          </label>
          <p id="settings-language-description" className="text-[0.8125rem] text-muted-foreground">
            {t('general.languageDesc')}
          </p>
        </div>
        <Select
          value={settings.language}
          onValueChange={(v) =>
            settings.updateSettings({ language: v as typeof settings.language })
          }
        >
          <SelectTrigger
            id="settings-language"
            aria-describedby="settings-language-description"
            className="w-full max-w-60 text-sm"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {LANGUAGE_OPTIONS.map((option) => (
              <SelectItem key={option.value} value={option.value} className="text-sm">
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </section>

      <Separator />

      {/* Data Management */}
      <section className="space-y-4 rounded-xl border border-border/60 bg-muted/15 p-4">
        <div>
          <h3 className="text-[0.9375rem] font-semibold">{t('general.data.title')}</h3>
          <p className="text-[0.8125rem] text-muted-foreground">{t('general.data.subtitle')}</p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-lg border border-border/60 bg-background/70 p-4">
            <div className="flex items-center gap-2 text-sm font-medium">
              <HardDriveDownload className="size-4 text-primary" />
              {t('general.data.backupTitle')}
            </div>
            <p className="mt-1 text-[0.8125rem] text-muted-foreground">
              {t('general.data.backupDesc')}
            </p>
            <Button
              className="mt-3 h-8 text-sm"
              size="sm"
              variant="outline"
              disabled={sessions.length === 0}
              onClick={handleBackupSessions}
            >
              {t('general.data.backupAction')}
            </Button>
          </div>
          <div className="rounded-lg border border-border/60 bg-background/70 p-4">
            <div className="flex items-center gap-2 text-sm font-medium">
              <HardDriveUpload className="size-4 text-primary" />
              {t('general.data.importTitle')}
            </div>
            <p className="mt-1 text-[0.8125rem] text-muted-foreground">
              {t('general.data.importDesc')}
            </p>
            <Button className="mt-3 h-8 text-sm" size="sm" onClick={handleImportSessions}>
              {t('general.data.importAction')}
            </Button>
          </div>
          <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-4 sm:col-span-2">
            <div className="flex items-center gap-2 text-sm font-medium text-destructive">
              <Trash2 className="size-4" />
              {t('general.data.clearTitle')}
            </div>
            <p className="mt-1 text-[0.8125rem] text-muted-foreground">
              {t('general.data.clearDesc')}
            </p>
            <Button
              className="mt-3 h-8 text-sm"
              size="sm"
              variant="destructive"
              onClick={() => void handleClearAllSessions()}
              disabled={sessions.length === 0}
            >
              {t('general.data.clearAction')}
            </Button>
          </div>
        </div>
      </section>

      <Separator />

      <div className="space-y-4">
        <button
          type="button"
          aria-expanded={showAdvanced}
          onClick={() => setShowAdvanced((prev) => !prev)}
          className="flex w-full items-center justify-between rounded-lg border border-border/60 bg-muted/20 px-3.5 py-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground"
        >
          <span>
            {t('general.advancedToggle', {
              defaultValue: 'Advanced settings (context compression, limits, feature flags)'
            })}
          </span>
          <ChevronDown
            className={`size-4 transition-transform duration-150 ${showAdvanced ? 'rotate-180' : ''}`}
          />
        </button>

        {showAdvanced ? <AdvancedSettingsPanel embedded /> : null}
      </div>

      <Separator />

      {/* Reset */}
      <section>
        <Button
          variant="outline"
          size="sm"
          className="text-sm text-muted-foreground"
          onClick={async () => {
            const ok = await confirm({ title: t('general.resetConfirm'), variant: 'destructive' })
            if (!ok) return
            const currentKey = settings.apiKey
            settings.updateSettings({
              provider: 'anthropic',
              baseUrl: '',
              model: 'claude-sonnet-4-20250514',
              fastModel: 'claude-3-5-haiku-20241022',
              maxTokens: 32000,
              temperature: 0.7,
              theme: DEFAULT_THEME_MODE,
              themePreset: DEFAULT_APP_THEME_PRESET,
              sshTerminalThemePreset: DEFAULT_SSH_TERMINAL_THEME_PRESET,
              shellExecutionEndpoint: DEFAULT_SHELL_EXECUTION_ENDPOINT,
              customShellExecutable: '',
              shellEnvironmentVariablesText: '',
              backgroundColor: '',
              fontFamily: '',
              fontSize: 16,
              motionLevel: DEFAULT_MOTION_LEVEL,
              liveOutputAnimationStyle: 'agile',
              toolbarCollapsedByDefault: false,
              collapseExecutionRunsByDefault: true,
              toolExecutionDensity: 'balanced',
              maxParallelToolCalls: DEFAULT_MAX_PARALLEL_TOOL_CALLS,
              maxConcurrentSubAgents: DEFAULT_MAX_CONCURRENT_SUB_AGENTS,
              autoUpdateEnabled: true,
              apiKey: currentKey
            })
            setTheme(DEFAULT_THEME_MODE)
            toast.success(t('general.resetDone'))
          }}
        >
          {t('general.resetDefault')}
        </Button>
      </section>
    </div>
  )
}

function SystemPanel(): React.JSX.Element {
  const { t } = useTranslation('settings')
  const settings = useSettingsStore()
  const platform = window.ola?.desktop?.platform ?? ''
  const [shellEnvironmentVariablesDraft, setShellEnvironmentVariablesDraft] = useState(
    settings.shellEnvironmentVariablesText
  )
  const invalidShellEnvironmentVariablesLine = useMemo(
    () => getInvalidShellEnvironmentVariablesLine(shellEnvironmentVariablesDraft),
    [shellEnvironmentVariablesDraft]
  )
  const handleShellEnvironmentVariablesChange = useCallback(
    (value: string) => {
      setShellEnvironmentVariablesDraft(value)
      if (getInvalidShellEnvironmentVariablesLine(value) === null) {
        settings.updateSettings({ shellEnvironmentVariablesText: value })
      }
    },
    [settings]
  )

  useEffect(() => {
    if (useSettingsStore.persist.hasHydrated()) return

    return useSettingsStore.persist.onFinishHydration(() => {
      setShellEnvironmentVariablesDraft(useSettingsStore.getState().shellEnvironmentVariablesText)
    })
  }, [])
  const shellOptions = getShellEndpointOptions(platform)
  const activeShellOption =
    shellOptions.find((option) => option.value === settings.shellExecutionEndpoint) ??
    shellOptions[0]
  const selectedShellEndpoint = activeShellOption.value
  const resolvedShell = resolveShellExecutable({
    endpoint: selectedShellEndpoint,
    customShellExecutable: settings.customShellExecutable,
    platform
  })

  return (
    <div className={SETTINGS_PANEL_CLASS}>
      <SettingsPageHeader title={t('system.title')} description={t('system.subtitle')} />

      <section className="space-y-4 rounded-xl border border-border/60 bg-muted/15 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <label htmlFor="settings-shell-endpoint" className="text-sm font-medium">
              {t('system.shell.endpoint.title')}
            </label>
            <p
              id="settings-shell-endpoint-description"
              className="text-[0.8125rem] text-muted-foreground"
            >
              {t('system.shell.endpoint.desc')}
            </p>
          </div>
          <Badge variant="secondary" className="text-xs">
            {t('system.platform', {
              platform:
                platform === 'win32'
                  ? 'Windows'
                  : platform === 'darwin'
                    ? 'macOS'
                    : platform === 'linux'
                      ? 'Linux'
                      : platform
            })}
          </Badge>
        </div>

        <div className="space-y-2">
          <Select
            value={selectedShellEndpoint}
            onValueChange={(value: ShellExecutionEndpoint) =>
              settings.updateSettings({ shellExecutionEndpoint: value })
            }
          >
            <SelectTrigger
              id="settings-shell-endpoint"
              aria-describedby="settings-shell-endpoint-description"
              className="w-full max-w-lg text-sm"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectLabel>{t('system.shell.endpoint.selectLabel')}</SelectLabel>
                {shellOptions.map((option) => (
                  <SelectItem key={option.value} value={option.value} className="text-sm">
                    {t(option.labelKey)}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          {activeShellOption ? (
            <p className="text-[0.8125rem] text-muted-foreground">{t(activeShellOption.descKey)}</p>
          ) : null}
        </div>

        {selectedShellEndpoint === 'custom' ? (
          <div className="space-y-2">
            <label htmlFor="settings-shell-custom-path" className="text-sm font-medium">
              {t('system.shell.customPath')}
            </label>
            <Input
              id="settings-shell-custom-path"
              value={settings.customShellExecutable}
              onChange={(event) =>
                settings.updateSettings({ customShellExecutable: event.target.value })
              }
              placeholder={
                platform === 'win32'
                  ? t('system.shell.customPlaceholderWindows')
                  : t('system.shell.customPlaceholderPosix')
              }
              className="max-w-lg font-mono text-sm"
            />
          </div>
        ) : null}

        <p className="rounded-lg border border-border/60 bg-background/70 px-3 py-2 text-[0.8125rem] text-muted-foreground break-all">
          {resolvedShell
            ? t('system.shell.resolvedShell', { shell: resolvedShell })
            : t('system.shell.resolvedAuto')}
        </p>

        <div className="space-y-2 rounded-lg border border-border/60 bg-background/60 p-3">
          <div>
            <label htmlFor="settings-shell-environment" className="text-sm font-medium">
              {t('system.shell.environment.title')}
            </label>
            <p
              id="settings-shell-environment-description"
              className="text-[0.8125rem] text-muted-foreground"
            >
              {t('system.shell.environment.desc')}
            </p>
          </div>
          <Textarea
            id="settings-shell-environment"
            aria-invalid={invalidShellEnvironmentVariablesLine !== null}
            aria-describedby={
              invalidShellEnvironmentVariablesLine !== null
                ? 'settings-shell-environment-description settings-shell-environment-error'
                : 'settings-shell-environment-description'
            }
            value={shellEnvironmentVariablesDraft}
            onChange={(event) => handleShellEnvironmentVariablesChange(event.target.value)}
            placeholder={t('system.shell.environment.placeholder')}
            rows={8}
            className={`max-w-lg font-mono text-sm leading-5 ${
              invalidShellEnvironmentVariablesLine !== null
                ? 'border-destructive focus-visible:ring-destructive'
                : ''
            }`}
          />
          <div className="space-y-1">
            <p className="text-[0.8125rem] text-muted-foreground">
              {t('system.shell.environment.formatHint')}
            </p>
            <p className="text-[0.8125rem] text-muted-foreground">
              {t('system.shell.environment.precedenceHint')}
            </p>
            <p className="text-[0.8125rem] text-muted-foreground">
              {t('system.shell.environment.newSessionHint')}
            </p>
            {invalidShellEnvironmentVariablesLine !== null ? (
              <p
                id="settings-shell-environment-error"
                className="text-[0.8125rem] text-destructive"
              >
                {t('system.shell.environment.validationError', {
                  line: invalidShellEnvironmentVariablesLine
                })}
              </p>
            ) : null}
          </div>
        </div>
      </section>

      <section className="space-y-3">
        <div>
          <label htmlFor="settings-system-proxy" className="text-sm font-medium">
            {t('general.systemProxy')}
          </label>
          <p
            id="settings-system-proxy-description"
            className="text-[0.8125rem] text-muted-foreground"
          >
            {t('general.systemProxyDesc')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            id="settings-system-proxy"
            aria-describedby="settings-system-proxy-description"
            type="text"
            value={settings.systemProxyUrl}
            onChange={(e) => settings.updateSettings({ systemProxyUrl: e.target.value })}
            placeholder="http://127.0.0.1:7890"
            className="max-w-lg text-sm"
          />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 text-sm"
            onClick={() => settings.updateSettings({ systemProxyUrl: '' })}
          >
            {t('general.appearance.reset')}
          </Button>
        </div>
      </section>
    </div>
  )
}

function MemoryPanel(): React.JSX.Element {
  const { t } = useTranslation('settings')
  const [memoryRootPath, setMemoryRootPath] = useState('')
  const [activeTab, setActiveTab] = useState<GlobalMemoryTabId>('soul')
  const [files, setFiles] = useState<Record<GlobalMemoryTabId, GlobalMemoryFileState>>(
    createInitialGlobalMemoryFiles
  )
  const [builtinSoulTemplates, setBuiltinSoulTemplates] = useState<
    BuiltinSoulTemplateWithContent[]
  >([])
  const [selectedBuiltinSoulId, setSelectedBuiltinSoulId] = useState(
    DEFAULT_BUILTIN_SOUL_TEMPLATE_ID
  )
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)

  const activeFile = files[activeTab]
  const selectedBuiltinSoulTemplate = useMemo(
    () =>
      builtinSoulTemplates.find((template) => template.id === selectedBuiltinSoulId) ??
      builtinSoulTemplates[0] ??
      null,
    [builtinSoulTemplates, selectedBuiltinSoulId]
  )
  const hasUnsavedChanges = activeFile.draftContent !== activeFile.savedContent
  const canSave = activeFile.missingFile || hasUnsavedChanges
  const getBuiltinSoulTemplateName = useCallback(
    (template: BuiltinSoulTemplateWithContent): string =>
      t(`builtinSouls.templates.${template.id}.name`, {
        ns: 'common',
        defaultValue: template.name
      }),
    [t]
  )
  const getBuiltinSoulTemplateDescription = useCallback(
    (template: BuiltinSoulTemplateWithContent): string =>
      t(`builtinSouls.templates.${template.id}.description`, {
        ns: 'common',
        defaultValue: template.description
      }),
    [t]
  )
  const getBuiltinSoulCategoryLabel = useCallback(
    (category: string): string =>
      t(`builtinSouls.categories.${getSoulLabelTranslationKey(category)}`, {
        ns: 'common',
        defaultValue: category
      }),
    [t]
  )
  const getBuiltinSoulTagLabel = useCallback(
    (tag: string): string =>
      t(`builtinSouls.tags.${getSoulLabelTranslationKey(tag)}`, {
        ns: 'common',
        defaultValue: tag
      }),
    [t]
  )

  const loadBuiltinSoulTemplates = async (): Promise<BuiltinSoulTemplateWithContent[]> => {
    const result = (await ipcClient.invoke(IPC.SOULS_BUILTIN_LIST)) as {
      templates?: BuiltinSoulTemplateWithContent[]
      error?: string
    }
    const templates = Array.isArray(result.templates)
      ? result.templates.filter((template) => template.content.trim())
      : []

    if (result.error) {
      throw new Error(result.error)
    }

    setBuiltinSoulTemplates(templates)
    setSelectedBuiltinSoulId((current) => {
      if (templates.some((template) => template.id === current)) return current
      return templates[0]?.id ?? DEFAULT_BUILTIN_SOUL_TEMPLATE_ID
    })
    return templates
  }

  const loadGlobalMemoryFiles = async (): Promise<void> => {
    setLoading(true)
    try {
      let builtinTemplates: BuiltinSoulTemplateWithContent[] = []
      try {
        builtinTemplates = await loadBuiltinSoulTemplates()
      } catch (error) {
        console.error('[memory] failed to load builtin SOUL templates', error)
        setBuiltinSoulTemplates([])
      }
      const defaultSoulContent =
        builtinTemplates[0]?.content ?? DEFAULT_GLOBAL_MEMORY_TEMPLATES.soul
      const rootPath = await resolveGlobalMemoryHomePath(
        ipcClient,
        useWorkspaceStore.getState().activeWorkspaceId
      )
      if (!rootPath) {
        toast.error(t('memory.resolvePathFailed'))
        setMemoryRootPath('')
        return
      }

      const today = new Date().toISOString().slice(0, 10)
      const descriptors = {
        soul: { filename: 'SOUL.md', path: joinFsPath(rootPath, 'SOUL.md') },
        user: { filename: 'USER.md', path: joinFsPath(rootPath, 'USER.md') },
        memory: { filename: 'MEMORY.md', path: joinFsPath(rootPath, 'MEMORY.md') },
        daily: {
          filename: `memory/${today}.md`,
          path: joinFsPath(rootPath, 'memory', `${today}.md`)
        }
      } as const

      setMemoryRootPath(rootPath)

      const nextEntries = await Promise.all(
        (Object.keys(descriptors) as GlobalMemoryTabId[]).map(async (id) => {
          const descriptor = descriptors[id]
          const { content, error } = await readTextFile(ipcClient, descriptor.path)

          if (error && !isMissingFileError(error)) {
            throw new Error(`${descriptor.filename}: ${error}`)
          }

          const normalized =
            error && isMissingFileError(error)
              ? id === 'soul'
                ? defaultSoulContent
                : DEFAULT_GLOBAL_MEMORY_TEMPLATES[id]
              : (content ?? '')

          return [
            id,
            {
              ...GLOBAL_MEMORY_FILE_META[id],
              filename: descriptor.filename,
              path: descriptor.path,
              savedContent: normalized,
              draftContent: normalized,
              missingFile: Boolean(error && isMissingFileError(error)),
              lastSavedAt: null
            }
          ] as const
        })
      )

      setFiles((prev) => {
        const updated = { ...prev }
        for (const [id, entry] of nextEntries) {
          updated[id] = {
            ...entry,
            lastSavedAt: prev[id].lastSavedAt
          }
        }
        return updated
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      toast.error(t('memory.loadFailed', { error: message }))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadGlobalMemoryFiles()
    // Only auto-load once when the panel mounts.
  }, [])

  const updateDraft = useCallback(
    (value: string) => {
      setFiles((prev) => ({
        ...prev,
        [activeTab]: {
          ...prev[activeTab],
          draftContent: value
        }
      }))
    },
    [activeTab]
  )

  const handleReset = useCallback(() => {
    setFiles((prev) => ({
      ...prev,
      [activeTab]: {
        ...prev[activeTab],
        draftContent: prev[activeTab].savedContent
      }
    }))
  }, [activeTab])

  const handleSave = useCallback(async () => {
    if (!activeFile.path) {
      toast.error(t('memory.resolvePathFailed'))
      return
    }

    setSaving(true)
    try {
      const result = await ipcClient.invoke(IPC.FS_WRITE_FILE, {
        path: activeFile.path,
        content: activeFile.draftContent
      })
      const error = getIpcError(result)
      if (error) {
        toast.error(t('memory.saveFailed', { file: activeFile.filename, error }))
        return
      }

      setFiles((prev) => ({
        ...prev,
        [activeTab]: {
          ...prev[activeTab],
          savedContent: prev[activeTab].draftContent,
          missingFile: false,
          lastSavedAt: Date.now()
        }
      }))
      toast.success(t('memory.saved', { file: activeFile.filename }))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      toast.error(t('memory.saveFailed', { file: activeFile.filename, error: message }))
    } finally {
      setSaving(false)
    }
  }, [activeFile.draftContent, activeFile.filename, activeFile.path, activeTab, t])

  const handleLoadBuiltinSoulTemplate = useCallback(() => {
    if (!selectedBuiltinSoulTemplate) {
      toast.error(t('memory.builtin.missingTemplate'))
      return
    }

    const templateName = getBuiltinSoulTemplateName(selectedBuiltinSoulTemplate)
    setActiveTab('soul')
    setFiles((prev) => ({
      ...prev,
      soul: {
        ...prev.soul,
        draftContent: selectedBuiltinSoulTemplate.content
      }
    }))
    toast.success(t('memory.builtin.loaded', { name: templateName }))
  }, [getBuiltinSoulTemplateName, selectedBuiltinSoulTemplate, t])

  const handleOverwriteBuiltinSoulTemplate = useCallback(async (): Promise<void> => {
    if (!selectedBuiltinSoulTemplate) {
      toast.error(t('memory.builtin.missingTemplate'))
      return
    }

    const soulFile = files.soul
    if (!soulFile.path) {
      toast.error(t('memory.resolvePathFailed'))
      return
    }

    const templateName = getBuiltinSoulTemplateName(selectedBuiltinSoulTemplate)
    const ok = await confirm({
      title: t('memory.builtin.confirmTitle'),
      description: t('memory.builtin.confirmDescription', {
        name: templateName,
        path: soulFile.path
      }),
      confirmLabel: t('memory.builtin.confirmAction'),
      variant: 'destructive'
    })
    if (!ok) return

    setActiveTab('soul')
    setSaving(true)
    try {
      const result = await ipcClient.invoke(IPC.FS_WRITE_FILE, {
        path: soulFile.path,
        content: selectedBuiltinSoulTemplate.content
      })
      const error = getIpcError(result)
      if (error) {
        toast.error(t('memory.saveFailed', { file: soulFile.filename, error }))
        return
      }

      setFiles((prev) => ({
        ...prev,
        soul: {
          ...prev.soul,
          savedContent: selectedBuiltinSoulTemplate.content,
          draftContent: selectedBuiltinSoulTemplate.content,
          missingFile: false,
          lastSavedAt: Date.now()
        }
      }))
      toast.success(t('memory.builtin.overwriteSaved', { name: templateName }))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      toast.error(t('memory.saveFailed', { file: soulFile.filename, error: message }))
    } finally {
      setSaving(false)
    }
  }, [files.soul, getBuiltinSoulTemplateName, selectedBuiltinSoulTemplate, t])

  return (
    <div className={SETTINGS_PANEL_CLASS}>
      <SettingsPageHeader title={t('memory.title')} description={t('memory.subtitle')} />

      <section className="space-y-3 rounded-lg border border-border/60 bg-muted/20 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-1">
            <p className="text-sm font-medium">{t('memory.rootPathLabel')}</p>
            <p className="break-all text-[0.8125rem] text-muted-foreground">
              {memoryRootPath || t('memory.pathUnavailable')}
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="h-8 text-sm"
            onClick={() => void loadGlobalMemoryFiles()}
            disabled={loading || saving}
          >
            <RefreshCw className={`mr-1.5 size-3.5 ${loading ? 'animate-spin' : ''}`} />
            {t('memory.reloadAction')}
          </Button>
        </div>
        <p className="text-[0.8125rem] text-muted-foreground">{t('memory.effectiveHint')}</p>
      </section>

      <section className="space-y-4">
        <div className="flex flex-wrap items-center gap-1 border-b border-border/50 pb-2">
          {(Object.keys(files) as GlobalMemoryTabId[]).map((id) => {
            const entry = files[id]
            const isActive = activeTab === id
            return (
              <button
                key={id}
                type="button"
                aria-pressed={isActive}
                className={`min-h-8 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring ${
                  isActive
                    ? 'bg-foreground/8 text-foreground'
                    : 'text-muted-foreground hover:bg-foreground/5 hover:text-foreground'
                }`}
                onClick={() => setActiveTab(id)}
              >
                {t(entry.titleKey)}
              </button>
            )
          })}
        </div>

        {activeTab === 'soul' ? (
          <div className="space-y-3 rounded-lg border border-border/60 bg-muted/20 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <p className="flex items-center gap-2 text-sm font-medium">
                  <Wand2 className="size-4 text-primary" />
                  {t('memory.builtin.title')}
                </p>
                <p className="text-[0.8125rem] text-muted-foreground">
                  {t('memory.builtin.subtitle')}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 text-sm"
                  onClick={handleLoadBuiltinSoulTemplate}
                  disabled={loading || saving || !selectedBuiltinSoulTemplate}
                >
                  {t('memory.builtin.loadAction')}
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  className="h-8 text-sm"
                  onClick={() => void handleOverwriteBuiltinSoulTemplate()}
                  disabled={loading || saving || !selectedBuiltinSoulTemplate}
                >
                  {t('memory.builtin.overwriteAction')}
                </Button>
              </div>
            </div>

            {builtinSoulTemplates.length > 0 ? (
              <div className="grid gap-3 lg:grid-cols-[minmax(220px,320px)_1fr]">
                <div className="space-y-2">
                  <label className="text-sm font-medium">{t('memory.builtin.selectLabel')}</label>
                  <Select value={selectedBuiltinSoulId} onValueChange={setSelectedBuiltinSoulId}>
                    <SelectTrigger className="h-9 w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {builtinSoulTemplates.map((template) => (
                        <SelectItem key={template.id} value={template.id}>
                          {getBuiltinSoulTemplateName(template)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {selectedBuiltinSoulTemplate ? (
                    <div className="flex flex-wrap gap-1.5">
                      <Badge variant="outline" className="text-xs">
                        {getBuiltinSoulCategoryLabel(selectedBuiltinSoulTemplate.category)}
                      </Badge>
                      {selectedBuiltinSoulTemplate.tags.map((tag) => (
                        <Badge key={tag} variant="secondary" className="text-xs">
                          {getBuiltinSoulTagLabel(tag)}
                        </Badge>
                      ))}
                    </div>
                  ) : null}
                </div>

                {selectedBuiltinSoulTemplate ? (
                  <div className="min-w-0 space-y-2 rounded-md border bg-background/70 p-3">
                    <div className="space-y-1">
                      <p className="text-sm font-semibold">
                        {getBuiltinSoulTemplateName(selectedBuiltinSoulTemplate)}
                      </p>
                      <p className="text-[0.8125rem] text-muted-foreground">
                        {getBuiltinSoulTemplateDescription(selectedBuiltinSoulTemplate)}
                      </p>
                    </div>
                    <pre className="max-h-36 overflow-y-auto whitespace-pre-wrap break-all rounded-md bg-muted/40 p-2 font-mono text-[0.8125rem] leading-5 text-muted-foreground">
                      {selectedBuiltinSoulTemplate.content.slice(0, 1800)}
                      {selectedBuiltinSoulTemplate.content.length > 1800 ? '\n...' : ''}
                    </pre>
                  </div>
                ) : null}
              </div>
            ) : (
              <p className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[0.8125rem] text-amber-600 dark:text-amber-400">
                {t('memory.builtin.unavailable')}
              </p>
            )}
          </div>
        ) : null}

        <div className="rounded-lg border border-border/60 bg-background/60 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <label className="text-sm font-medium">{t(activeFile.titleKey)}</label>
              <p className="text-[0.8125rem] text-muted-foreground">
                {t(activeFile.descriptionKey)}
              </p>
              <p className="break-all text-xs text-muted-foreground">
                {activeFile.path || t('memory.pathUnavailable')}
              </p>
            </div>
            <span className="text-[0.8125rem] text-muted-foreground">
              {hasUnsavedChanges
                ? t('memory.unsavedChanges')
                : activeFile.lastSavedAt
                  ? t('memory.lastSavedAt', {
                      time: new Date(activeFile.lastSavedAt).toLocaleString()
                    })
                  : t('memory.upToDate')}
            </span>
          </div>

          {activeFile.missingFile && (
            <p className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[0.8125rem] text-amber-600 dark:text-amber-400">
              {t('memory.missingFileHint', { file: activeFile.filename })}
            </p>
          )}

          <Textarea
            value={activeFile.draftContent}
            onChange={(e) => updateDraft(e.target.value)}
            placeholder={t('memory.editorPlaceholder', {
              file: activeFile.filename || t(activeFile.titleKey)
            })}
            rows={20}
            className="min-h-[420px] font-mono text-sm leading-5"
          />
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              className="h-8 text-sm"
              onClick={() => void handleSave()}
              disabled={saving || loading || !canSave}
            >
              {saving ? (
                <Loader2 className="mr-1.5 size-3.5 animate-spin" />
              ) : (
                <Save className="mr-1.5 size-3.5" />
              )}
              {saving ? t('memory.savingAction') : t('memory.saveAction')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-8 text-sm"
              onClick={handleReset}
              disabled={saving || loading || !hasUnsavedChanges}
            >
              {t('memory.resetAction')}
            </Button>
          </div>
        </div>
      </section>
      <AutoMemoryPanel variant="global" />
    </div>
  )
}

// ─── Model Configuration Panel ───

export function AnalyticsPanel(): React.JSX.Element {
  const { t, i18n } = useTranslation('settings')
  const activeWorkspaceId = useWorkspaceStore((state) => state.activeWorkspaceId)
  const [rangeDays, setRangeDays] = useState<1 | 7 | 30>(7)
  const [loading, setLoading] = useState(true)
  const [selectedProviderId, setSelectedProviderId] = useState<string>('__all__')
  const [selectedModelId, setSelectedModelId] = useState<string>('__all__')
  const [selectedSourceKind, setSelectedSourceKind] = useState<string>('__all__')
  const [overview, setOverview] = useState<Awaited<ReturnType<typeof getUsageOverview>> | null>(
    null
  )
  const [timeline, setTimeline] = useState<Record<string, unknown>[]>([])
  const [daily, setDaily] = useState<Record<string, unknown>[]>([])
  const [models, setModels] = useState<Record<string, unknown>[]>([])
  const [providers, setProviders] = useState<Record<string, unknown>[]>([])
  const [details, setDetails] = useState<Record<string, unknown>[]>([])
  const [clearing, setClearing] = useState(false)

  const providerOptions = useMemo(
    () =>
      useProviderStore
        .getState()
        .providers.filter((provider) => provider.enabled)
        .map((provider) => ({ id: provider.id, name: provider.name })),
    []
  )
  const modelOptions = useMemo(
    () =>
      useProviderStore.getState().providers.flatMap((provider) =>
        provider.models.map((model) => ({
          id: model.id,
          name: model.name,
          providerId: provider.id
        }))
      ),
    []
  )
  const sourceOptions = ['chat', 'agent', 'cron', 'plugin', 'draw', 'translate', 'team']
  const timelineBucket: UsageTimelineBucket = rangeDays === 1 ? 'hour' : 'day'
  const hasAnalyticsFilter =
    selectedProviderId !== '__all__' ||
    selectedModelId !== '__all__' ||
    selectedSourceKind !== '__all__'
  const useActivityAnalytics = rangeDays !== 1 && !hasAnalyticsFilter

  const query = useMemo(() => {
    const to = Date.now()
    const fromDate = new Date(to)

    if (rangeDays === 1) {
      fromDate.setMinutes(0, 0, 0)
      fromDate.setHours(fromDate.getHours() - 23)
    } else {
      fromDate.setHours(0, 0, 0, 0)
      fromDate.setDate(fromDate.getDate() - (rangeDays - 1))
    }

    return {
      from: fromDate.getTime(),
      to,
      workspaceId: activeWorkspaceId,
      limit: 50,
      offset: 0,
      providerId: selectedProviderId === '__all__' ? null : selectedProviderId,
      modelId: selectedModelId === '__all__' ? null : selectedModelId,
      sourceKind: selectedSourceKind === '__all__' ? null : selectedSourceKind
    }
  }, [activeWorkspaceId, rangeDays, selectedModelId, selectedProviderId, selectedSourceKind])

  const loadAnalytics = useCallback(
    async (signal?: { cancelled: boolean }): Promise<void> => {
      setLoading(true)
      try {
        if (useActivityAnalytics) {
          const [nextOverview, nextDaily, nextModels, nextProviders, nextDetails] =
            await Promise.all([
              getUsageActivityOverview(query),
              getUsageActivityDaily(query),
              getUsageActivityByModel(query),
              getUsageActivityByProvider(query),
              listUsageEvents(query)
            ])
          if (signal?.cancelled) return
          setOverview(nextOverview)
          setTimeline(nextDaily.map((row) => ({ ...row, bucket_label: row.day })))
          setDaily(nextDaily)
          setModels(nextModels)
          setProviders(nextProviders)
          setDetails(nextDetails)
          return
        }

        const [nextOverview, nextTimeline, nextDaily, nextModels, nextProviders, nextDetails] =
          await Promise.all([
            getUsageOverview(query),
            getUsageTimeline(query, timelineBucket),
            getUsageDaily(query),
            getUsageByModel(query),
            getUsageByProvider(query),
            listUsageEvents(query)
          ])
        if (signal?.cancelled) return
        setOverview(nextOverview)
        setTimeline(nextTimeline)
        setDaily(nextDaily)
        setModels(nextModels)
        setProviders(nextProviders)
        setDetails(nextDetails)
      } finally {
        if (!signal?.cancelled) setLoading(false)
      }
    },
    [query, timelineBucket, useActivityAnalytics]
  )

  useEffect(() => {
    const signal = { cancelled: false }
    void loadAnalytics(signal)
    return () => {
      signal.cancelled = true
    }
  }, [loadAnalytics])

  const handleClearLogs = useCallback(async (): Promise<void> => {
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000
    const purgeQuery = { from: 0, to: cutoff, workspaceId: activeWorkspaceId }
    const preview = (await getUsageOverview(purgeQuery)) as { request_count?: number } | null
    const count = Number(preview?.request_count ?? 0)
    if (count <= 0) {
      toast.info(t('analytics.clearEmpty'))
      return
    }
    const cutoffLabel = new Date(cutoff).toLocaleString()
    const ok = await confirm({
      title: t('analytics.clearConfirmTitle'),
      description: t('analytics.clearConfirmDescription', { count, date: cutoffLabel }),
      variant: 'destructive'
    })
    if (!ok) return
    setClearing(true)
    try {
      const result = await clearUsageEvents(purgeQuery)
      toast.success(t('analytics.clearSuccess', { count: result.deleted }))
      await loadAnalytics()
    } catch (error) {
      console.error('[analytics] clear logs failed', error)
      toast.error(t('analytics.clearFailed'))
    } finally {
      setClearing(false)
    }
  }, [activeWorkspaceId, loadAnalytics, t])

  const tokenLocale = resolveIntlLocale(i18n.language)
  const inputTokenLabel = t('analytics.billableInputTokens', {
    defaultValue: 'Billable Input Tokens'
  })
  const fmtInt = (value: unknown): string =>
    new Intl.NumberFormat(tokenLocale).format(
      typeof value === 'number' ? value : Number(value ?? 0)
    )
  const fmtTokenCompact = (value: unknown): string => {
    const number = typeof value === 'number' ? value : Number(value ?? 0)
    if (!Number.isFinite(number)) return '0'
    return new Intl.NumberFormat(tokenLocale, {
      notation: 'compact',
      compactDisplay: 'short',
      maximumFractionDigits: number >= 100000 ? 1 : 2
    }).format(Math.max(0, number))
  }
  const getEffectiveInputTokens = (row: Record<string, unknown>): number => {
    const billable = Number(row.billable_input_tokens ?? Number.NaN)
    if (Number.isFinite(billable)) return Math.max(0, billable)
    const input = Number(row.input_tokens ?? 0)
    if (row.created_at == null && row.id == null) return Math.max(0, input)
    const cacheRead = Number(row.cache_read_tokens ?? 0)
    const cacheCreation = Number(row.cache_creation_tokens ?? 0)
    return Math.max(0, input - cacheRead - cacheCreation)
  }
  const getTotalInputTokens = (row: Record<string, unknown>): number => {
    const total = Number(row.total_input_tokens ?? Number.NaN)
    if (Number.isFinite(total)) return Math.max(0, total)
    const input = Number(row.input_tokens ?? 0)
    if (row.created_at != null || row.id != null) return Math.max(0, input)
    const cacheRead = Number(row.cache_read_tokens ?? 0)
    const cacheCreation = Number(row.cache_creation_tokens ?? 0)
    return Math.max(0, input + cacheRead + cacheCreation)
  }
  const fmtPercent = (value: number): string =>
    new Intl.NumberFormat(tokenLocale, {
      style: 'percent',
      maximumFractionDigits: 1
    }).format(Math.max(0, value))
  const getRowCacheReadRatio = (row: Record<string, unknown>): number =>
    getCacheReadRatio(getTotalInputTokens(row), Number(row.cache_read_tokens ?? 0))
  const renderRateValue = (value: number): React.JSX.Element => (
    <span className="tabular-nums">{fmtPercent(value)}</span>
  )
  const renderTokenValue = (value: unknown, showRaw = false): React.JSX.Element => {
    const compact = fmtTokenCompact(value)
    const raw = fmtInt(value)
    const shouldShowRaw = showRaw && compact !== raw
    return (
      <span title={`${raw} Token`} className="inline-flex flex-col tabular-nums leading-tight">
        <span>{compact}</span>
        {shouldShowRaw ? <span className="text-xs text-muted-foreground">{raw}</span> : null}
      </span>
    )
  }
  const fmtMoney = (value: unknown): string =>
    typeof value === 'number' || typeof value === 'string'
      ? Number(value || 0).toFixed(6)
      : '0.000000'
  const fmtMs = (value: unknown): string => {
    const number = typeof value === 'number' ? value : Number(value ?? 0)
    return Number.isFinite(number) && number > 0 ? `${Math.round(number)} ms` : '-'
  }

  const renderSimpleTable = (
    title: string,
    rows: Record<string, unknown>[],
    columns: Array<{
      key: string
      label: string
      render?: (row: Record<string, unknown>) => React.JSX.Element | string
    }>
  ): React.JSX.Element => (
    <section className="space-y-3 rounded-xl border border-border/60 bg-background/60 p-4">
      <h3 className="text-[0.9375rem] font-semibold">{title}</h3>
      {rows.length === 0 ? (
        <p className="text-[0.8125rem] text-muted-foreground">{t('analytics.empty')}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border/60 text-left text-[0.8125rem] text-muted-foreground">
                {columns.map((column) => (
                  <th key={column.key} className="px-2 py-2 font-medium">
                    {column.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={`${title}-${index}`} className="border-b border-border/30 last:border-0">
                  {columns.map((column) => (
                    <td key={column.key} className="px-2 py-2 align-top">
                      {column.render ? column.render(row) : String(row[column.key] ?? '-')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <SettingsPageHeader title={t('analytics.title')} description={t('analytics.subtitle')} />
        <div className="flex flex-wrap items-center gap-2">
          {([1, 7, 30] as const).map((days) => (
            <Button
              key={days}
              size="sm"
              variant={rangeDays === days ? 'default' : 'outline'}
              className="h-8 text-sm"
              onClick={() => setRangeDays(days)}
            >
              {days === 1
                ? t('analytics.range24h')
                : days === 7
                  ? t('analytics.range7d')
                  : t('analytics.range30d')}
            </Button>
          ))}
          <Button
            size="sm"
            variant="outline"
            className="h-8 text-sm text-destructive hover:text-destructive"
            onClick={() => void handleClearLogs()}
            disabled={clearing || loading}
          >
            {clearing ? (
              <Loader2 className="mr-1.5 size-3.5 animate-spin" />
            ) : (
              <Trash2 className="mr-1.5 size-3.5" />
            )}
            {clearing ? t('analytics.clearing') : t('analytics.clearLogs')}
          </Button>
        </div>
      </div>

      <section className="grid gap-3 rounded-2xl border border-border/50 bg-muted/10 p-4 shadow-[0_0_0_1px_rgba(255,255,255,0.02)] md:grid-cols-3 xl:grid-cols-3">
        <div className="space-y-2">
          <div className="text-[0.8125rem] text-muted-foreground">{t('analytics.provider')}</div>
          <Select value={selectedProviderId} onValueChange={setSelectedProviderId}>
            <SelectTrigger className="text-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">{t('analytics.allProviders')}</SelectItem>
              {providerOptions.map((provider) => (
                <SelectItem key={provider.id} value={provider.id}>
                  {provider.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-2">
          <div className="text-[0.8125rem] text-muted-foreground">{t('analytics.model')}</div>
          <Select value={selectedModelId} onValueChange={setSelectedModelId}>
            <SelectTrigger className="text-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">{t('analytics.allModels')}</SelectItem>
              {modelOptions.map((model) => (
                <SelectItem key={`${model.providerId}-${model.id}`} value={model.id}>
                  {model.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-2">
          <div className="text-[0.8125rem] text-muted-foreground">{t('analytics.source')}</div>
          <Select value={selectedSourceKind} onValueChange={setSelectedSourceKind}>
            <SelectTrigger className="text-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">{t('analytics.allSources')}</SelectItem>
              {sourceOptions.map((source) => (
                <SelectItem key={source} value={source}>
                  {source}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </section>

      {loading ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          {t('analytics.loading')}
        </div>
      ) : (
        <>
          <AnalyticsOverview
            overview={overview}
            timeline={timeline}
            rangeDays={rangeDays}
            bucket={timelineBucket}
            from={query.from}
            to={query.to}
            tokenLocale={tokenLocale}
            inputTokenLabel={inputTokenLabel}
          />

          {renderSimpleTable(t('analytics.daily'), daily, [
            { key: 'day', label: t('analytics.time') },
            { key: 'request_count', label: t('analytics.requests') },
            {
              key: 'input_tokens',
              label: inputTokenLabel,
              render: (row) => renderTokenValue(getEffectiveInputTokens(row))
            },
            {
              key: 'output_tokens',
              label: t('analytics.outputTokens'),
              render: (row) => renderTokenValue(row.output_tokens)
            },
            {
              key: 'cache_creation_tokens',
              label: t('analytics.cacheCreationTokens'),
              render: (row) => renderTokenValue(row.cache_creation_tokens)
            },
            {
              key: 'cache_read_tokens',
              label: t('analytics.cacheReadTokens'),
              render: (row) => renderTokenValue(row.cache_read_tokens)
            },
            {
              key: 'cache_read_ratio',
              label: t('analytics.cacheReadRatio', { defaultValue: 'Cache Read Ratio' }),
              render: (row) => renderRateValue(getRowCacheReadRatio(row))
            },
            {
              key: 'total_cost_usd',
              label: t('analytics.costUsd'),
              render: (row) => `$${fmtMoney(row.total_cost_usd)}`
            },
            {
              key: 'avg_ttft_ms',
              label: t('analytics.avgTtft'),
              render: (row) => fmtMs(row.avg_ttft_ms)
            },
            {
              key: 'avg_total_ms',
              label: t('analytics.avgTotal'),
              render: (row) => fmtMs(row.avg_total_ms)
            }
          ])}

          {renderSimpleTable(t('analytics.models'), models, [
            { key: 'model_name', label: t('analytics.model') },
            { key: 'provider_name', label: t('analytics.provider') },
            { key: 'request_count', label: t('analytics.requests') },
            {
              key: 'input_tokens',
              label: inputTokenLabel,
              render: (row) => renderTokenValue(getEffectiveInputTokens(row))
            },
            {
              key: 'output_tokens',
              label: t('analytics.outputTokens'),
              render: (row) => renderTokenValue(row.output_tokens)
            },
            {
              key: 'cache_creation_tokens',
              label: t('analytics.cacheCreationTokens'),
              render: (row) => renderTokenValue(row.cache_creation_tokens)
            },
            {
              key: 'cache_read_tokens',
              label: t('analytics.cacheReadTokens'),
              render: (row) => renderTokenValue(row.cache_read_tokens)
            },
            {
              key: 'cache_read_ratio',
              label: t('analytics.cacheReadRatio', { defaultValue: 'Cache Read Ratio' }),
              render: (row) => renderRateValue(getRowCacheReadRatio(row))
            },
            {
              key: 'total_cost_usd',
              label: t('analytics.costUsd'),
              render: (row) => `$${fmtMoney(row.total_cost_usd)}`
            }
          ])}

          {renderSimpleTable(t('analytics.providers'), providers, [
            { key: 'provider_name', label: t('analytics.provider') },
            { key: 'request_count', label: t('analytics.requests') },
            {
              key: 'input_tokens',
              label: inputTokenLabel,
              render: (row) => renderTokenValue(getEffectiveInputTokens(row))
            },
            {
              key: 'output_tokens',
              label: t('analytics.outputTokens'),
              render: (row) => renderTokenValue(row.output_tokens)
            },
            {
              key: 'cache_creation_tokens',
              label: t('analytics.cacheCreationTokens'),
              render: (row) => renderTokenValue(row.cache_creation_tokens)
            },
            {
              key: 'cache_read_tokens',
              label: t('analytics.cacheReadTokens'),
              render: (row) => renderTokenValue(row.cache_read_tokens)
            },
            {
              key: 'cache_read_ratio',
              label: t('analytics.cacheReadRatio', { defaultValue: 'Cache Read Ratio' }),
              render: (row) => renderRateValue(getRowCacheReadRatio(row))
            },
            {
              key: 'total_cost_usd',
              label: t('analytics.costUsd'),
              render: (row) => `$${fmtMoney(row.total_cost_usd)}`
            }
          ])}

          {renderSimpleTable(t('analytics.details'), details, [
            {
              key: 'created_at',
              label: t('analytics.time'),
              render: (row) => new Date(Number(row.created_at ?? 0)).toLocaleString()
            },
            { key: 'provider_name', label: t('analytics.provider') },
            { key: 'model_name', label: t('analytics.model') },
            {
              key: 'source_kind',
              label: t('analytics.source'),
              render: (row) => <Badge variant="secondary">{String(row.source_kind ?? '-')}</Badge>
            },
            {
              key: 'input_tokens',
              label: inputTokenLabel,
              render: (row) => renderTokenValue(getEffectiveInputTokens(row))
            },
            {
              key: 'output_tokens',
              label: t('analytics.outputTokens'),
              render: (row) => renderTokenValue(row.output_tokens)
            },
            {
              key: 'cache_creation_tokens',
              label: t('analytics.cacheCreationTokens'),
              render: (row) => renderTokenValue(row.cache_creation_tokens)
            },
            {
              key: 'cache_read_tokens',
              label: t('analytics.cacheReadTokens'),
              render: (row) => renderTokenValue(row.cache_read_tokens)
            },
            {
              key: 'cache_read_ratio',
              label: t('analytics.cacheReadRatio', { defaultValue: 'Cache Read Ratio' }),
              render: (row) => renderRateValue(getRowCacheReadRatio(row))
            },
            { key: 'ttft_ms', label: t('analytics.ttft'), render: (row) => fmtMs(row.ttft_ms) },
            {
              key: 'total_ms',
              label: t('analytics.totalMs'),
              render: (row) => fmtMs(row.total_ms)
            },
            {
              key: 'total_cost_usd',
              label: t('analytics.costUsd'),
              render: (row) => `$${fmtMoney(row.total_cost_usd)}`
            }
          ])}
        </>
      )}
    </div>
  )
}

function ModelPanel(): React.JSX.Element {
  const { t } = useTranslation('settings')
  const settings = useSettingsStore()
  const providers = useWorkspaceProviders()
  const mainModelSelectionMode = settings.mainModelSelectionMode
  const mainRoute = useWorkspaceModelRoute('main')
  const activeProviderId = mainRoute.providerId
  const activeModelId = mainRoute.modelId
  const fastRoute = useWorkspaceModelRoute('fast')
  const activeFastModelId = fastRoute.modelId
  const activeFastProviderId = fastRoute.providerId
  const translationRoute = useWorkspaceModelRoute('translation')
  const activeTranslationProviderId = translationRoute.providerId
  const activeTranslationModelId = translationRoute.modelId
  const speechRoute = useWorkspaceModelRoute('speech')
  const activeSpeechProviderId = speechRoute.providerId
  const activeSpeechModelId = speechRoute.modelId
  const imageRoute = useWorkspaceModelRoute('image')
  const activeImageProviderId = imageRoute.providerId
  const activeImageModelId = imageRoute.modelId
  const setActiveProvider = mainRoute.setProvider
  const setActiveModel = mainRoute.setModel
  const setActiveFastModel = fastRoute.setModel
  const setActiveFastProvider = fastRoute.setProvider
  const setActiveTranslationProvider = translationRoute.setProvider
  const setActiveTranslationModel = translationRoute.setModel
  const setActiveSpeechProvider = speechRoute.setProvider
  const setActiveSpeechModel = speechRoute.setModel
  const setActiveImageProvider = imageRoute.setProvider
  const setActiveImageModel = imageRoute.setModel

  const enabledProviders = providers.filter((p) => isProviderAvailableForModelSelection(p))
  const chatProviderGroups = enabledProviders
    .map((provider) => ({
      provider,
      models: provider.models.filter(
        (model) => model.enabled && (!model.category || model.category === 'chat')
      )
    }))
    .filter((group) => group.models.length > 0)
  const imageProviderGroups = enabledProviders
    .map((provider) => ({
      provider,
      models: provider.models.filter((model) => model.enabled && model.category === 'image')
    }))
    .filter((group) => group.models.length > 0)

  const activeProvider =
    chatProviderGroups.find(({ provider }) => provider.id === activeProviderId)?.provider ?? null
  const fastProvider =
    chatProviderGroups.find(
      ({ provider }) => provider.id === (activeFastProviderId ?? activeProviderId)
    )?.provider ?? activeProvider
  const fastProviderEnabledModels =
    fastProvider?.models.filter((m) => m.enabled && (!m.category || m.category === 'chat')) ?? []

  const hasAnyEnabledModel = chatProviderGroups.length > 0
  const hasImageModels = imageProviderGroups.length > 0
  const buildModelValue = (providerId: string, modelId: string): string =>
    `${providerId}::${modelId}`
  const parseModelValue = (value: string): { providerId: string; modelId: string } | null => {
    const [providerId, modelId] = value.split('::')
    if (!providerId || !modelId) return null
    return { providerId, modelId }
  }
  const recommendationModeDefs: Array<{
    mode: keyof typeof settings.promptRecommendationModels
    labelKey: string
    descKey: string
  }> = [
    {
      mode: 'clarify',
      labelKey: 'model.promptRecommendationModes.clarify',
      descKey: 'model.promptRecommendationModesDesc.clarify'
    },
    {
      mode: 'execute',
      labelKey: 'model.promptRecommendationModes.execute',
      descKey: 'model.promptRecommendationModesDesc.execute'
    }
  ]
  const updatePromptRecommendationModel = (
    mode: keyof typeof settings.promptRecommendationModels,
    value: string
  ): void => {
    settings.updateSettings({
      promptRecommendationModels: {
        ...settings.promptRecommendationModels,
        [mode]:
          value === '__fast__'
            ? null
            : value === '__disabled__'
              ? 'disabled'
              : parseModelValue(value)
      }
    })
  }

  const activeModelValue =
    activeProvider && activeModelId ? buildModelValue(activeProvider.id, activeModelId) : ''
  const newSessionDefaultModelValue = settings.newSessionDefaultModel
    ? settings.newSessionDefaultModel.useGlobalActiveModel
      ? '__global__'
      : buildModelValue(
          settings.newSessionDefaultModel.providerId,
          settings.newSessionDefaultModel.modelId
        )
    : '__global__'
  const translationProvider =
    chatProviderGroups.find(
      ({ provider }) => provider.id === (activeTranslationProviderId ?? activeProviderId)
    )?.provider ?? activeProvider
  const translationProviderEnabledModels =
    translationProvider?.models.filter(
      (m) => m.enabled && (!m.category || m.category === 'chat')
    ) ?? []
  const speechProvider = providers.find((p) => p.id === activeSpeechProviderId)
  const activeSpeechModelValue =
    speechProvider && activeSpeechModelId
      ? buildModelValue(speechProvider.id, activeSpeechModelId)
      : ''
  const imageProvider = providers.find((p) => p.id === activeImageProviderId)
  const activeImageModelValue =
    imageProvider && activeImageModelId ? buildModelValue(imageProvider.id, activeImageModelId) : ''

  const speechProviderGroups = chatProviderGroups
    .filter(
      ({ provider }) => provider.type === 'openai-chat' || provider.type === 'openai-responses'
    )
    .map(({ provider, models }) => ({
      provider,
      models: models.filter((m) => m.category === 'speech')
    }))
    .filter(({ models }) => models.length > 0)
  const hasSpeechModels = speechProviderGroups.length > 0

  const noProviders = enabledProviders.length === 0

  return (
    <div className={SETTINGS_PANEL_CLASS}>
      <SettingsPageHeader title={t('model.title')} description={t('model.subtitle')} />

      {noProviders ? (
        <div className="rounded-lg border border-dashed p-6 text-center space-y-2">
          <p className="text-sm text-muted-foreground">{t('model.noProviders')}</p>
          <p className="text-[0.8125rem] text-muted-foreground">{t('model.noProvidersHint')}</p>
        </div>
      ) : (
        <>
          {/* New Session Default Model */}
          <section className="space-y-3">
            <div>
              <label className="text-sm font-medium">
                {t('model.newSessionDefaultModel.title')}
              </label>
              <p className="text-[0.8125rem] text-muted-foreground">
                {t('model.newSessionDefaultModel.desc')}
              </p>
            </div>
            {hasAnyEnabledModel ? (
              <Select
                value={newSessionDefaultModelValue}
                onValueChange={(value) => {
                  if (value === '__global__') {
                    settings.updateSettings({
                      newSessionDefaultModel: {
                        providerId: activeProviderId ?? '',
                        modelId: activeModelId ?? '',
                        useGlobalActiveModel: true
                      }
                    })
                    return
                  }
                  const parsed = parseModelValue(value)
                  if (!parsed) return
                  settings.updateSettings({
                    newSessionDefaultModel: {
                      providerId: parsed.providerId,
                      modelId: parsed.modelId,
                      useGlobalActiveModel: false
                    }
                  })
                }}
              >
                <SelectTrigger className="w-full max-w-80 text-sm">
                  <SelectValue placeholder={t('model.newSessionDefaultModel.placeholder')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__global__" className="text-sm">
                    {t('model.newSessionDefaultModel.followGlobalActiveModel')}
                  </SelectItem>
                  {chatProviderGroups.map(({ provider, models }) => (
                    <SelectGroup key={`${provider.id}-new-session-default`}>
                      <SelectLabel className="text-xs uppercase tracking-wide">
                        {provider.name}
                      </SelectLabel>
                      {models.map((m) => (
                        <SelectItem
                          key={`${provider.id}-new-session-${m.id}`}
                          value={buildModelValue(provider.id, m.id)}
                          className="text-sm"
                        >
                          <div className="flex items-center gap-2">
                            <ModelIcon
                              icon={m.icon}
                              modelId={m.id}
                              providerBuiltinId={provider.builtinId}
                              size={16}
                              className="text-muted-foreground/70"
                            />
                            <div className="flex flex-col text-left">
                              <span>{m.name}</span>
                              <span className="text-xs text-muted-foreground">{m.id}</span>
                            </div>
                          </div>
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <p className="text-[0.8125rem] text-muted-foreground">{t('model.noModelsHint')}</p>
            )}
          </section>

          {/* Main Model */}
          <section className="space-y-3">
            <div>
              <label className="text-sm font-medium">{t('model.mainModel')}</label>
              <p className="text-[0.8125rem] text-muted-foreground">{t('model.mainModelDesc')}</p>
            </div>
            {hasAnyEnabledModel ? (
              <div className="space-y-2">
                <Select
                  value={mainModelSelectionMode}
                  onValueChange={(value) =>
                    settings.updateSettings({
                      mainModelSelectionMode: value === 'manual' ? 'manual' : 'auto'
                    })
                  }
                >
                  <SelectTrigger className="w-full max-w-80 text-sm">
                    <SelectValue placeholder={t('model.selectMainModelMode')} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto" className="text-sm">
                      {t('model.autoMode')}
                    </SelectItem>
                    <SelectItem value="manual" className="text-sm">
                      {t('model.manualMode')}
                    </SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-[0.8125rem] text-muted-foreground">
                  {mainModelSelectionMode === 'auto'
                    ? t('model.autoModeDesc')
                    : t('model.manualModeDesc')}
                </p>
                <div>
                  <label className="text-sm font-medium text-muted-foreground">
                    {mainModelSelectionMode === 'auto'
                      ? t('model.autoMainCandidate')
                      : t('model.manualMainCandidate')}
                  </label>
                  <p className="mt-1 text-[0.8125rem] text-muted-foreground">
                    {t('model.manualMainCandidateDesc')}
                  </p>
                </div>
                <Select
                  value={activeModelValue}
                  onValueChange={(value) => {
                    const parsed = parseModelValue(value)
                    if (!parsed) return
                    if (parsed.providerId !== activeProviderId) {
                      setActiveProvider(parsed.providerId)
                    }
                    setActiveModel(parsed.modelId)
                  }}
                >
                  <SelectTrigger className="w-full max-w-80 text-sm">
                    <SelectValue placeholder={t('model.selectModel')} />
                  </SelectTrigger>
                  <SelectContent>
                    {chatProviderGroups.map(({ provider, models }) => (
                      <SelectGroup key={provider.id}>
                        <SelectLabel className="text-xs uppercase tracking-wide">
                          {provider.name}
                        </SelectLabel>
                        {models.map((m) => (
                          <SelectItem
                            key={`${provider.id}-${m.id}`}
                            value={buildModelValue(provider.id, m.id)}
                            className="text-sm"
                          >
                            <div className="flex items-center gap-2">
                              <ModelIcon
                                icon={m.icon}
                                modelId={m.id}
                                providerBuiltinId={provider.builtinId}
                                size={16}
                                className="text-muted-foreground/70"
                              />
                              <div className="flex flex-col text-left">
                                <span>{m.name}</span>
                                <span className="text-xs text-muted-foreground">{m.id}</span>
                              </div>
                            </div>
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : (
              <p className="text-[0.8125rem] text-muted-foreground">{t('model.noModelsHint')}</p>
            )}
          </section>

          {/* Fast Model */}
          <section className="space-y-3">
            <div>
              <label className="text-sm font-medium">{t('model.fastModel')}</label>
              <p className="text-[0.8125rem] text-muted-foreground">{t('model.fastModelDesc')}</p>
            </div>
            {chatProviderGroups.length > 0 ? (
              <div className="space-y-2">
                <Select
                  value={fastProvider?.id ?? ''}
                  onValueChange={(value) => setActiveFastProvider(value)}
                >
                  <SelectTrigger className="w-full max-w-80 text-sm">
                    <SelectValue placeholder={t('model.selectProvider')} />
                  </SelectTrigger>
                  <SelectContent>
                    {chatProviderGroups.map(({ provider }) => (
                      <SelectItem key={provider.id} value={provider.id} className="text-sm">
                        <span className="flex items-center gap-2">
                          <ProviderIcon builtinId={provider.builtinId} size={14} />
                          {provider.name}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                {fastProviderEnabledModels.length > 0 ? (
                  <Select
                    value={activeFastModelId || fastProviderEnabledModels[0]?.id || ''}
                    onValueChange={(v) => setActiveFastModel(v)}
                  >
                    <SelectTrigger className="w-full max-w-80 text-sm">
                      <SelectValue placeholder={t('model.selectFastModel')} />
                    </SelectTrigger>
                    <SelectContent>
                      {fastProviderEnabledModels.map((m) => (
                        <SelectItem key={m.id} value={m.id} className="text-sm">
                          <div className="flex items-center gap-2">
                            <ModelIcon
                              icon={m.icon}
                              modelId={m.id}
                              providerBuiltinId={fastProvider?.builtinId}
                              size={16}
                              className="text-muted-foreground/70"
                            />
                            <div className="flex flex-col">
                              <span>{m.name}</span>
                              <span className="text-xs text-muted-foreground">{m.id}</span>
                            </div>
                          </div>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <p className="text-[0.8125rem] text-muted-foreground">
                    {t('model.noModelsHint')}
                  </p>
                )}
              </div>
            ) : (
              <p className="text-[0.8125rem] text-muted-foreground">{t('model.noModelsHint')}</p>
            )}
          </section>

          <section className="space-y-3">
            <div>
              <label className="text-sm font-medium">{t('model.promptRecommendationTitle')}</label>
              <p className="text-[0.8125rem] text-muted-foreground">
                {t('model.promptRecommendationDesc')}
              </p>
            </div>
            {(() => {
              const assistConsent = normalizeAssistConsent(settings.assistConsent)
              const resolvedModelId = activeFastModelId || fastProviderEnabledModels[0]?.id || ''
              const providerSummary = fastProvider
                ? `${fastProvider.name}${resolvedModelId ? ` (${resolvedModelId})` : ''}`
                : t('assistConsent.noActiveProvider', {
                    ns: 'layout',
                    defaultValue: 'No active model provider configured'
                  })
              return (
                <div className="space-y-2 rounded-lg border p-3">
                  <div className="flex items-start justify-between gap-4">
                    <div className="space-y-1">
                      <p className="text-sm font-medium">
                        {t('assistConsent.inlineTitle', {
                          ns: 'layout',
                          defaultValue: 'Inline draft continuation'
                        })}
                      </p>
                      <p className="text-[0.8125rem] text-muted-foreground">
                        {t('assistConsent.inlineDesc', {
                          ns: 'layout',
                          defaultValue:
                            'Sends unsent draft text while typing to {{provider}}. May incur provider usage charges.',
                          provider: providerSummary
                        })}
                      </p>
                    </div>
                    <Switch
                      aria-label={t('assistConsent.inlineTitle', {
                        ns: 'layout',
                        defaultValue: 'Inline draft continuation'
                      })}
                      checked={assistConsent.inline}
                      onCheckedChange={(checked) =>
                        settings.updateSettings({
                          assistConsent: {
                            ...assistConsent,
                            inline: checked === true
                          }
                        })
                      }
                    />
                  </div>
                  <div className="flex items-start justify-between gap-4 border-t pt-2">
                    <div className="space-y-1">
                      <p className="text-sm font-medium">
                        {t('assistConsent.nextTitle', {
                          ns: 'layout',
                          defaultValue: 'Next-step prompt prediction'
                        })}
                      </p>
                      <p className="text-[0.8125rem] text-muted-foreground">
                        {t('assistConsent.nextDesc', {
                          ns: 'layout',
                          defaultValue:
                            'Sends recent visible conversation text after a completed run to {{provider}}. May incur provider usage charges.',
                          provider: providerSummary
                        })}
                      </p>
                    </div>
                    <Switch
                      aria-label={t('assistConsent.nextTitle', {
                        ns: 'layout',
                        defaultValue: 'Next-step prompt prediction'
                      })}
                      checked={assistConsent.next}
                      onCheckedChange={(checked) =>
                        settings.updateSettings({
                          assistConsent: {
                            ...assistConsent,
                            next: checked === true
                          }
                        })
                      }
                    />
                  </div>
                </div>
              )
            })()}
            {chatProviderGroups.length > 0 ? (
              <div className="grid gap-3 md:grid-cols-2">
                {recommendationModeDefs.map(({ mode, labelKey, descKey }) => {
                  const binding = settings.promptRecommendationModels[mode]
                  const value =
                    binding === 'disabled'
                      ? '__disabled__'
                      : binding
                        ? buildModelValue(binding.providerId, binding.modelId)
                        : '__fast__'
                  return (
                    <div key={mode} className="rounded-lg border p-3 space-y-2">
                      <div>
                        <p className="text-sm font-medium">{t(labelKey)}</p>
                        <p className="text-[0.8125rem] text-muted-foreground">{t(descKey)}</p>
                      </div>
                      <Select
                        value={value}
                        onValueChange={(nextValue) =>
                          updatePromptRecommendationModel(mode, nextValue)
                        }
                      >
                        <SelectTrigger className="w-full text-sm">
                          <SelectValue placeholder={t('model.selectRecommendationModel')} />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__fast__" className="text-sm">
                            {t('model.useFastModelRecommendation')}
                          </SelectItem>
                          <SelectItem value="__disabled__" className="text-sm">
                            {t('model.disableRecommendation')}
                          </SelectItem>
                          {chatProviderGroups.map(({ provider, models }) => (
                            <SelectGroup key={`${provider.id}-recommendation-${mode}`}>
                              <SelectLabel className="text-xs uppercase tracking-wide">
                                {provider.name}
                              </SelectLabel>
                              {models.map((m) => (
                                <SelectItem
                                  key={`${provider.id}-${mode}-${m.id}`}
                                  value={buildModelValue(provider.id, m.id)}
                                  className="text-sm"
                                >
                                  <div className="flex items-center gap-2">
                                    <ModelIcon
                                      icon={m.icon}
                                      modelId={m.id}
                                      providerBuiltinId={provider.builtinId}
                                      size={16}
                                      className="text-muted-foreground/70"
                                    />
                                    <div className="flex flex-col text-left">
                                      <span>{m.name}</span>
                                      <span className="text-xs text-muted-foreground">{m.id}</span>
                                    </div>
                                  </div>
                                </SelectItem>
                              ))}
                            </SelectGroup>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )
                })}
              </div>
            ) : (
              <p className="text-[0.8125rem] text-muted-foreground">{t('model.noModelsHint')}</p>
            )}
          </section>

          {/* Translation Model */}
          <section className="space-y-3">
            <div>
              <label className="text-sm font-medium">{t('model.translationModel')}</label>
              <p className="text-[0.8125rem] text-muted-foreground">
                {t('model.translationModelDesc')}
              </p>
            </div>
            {chatProviderGroups.length > 0 ? (
              <div className="space-y-2">
                <Select
                  value={translationProvider?.id ?? ''}
                  onValueChange={(value) => setActiveTranslationProvider(value)}
                >
                  <SelectTrigger className="w-full max-w-80 text-sm">
                    <SelectValue placeholder={t('model.selectProvider')} />
                  </SelectTrigger>
                  <SelectContent>
                    {chatProviderGroups.map(({ provider }) => (
                      <SelectItem
                        key={`${provider.id}-translation-provider`}
                        value={provider.id}
                        className="text-sm"
                      >
                        <span className="flex items-center gap-2">
                          <ProviderIcon builtinId={provider.builtinId} size={14} />
                          {provider.name}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                {translationProviderEnabledModels.length > 0 ? (
                  <Select
                    value={
                      activeTranslationModelId || translationProviderEnabledModels[0]?.id || ''
                    }
                    onValueChange={(value) => setActiveTranslationModel(value)}
                  >
                    <SelectTrigger className="w-full max-w-80 text-sm">
                      <SelectValue placeholder={t('model.selectTranslationModel')} />
                    </SelectTrigger>
                    <SelectContent>
                      {translationProviderEnabledModels.map((m) => (
                        <SelectItem
                          key={`translation-model-${m.id}`}
                          value={m.id}
                          className="text-sm"
                        >
                          <div className="flex items-center gap-2">
                            <ModelIcon
                              icon={m.icon}
                              modelId={m.id}
                              providerBuiltinId={translationProvider?.builtinId}
                              size={16}
                              className="text-muted-foreground/70"
                            />
                            <div className="flex flex-col text-left">
                              <span>{m.name}</span>
                              <span className="text-xs text-muted-foreground">{m.id}</span>
                            </div>
                          </div>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <p className="text-[0.8125rem] text-muted-foreground">
                    {t('model.noModelsHint')}
                  </p>
                )}
              </div>
            ) : (
              <p className="text-[0.8125rem] text-muted-foreground">{t('model.noModelsHint')}</p>
            )}
          </section>

          {/* Image Model */}
          <section className="space-y-3">
            <div>
              <label className="text-sm font-medium">{t('model.imageModel')}</label>
              <p className="text-[0.8125rem] text-muted-foreground">{t('model.imageModelDesc')}</p>
            </div>
            {hasImageModels ? (
              <Select
                value={activeImageModelValue}
                onValueChange={(value) => {
                  const parsed = parseModelValue(value)
                  if (!parsed) return
                  setActiveImageProvider(parsed.providerId)
                  setActiveImageModel(parsed.modelId)
                }}
              >
                <SelectTrigger className="w-full max-w-80 text-sm">
                  <SelectValue placeholder={t('model.selectImageModel')} />
                </SelectTrigger>
                <SelectContent>
                  {imageProviderGroups.map(({ provider, models }) => (
                    <SelectGroup key={`${provider.id}-image`}>
                      <SelectLabel className="text-xs uppercase tracking-wide">
                        {provider.name}
                      </SelectLabel>
                      {models.map((m) => (
                        <SelectItem
                          key={`${provider.id}-image-${m.id}`}
                          value={buildModelValue(provider.id, m.id)}
                          className="text-sm"
                        >
                          <div className="flex items-center gap-2">
                            <ModelIcon
                              icon={m.icon}
                              modelId={m.id}
                              providerBuiltinId={provider.builtinId}
                              size={16}
                              className="text-muted-foreground/70"
                            />
                            <div className="flex flex-col text-left">
                              <span>{m.name}</span>
                              <span className="text-xs text-muted-foreground">{m.id}</span>
                            </div>
                          </div>
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <p className="text-[0.8125rem] text-muted-foreground">{t('model.noImageModels')}</p>
            )}
          </section>

          {/* Speech Model */}
          <section className="space-y-3">
            <div>
              <label className="text-sm font-medium">{t('model.speechModel')}</label>
              <p className="text-[0.8125rem] text-muted-foreground">{t('model.speechModelDesc')}</p>
            </div>
            {hasSpeechModels ? (
              <Select
                value={activeSpeechModelValue}
                onValueChange={(value) => {
                  const parsed = parseModelValue(value)
                  if (!parsed) return
                  setActiveSpeechProvider(parsed.providerId)
                  setActiveSpeechModel(parsed.modelId)
                }}
              >
                <SelectTrigger className="w-full max-w-80 text-sm">
                  <SelectValue placeholder={t('model.selectSpeechModel')} />
                </SelectTrigger>
                <SelectContent>
                  {speechProviderGroups.map(({ provider, models }) => (
                    <SelectGroup key={`${provider.id}-speech`}>
                      <SelectLabel className="text-xs uppercase tracking-wide">
                        {provider.name}
                      </SelectLabel>
                      {models.map((m) => (
                        <SelectItem
                          key={`${provider.id}-speech-${m.id}`}
                          value={buildModelValue(provider.id, m.id)}
                          className="text-sm"
                        >
                          <div className="flex items-center gap-2">
                            <ModelIcon
                              icon={m.icon}
                              modelId={m.id}
                              providerBuiltinId={provider.builtinId}
                              size={16}
                              className="text-muted-foreground/70"
                            />
                            <div className="flex flex-col text-left">
                              <span>{m.name}</span>
                              <span className="text-xs text-muted-foreground">{m.id}</span>
                            </div>
                          </div>
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <p className="text-[0.8125rem] text-muted-foreground">
                {t('model.speechModelNoProviders')}
              </p>
            )}
          </section>
        </>
      )}

      <Separator />

      {/* Temperature */}
      <section className="space-y-3">
        <div className="flex items-center justify-between max-w-lg">
          <div>
            <span id="settings-model-temperature-label" className="text-sm font-medium">
              {t('model.temperature')}
            </span>
            <p
              id="settings-model-temperature-description"
              className="text-[0.8125rem] text-muted-foreground"
            >
              {t('model.temperatureDesc')}
            </p>
          </div>
          <span className="text-sm font-mono text-muted-foreground">{settings.temperature}</span>
        </div>
        <Slider
          aria-labelledby="settings-model-temperature-label"
          aria-describedby="settings-model-temperature-description"
          value={[settings.temperature]}
          onValueChange={([v]) => settings.updateSettings({ temperature: v })}
          min={0}
          max={1}
          step={0.1}
          className="max-w-lg"
        />
        <div className="flex flex-wrap items-center justify-between gap-2 max-w-lg">
          {[
            { v: 0, label: t('model.precise') },
            { v: 0.3, label: t('model.balanced') },
            { v: 0.7, label: t('model.creative') },
            { v: 1, label: t('model.random') }
          ].map(({ v, label }) => (
            <button
              key={v}
              type="button"
              aria-pressed={settings.temperature === v}
              onClick={() => settings.updateSettings({ temperature: v })}
              className={`min-h-8 min-w-8 rounded px-2 text-[0.8125rem] transition-colors ${settings.temperature === v ? 'text-foreground font-medium' : 'text-muted-foreground hover:text-foreground'}`}
            >
              {label}
            </button>
          ))}
        </div>
      </section>

      {/* Max Tokens */}
      <section className="space-y-3">
        <div>
          <label className="text-sm font-medium">{t('model.maxTokens')}</label>
          <p className="text-[0.8125rem] text-muted-foreground">{t('model.maxTokensDesc')}</p>
        </div>
        <Input
          type="number"
          value={settings.maxTokens}
          onChange={(e) =>
            settings.updateSettings({ maxTokens: parseInt(e.target.value) || 32000 })
          }
          className="max-w-60"
        />
        <div className="flex flex-wrap items-center gap-1">
          {[8192, 16384, 32000, 64000, 128000].map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={settings.maxTokens === v}
              onClick={() => settings.updateSettings({ maxTokens: v })}
              className={`min-h-8 min-w-8 rounded px-2 py-1.5 text-[0.8125rem] transition-colors ${settings.maxTokens === v ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground hover:text-foreground'}`}
            >
              {v >= 1000 ? `${Math.round(v / 1024)}K` : v}
            </button>
          ))}
        </div>
      </section>
    </div>
  )
}

function AboutPanel(): React.JSX.Element {
  const { t } = useTranslation('settings')
  const appVersion = packageJson.version ?? '0.0.0'
  const meta = [
    { label: t('about.version'), value: appVersion },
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
    <div className="min-w-0 space-y-6">
      <div className="flex items-center justify-between gap-4 flex-wrap">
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

      <div className="space-y-6">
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
          <Separator className="my-6 border-border/40" />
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
          <h4 className="mt-2 text-lg font-semibold">{t('about.workflowTitle')}</h4>
          <p className="mt-1 text-sm text-muted-foreground">{t('about.workflowDescription')}</p>
          <div className="grid gap-4 md:grid-cols-2">
            {capabilityCards.map((card) => (
              <div
                key={card.title}
                className="flex min-w-0 gap-3 rounded-xl border border-border/60 bg-card p-4"
              >
                <card.icon className="mt-0.5 size-4 shrink-0 text-primary" />
                <div className="min-w-0">
                  <p className="text-sm font-medium">{card.title}</p>
                  <p className="mt-0.5 text-[0.8125rem] text-muted-foreground">{card.desc}</p>
                </div>
              </div>
            ))}
          </div>
          <Button
            className="h-9 text-sm"
            variant="secondary"
            onClick={() =>
              window.open('https://github.com/Leevity/Ola/releases', '_blank', 'noopener')
            }
          >
            {t('about.workflowCta')}
          </Button>
        </section>

        <section className="border-t border-border/60 pt-5">
          <p className="text-sm text-muted-foreground">{t('about.summary')}</p>
        </section>
      </div>
    </div>
  )
}

function AiModelsPanel(): React.JSX.Element {
  const settingsTab = useUIStore((state) => state.settingsTab)
  const activeTab =
    settingsTab === 'modelManagement' || settingsTab === 'model' ? settingsTab : 'provider'

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden pr-1">
        {activeTab === 'provider' ? (
          <SimpleModelsHub
            renderAdvancedPanel={(selectedId) => (
              <ProviderPanel initialSelectedProviderId={selectedId} />
            )}
          />
        ) : activeTab === 'modelManagement' ? (
          <ModelManagementPanel />
        ) : (
          <ModelPanel />
        )}
      </div>
    </div>
  )
}

function GeneralHubPanel(): React.JSX.Element {
  return <GeneralAndAboutHub generalPanel={<GeneralPanel />} aboutPanel={<AboutPanel />} />
}

function MemoryHubPanel(): React.JSX.Element {
  return <PreferencesAndMemoryHub memoryPanel={<MemoryPanel />} />
}

const localSettingsPanelBindings: Partial<Record<SettingsPageId, SettingsPanelComponent>> = {
  general: GeneralHubPanel,
  about: AboutPanel,
  provider: AiModelsPanel,
  modelManagement: AiModelsPanel,
  model: AiModelsPanel,
  system: SystemPanel,
  memory: MemoryHubPanel
}

export function SettingsPage(): React.JSX.Element {
  const { t } = useTranslation('settings')
  const settingsTab = useUIStore((s) => s.settingsTab)
  const setSettingsTab = useUIStore((s) => s.setSettingsTab)
  const closeSettingsPage = useUIStore((s) => s.closeSettingsPage)
  const [settingsSearch, setSettingsSearch] = useState('')
  const [saveStatus, setSaveStatus] = useState(getSettingsWriteStatus)

  useEffect(() => {
    const unsubscribe = subscribeSettingsWriteStatus(setSaveStatus)
    setSaveStatus(getSettingsWriteStatus())
    return unsubscribe
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      const target = event.target
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) &&
        settingsSearch.trim()
      ) {
        event.preventDefault()
        setSettingsSearch('')
        return
      }
      event.preventDefault()
      closeSettingsPage()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [closeSettingsPage, settingsSearch])

  const retrySettingsSave = useCallback(() => {
    useSettingsStore.setState((state) => ({ ...state }))
  }, [])

  const effectiveSettingsTab = settingsTab === 'extension' ? 'plugin' : settingsTab
  const activeNavigationTab =
    effectiveSettingsTab === 'model' || effectiveSettingsTab === 'modelManagement'
      ? 'provider'
      : effectiveSettingsTab
  const activePanelContent = renderSettingsPanel(effectiveSettingsTab, localSettingsPanelBindings)
  const matchedSearchRows = useMemo(
    () => matchSettingsRows(settingsSearch, (key, defaultValue) => t(key, { defaultValue })),
    [settingsSearch, t]
  )
  const handleSelectSearchRow = useCallback(
    (row: SettingsSearchRow) => {
      if (row.page === 'provider' && (row.subTab === 'modelManagement' || row.subTab === 'model')) {
        setSettingsTab(row.subTab)
      } else {
        setSettingsTab(row.page)
        if (row.subTab) {
          requestSettingsHubSubTab(row.page, row.subTab)
        }
      }
      setSettingsSearch('')
    },
    [setSettingsTab]
  )
  const visibleMenuGroups = useMemo(() => {
    const query = settingsSearch.trim().toLocaleLowerCase()
    return SETTINGS_SECTIONS.map((section) => ({
      ...section,
      items: getPagesForSection(section.id).filter(
        (item) =>
          !query ||
          `${t(item.titleKey)} ${t(item.descriptionKey)}`.toLocaleLowerCase().includes(query)
      )
    })).filter((group) => group.items.length > 0)
  }, [settingsSearch, t])

  const activePageDef = useMemo(() => getSettingsPage(effectiveSettingsTab), [effectiveSettingsTab])

  return (
    <div
      className="titlebar-no-drag fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label={t('page.title')}
    >
      <div
        className="absolute inset-0 bg-black/20 backdrop-blur-[2px]"
        onClick={closeSettingsPage}
      />

      <div className="settings-page relative flex h-[min(720px,calc(100vh-2rem))] w-[min(1040px,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-border/70 bg-background/95 shadow-2xl ring-1 ring-black/5 backdrop-blur-2xl dark:ring-white/10">
        <aside className="flex min-h-0 w-[clamp(8.5rem,24vw,12.5rem)] shrink-0 flex-col border-r border-border/50 bg-muted/25 text-sidebar-foreground max-[480px]:w-14">
          <div className="hidden h-11 shrink-0 items-center justify-between px-3.5 sm:flex">
            <span className="text-[13px] font-semibold text-foreground">{t('page.title')}</span>
            <kbd className="rounded bg-muted px-1.5 py-0.5 font-sans text-[10.5px] font-medium text-muted-foreground">
              Esc
            </kbd>
          </div>

          <div className="hidden px-2.5 pb-2 sm:block">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={settingsSearch}
                onChange={(event) => setSettingsSearch(event.target.value)}
                placeholder={t('page.searchPlaceholder')}
                aria-label={t('page.searchLabel')}
                className="h-8 border-border/50 bg-background/70 pl-8 text-[12.5px]"
              />
            </div>
          </div>

          <nav className="min-h-0 flex-1 space-y-1 overflow-y-auto px-1.5 py-1 sm:px-2 [@media(min-height:640px)]:space-y-3">
            {settingsSearch.trim() && matchedSearchRows.length > 0 ? (
              <div className="hidden space-y-0.5 sm:block">
                <p className="mb-1 px-2 text-[11px] font-medium text-muted-foreground/75">
                  {t('page.matchingSettings', { defaultValue: 'Matching settings' })}
                </p>
                {matchedSearchRows.map((row) => {
                  const parentPage = getSettingsPage(row.page)
                  return (
                    <button
                      key={`${row.page}-${row.subTab ?? row.titleKey}`}
                      type="button"
                      onClick={() => handleSelectSearchRow(row)}
                      className="flex w-full flex-col items-start gap-0.5 rounded-lg px-2 py-1.5 text-left text-[12.5px] text-sidebar-foreground/85 transition-colors hover:bg-sidebar-accent/65 hover:text-sidebar-foreground"
                    >
                      <span className="max-w-full [overflow-wrap:anywhere]">
                        {t(row.titleKey, { defaultValue: row.defaultTitle })}
                      </span>
                      {parentPage ? (
                        <span className="max-w-full text-[12px] text-muted-foreground">
                          {t(parentPage.titleKey)}
                        </span>
                      ) : null}
                    </button>
                  )
                })}
              </div>
            ) : null}
            {visibleMenuGroups.map((group) => (
              <div key={group.id} className="space-y-0.5">
                <p className="mb-1 hidden px-2 text-[11px] font-medium text-muted-foreground/75 [@media(min-width:481px)_and_(min-height:640px)]:block">
                  {t(group.labelKey)}
                </p>
                {group.items.map((item) => {
                  const active = activeNavigationTab === item.id
                  return (
                    <button
                      key={item.id}
                      type="button"
                      title={t(item.titleKey)}
                      aria-label={t(item.titleKey)}
                      onClick={() => setSettingsTab(item.id)}
                      aria-current={active ? 'page' : undefined}
                      className={`group flex min-h-8 w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-[12.5px] font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-[480px]:justify-center ${
                        active
                          ? 'bg-background text-foreground shadow-xs'
                          : 'text-sidebar-foreground/75 hover:bg-background/55 hover:text-sidebar-foreground'
                      }`}
                    >
                      <span
                        className={`flex shrink-0 items-center justify-center transition-colors ${
                          active
                            ? 'text-foreground'
                            : 'text-sidebar-foreground/70 group-hover:text-sidebar-foreground'
                        }`}
                      >
                        {(() => {
                          const Icon = settingsIcons[item.icon]
                          return <Icon className="size-3.5" />
                        })()}
                      </span>
                      <span className="min-w-0 flex-1 max-[480px]:hidden">{t(item.titleKey)}</span>
                    </button>
                  )
                })}
              </div>
            ))}
          </nav>

          <div
            className="hidden items-center justify-between gap-2 border-t border-border/50 px-3 py-2.5 text-[11px] text-muted-foreground/80 sm:flex"
            aria-live="polite"
          >
            <span className="truncate">{t('page.globalScope')}</span>
            {saveStatus === 'failed' ? (
              <button
                type="button"
                className="flex items-center gap-1 text-destructive hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={retrySettingsSave}
                title={t('page.retrySave')}
                aria-label={t('page.retrySave')}
              >
                <RefreshCw className="size-3" aria-hidden="true" />
                {t('page.failed')}
              </button>
            ) : (
              <span>{t(`page.${saveStatus}`)}</span>
            )}
          </div>
        </aside>

        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
          <div className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-border/50 px-5">
            <div className="min-w-0 flex-1 truncate text-[13.5px] font-semibold text-foreground">
              {activePageDef ? t(activePageDef.titleKey) : t('page.title')}
            </div>
            <Button
              variant="ghost"
              size="icon"
              className="size-7 shrink-0 rounded-lg text-muted-foreground hover:text-foreground"
              onClick={closeSettingsPage}
              title={t('page.close', { defaultValue: 'Close' })}
              aria-label={t('page.close', { defaultValue: 'Close' })}
            >
              <X className="size-4" />
            </Button>
          </div>

          {isSettingsFullPanelTab(effectiveSettingsTab) ? (
            <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overflow-x-hidden text-[13px]">
              {activePanelContent}
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto text-[13px]">
              {effectiveSettingsTab === 'general' ||
              effectiveSettingsTab === 'permission' ||
              effectiveSettingsTab === 'memory' ? (
                activePanelContent
              ) : (
                <div className="w-full px-5 py-5">{activePanelContent}</div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
