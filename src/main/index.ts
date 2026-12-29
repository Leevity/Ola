import { app, BrowserWindow, ipcMain, protocol, session, type Tray } from 'electron'
import { join } from 'path'
import { pathToFileURL } from 'url'
import { createLogger } from '../shared/logger'
import {
  configureChromiumCachePaths,
  configureChromiumFeatures,
  configureRendererHeapLimit,
  configureSystemProxy,
  syncMacOSShellEnvironment
} from './bootstrap/environment'
import { registerImageAndClipboardHandlers } from './bootstrap/image-ipc'
import {
  attachWindowCrashLogging,
  recordCrash,
  recordStartupStep,
  runLoggedStartupStep,
  runLoggedStartupStepAsync
} from './bootstrap/crash-diagnostics'
import { registerBuiltinChannelFactories } from './bootstrap/channel-factories'
import {
  forgetVisibleSessionWindow,
  rememberVisibleSessionWindow,
  routeRuntimeSync,
  type RuntimeSyncWindowRegistry
} from './bootstrap/runtime-sync'
import {
  createAppTray,
  handleProtocolArguments,
  registerAppInfoHandlers,
  registerCoreIpcHandlers,
  scheduleUsageEventsStartupCleanup,
  setMacDockIcon
} from './bootstrap/tray-and-lifecycle'

import icon from '../../resources/icon.png?asset'
import icon_mac from '../../resources/icon-mac.png?asset'
import trayTemplate from '../../resources/trayTemplate.png?asset'
import trayTemplateRetina from '../../resources/trayTemplate@2x.png?asset'

import { registerImageGenerationHandlers } from './ipc/image-generation-handlers'
import {
  flushSettingsSync,
  initializeSettingsCache,
  readPersistedSettingsState,
  registerSettingsHandlers
} from './ipc/settings-handlers'
import { killAllManagedProcesses } from './ipc/process-manager'
import { killAllTerminalSessions } from './ipc/terminal-handlers'
import { registerDbHandlers } from './ipc/db-handlers'
import { readConfig, registerConfigHandlers } from './ipc/secure-key-store'
import { registerTsRuntimeHandlers } from './ipc/ts-runtime-handlers'
import { getExtensionManager } from './extensions/extension-runtime'
import { FeatureModuleRegistry } from './extensions/feature-module-registry'
import { registerRunTraceHandlers } from './ipc/run-trace-handlers'
import { registerDataMaintenanceHandlers } from './ipc/data-maintenance-handlers'
import { autoStartChannels } from './ipc/channel-handlers'
import { ChannelManager } from './channels/channel-manager'
import { autoConnectMcpServers, stopMcpOAuthFlows } from './ipc/mcp-handlers'
import { registerCronHandlers } from './ipc/cron-handlers'
import { registerZiweiHandlers } from './ipc/ziwei-handlers'
import { registerInputDraftHandlers } from './ipc/input-draft-handlers'
import { registerHooksHandlers } from './ipc/hooks-handlers'
import { closeAllRemoteSessions } from './ipc/remote-handlers'
import { handleRemoteOAuthCallback, loadOfflineWorkspaceIds } from './remote/account-client'
import { configureIsolatedElectronUserData } from './lib/isolated-electron-user-data'
import { registerNotifyHandlers } from './ipc/notify-handlers'
import {
  installBuiltinPets,
  markPetClosedForAppQuit,
  registerPetHandlers
} from './ipc/pet-handlers'
import { registerScreenshotHandlers } from './ipc/screenshot-handlers'
import {
  hydrateDesktopAutomationConfig,
  registerDesktopAutomationHandlers,
  shutdownDesktopEngineOnQuit
} from './ipc/desktop-automation-handlers'
import {
  hydrateVoiceConfig,
  registerVoiceHandlers,
  shutdownVoiceOnQuit
} from './ipc/voice-handlers'
import { registerLocalLlmHandlers, shutdownLocalLlmOnQuit } from './ipc/local-llm-handlers'
import { getLocalLlmService } from './local-llm/service'
import { registerWebSearchHandlers } from './ipc/web-search-handlers'
import { registerBrowserHandlers } from './ipc/browser-handlers'
import { registerImageGifHandlers } from './ipc/image-gif-handlers'
import { registerDrawGraphHandlers } from './ipc/draw-graph-handlers'
import { registerMediaRuntimeHandlers } from './ipc/media-runtime-handlers'
import { registerBillingHandlers } from './ipc/billing-handlers'
import { registerE2eHandlers } from './ipc/e2e-handlers'
import { acpSessionManager } from './acp/acp-session-manager'
import { registerMigrationHandlers } from './ipc/migration-handlers'
import { registerSyncHandlers } from './ipc/sync-handlers'
import { registerWikiHandlers } from './ipc/wiki-handlers'
import { registerCodeGraphHandlers } from './ipc/codegraph-handlers'
import { restoreBusinessHandoverIfEnabled } from './db/business-handover-state'
import {
  quiesceDesktopLegacyBusinessWriter,
  resumeDesktopTsChannelWriter
} from './runtime/business-handover-quiesce'
import { desktopRuntime } from './runtime/desktop-runtime'
import { stopCodeGraphSync } from './lib/codegraph-sync'
import { loadPersistedJobs, cancelAllJobs } from './cron/cron-scheduler'
import { McpManager } from './mcp/mcp-manager'
import { closeDb } from './db/database'
import { registerSshHandlers, closeAllSshSessions } from './ipc/ssh-handlers'
import { getCrashLogDir, getNativeCrashDumpsDir, startNativeCrashReporter } from './crash-logger'
import { setupAutoUpdater } from './updater'
import {
  beginWindowWorkspaceRegistration,
  getTrustedWorkspaceRegistrationWindow,
  getRegisteredWindowWorkspace,
  isWindowRegisteredForChannelTasks,
  registerWindowWorkspace,
  safeSendMessagePackToWindow
} from './window-ipc'
import { authorizeChannelSessionWorkspace } from './channels/channel-session-workspace'
import { registerMessagePackHandler } from './ipc/messagepack-handler'
import { decodeMessagePackPayload, toMessagePackChannel } from '../shared/messagepack/binary-ipc'
import * as sessionsDao from './db/sessions-dao'
import {
  configureBuiltInBrowserSession,
  flushBuiltInBrowserStorage,
  getBuiltInBrowserStorageSessions,
  shouldUseDefaultBrowserSession
} from './browser/browser-emulation'
import { browserPartitionForWorkspace } from '../shared/browser-plugin'
import { assertTrustedRendererIpcEvent, registerTrustedRendererUrl } from './renderer-security'
import {
  acknowledgeChannelTaskDelivery,
  closeChannelTaskInbox,
  flushPendingChannelTasks,
  setPluginManager
} from './channels/auto-reply'

