import { app, Menu, Tray, nativeImage } from 'electron'
import { join } from 'path'
import { mkdirSync, readFileSync } from 'fs'
import { hostname, release } from 'os'
import { createLogger } from '../../shared/logger'
import { runLoggedStartupStep } from './crash-diagnostics'
import { registerFsHandlers } from '../ipc/fs-handlers'
import { registerAgentChangeHandlers } from '../ipc/agent-change-handlers'
import { registerSubAgentHistoryHandlers } from '../ipc/sub-agent-history-handlers'
import { registerShellHandlers } from '../ipc/shell-handlers'
import { registerApiProxyHandlers } from '../ipc/api-proxy'
import { registerSkillsHandlers } from '../ipc/skills-handlers'
import { registerSoulsHandlers } from '../ipc/souls-handlers'
import { registerAgentsHandlers } from '../ipc/agents-handlers'
import { registerPromptsHandlers } from '../ipc/prompts-handlers'
import { registerCommandsHandlers } from '../ipc/commands-handlers'
import { registerProcessManagerHandlers } from '../ipc/process-manager'
import { registerTerminalHandlers } from '../ipc/terminal-handlers'
import { registerGoalRuntimeHandlers } from '../ipc/goal-runtime-handlers'
import { registerMemoryAutomationHandlers } from '../ipc/memory-automation-handlers'
import { registerExtensionHandlers } from '../ipc/extension-handlers'
import { getExtensionManager } from '../extensions/extension-runtime'
import { registerChannelHandlers } from '../ipc/channel-handlers'
import type { ChannelManager } from '../channels/channel-manager'
import { registerMcpHandlers } from '../ipc/mcp-handlers'
import type { McpManager } from '../mcp/mcp-manager'
import { registerInputHandlers } from '../ipc/input-handlers'
import { registerRemoteHandlers } from '../ipc/remote-handlers'
import {
  getActiveRemoteNodeId,
  handleRemoteOAuthCallback,
  loadOfflineWorkspaceIds,
  requestAccountSyncApi
} from '../remote/account-client'
import { CronLeaseClient } from '../cron/cron-lease-client'
import { BriefSyncWriter } from '../cron/brief-sync-writer'
import { setBriefSyncWriter, setCronLeaseClient } from '../cron/cron-scheduler'
import { EntrySessionRouter, setEntrySessionRouter } from '../channels/entry-session-router'
import { AccountAssistantStore } from '../assistant/account-assistant-store'
import { workspaceMemoryDataRoot } from '../lib/workspace-memory-path'
import { olaDataRoot, olaExternalDataHome } from '../lib/ola-data-root'
import { togglePetWindow } from '../ipc/pet-handlers'
import { registerCredentialsHandlers } from '../ipc/credentials-handlers'
import { registerOauthHandlers } from '../ipc/oauth-handlers'
import { registerGitHandlers } from '../ipc/git-handlers'
import { registerAcpCatalogHandlers } from '../acp/acp-ipc-handlers'
import { startAgentScanInBackground } from '../acp/agent-scanner'
import { registerProviderHandlers } from '../ipc/provider-handlers'
import { registerAgentRuntimeDataHandlers } from '../ipc/agent-runtime-data-handlers'
import { registerTeamRuntimeHandlers } from '../ipc/team-runtime-handlers'
import { registerRuntimeJobHandlers } from '../ipc/runtime-job-handlers'
import { cleanupExpiredUsageEvents } from '../db/usage-events-dao'
import { registerMessagePackHandler } from '../ipc/messagepack-handler'

const log = createLogger('Main')

const USAGE_EVENTS_STARTUP_CLEANUP_DELAY_MS = 5000
const USAGE_EVENTS_CLEANUP_INTERVAL_MS = 30 * 60 * 1000

export function ensureGlobalMemoryHome(workspaceId = 'local-personal'): string {
  const rootPath = workspaceMemoryDataRoot(olaDataRoot(), workspaceId)
  mkdirSync(join(rootPath, 'memory'), { recursive: true })
  return rootPath
}

export function scheduleUsageEventsStartupCleanup(isQuiting: () => boolean): void {
  const runCleanup = (): void => {
    if (isQuiting()) return

    void cleanupExpiredUsageEvents()
      .then((result) => {
        if (result.deleted <= 0) return

        log.info(
          `[UsageEvents] Aggregated and deleted ${result.deleted} raw analytics log entries older than ${new Date(
            result.cutoff
          ).toISOString()}`
        )
      })
      .catch((error) => {
        log.warn('[UsageEvents] Failed to clean expired analytics logs:', error)
      })
  }

  setTimeout(runCleanup, USAGE_EVENTS_STARTUP_CLEANUP_DELAY_MS)
  const interval = setInterval(runCleanup, USAGE_EVENTS_CLEANUP_INTERVAL_MS)
  interval.unref?.()
}