const log = createLogger('Main')

// Delay import of @electron-toolkit/utils to avoid accessing app before ready
let electronApp: { setAppUserModelId: (id: string) => void }
let optimizer: { watchWindowShortcuts: (window: BrowserWindow) => void }
let is: { dev: boolean }

const channelManager = new ChannelManager()
setPluginManager(channelManager)
registerBuiltinChannelFactories(channelManager)

const mcpManager = new McpManager()

let mainWindow: BrowserWindow | null = null
let sshWindow: BrowserWindow | null = null
let tray: Tray | null = null
let isQuiting = false
const detachedSessionWindows = new Map<string, BrowserWindow>()

function showMainWindow(): void {
  if (!mainWindow) {
    createWindow()
    return
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore()
  }
  mainWindow.show()
  mainWindow.focus()
}

function buildRendererUrl(searchParams?: URLSearchParams): string {
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    const baseUrl = new URL(process.env['ELECTRON_RENDERER_URL'])
    if (searchParams) {
      for (const [key, value] of searchParams.entries()) {
        baseUrl.searchParams.set(key, value)
      }
    }
    return baseUrl.toString()
  }

  const fileUrl = pathToFileURL(join(__dirname, '../renderer/index.html'))
  if (searchParams) {
    for (const [key, value] of searchParams.entries()) {
      fileUrl.searchParams.set(key, value)
    }
  }
  return fileUrl.toString()
}

function buildBundledRendererUrl(searchParams?: URLSearchParams): string {
  const fileUrl = pathToFileURL(join(__dirname, '../renderer/index.html'))
  if (searchParams) {
    for (const [key, value] of searchParams.entries()) {
      fileUrl.searchParams.set(key, value)
    }
  }
  return fileUrl.toString()
}

async function loadRendererWindow(
  window: BrowserWindow,
  searchParams?: URLSearchParams
): Promise<void> {
  const rendererUrl = buildRendererUrl(searchParams)
  registerTrustedRendererUrl(window, rendererUrl)
  try {
    await window.loadURL(rendererUrl)
  } catch (error) {
    if (!is.dev || rendererUrl.startsWith('file:')) throw error
    const fallbackUrl = buildBundledRendererUrl(searchParams)
    registerTrustedRendererUrl(window, fallbackUrl)
    log.warn('[Main] Dev renderer failed to load; falling back to bundled renderer', {
      rendererUrl,
      fallbackUrl,
      error: error instanceof Error ? error.message : String(error)
    })
    await window.loadURL(fallbackUrl)
  }
}

function showSshWindow(): void {
  if (!sshWindow || sshWindow.isDestroyed()) {
    void createSshWindow()
    return
  }
  if (sshWindow.isMinimized()) {
    sshWindow.restore()
  }
  sshWindow.show()
  sshWindow.focus()
}

function getAttachedDetachedSessionWindow(sessionId: string): BrowserWindow | null {
  const existing = detachedSessionWindows.get(sessionId)
  if (!existing) return null
  if (existing.isDestroyed()) {
    detachedSessionWindows.delete(sessionId)
    return null
  }
  return existing
}

const runtimeSyncRegistry: RuntimeSyncWindowRegistry = {
  getMainWindow: () => mainWindow,
  getAttachedDetachedSessionWindow,
  getAllDetachedSessionWindows: () => detachedSessionWindows.values()
}

function focusDetachedSessionWindow(sessionId: string): boolean {
  const window = getAttachedDetachedSessionWindow(sessionId)
  if (!window) return false
  if (window.isMinimized()) {
    window.restore()
  }
  window.show()
  window.focus()
  return true
}

function closeDetachedSessionWindow(sessionId: string): boolean {
  const window = getAttachedDetachedSessionWindow(sessionId)
  if (!window) return false
  detachedSessionWindows.delete(sessionId)
  window.close()
  return true
}

async function openDetachedSessionWindow(
  sessionId: string,
  workspaceId: string
): Promise<{ handled: boolean; created?: boolean; error?: string }> {
  if (!sessionId || !workspaceId) {
    return { handled: false, error: 'missing-session-or-workspace-id' }
  }
  if (focusDetachedSessionWindow(sessionId)) {
    return { handled: true, created: false }
  }
  const sessionRecord = await sessionsDao.getSession(sessionId, workspaceId)
  if (!sessionRecord) {
    return { handled: false, error: 'session-not-found' }
  }

  const window = new BrowserWindow({
    width: 1100,
    height: 820,
    minWidth: 760,
    minHeight: 560,
    show: false,
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hidden' as const, trafficLightPosition: { x: 12, y: 12 } }
      : { frame: false }),
    autoHideMenuBar: true,
    icon: icon,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true
    }
  })

  detachedSessionWindows.set(sessionId, window)
  configureAppWindow(window, {
    onClosed: () => {
      if (detachedSessionWindows.get(sessionId) === window) {
        detachedSessionWindows.delete(sessionId)
      }
    }
  })

  const params = new URLSearchParams({
    appView: 'session',
    sessionId,
    layoutWindowScope: `session:${sessionId}`
  })

  try {
    await loadRendererWindow(window, params)
    return { handled: true, created: true }
  } catch (error) {
    detachedSessionWindows.delete(sessionId)
    if (!window.isDestroyed()) window.destroy()
    log.error('[Main] Failed to open detached session window:', sessionId, error)
    return { handled: false, error: 'window-load-failed' }
  }
}