export function setMacDockIcon(iconMacPath: string): void {
  if (process.platform !== 'darwin' || !app.dock) return

  try {
    app.dock.setIcon(nativeImage.createFromPath(iconMacPath))
  } catch (error) {
    log.warn('[Main] Failed to set macOS dock icon:', error)
  }
}

export interface TrayMenuLabels {
  showApp: string
  openRemoteWorkbench: string
  showPetWindow: string
  exit: string
}

const TRAY_MENU_LABELS: Record<string, TrayMenuLabels> = {
  zh: {
    showApp: '显示主窗口',
    openRemoteWorkbench: '打开远程工作台',
    showPetWindow: '显示桌面宠物',
    exit: '退出 Ola'
  },
  en: {
    showApp: 'Show App',
    openRemoteWorkbench: 'Open Remote Workbench',
    showPetWindow: 'Show Pet Window',
    exit: 'Exit'
  },
  ja: {
    showApp: 'アプリを表示',
    openRemoteWorkbench: 'リモートワークベンチを開く',
    showPetWindow: 'デスクトップペットを表示',
    exit: '終了'
  },
  ko: {
    showApp: '앱 표시',
    openRemoteWorkbench: '원격 워크벤치 열기',
    showPetWindow: '데스크톱 펫 표시',
    exit: '종료'
  }
}

export function resolveTrayMenuLabels(language?: string | null): TrayMenuLabels {
  const raw = (language || '').trim().toLowerCase().replace(/_/g, '-')
  const base = raw.split('-')[0]
  if (base && TRAY_MENU_LABELS[base]) {
    return TRAY_MENU_LABELS[base]
  }
  return TRAY_MENU_LABELS.en
}

interface ActiveTrayState {
  tray: Tray
  onShowMainWindow: () => void
  onShowSshWindow: () => void
  onQuit: () => void
}

let activeTrayState: ActiveTrayState | null = null

function applyTrayContextMenu(state: ActiveTrayState, language?: string | null): void {
  const effectiveLang = language ?? (typeof app?.getLocale === 'function' ? app.getLocale() : 'en')
  const labels = resolveTrayMenuLabels(effectiveLang)
  const contextMenu = Menu.buildFromTemplate([
    {
      label: labels.showApp,
      click: () => state.onShowMainWindow()
    },
    {
      label: labels.openRemoteWorkbench,
      click: () => state.onShowSshWindow()
    },
    {
      label: labels.showPetWindow,
      click: () => {
        void togglePetWindow()
      }
    },
    { type: 'separator' },
    {
      label: labels.exit,
      click: () => state.onQuit()
    }
  ])
  state.tray.setContextMenu(contextMenu)
}

export function updateAppTrayLanguage(language?: string | null): void {
  if (!activeTrayState || activeTrayState.tray.isDestroyed()) return
  applyTrayContextMenu(activeTrayState, language)
}

export function createAppTray(options: {
  iconPath: string
  trayTemplatePath: string
  trayTemplateRetinaPath: string
  language?: string | null
  onShowMainWindow: () => void
  onShowSshWindow: () => void
  onQuit: () => void
}): Tray {
  const getTrayIcon = (): ReturnType<typeof nativeImage.createFromPath> => {
    if (process.platform === 'darwin') {
      const image = nativeImage.createFromPath(options.trayTemplatePath)
      image.addRepresentation({
        scaleFactor: 2,
        buffer: readFileSync(options.trayTemplateRetinaPath)
      })
      image.setTemplateImage(true)
      return image
    }
    return nativeImage.createFromPath(options.iconPath)
  }

  const tray = new Tray(getTrayIcon())
  tray.setToolTip('Ola')

  activeTrayState = {
    tray,
    onShowMainWindow: options.onShowMainWindow,
    onShowSshWindow: options.onShowSshWindow,
    onQuit: options.onQuit
  }
  applyTrayContextMenu(activeTrayState, options.language)
  tray.on('click', options.onShowMainWindow)
  return tray
}