function registerWindowControlHandlers(): void {
  registerMessagePackHandler<{ workspaceId: string; deliveryId: string }>(
    'plugin:session-task:ack',
    async (args, event) => {
      const targetWindow = getTrustedWorkspaceRegistrationWindow(event)
      if (
        !targetWindow ||
        typeof args?.deliveryId !== 'string' ||
        !args.deliveryId ||
        args.deliveryId.length > 128 ||
        !isWindowRegisteredForChannelTasks(targetWindow, args.workspaceId)
      )
        throw new Error('CHANNEL_TASK_DELIVERY_UNAVAILABLE')
      const workspaceId = await authorizeChannelSessionWorkspace(
        args.workspaceId,
        loadOfflineWorkspaceIds
      )
      return { acknowledged: acknowledgeChannelTaskDelivery(workspaceId, args.deliveryId) }
    }
  )
  registerMessagePackHandler<{ workspaceId: string }>(
    'window:workspace:set',
    async (args, event) => {
      const targetWindow = getTrustedWorkspaceRegistrationWindow(event)
      if (!targetWindow) throw new Error('WINDOW_WORKSPACE_UNAVAILABLE')
      const version = beginWindowWorkspaceRegistration(targetWindow)
      const workspaceId = await authorizeChannelSessionWorkspace(
        args?.workspaceId,
        loadOfflineWorkspaceIds
      )

      if (!registerWindowWorkspace(targetWindow, workspaceId, version, targetWindow === mainWindow))
        throw new Error('WINDOW_WORKSPACE_SUPERSEDED')
      if (targetWindow === mainWindow)
        void flushPendingChannelTasks(workspaceId).catch((error) => {
          if (error instanceof Error && error.message === 'CHANNEL_HANDOVER_QUIESCED') return
          log.warn('[AutoReply] Failed to flush pending channel tasks:', error)
        })
      return { workspaceId }
    }
  )
  registerMessagePackHandler<void>('window:minimize', (_args, event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize()
  })
  registerMessagePackHandler<void>('window:maximize', (_args, event) => {
    const targetWindow = BrowserWindow.fromWebContents(event.sender)
    if (!targetWindow) return
    if (targetWindow.isMaximized()) targetWindow.unmaximize()
    else targetWindow.maximize()
  })
  registerMessagePackHandler<void>('window:close', (_args, event) => {
    BrowserWindow.fromWebContents(event.sender)?.close()
  })
  registerMessagePackHandler<void>('window:isMaximized', (_args, event) => {
    return BrowserWindow.fromWebContents(event.sender)?.isMaximized() ?? false
  })
  registerMessagePackHandler<void>('ssh-window:open', () => {
    showSshWindow()
    return { success: true }
  })
  registerMessagePackHandler<string>('session-window:open', async (sessionId, event) => {
    const senderWindow = getTrustedWorkspaceRegistrationWindow(event)
    if (!senderWindow) throw new Error('UNTRUSTED_IPC_SENDER')
    const workspaceId = getRegisteredWindowWorkspace(senderWindow)
    if (!workspaceId) throw new Error('WINDOW_WORKSPACE_UNAVAILABLE')
    return openDetachedSessionWindow(sessionId, workspaceId)
  })
  registerMessagePackHandler<string>('session-window:focus-if-open', (sessionId, event) => {
    if (!getTrustedWorkspaceRegistrationWindow(event)) throw new Error('UNTRUSTED_IPC_SENDER')
    return { handled: focusDetachedSessionWindow(sessionId) }
  })

  ipcMain.on(toMessagePackChannel('agent:session-visibility'), (event, bytes: Uint8Array) => {
    assertTrustedRendererIpcEvent(event)
    rememberVisibleSessionWindow(
      event,
      decodeMessagePackPayload<{ sessionId?: string; visible?: boolean }>(bytes)
    )
  })
  for (const syncChannel of [
    'session-runtime:sync',
    'session-control:sync',
    'agent-runtime:sync'
  ] as const) {
    ipcMain.on(toMessagePackChannel(syncChannel), (event, bytes: Uint8Array) => {
      assertTrustedRendererIpcEvent(event)
      routeRuntimeSync(event, syncChannel, decodeMessagePackPayload(bytes), runtimeSyncRegistry)
    })
  }
}

function configureBuiltInBrowserPermissions(): void {
  const isAppWindow = (webContents: Electron.WebContents | null | undefined): boolean =>
    Boolean(webContents && !webContents.isDestroyed() && webContents.getType() === 'window')
  const allowForAppWindow = (
    webContents: Electron.WebContents | null | undefined,
    permission: string
  ): boolean =>
    isAppWindow(webContents) && (permission === 'media' || permission === 'display-capture')
  for (const browserSession of getBuiltInBrowserStorageSessions()) {
    browserSession.setPermissionCheckHandler((webContents, permission) =>
      allowForAppWindow(webContents, permission)
    )
    browserSession.setPermissionRequestHandler((webContents, permission, callback) => {
      callback(allowForAppWindow(webContents, permission))
    })
  }
}

function configureAppWindow(
  window: BrowserWindow,
  options?: { hideOnClose?: boolean; onClosed?: () => void }
): void {
  window.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    const sourceUrl = params.src ?? ''
    const isHttpUrl = /^https?:\/\//i.test(sourceUrl)
    const workspaceId = getRegisteredWindowWorkspace(window)
    const expectedPartition = workspaceId ? browserPartitionForWorkspace(workspaceId) : null
    const isAllowedPartition =
      workspaceId !== null &&
      (shouldUseDefaultBrowserSession(workspaceId ?? undefined)
        ? !params.partition
        : params.partition === expectedPartition)

    if (!isHttpUrl || !isAllowedPartition) {
      event.preventDefault()
      log.warn('[Main] Blocked unsafe webview attachment', {
        sourceUrl,
        partition: params.partition
      })
      return
    }

    delete webPreferences.preload
    delete webPreferences.additionalArguments
    webPreferences.nodeIntegration = false
    webPreferences.nodeIntegrationInSubFrames = false
    webPreferences.contextIsolation = true
    webPreferences.sandbox = true
    webPreferences.webSecurity = true
    webPreferences.allowRunningInsecureContent = false
    const browserSession = params.partition
      ? session.fromPartition(params.partition)
      : session.defaultSession
    browserSession.setPermissionCheckHandler(() => false)
    browserSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
      callback(false)
    })
  })

  window.on('maximize', () => safeSendMessagePackToWindow(window, 'window:maximized', true))
  window.on('unmaximize', () => safeSendMessagePackToWindow(window, 'window:maximized', false))
  window.on('ready-to-show', () => window.show())
  window.on('close', (event) => {
    if (options?.hideOnClose && !isQuiting) {
      event.preventDefault()
      window.hide()
    }
  })
  window.on('closed', () => {
    forgetVisibleSessionWindow(window.id)
    options?.onClosed?.()
  })
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    show: false,
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hidden' as const, trafficLightPosition: { x: 12, y: 12 } }
      : { frame: false }),
    autoHideMenuBar: true,
    icon: icon,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true
    }
  })

  const window = mainWindow
  if (!window) return

  configureAppWindow(window, {
    hideOnClose: true,
    onClosed: () => {
      mainWindow = null
    }
  })

  void loadRendererWindow(window, new URLSearchParams({ layoutWindowScope: 'primary' }))
  if (process.env.OLA_OPEN_DEVTOOLS === '1') {
    window.webContents.once('did-finish-load', () => {
      if (!window.isDestroyed() && !window.webContents.isDevToolsOpened()) {
        window.webContents.openDevTools({ mode: 'detach' })
      }
    })
  }

  const clampZoom = (zoom: number): number => Math.min(2.0, Math.max(0.75, zoom))
  window.webContents.on('before-input-event', (event, input) => {
    if (input.control || input.meta) {
      if (
        window === mainWindow &&
        input.type === 'keyDown' &&
        input.key.toLowerCase() === 'w' &&
        !input.alt &&
        !input.shift
      ) {
        event.preventDefault()
        window.webContents
          .executeJavaScript('window.dispatchEvent(new CustomEvent("ola:close-active-tab"))')
          .catch(() => {})
        return
      }
      if (input.key === '=' || input.key === '+') {
        window.webContents.setZoomFactor(clampZoom(window.webContents.getZoomFactor() + 0.1))
      } else if (input.key === '-') {
        window.webContents.setZoomFactor(clampZoom(window.webContents.getZoomFactor() - 0.1))
      } else if (input.key === '0') {
        window.webContents.setZoomFactor(1.0)
      }
    }
  })
  window.webContents.setVisualZoomLevelLimits(1, 5).catch(() => {})
}

async function createSshWindow(): Promise<void> {
  if (sshWindow && !sshWindow.isDestroyed()) {
    showSshWindow()
    return
  }

  sshWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 940,
    minHeight: 640,
    show: false,
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hidden' as const, trafficLightPosition: { x: 12, y: 12 } }
      : { frame: false }),
    autoHideMenuBar: true,
    icon: icon,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false
    }
  })

  const window = sshWindow
  if (!window) return
  configureAppWindow(window, {
    onClosed: () => {
      sshWindow = null
    }
  })
  await loadRendererWindow(
    window,
    new URLSearchParams({ appView: 'ssh', layoutWindowScope: 'ssh' })
  )
}