export function handleProtocolArguments(commandLine: string[]): void {
  const rawCallback = commandLine.find((arg) => {
    const normalized = arg.replace(/^['"]|['"]$/g, '')
    return normalized.toLowerCase().includes('ola://auth/callback')
  })
  const rawValue = rawCallback?.replace(/^['"]|['"]$/g, '')
  const callbackStart = rawValue?.toLowerCase().indexOf('ola://auth/callback') ?? -1
  const callbackUrl = callbackStart >= 0 ? rawValue?.slice(callbackStart) : undefined
  if (callbackUrl) {
    log.info('[RemoteAuth] OAuth callback received')
    void handleRemoteOAuthCallback(callbackUrl).catch((error) => {
      log.error('[RemoteAuth] OAuth callback failed:', error)
    })
  }
}

let activeAccountAssistantStore: AccountAssistantStore | null = null

export function getAccountAssistantStore(): AccountAssistantStore | null {
  return activeAccountAssistantStore
}

/**
 * Wires Phase 2–4 unification runtime singletons during Main-process startup:
 * - WP-2.4: CronLeaseClient & BriefSyncWriter
 * - WP-3.1: AccountAssistantStore
 * - WP-3.2: EntrySessionRouter
 */
export function initializeUnificationRuntime(dataDir?: string): {
  leaseClient: CronLeaseClient
  briefWriter: BriefSyncWriter
  entryRouter: EntrySessionRouter
  assistantStore: AccountAssistantStore
} {
  const rootDir = dataDir ?? olaDataRoot()
  const leaseClient = new CronLeaseClient({
    request: requestAccountSyncApi,
    deviceClass: 'desktop'
  })
  const briefWriter = new BriefSyncWriter({
    deviceId: getActiveRemoteNodeId()
  })
  setCronLeaseClient(leaseClient)
  setBriefSyncWriter(briefWriter)

  const entryRouter = new EntrySessionRouter(join(rootDir, 'entry-routing.json'))
  setEntrySessionRouter(entryRouter)

  const assistantStore = new AccountAssistantStore({
    filePath: join(rootDir, 'account-assistant-profile.json'),
    deviceId: getActiveRemoteNodeId()
  })
  assistantStore.load()
  activeAccountAssistantStore = assistantStore

  return { leaseClient, briefWriter, entryRouter, assistantStore }
}

export function registerCoreIpcHandlers(
  channelManager: ChannelManager,
  mcpManager: McpManager
): void {
  registerAgentRuntimeDataHandlers()
  registerRuntimeJobHandlers()
  // Catalog and extension panes request their initial data during the first renderer paint.
  registerAgentsHandlers()
  registerExtensionHandlers()
  // Lazy-activation idle sweep: hibernates extension contexts that have been idle past timeout.
  getExtensionManager().startIdleSweep()
  // Install every synchronous IPC surface before creating the window.
  registerFsHandlers()
  registerAgentChangeHandlers()
  registerSubAgentHistoryHandlers()
  registerShellHandlers()
  registerApiProxyHandlers()
  registerSkillsHandlers()
  registerSoulsHandlers()
  registerPromptsHandlers()
  registerCommandsHandlers()
  registerProcessManagerHandlers()
  registerTerminalHandlers()
  registerGoalRuntimeHandlers()
  registerMemoryAutomationHandlers()
  registerChannelHandlers(channelManager)
  registerMcpHandlers(mcpManager)
  registerInputHandlers()
  registerRemoteHandlers()
  const unification = initializeUnificationRuntime()
  registerMessagePackHandler<{ pluginId: string }>(
    'channel:entry-routing:get',
    (args) =>
      unification.entryRouter.getConfig().rules[args?.pluginId] ?? {
        pluginId: args?.pluginId ?? '',
        mergeIntoMainSession: false,
        allowGroupMerge: false
      }
  )
  registerMessagePackHandler<{
    pluginId: string
    mergeIntoMainSession: boolean
    allowGroupMerge?: boolean
    mainSessionId?: string | null
  }>('channel:entry-routing:set', (args) =>
    unification.entryRouter.setChannelRule({
      pluginId: args.pluginId,
      mergeIntoMainSession: Boolean(args.mergeIntoMainSession),
      allowGroupMerge: Boolean(args.allowGroupMerge),
      mainSessionId: args.mainSessionId ?? null
    })
  )
  registerTeamRuntimeHandlers()
  runLoggedStartupStep('register_credentials_handlers', registerCredentialsHandlers)
  registerOauthHandlers()
  registerGitHandlers()
  registerAcpCatalogHandlers()
  startAgentScanInBackground()
  registerProviderHandlers()
}

export function registerAppInfoHandlers(): void {
  registerMessagePackHandler<void>('app:homedir', () => olaExternalDataHome())
  registerMessagePackHandler<{ workspaceId?: string } | undefined>(
    'app:global-memory-home',
    async (args) => {
      const workspaceId = args?.workspaceId ?? 'local-personal'
      if (workspaceId !== 'local-personal' && !(await loadOfflineWorkspaceIds()).has(workspaceId))
        throw new Error('Memory workspace is not available')
      return ensureGlobalMemoryHome(workspaceId)
    }
  )
  registerMessagePackHandler<void>('app:system-info', () => ({
    machineName: hostname(),
    platform: process.platform,
    arch: process.arch,
    release: release()
  }))
}