process.on('uncaughtException', (err) => {
  recordCrash('main_uncaught_exception', { error: err })
  try {
    log.error('[Main] Uncaught exception:', err)
  } catch {
    // A detached or broken stderr stream must not recursively trigger this handler.
  }
})

process.on('unhandledRejection', (reason) => {
  recordCrash('main_unhandled_rejection', { reason })
  try {
    log.error('[Main] Unhandled rejection:', reason)
  } catch {
    // A detached or broken stderr stream must not recursively trigger this handler.
  }
})

app.on('child-process-gone', (_event, details) => {
  log.error('[Main] App child-process-gone:', details)
  recordCrash('app_child_process_gone', { details })
})

let quitStateFlushed = false
let quitStateFlushStarted = false
let backgroundServicesStopped = false

const mainFeatureModules = new FeatureModuleRegistry()

function stopBackgroundServicesForQuit(): void {
  if (backgroundServicesStopped) return
  backgroundServicesStopped = true
  mainFeatureModules.disposeAllSync((moduleId, error) => {
    log.warn(`[FeatureModules] Failed to dispose module ${moduleId}:`, error)
  })
  getExtensionManager().stopIdleSweep()
  channelManager.stopAll()
  mcpManager.disconnectAll()
  stopMcpOAuthFlows()
  killAllManagedProcesses()
  killAllTerminalSessions()
  closeAllSshSessions()
  closeAllRemoteSessions()
  closeDb()
  closeChannelTaskInbox()
}

app.on('before-quit', (event) => {
  isQuiting = true
  if (quitStateFlushed) {
    flushBuiltInBrowserStorage()
    stopBackgroundServicesForQuit()
    return
  }

  event.preventDefault()
  if (quitStateFlushStarted) return
  quitStateFlushStarted = true
  void (async () => {
    await acpSessionManager.disposeAll().catch((error) => {
      log.error('[ACP] Failed to close external agent sessions before quit:', error)
    })
    await markPetClosedForAppQuit().catch((error) => {
      log.error('[Pet] Failed to mark desktop pet closed before quit:', error)
    })
    flushBuiltInBrowserStorage()
    shutdownVoiceOnQuit()
    await shutdownLocalLlmOnQuit()
    await shutdownDesktopEngineOnQuit()
    await desktopRuntime.stop().catch((error) => {
      log.error('[TsRuntime] Failed to stop desktop runtime before quit:', error)
    })
    await flushSettingsSync()
    stopBackgroundServicesForQuit()
    quitStateFlushed = true
    app.quit()
  })()
})

// `ola-media://` feeds <video> elements. Seedance MP4s keep the `moov` atom at the end,
// so Chromium must seek (byte-range requests) to read metadata. Custom schemes that are
// not registered as privileged are not treated as streaming/seekable, and the media
// element fails with MEDIA_ERR_SRC_NOT_SUPPORTED (black player stuck at 0:00).
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'ola-media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true
    }
  }
])
runLoggedStartupStep('configure_isolated_user_data', () => configureIsolatedElectronUserData(app))
startNativeCrashReporter()
runLoggedStartupStep('configure_chromium_cache_paths', () =>
  configureChromiumCachePaths(recordCrash)
)
runLoggedStartupStep('configure_chromium_features', configureChromiumFeatures)
runLoggedStartupStep('configure_renderer_heap_limit', configureRendererHeapLimit)
runLoggedStartupStep('set_app_name', () => {
  app.setName(app.isPackaged ? 'Ola' : 'Ola-dev')
})

const gotSingleInstanceLock = app.requestSingleInstanceLock()
recordStartupStep('request_single_instance_lock', gotSingleInstanceLock ? 'success' : 'failure')
if (!gotSingleInstanceLock) {
  app.quit()
}

if (gotSingleInstanceLock) {
  app.on('open-url', (event, url) => {
    event.preventDefault()
    if (url.startsWith('ola://auth/callback')) {
      log.info('[RemoteAuth] OAuth callback received via open-url')
      void handleRemoteOAuthCallback(url).catch((error) => {
        log.error('[RemoteAuth] OAuth callback failed:', error)
      })
    }
  })

  app.on('second-instance', (_event, commandLine) => {
    handleProtocolArguments(commandLine)
    if (commandLine.some((arg) => arg.includes('appView=ssh'))) {
      showSshWindow()
      return
    }
    showMainWindow()
  })

  app.whenReady().then(async () => {
    recordStartupStep('app_when_ready', 'start')
    recordStartupStep('register_app_protocol', 'start')
    if (app.isPackaged) {
      app.setAsDefaultProtocolClient('ola')
    } else {
      app.setAsDefaultProtocolClient('ola', process.execPath, [app.getAppPath(), '--'])
    }
    recordStartupStep('register_app_protocol', 'success')
    handleProtocolArguments(process.argv)

    const utils = await runLoggedStartupStepAsync(
      'import_electron_toolkit_utils',
      () => import('@electron-toolkit/utils')
    )
    electronApp = utils.electronApp
    optimizer = utils.optimizer
    is = utils.is

    app.on('browser-window-created', (_, window) => {
      optimizer.watchWindowShortcuts(window)
      attachWindowCrashLogging(window)
    })

    // The renderer reattaches TS runs, reads config, and hydrates settings during its first paint.
    registerTsRuntimeHandlers()
    registerConfigHandlers()
    registerSettingsHandlers()
    registerCoreIpcHandlers(channelManager, mcpManager)

    mainFeatureModules
      .register({
        id: 'cron',
        category: 'peripheral',
        register: registerCronHandlers,
        dispose: cancelAllJobs
      })
      .register({ id: 'ziwei', category: 'peripheral', register: registerZiweiHandlers })
      .register({ id: 'screenshot', category: 'peripheral', register: registerScreenshotHandlers })
      .register({
        id: 'desktop-automation',
        category: 'peripheral',
        register: registerDesktopAutomationHandlers
      })
      .register({
        id: 'voice',
        category: 'peripheral',
        register: registerVoiceHandlers
      })
      .register({
        id: 'local-llm',
        category: 'peripheral',
        register: registerLocalLlmHandlers
      })
      .register({ id: 'hooks', category: 'peripheral', register: registerHooksHandlers })
      .register({
        id: 'code-graph',
        category: 'peripheral',
        register: registerCodeGraphHandlers,
        dispose: stopCodeGraphSync
      })
      .register({ id: 'notify', category: 'peripheral', register: registerNotifyHandlers })
      .register({ id: 'web-search', category: 'peripheral', register: registerWebSearchHandlers })
      .register({ id: 'browser', category: 'peripheral', register: registerBrowserHandlers })
      .register({ id: 'image-gif', category: 'peripheral', register: registerImageGifHandlers })
      .register({ id: 'draw-graph', category: 'peripheral', register: registerDrawGraphHandlers })
      .register({
        id: 'media-runtime',
        category: 'peripheral',
        register: registerMediaRuntimeHandlers
      })
      .register({ id: 'billing', category: 'peripheral', register: registerBillingHandlers })
      .register({ id: 'e2e', category: 'peripheral', register: registerE2eHandlers })
      .register({ id: 'migration', category: 'peripheral', register: registerMigrationHandlers })
      .register({ id: 'sync', category: 'peripheral', register: registerSyncHandlers })
      .register({ id: 'wiki', category: 'peripheral', register: registerWikiHandlers })
      .register({
        id: 'image-generation',
        category: 'peripheral',
        register: registerImageGenerationHandlers
      })
      .register({ id: 'run-trace', category: 'diagnostic', register: registerRunTraceHandlers })
      .register({
        id: 'data-maintenance',
        category: 'peripheral',
        register: registerDataMaintenanceHandlers
      })
    mainFeatureModules.activateAllSync({
      onError: (moduleId, error) => {
        log.error(`[FeatureModules] Failed to activate module ${moduleId}:`, error)
      }
    })
    registerAppInfoHandlers()

    await runLoggedStartupStepAsync('restore_business_handover', async () => {
      const marker = await restoreBusinessHandoverIfEnabled()
      if (marker) {
        await quiesceDesktopLegacyBusinessWriter()
        if (process.env.OLA_ENABLE_TS_CHANNEL_RESUME === '1') {
          await resumeDesktopTsChannelWriter()
        }
        log.info(`[BusinessHandover] restored TS ownership from ${marker.manifestPath}`)
      }
    })

    await runLoggedStartupStepAsync('register_db_handlers', () =>
      registerDbHandlers({
        onSessionDeleted: (sessionId) => {
          closeDetachedSessionWindow(sessionId)
        }
      })
    )
    registerWindowControlHandlers()
    registerPetHandlers({ loadRendererWindow, showMainWindow })
    await registerInputDraftHandlers()
    setupAutoUpdater({
      getMainWindow: () => mainWindow,
      markAppWillQuit: () => {
        isQuiting = true
      }
    })
    runLoggedStartupStep('create_main_window', createWindow)
    // Non-blocking background warmup for local llama-server (if enabled and ready).
    void getLocalLlmService()
      .warmupOnAppLaunch()
      .catch((err) => {
        log.warn('[LocalLLM] Background warmup failed:', err)
      })

    await runLoggedStartupStepAsync('sync_macos_shell_environment', syncMacOSShellEnvironment)
    await runLoggedStartupStepAsync('ts_settings_startup', initializeSettingsCache)
    runLoggedStartupStep('hydrate_desktop_automation_config', hydrateDesktopAutomationConfig)
    runLoggedStartupStep('hydrate_voice_config', hydrateVoiceConfig)
    log.info('[TS] settings startup ready')
    await runLoggedStartupStepAsync('reset_pet_desktop_state', markPetClosedForAppQuit)
    await runLoggedStartupStepAsync('configure_system_proxy', configureSystemProxy)
    const browserEmulationStatus = runLoggedStartupStep(
      'configure_builtin_browser_session',
      configureBuiltInBrowserSession
    )
    runLoggedStartupStep(
      'configure_builtin_browser_permissions',
      configureBuiltInBrowserPermissions
    )

    recordCrash('app_started', {
      userDataPath: app.getPath('userData'),
      crashLogDir: getCrashLogDir(),
      nativeCrashDumpsDir: getNativeCrashDumpsDir(),
      browserEmulation: browserEmulationStatus
    })
    log.info(`[CrashLogger] Logs will be written to ${getCrashLogDir()}`)
    log.info(`[CrashLogger] Native crash dumps will be written to ${getNativeCrashDumpsDir()}`)

    runLoggedStartupStep('set_app_user_model_id', () => {
      electronApp.setAppUserModelId('com.ola.app')
    })
    log.info('[TS] legacy runtime global startup skipped; compatibility routes are lazy')

    await runLoggedStartupStepAsync('hydrate_provider_main_mirror', readConfig)
    try {
      await runLoggedStartupStepAsync('ts_runtime_desktop_startup', () =>
        desktopRuntime.start(join(app.getPath('userData'), 'ts-runtime'))
      )
      log.info('[TsRuntime] desktop host ready')
    } catch (error) {
      log.error(
        `[TsRuntime] desktop host startup failed: ${
          error instanceof Error ? error.message : String(error)
        }`
      )
      throw error
    }

    await runLoggedStartupStepAsync('register_ssh_handlers', registerSshHandlers)
    log.info('[TS] TypeScript runtime is authoritative; legacy executable startup is removed')
    await runLoggedStartupStepAsync('load_persisted_jobs', loadPersistedJobs)
    registerImageAndClipboardHandlers()

    void autoStartChannels(channelManager)
    void autoConnectMcpServers(mcpManager)

    setMacDockIcon(icon_mac)
    scheduleUsageEventsStartupCleanup(() => isQuiting)
    if (!tray) {
      const persistedLanguage = readPersistedSettingsState().language
      tray = createAppTray({
        iconPath: icon,
        trayTemplatePath: trayTemplate,
        trayTemplateRetinaPath: trayTemplateRetina,
        language: typeof persistedLanguage === 'string' ? persistedLanguage : undefined,
        onShowMainWindow: showMainWindow,
        onShowSshWindow: showSshWindow,
        onQuit: () => {
          isQuiting = true
          app.quit()
        }
      })
    }
    void installBuiltinPets()
    recordStartupStep('app_when_ready', 'success')

    app.on('activate', () => {
      if (!mainWindow) createWindow()
      else showMainWindow()
    })
  })
}

app.on('window-all-closed', () => {
  log.info('All windows closed; background runtime remains active')
})
