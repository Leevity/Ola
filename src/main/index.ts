import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  Tray,
  clipboard,
  nativeImage,
  dialog,
  session,
  type IpcMainEvent,
  type IpcMainInvokeEvent
} from 'electron'

import { join, extname } from 'path'
import { pathToFileURL } from 'url'
import { mkdirSync, readFileSync, writeFileSync } from 'fs'
import { homedir, hostname, release, totalmem } from 'os'
import { randomUUID } from 'crypto'
import { spawn } from 'child_process'
import { ensureGeneratedImagesDirectory } from './lib/generated-image-path'
import { authorizeGeneratedImageWorkspace } from './ipc/generated-image-workspace'
import { registerImageGenerationHandlers } from './ipc/image-generation-handlers'

// Delay import of @electron-toolkit/utils to avoid accessing app before ready
let electronApp: { setAppUserModelId: (id: string) => void }
let optimizer: { watchWindowShortcuts: (window: BrowserWindow) => void }
let is: { dev: boolean }

import icon from '../../resources/icon.png?asset'
import icon_mac from '../../resources/icon-mac.png?asset'
import trayTemplate from '../../resources/trayTemplate.png?asset'
import trayTemplateRetina from '../../resources/trayTemplate@2x.png?asset'

import { registerFsHandlers } from './ipc/fs-handlers'
import { registerAgentChangeHandlers } from './ipc/agent-change-handlers'
import { registerSubAgentHistoryHandlers } from './ipc/sub-agent-history-handlers'

import { registerShellHandlers } from './ipc/shell-handlers'

import { registerApiProxyHandlers } from './ipc/api-proxy'

import {
  registerSettingsHandlers,
  flushSettingsSync,
  initializeSettingsCache
} from './ipc/settings-handlers'

import { registerSkillsHandlers } from './ipc/skills-handlers'
import { registerSoulsHandlers } from './ipc/souls-handlers'
import { registerAgentsHandlers } from './ipc/agents-handlers'
import { registerPromptsHandlers } from './ipc/prompts-handlers'
import { registerCommandsHandlers } from './ipc/commands-handlers'
import { registerProcessManagerHandlers, killAllManagedProcesses } from './ipc/process-manager'
import { registerTerminalHandlers, killAllTerminalSessions } from './ipc/terminal-handlers'
import { registerDbHandlers } from './ipc/db-handlers'
import { registerGoalRuntimeHandlers } from './ipc/goal-runtime-handlers'
import { registerMemoryAutomationHandlers } from './ipc/memory-automation-handlers'
import { readConfig, registerConfigHandlers } from './ipc/secure-key-store'
import { registerExtensionHandlers } from './ipc/extension-handlers'
import { getExtensionManager } from './extensions/extension-runtime'
import { FeatureModuleRegistry } from './extensions/feature-module-registry'
import { registerRunTraceHandlers } from './ipc/run-trace-handlers'
import { registerDataMaintenanceHandlers } from './ipc/data-maintenance-handlers'
import { registerChannelHandlers, autoStartChannels } from './ipc/channel-handlers'
import { ChannelManager } from './channels/channel-manager'
import { autoConnectMcpServers, registerMcpHandlers, stopMcpOAuthFlows } from './ipc/mcp-handlers'
import { registerCronHandlers } from './ipc/cron-handlers'
import { registerInputHandlers } from './ipc/input-handlers'
import { registerInputDraftHandlers } from './ipc/input-draft-handlers'
import { registerHooksHandlers } from './ipc/hooks-handlers'
import { closeAllRemoteSessions, registerRemoteHandlers } from './ipc/remote-handlers'
import { handleRemoteOAuthCallback, loadOfflineWorkspaceIds } from './remote/account-client'
import { workspaceMemoryDataRoot } from './lib/workspace-memory-path'
import { olaDataRoot, olaExternalDataHome } from './lib/ola-data-root'
import { configureIsolatedElectronUserData } from './lib/isolated-electron-user-data'
import { registerNotifyHandlers } from './ipc/notify-handlers'
import {
  installBuiltinPets,
  markPetClosedForAppQuit,
  registerPetHandlers,
  togglePetWindow
} from './ipc/pet-handlers'
import { registerScreenshotHandlers } from './ipc/screenshot-handlers'
import {
  isDesktopFlowActiveForSender,
  registerDesktopFlowHandlers
} from './ipc/desktop-flow-handlers'
import { registerWebSearchHandlers } from './ipc/web-search-handlers'
import { registerBrowserHandlers } from './ipc/browser-handlers'
import { registerCredentialsHandlers } from './ipc/credentials-handlers'
import { registerOauthHandlers } from './ipc/oauth-handlers'
import { registerImageGifHandlers } from './ipc/image-gif-handlers'
import { registerDrawGraphHandlers } from './ipc/draw-graph-handlers'
import { registerMediaRuntimeHandlers } from './ipc/media-runtime-handlers'
import { registerGitHandlers } from './ipc/git-handlers'
import { registerBillingHandlers } from './ipc/billing-handlers'
import { registerE2eHandlers } from './ipc/e2e-handlers'
import { registerAcpCatalogHandlers } from './acp/acp-ipc-handlers'
import { startAgentScanInBackground } from './acp/agent-scanner'
import { acpSessionManager } from './acp/acp-session-manager'
import { registerMigrationHandlers } from './ipc/migration-handlers'
import { registerSyncHandlers } from './ipc/sync-handlers'
import { registerWikiHandlers } from './ipc/wiki-handlers'
import { registerProviderHandlers } from './ipc/provider-handlers'
import { registerCodeGraphHandlers } from './ipc/codegraph-handlers'
import { restoreBusinessHandoverIfEnabled } from './db/business-handover-state'
import {
  quiesceDesktopLegacyBusinessWriter,
  resumeDesktopTsChannelWriter
} from './runtime/business-handover-quiesce'
import { desktopRuntime } from './runtime/desktop-runtime'
import { registerTsRuntimeHandlers } from './ipc/ts-runtime-handlers'
import { registerAgentRuntimeDataHandlers } from './ipc/agent-runtime-data-handlers'
import {
  forgetSessionWindow,
  getSessionWindowIds,
  setSessionWindowVisibility
} from './ipc/session-visibility'
import { stopCodeGraphSync } from './lib/codegraph-sync'
import { registerTeamRuntimeHandlers } from './ipc/team-runtime-handlers'
import { registerRuntimeJobHandlers } from './ipc/runtime-job-handlers'
import { loadPersistedJobs, cancelAllJobs } from './cron/cron-scheduler'
import { McpManager } from './mcp/mcp-manager'
import { closeDb } from './db/database'
import { cleanupExpiredUsageEvents } from './db/usage-events-dao'
import { registerSshHandlers, closeAllSshSessions } from './ipc/ssh-handlers'
import {
  writeCrashLog,
  getCrashLogDir,
  getNativeCrashDumpsDir,
  startNativeCrashReporter
} from './crash-logger'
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
import {
  decodeMessagePackPayload,
  encodeMessagePackPayload,
  toMessagePackChannel
} from '../shared/messagepack/binary-ipc'
import * as sessionsDao from './db/sessions-dao'
import {
  configureBuiltInBrowserSession,
  flushBuiltInBrowserStorage,
  getBuiltInBrowserStorageSessions,
  resolveBrowserSessionStorageMode,
  shouldUseDefaultBrowserSession
} from './browser/browser-emulation'
import { browserPartitionForWorkspace } from '../shared/browser-plugin'
import { registerTrustedRendererUrl } from './renderer-security'
import { assertTrustedRendererIpcEvent } from './renderer-security'

import {
  acknowledgeChannelTaskDelivery,
  closeChannelTaskInbox,
  flushPendingChannelTasks,
  setPluginManager
} from './channels/auto-reply'

const channelManager = new ChannelManager()
setPluginManager(channelManager)
channelManager.registerFactory('feishu-bot', async (instance, notify) =>
  (await import('./channels/providers/feishu/feishu-service')).createFeishuService(instance, notify)
)
channelManager.registerFactory('dingtalk-bot', async (instance, notify) =>
  (await import('./channels/providers/dingtalk/dingtalk-service')).createDingTalkService(
    instance,
    notify
  )
)
channelManager.registerFactory('telegram-bot', async (instance, notify) =>
  (await import('./channels/providers/telegram/telegram-service')).createTelegramService(
    instance,
    notify
  )
)
channelManager.registerParserLoader(
  'telegram-bot',
  async () =>
    (await import('./channels/providers/telegram/parse-ws-message')).parseTelegramWsMessage
)
channelManager.registerFactory('discord-bot', async (instance, notify) =>
  (await import('./channels/providers/discord/discord-service')).createDiscordService(
    instance,
    notify
  )
)
channelManager.registerParserLoader(
  'discord-bot',
  async () => (await import('./channels/providers/discord/parse-ws-message')).parseDiscordWsMessage
)
channelManager.registerFactory('whatsapp-bot', async (instance, notify) =>
  (await import('./channels/providers/whatsapp/whatsapp-service')).createWhatsAppService(
    instance,
    notify
  )
)
channelManager.registerParserLoader(
  'whatsapp-bot',
  async () =>
    (await import('./channels/providers/whatsapp/parse-ws-message')).parseWhatsAppWsMessage
)
channelManager.registerFactory('wecom-bot', async (instance, notify) =>
  (await import('./channels/providers/wecom/wecom-service')).createWeComService(instance, notify)
)
channelManager.registerParserLoader(
  'wecom-bot',
  async () => (await import('./channels/providers/wecom/parse-ws-message')).parseWeComWsMessage
)
channelManager.registerFactory('qq-bot', async (instance, notify) =>
  (await import('./channels/providers/qq/qq-service')).createQQService(instance, notify)
)
channelManager.registerParserLoader(
  'qq-bot',
  async () => (await import('./channels/providers/qq/parse-ws-message')).parseQQWsMessage
)
channelManager.registerFactory('weixin-official', async (instance, notify) =>
  (await import('./channels/providers/weixin/weixin-service')).createWeixinService(instance, notify)
)

const mcpManager = new McpManager()

let mainWindow: BrowserWindow | null = null
let sshWindow: BrowserWindow | null = null
let tray: Tray | null = null
let isQuiting = false
const detachedSessionWindows = new Map<string, BrowserWindow>()

function ensureGlobalMemoryHome(workspaceId = 'local-personal'): string {
  const rootPath = workspaceMemoryDataRoot(olaDataRoot(), workspaceId)
  mkdirSync(join(rootPath, 'memory'), { recursive: true })
  return rootPath
}

const MACOS_SHELL_ENV_TIMEOUT_MS = 4000
const USAGE_EVENTS_STARTUP_CLEANUP_DELAY_MS = 5000
const USAGE_EVENTS_CLEANUP_INTERVAL_MS = 30 * 60 * 1000
const DEFAULT_RENDERER_HEAP_FRACTION = 0.2
const MIN_RENDERER_HEAP_MB = 1024
const MAX_DEFAULT_RENDERER_HEAP_MB = 4096
const MAX_RENDERER_HEAP_FRACTION = 0.75
const SHELL_ENV_LINE_RE = /^[A-Za-z_][A-Za-z0-9_]*=/
const SHELL_ENV_SKIP_KEYS = new Set(['PWD', 'OLDPWD', 'SHLVL', '_'])
const SYSTEM_PROXY_ENV_KEYS = [
  'HTTPS_PROXY',
  'https_proxy',
  'HTTP_PROXY',
  'http_proxy',
  'ALL_PROXY',
  'all_proxy'
]

function getEnvProxyUrl(): string | null {
  for (const key of SYSTEM_PROXY_ENV_KEYS) {
    const value = process.env[key]?.trim()
    if (value) return value
  }
  return null
}

async function configureSystemProxy(): Promise<void> {
  try {
    const { readSettings, readPersistedSettingsState, applySystemProxy } = await import(
      './ipc/settings-handlers'
    )
    const persisted = readPersistedSettingsState()
    const persistedUrl =
      typeof persisted.systemProxyUrl === 'string' && persisted.systemProxyUrl.trim()
        ? persisted.systemProxyUrl.trim()
        : null
    const legacyUrl = readSettings().systemProxyUrl
    const fallbackLegacy =
      typeof legacyUrl === 'string' && legacyUrl.trim() ? legacyUrl.trim() : null
    const proxyUrl = persistedUrl ?? fallbackLegacy ?? getEnvProxyUrl() ?? ''
    const bypassRules =
      typeof persisted.systemProxyBypassRules === 'string'
        ? persisted.systemProxyBypassRules
        : undefined

    await applySystemProxy(proxyUrl, bypassRules)
  } catch (err) {
    console.error('[Main] Failed to configure system proxy:', err)
  }
}

function parseShellEnvironmentOutput(output: string): Record<string, string> {
  const nextEnv: Record<string, string> = {}
  const lines = output.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')

  for (const line of lines) {
    if (!SHELL_ENV_LINE_RE.test(line)) continue
    const separatorIndex = line.indexOf('=')
    if (separatorIndex <= 0) continue

    const key = line.slice(0, separatorIndex)
    if (SHELL_ENV_SKIP_KEYS.has(key)) continue

    nextEnv[key] = line.slice(separatorIndex + 1)
  }

  return nextEnv
}

async function syncMacOSShellEnvironment(): Promise<void> {
  if (process.platform !== 'darwin') return
  if (process.env.OLA_E2E_DATA_ROOT !== undefined) return

  const shellPath = process.env.SHELL?.trim() || '/bin/zsh'

  await new Promise<void>((resolve) => {
    let settled = false
    let stdout = ''
    let stderr = ''
    let timedOut = false

    const finish = (): void => {
      if (settled) return
      settled = true
      resolve()
    }

    const child = spawn(shellPath, ['-l', '-i', '-c', '/usr/bin/env'], {
      cwd: homedir(),
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env
    })

    const timer = setTimeout(() => {
      timedOut = true
      try {
        child.kill('SIGKILL')
      } catch {
        finish()
      }
    }, MACOS_SHELL_ENV_TIMEOUT_MS)

    child.stdout?.on('data', (data: Buffer) => {
      stdout += data.toString('utf8')
    })

    child.stderr?.on('data', (data: Buffer) => {
      stderr += data.toString('utf8')
    })

    child.on('error', (error) => {
      clearTimeout(timer)
      console.warn('[Main] Failed to load macOS shell environment:', error)
      finish()
    })

    child.on('close', (code) => {
      clearTimeout(timer)

      if (timedOut) {
        console.warn('[Main] Timed out while loading macOS shell environment')
        finish()
        return
      }

      if (code !== 0) {
        console.warn(
          `[Main] macOS shell environment exited with code ${code}${stderr.trim() ? `: ${stderr.trim()}` : ''}`
        )
        finish()
        return
      }

      const shellEnv = parseShellEnvironmentOutput(stdout)
      if (Object.keys(shellEnv).length === 0) {
        console.warn('[Main] macOS shell environment output was empty')
        finish()
        return
      }

      Object.assign(process.env, shellEnv)
      finish()
    })
  })
}

function getGeneratedImagesDir(workspaceId: string): string {
  return ensureGeneratedImagesDirectory(olaDataRoot(), workspaceId)
}

function guessMimeTypeFromExtension(ext: string): string {
  switch (ext.toLowerCase()) {
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg'
    case '.webp':
      return 'image/webp'
    case '.gif':
      return 'image/gif'
    case '.bmp':
      return 'image/bmp'
    case '.svg':
      return 'image/svg+xml'
    default:
      return 'image/png'
  }
}

function guessExtensionFromMimeType(mediaType?: string): string {
  switch ((mediaType || '').toLowerCase()) {
    case 'image/jpeg':
      return '.jpg'
    case 'image/webp':
      return '.webp'
    case 'image/gif':
      return '.gif'
    case 'image/bmp':
      return '.bmp'
    case 'image/svg+xml':
      return '.svg'
    default:
      return '.png'
  }
}

function persistGeneratedImageFile(args: {
  buffer: Buffer
  mediaType?: string
  sourceUrl?: string
  workspaceId: string
}): { filePath: string; mediaType: string; data: string } {
  const urlExt = args.sourceUrl ? extname(args.sourceUrl.split('?')[0]) : ''
  const mediaType =
    args.mediaType && args.mediaType !== 'url'
      ? args.mediaType
      : guessMimeTypeFromExtension(urlExt || '.png')
  const fileExt = urlExt || guessExtensionFromMimeType(mediaType)
  const filePath = join(
    getGeneratedImagesDir(args.workspaceId),
    `${Date.now()}-${randomUUID()}${fileExt}`
  )
  writeFileSync(filePath, args.buffer)
  return {
    filePath,
    mediaType,
    data: args.buffer.toString('base64')
  }
}

type ClipboardWriteImageArgs = { data: string }
type ImagePersistGeneratedArgs = {
  workspaceId: string
  data?: string
  mediaType?: string
  url?: string
}
type ImageFetchBase64Args = { url: string }

function registerBinaryInvokeHandler<TArgs>(
  channel: string,
  handler: (args: TArgs, event: IpcMainInvokeEvent) => Promise<unknown> | unknown
): void {
  ipcMain.handle(toMessagePackChannel(channel), async (event, bytes: Uint8Array) => {
    assertTrustedRendererIpcEvent(event)
    const args = decodeMessagePackPayload<TArgs>(bytes)
    return encodeMessagePackPayload(await handler(args, event))
  })
}

async function authorizeImageWorkspace(
  event: IpcMainInvokeEvent,
  requestedWorkspaceId: unknown
): Promise<string> {
  const window = getTrustedWorkspaceRegistrationWindow(event)
  if (!window) throw new Error('GENERATED_IMAGE_SENDER_UNTRUSTED')
  return authorizeGeneratedImageWorkspace(
    requestedWorkspaceId,
    getRegisteredWindowWorkspace(window),
    loadOfflineWorkspaceIds
  )
}

function handleClipboardWriteImage(args: ClipboardWriteImageArgs): {
  success?: boolean
  error?: string
} {
  try {
    const buffer = Buffer.from(args.data, 'base64')
    const image = nativeImage.createFromBuffer(buffer)
    if (image.isEmpty()) return { error: 'Failed to create image from data' }
    clipboard.writeImage(image)
    return { success: true }
  } catch (err) {
    return { error: String(err) }
  }
}

async function downloadRemoteImage(url: string): Promise<Buffer> {
  const { FeishuApi } = await import('./channels/providers/feishu/feishu-api')
  return await FeishuApi.downloadUrl(url)
}

async function handleImagePersistGenerated(
  args: ImagePersistGeneratedArgs,
  event: IpcMainInvokeEvent
): Promise<{ filePath?: string; mediaType?: string; data?: string; error?: string }> {
  try {
    const workspaceId = await authorizeImageWorkspace(event, args.workspaceId)
    let buffer: Buffer
    if (typeof args.data === 'string' && args.data.trim()) {
      buffer = Buffer.from(args.data, 'base64')
    } else if (typeof args.url === 'string' && args.url.trim()) {
      buffer = await downloadRemoteImage(args.url)
    } else {
      return { error: 'Missing image data or url' }
    }

    await authorizeImageWorkspace(event, workspaceId)
    return persistGeneratedImageFile({
      buffer,
      mediaType: args.mediaType,
      sourceUrl: args.url,
      workspaceId
    })
  } catch (err) {
    return { error: String(err) }
  }
}

async function handleImageFetchBase64(
  args: ImageFetchBase64Args
): Promise<{ data?: string; mimeType?: string; error?: string }> {
  try {
    const buffer = await downloadRemoteImage(args.url)
    const fileExt = extname(args.url.split('?')[0]).toLowerCase()
    const mimeType =
      fileExt === '.jpg' || fileExt === '.jpeg'
        ? 'image/jpeg'
        : fileExt === '.webp'
          ? 'image/webp'
          : fileExt === '.gif'
            ? 'image/gif'
            : 'image/png'
    return { data: buffer.toString('base64'), mimeType }
  } catch (err) {
    return { error: String(err) }
  }
}

function recordCrash(event: string, details: unknown): void {
  writeCrashLog(event, details)
}

function recordStartupStep(
  step: string,
  phase: 'start' | 'success' | 'failure',
  details?: unknown
): void {
  recordCrash('main_startup_step', {
    step,
    phase,
    ...(details === undefined ? {} : { details })
  })
}

function runLoggedStartupStep<T>(step: string, task: () => T): T {
  recordStartupStep(step, 'start')
  try {
    const result = task()
    recordStartupStep(step, 'success')
    return result
  } catch (error) {
    recordStartupStep(step, 'failure', { error })
    throw error
  }
}

async function runLoggedStartupStepAsync<T>(step: string, task: () => Promise<T>): Promise<T> {
  recordStartupStep(step, 'start')
  try {
    const result = await task()
    recordStartupStep(step, 'success')
    return result
  } catch (error) {
    recordStartupStep(step, 'failure', { error })
    throw error
  }
}

function getWindowDiagnosticContext(window: BrowserWindow): Record<string, unknown> {
  const webContents = window.webContents
  return {
    windowId: window.id,
    webContentsId: webContents.id,
    url: webContents.getURL(),
    title: window.getTitle(),
    isVisible: window.isVisible(),
    processId: webContents.getProcessId()
  }
}

function buildReducedMemoryRecoveryUrl(rawUrl: string): string | null {
  if (!rawUrl) return null

  try {
    const nextUrl = new URL(rawUrl)
    nextUrl.searchParams.set('ocRecoverRendererOom', '1')
    return nextUrl.toString()
  } catch (error) {
    console.warn('[Main] Failed to build reduced-memory recovery URL:', error)
    return null
  }
}

function attachWindowCrashLogging(window: BrowserWindow): void {
  const webContents = window.webContents
  let attemptedOomReload = false
  let lastOomReloadAt = 0

  webContents.on('did-finish-load', () => {
    const loadInfo = getWindowDiagnosticContext(window)
    console.log('[Main] Renderer finished loading:', loadInfo)
    recordCrash('window_did_finish_load', loadInfo)
  })

  webContents.on('console-message', (_event, level, message, line, sourceId) => {
    const consoleInfo = {
      ...getWindowDiagnosticContext(window),
      level,
      message,
      line,
      sourceId
    }
    if (level >= 2) console.error('[Main] Renderer console message:', consoleInfo)
    else console.warn('[Main] Renderer console message:', consoleInfo)
    recordCrash('window_console_message', consoleInfo)
  })

  webContents.on('render-process-gone', (_event, details) => {
    const crashInfo = {
      ...getWindowDiagnosticContext(window),
      details
    }
    console.error('[Main] Window render process gone:', crashInfo)
    recordCrash('window_render_process_gone', crashInfo)

    if (details.reason === 'oom') {
      const now = Date.now()
      const elapsedSinceLastReload = now - lastOomReloadAt
      if (!attemptedOomReload || elapsedSinceLastReload > 15_000) {
        attemptedOomReload = true
        lastOomReloadAt = now
        setTimeout(() => {
          try {
            if (window.isDestroyed()) return
            const recoveryUrl = buildReducedMemoryRecoveryUrl(webContents.getURL())
            if (recoveryUrl) {
              void webContents.loadURL(recoveryUrl)
            } else {
              window.reload()
            }
          } catch (err) {
            console.warn('[Main] Post-OOM reduced-memory recovery failed:', err)
          }
        }, 400)
      }
    }
  })

  webContents.on('unresponsive', () => {
    const hangInfo = getWindowDiagnosticContext(window)
    console.error('[Main] Renderer became unresponsive:', hangInfo)
    recordCrash('window_renderer_unresponsive', hangInfo)
  })

  webContents.on(
    'did-fail-load',
    (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return
      const failInfo = {
        ...getWindowDiagnosticContext(window),
        validatedURL,
        errorCode,
        errorDescription
      }
      console.error('[Main] Renderer failed to load:', failInfo)
      recordCrash('window_did_fail_load', failInfo)
    }
  )

  webContents.on('preload-error', (_event, preloadPath, error) => {
    const preloadInfo = {
      ...getWindowDiagnosticContext(window),
      preloadPath,
      error
    }
    console.error('[Main] Renderer preload error:', preloadInfo)
    recordCrash('window_preload_error', preloadInfo)
  })
}

function configureChromiumCachePaths(): void {
  const browserStorageMode = resolveBrowserSessionStorageMode(app.getPath('userData'))
  const sessionDataPath = browserStorageMode.sessionDataPath
  const diskCachePath = join(sessionDataPath, 'Cache')

  try {
    mkdirSync(sessionDataPath, { recursive: true })
    mkdirSync(diskCachePath, { recursive: true })
    app.setPath('sessionData', sessionDataPath)
    app.commandLine.appendSwitch('disk-cache-dir', diskCachePath)
    if (browserStorageMode.usingDetectedBrowserProfile) {
      console.log(
        `[Browser] Using isolated browser storage while emulating ${browserStorageMode.browserName} profile: ${browserStorageMode.browserProfilePath}`
      )
    }
    // No supported host browser profile is a normal fallback (isolated storage is used).
    // Do not log it on every startup — it made fresh installs look broken.
  } catch (error) {
    console.error('[Main] Failed to configure Chromium cache paths:', error)
    recordCrash('configure_chromium_cache_failed', { error })
  }
}

function parsePositiveInteger(value: string | undefined): number | null {
  if (!value) return null
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

function resolveRendererHeapLimitMb(systemMemMb: number): number {
  const maxAllowed = Math.max(
    MIN_RENDERER_HEAP_MB,
    Math.floor(systemMemMb * MAX_RENDERER_HEAP_FRACTION)
  )
  const envOverride = parsePositiveInteger(process.env.OLA_RENDERER_HEAP_MB)
  if (envOverride) {
    return Math.min(Math.max(envOverride, MIN_RENDERER_HEAP_MB), maxAllowed)
  }

  const defaultLimit = Math.floor(systemMemMb * DEFAULT_RENDERER_HEAP_FRACTION)
  return Math.min(Math.max(defaultLimit, MIN_RENDERER_HEAP_MB), MAX_DEFAULT_RENDERER_HEAP_MB)
}

/**
 * Central place for Chromium feature switches. `appendSwitch` replaces any
 * earlier value of the same switch, so every feature must be decided here.
 *
 * `WebRtcHideLocalIpsWithMdns` is disabled because Chromium hides local ICE
 * candidates behind mDNS hostnames that a peer on the same machine or LAN
 * cannot resolve; without host candidates, remote control falls back to
 * public-reflexive candidates only and dies without a TURN relay. An
 * authorized controller already sees the screen, so a real host candidate
 * discloses nothing new.
 */
function configureChromiumFeatures(): void {
  const features = new Set<string>(['WebRtcHideLocalIpsWithMdns'])
  if (process.env.OLA_DISABLE_MEMORY_PRESSURE === '1') {
    features.add('MemoryPressureBasedSourceBufferGC')
    app.commandLine.appendSwitch('memory-pressure-off')
  }
  app.commandLine.appendSwitch('disable-features', [...features].join(','))
}

/** Keep renderer V8 headroom bounded while allowing explicit overrides for large local runs. */
function configureRendererHeapLimit(): void {
  try {
    const systemMemMb = Math.floor(totalmem() / (1024 * 1024))
    const rendererHeapMb = resolveRendererHeapLimitMb(systemMemMb)
    app.commandLine.appendSwitch('js-flags', `--max-old-space-size=${rendererHeapMb}`)
  } catch (error) {
    console.warn('[Main] Failed to set renderer heap limit:', error)
  }
}

function scheduleUsageEventsStartupCleanup(): void {
  const runCleanup = (): void => {
    if (isQuiting) return

    void cleanupExpiredUsageEvents()
      .then((result) => {
        if (result.deleted <= 0) return

        console.log(
          `[UsageEvents] Aggregated and deleted ${result.deleted} raw analytics log entries older than ${new Date(
            result.cutoff
          ).toISOString()}`
        )
      })
      .catch((error) => {
        console.warn('[UsageEvents] Failed to clean expired analytics logs:', error)
      })
  }

  setTimeout(runCleanup, USAGE_EVENTS_STARTUP_CLEANUP_DELAY_MS)
  const interval = setInterval(runCleanup, USAGE_EVENTS_CLEANUP_INTERVAL_MS)
  interval.unref?.()
}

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
    // A detached dev process can outlive electron-vite and leave the window
    // pointed at a dead localhost server. Keep the app usable by falling back
    // to the last successful bundled renderer instead of showing a blank page.
    if (!is.dev || rendererUrl.startsWith('file:')) throw error

    const fallbackUrl = buildBundledRendererUrl(searchParams)
    registerTrustedRendererUrl(window, fallbackUrl)
    console.warn('[Main] Dev renderer failed to load; falling back to bundled renderer', {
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

function normalizeIpcRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

function readNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed : null
}

function readRuntimePayloadSessionId(payload: unknown): string | null {
  const record = normalizeIpcRecord(payload)
  const directSessionId = readNonEmptyString(record.sessionId)
  if (directSessionId) return directSessionId

  const nestedCandidates = [
    normalizeIpcRecord(record.event),
    normalizeIpcRecord(record.toolCall),
    normalizeIpcRecord(record.task),
    normalizeIpcRecord(record.snapshot),
    normalizeIpcRecord(record.patch)
  ]

  for (const candidate of nestedCandidates) {
    const sessionId = readNonEmptyString(candidate.sessionId)
    if (sessionId) return sessionId
  }

  return null
}

function isUsableSyncWindow(window: BrowserWindow | null | undefined): window is BrowserWindow {
  return (
    !!window &&
    !window.isDestroyed() &&
    !window.webContents.isDestroyed() &&
    !window.webContents.isCrashed()
  )
}

function addRuntimeSyncTarget(
  targets: Map<number, BrowserWindow>,
  window: BrowserWindow | null | undefined
): void {
  if (isUsableSyncWindow(window)) {
    targets.set(window.id, window)
  }
}

function getSessionRuntimeSyncTargets(sessionId: string): BrowserWindow[] {
  const targets = new Map<number, BrowserWindow>()
  const visibleWindowIds = getSessionWindowIds(sessionId)

  if (visibleWindowIds) {
    for (const windowId of Array.from(visibleWindowIds)) {
      const window = BrowserWindow.fromId(windowId)
      if (isUsableSyncWindow(window)) {
        targets.set(window.id, window)
      } else {
        visibleWindowIds.delete(windowId)
      }
    }
  }

  addRuntimeSyncTarget(targets, getAttachedDetachedSessionWindow(sessionId))
  return Array.from(targets.values())
}

function getGlobalRuntimeSyncTargets(): BrowserWindow[] {
  const targets = new Map<number, BrowserWindow>()
  addRuntimeSyncTarget(targets, mainWindow)
  for (const window of detachedSessionWindows.values()) {
    addRuntimeSyncTarget(targets, window)
  }
  return Array.from(targets.values())
}

function forgetVisibleSessionWindow(windowId: number): void {
  forgetSessionWindow(windowId)
}

function rememberVisibleSessionWindow(
  event: IpcMainEvent,
  payload: { sessionId?: string; visible?: boolean } | undefined
): void {
  const sessionId = readNonEmptyString(payload?.sessionId)
  if (!sessionId) return
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!isUsableSyncWindow(window)) return

  if (payload?.visible === true) {
    setSessionWindowVisibility(sessionId, window.id, true)
    return
  }
  setSessionWindowVisibility(sessionId, window.id, false)
}

function routeRuntimeSync(event: IpcMainEvent, channel: string, payload: unknown): void {
  const sessionId = readRuntimePayloadSessionId(payload)
  const targets = sessionId
    ? getSessionRuntimeSyncTargets(sessionId)
    : getGlobalRuntimeSyncTargets()

  for (const window of targets) {
    if (window.webContents.id === event.sender.id) continue
    safeSendMessagePackToWindow(window, channel, payload)
  }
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

  const session = await sessionsDao.getSession(sessionId, workspaceId)
  if (!session) {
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
      const current = detachedSessionWindows.get(sessionId)
      if (current === window) {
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
    if (!window.isDestroyed()) {
      window.destroy()
    }
    console.error('[Main] Failed to open detached session window:', sessionId, error)
    return { handled: false, error: 'window-load-failed' }
  }
}

function getTrayIcon(): ReturnType<typeof nativeImage.createFromPath> {
  if (process.platform === 'darwin') {
    const image = nativeImage.createFromPath(trayTemplate)
    image.addRepresentation({ scaleFactor: 2, buffer: readFileSync(trayTemplateRetina) })
    image.setTemplateImage(true)
    return image
  }

  const image = nativeImage.createFromPath(icon)
  return image
}

function setMacDockIcon(): void {
  if (process.platform !== 'darwin' || !app.dock) return

  try {
    app.dock.setIcon(nativeImage.createFromPath(icon_mac))
  } catch (error) {
    console.warn('[Main] Failed to set macOS dock icon:', error)
  }
}

function createTray(): void {
  if (tray) return

  tray = new Tray(getTrayIcon())

  tray.setToolTip('Ola')

  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Show App',

      click: () => showMainWindow()
    },
    {
      label: 'Open Remote Workbench',

      click: () => showSshWindow()
    },
    {
      label: 'Show Pet Window',

      click: () => {
        void togglePetWindow()
      }
    },

    { type: 'separator' },

    {
      label: 'Exit',

      click: () => {
        isQuiting = true

        app.quit()
      }
    }
  ])

  tray.setContextMenu(contextMenu)

  tray.on('click', showMainWindow)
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
      if (
        getRegisteredWindowWorkspace(targetWindow) !== workspaceId &&
        isDesktopFlowActiveForSender(event.sender.id)
      )
        throw new Error('DESKTOP_FLOW_WORKSPACE_BUSY')
      if (!registerWindowWorkspace(targetWindow, workspaceId, version, targetWindow === mainWindow))
        throw new Error('WINDOW_WORKSPACE_SUPERSEDED')
      if (targetWindow === mainWindow)
        void flushPendingChannelTasks(workspaceId).catch((error) => {
          if (error instanceof Error && error.message === 'CHANNEL_HANDOVER_QUIESCED') return
          console.warn('[AutoReply] Failed to flush pending channel tasks:', error)
        })
      return { workspaceId }
    }
  )
  registerMessagePackHandler<void>('window:minimize', (_args, event) => {
    const targetWindow = BrowserWindow.fromWebContents(event.sender)
    targetWindow?.minimize()
  })

  registerMessagePackHandler<void>('window:maximize', (_args, event) => {
    const targetWindow = BrowserWindow.fromWebContents(event.sender)
    if (!targetWindow) return
    if (targetWindow.isMaximized()) targetWindow.unmaximize()
    else targetWindow.maximize()
  })

  registerMessagePackHandler<void>('window:close', (_args, event) => {
    const targetWindow = BrowserWindow.fromWebContents(event.sender)
    targetWindow?.close()
  })

  registerMessagePackHandler<void>('window:isMaximized', (_args, event) => {
    const targetWindow = BrowserWindow.fromWebContents(event.sender)
    return targetWindow?.isMaximized() ?? false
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

  ipcMain.on(toMessagePackChannel('session-runtime:sync'), (event, bytes: Uint8Array) => {
    assertTrustedRendererIpcEvent(event)
    routeRuntimeSync(event, 'session-runtime:sync', decodeMessagePackPayload(bytes))
  })

  ipcMain.on(toMessagePackChannel('session-control:sync'), (event, bytes: Uint8Array) => {
    assertTrustedRendererIpcEvent(event)
    routeRuntimeSync(event, 'session-control:sync', decodeMessagePackPayload(bytes))
  })

  ipcMain.on(toMessagePackChannel('agent-runtime:sync'), (event, bytes: Uint8Array) => {
    assertTrustedRendererIpcEvent(event)
    routeRuntimeSync(event, 'agent-runtime:sync', decodeMessagePackPayload(bytes))
  })
}

function configureBuiltInBrowserPermissions(): void {
  // Deny-by-default for embedded web content, but the handler is per
  // webContents, not per session: the browser panel (a webview) gets nothing,
  // while the app's own windows keep the screen-capture permission the remote
  // control feature depends on. Blanket-denying the session also blanket-denied
  // the main window and silently killed screen capture.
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
      console.warn('[Main] Blocked unsafe webview attachment', {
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

  window.on('maximize', () => {
    safeSendMessagePackToWindow(window, 'window:maximized', true)
  })

  window.on('unmaximize', () => {
    safeSendMessagePackToWindow(window, 'window:maximized', false)
  })

  window.on('ready-to-show', () => {
    window.show()
  })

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

  if (!window) {
    return
  }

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

  // Zoom support: Ctrl/Cmd + Plus/Minus/0 and trackpad pinch
  const ZOOM_MIN = 0.75
  const ZOOM_MAX = 2.0
  const ZOOM_STEP = 0.1

  function clampZoom(zoom: number): number {
    return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom))
  }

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
        const current = window.webContents.getZoomFactor()
        window.webContents.setZoomFactor(clampZoom(current + ZOOM_STEP))
      } else if (input.key === '-') {
        const current = window.webContents.getZoomFactor()
        window.webContents.setZoomFactor(clampZoom(current - ZOOM_STEP))
      } else if (input.key === '0') {
        window.webContents.setZoomFactor(1.0)
      }
    }
  })

  // Trackpad pinch-to-zoom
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

  const params = new URLSearchParams({ appView: 'ssh', layoutWindowScope: 'ssh' })
  await loadRendererWindow(window, params)
}

// This method will be called when Electron has finished

// initialization and is ready to create browser windows.

// Some APIs can only be used after this event occurs.

// Prevent hard crashes from unhandled errors

process.on('uncaughtException', (err) => {
  recordCrash('main_uncaught_exception', { error: err })
  try {
    console.error('[Main] Uncaught exception:', err)
  } catch {
    // A detached or broken stderr stream must not recursively trigger this handler.
  }
})

process.on('unhandledRejection', (reason) => {
  recordCrash('main_unhandled_rejection', { reason })
  try {
    console.error('[Main] Unhandled rejection:', reason)
  } catch {
    // A detached or broken stderr stream must not recursively trigger this handler.
  }
})

app.on('child-process-gone', (_event, details) => {
  console.error('[Main] App child-process-gone:', details)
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
    console.warn(`[FeatureModules] Failed to dispose module ${moduleId}:`, error)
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
      console.error('[ACP] Failed to close external agent sessions before quit:', error)
    })
    await markPetClosedForAppQuit().catch((error) => {
      console.error('[Pet] Failed to mark desktop pet closed before quit:', error)
    })
    flushBuiltInBrowserStorage()
    await desktopRuntime.stop().catch((error) => {
      console.error('[TsRuntime] Failed to stop desktop runtime before quit:', error)
    })
    await flushSettingsSync()
    stopBackgroundServicesForQuit()
    quitStateFlushed = true
    app.quit()
  })()
})

runLoggedStartupStep('configure_isolated_user_data', () => configureIsolatedElectronUserData(app))
startNativeCrashReporter()
runLoggedStartupStep('configure_chromium_cache_paths', configureChromiumCachePaths)
runLoggedStartupStep('configure_chromium_features', configureChromiumFeatures)
runLoggedStartupStep('configure_renderer_heap_limit', configureRendererHeapLimit)

// 防止dev环境和生产环境冲突，导致无法启动
runLoggedStartupStep('set_app_name', () => {
  if (!app.isPackaged) {
    app.setName('Ola-dev')
  } else {
    app.setName('Ola')
  }
})

const gotSingleInstanceLock = app.requestSingleInstanceLock()
recordStartupStep('request_single_instance_lock', gotSingleInstanceLock ? 'success' : 'failure')
if (!gotSingleInstanceLock) {
  app.quit()
}

if (gotSingleInstanceLock) {
  const handleProtocolArguments = (commandLine: string[]): void => {
    const rawCallback = commandLine.find((arg) => {
      const normalized = arg.replace(/^['"]|['"]$/g, '')
      return normalized.toLowerCase().includes('ola://auth/callback')
    })
    const rawValue = rawCallback?.replace(/^['"]|['"]$/g, '')
    const callbackStart = rawValue?.toLowerCase().indexOf('ola://auth/callback') ?? -1
    const callbackUrl = callbackStart >= 0 ? rawValue?.slice(callbackStart) : undefined
    if (callbackUrl) {
      console.log('[RemoteAuth] OAuth callback received')
      void handleRemoteOAuthCallback(callbackUrl).catch((error) => {
        console.error('[RemoteAuth] OAuth callback failed:', error)
      })
    }
  }

  app.on('open-url', (event, url) => {
    event.preventDefault()
    if (url.startsWith('ola://auth/callback')) {
      console.log('[RemoteAuth] OAuth callback received via open-url')
      void handleRemoteOAuthCallback(url).catch((error) => {
        console.error('[RemoteAuth] OAuth callback failed:', error)
      })
    }
  })

  app.on('second-instance', (_event, commandLine) => {
    handleProtocolArguments(commandLine)
    const shouldOpenSsh = commandLine.some((arg) => arg.includes('appView=ssh'))
    if (shouldOpenSsh) {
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
      // In dev mode Electron itself is the protocol executable. Without the
      // app path, Windows treats ola://auth/callback as the Electron app path.
      // Keep the callback after Electron's argument separator. Without it,
      // Windows can launch the app but drop ola://... from process.argv in
      // Electron-Vite development mode.
      app.setAsDefaultProtocolClient('ola', process.execPath, [app.getAppPath(), '--'])
    }
    recordStartupStep('register_app_protocol', 'success')
    handleProtocolArguments(process.argv)
    // Import @electron-toolkit/utils after app is ready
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
    // The renderer reattaches TS runs during its first render. This must be
    // registered before creating that window; the runtime itself can still
    // report unavailable while the remaining startup work is in progress.
    registerTsRuntimeHandlers()
    registerAgentRuntimeDataHandlers()
    registerRuntimeJobHandlers()
    // Prompt cache and offline workspace initialization read config during the
    // first renderer paint, so make the file-backed handler available early.
    registerConfigHandlers()
    // Settings hydrate from the Main-owned local store and are requested by
    // the persisted offline workspace state during the first render.
    registerSettingsHandlers()
    // Catalog and extension panes request their initial data during the first
    // renderer paint. Register their TS MessagePack handlers before creating
    // the window so startup cannot race handler installation.
    registerAgentsHandlers()
    registerExtensionHandlers()
    // Lazy-activation idle sweep: hibernates extension contexts that have been idle past the
    // timeout. Started once at startup; torn down on quit.
    getExtensionManager().startIdleSweep()
    // The first renderer paint hydrates several independent panes in parallel.
    // Install every synchronous IPC surface before creating the window so a
    // fast renderer cannot observe a partially registered Main process.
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
    // Core Main IPC handlers stay directly registered on the startup critical path.
    registerInputHandlers()
    registerRemoteHandlers()
    registerTeamRuntimeHandlers()
    runLoggedStartupStep('register_credentials_handlers', registerCredentialsHandlers)
    registerOauthHandlers()
    registerGitHandlers()
    registerAcpCatalogHandlers()
    startAgentScanInBackground()
    registerProviderHandlers()
    // Peripheral & diagnostic Main modules register through FeatureModuleRegistry (A15/A16/A18)
    // so non-core initialization failures are isolated while preserving 100% IPC compatibility.
    mainFeatureModules
      .register({
        id: 'cron',
        category: 'peripheral',
        register: registerCronHandlers,
        dispose: cancelAllJobs
      })
      .register({ id: 'screenshot', category: 'peripheral', register: registerScreenshotHandlers })
      .register({
        id: 'desktop-flow',
        category: 'peripheral',
        register: registerDesktopFlowHandlers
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
        console.error(`[FeatureModules] Failed to activate module ${moduleId}:`, error)
      }
    })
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
    // Restore an explicitly promoted repository before DB handlers can open
    // the default repository. Otherwise the startup handover collides with the
    // already-open write canary and prevents the TS runtime from starting.
    await runLoggedStartupStepAsync('restore_business_handover', async () => {
      const marker = await restoreBusinessHandoverIfEnabled()
      if (marker) {
        // Reapply the complete legacy-writer quiesce boundary on every
        // restart, so Cron, channels, and sync must not issue late writes.
        await quiesceDesktopLegacyBusinessWriter()
        if (process.env.OLA_ENABLE_TS_CHANNEL_RESUME === '1') {
          await resumeDesktopTsChannelWriter()
        }
        console.log(`[BusinessHandover] restored TS ownership from ${marker.manifestPath}`)
      }
    })

    // The first renderer paint loads persisted projects and sessions. Register
    // the TS-owned database IPC surface before creating the window so a fast
    // renderer cannot race database handler installation.
    await runLoggedStartupStepAsync('register_db_handlers', () =>
      registerDbHandlers({
        onSessionDeleted: (sessionId) => {
          closeDetachedSessionWindow(sessionId)
        }
      })
    )
    registerWindowControlHandlers()
    registerPetHandlers({
      loadRendererWindow,
      showMainWindow
    })
    await registerInputDraftHandlers()
    setupAutoUpdater({
      getMainWindow: () => mainWindow,
      markAppWillQuit: () => {
        isQuiting = true
      }
    })
    runLoggedStartupStep('create_main_window', createWindow)

    await runLoggedStartupStepAsync('sync_macos_shell_environment', syncMacOSShellEnvironment)
    await runLoggedStartupStepAsync('ts_settings_startup', initializeSettingsCache)
    console.log('[TS] settings startup ready')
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
    console.log(`[CrashLogger] Logs will be written to ${getCrashLogDir()}`)
    console.log(`[CrashLogger] Native crash dumps will be written to ${getNativeCrashDumpsDir()}`)

    // Set app identity for Windows integration
    runLoggedStartupStep('set_app_user_model_id', () => {
      electronApp.setAppUserModelId('com.ola.app')
    })

    // Default open or close DevTools by F12 in development

    // and ignore CommandOrControl + R in production.

    // see https://github.com/alex8088/electron-toolkit/tree/master/packages/utils

    // Register IPC handlers

    // Legacy capabilities are not started here. The offline workspace and TS
    // runtime must be ready without a legacy executable.
    console.log('[TS] legacy runtime global startup skipped; compatibility routes are lazy')

    // The runtime resolves local provider secrets in Main. Hydrate the mirror
    // before starting it so no renderer or socket client ever receives them.
    await runLoggedStartupStepAsync('hydrate_provider_main_mirror', readConfig)
    try {
      await runLoggedStartupStepAsync('ts_runtime_desktop_startup', () =>
        desktopRuntime.start(join(app.getPath('userData'), 'ts-runtime'))
      )
      console.log('[TsRuntime] desktop host ready')
    } catch (error) {
      // Production has no legacy runtime fallback. Fail the startup
      // transaction explicitly so a broken TS runtime cannot become a blank
      // window with an indefinitely spinning legacy request.
      console.error(
        `[TsRuntime] desktop host startup failed: ${
          error instanceof Error ? error.message : String(error)
        }`
      )
      throw error
    }

    await runLoggedStartupStepAsync('register_ssh_handlers', registerSshHandlers)

    // A packaged desktop finishes booting on the TypeScript runtime without
    // waiting for or implicitly spawning a legacy executable.
    console.log('[TS] TypeScript runtime is authoritative; legacy executable startup is removed')

    await runLoggedStartupStepAsync('load_persisted_jobs', loadPersistedJobs)

    // Clipboard/image payloads can be large; renderer callers use MessagePack where possible.
    registerBinaryInvokeHandler<ClipboardWriteImageArgs>(
      'clipboard:write-image',
      handleClipboardWriteImage
    )

    registerMessagePackHandler<{
      x: number
      y: number
      width: number
      height: number
    }>('window:capture-region', async (args, event) => {
      try {
        const win = BrowserWindow.fromWebContents(event.sender) ?? BrowserWindow.getFocusedWindow()
        if (!win) return { error: 'No active window found' }

        const [contentWidth, contentHeight] = win.getContentSize()
        const x = Math.max(0, Math.min(Math.floor(args.x), Math.max(0, contentWidth - 1)))
        const y = Math.max(0, Math.min(Math.floor(args.y), Math.max(0, contentHeight - 1)))
        const width = Math.max(1, Math.min(Math.ceil(args.width), contentWidth - x))
        const height = Math.max(1, Math.min(Math.ceil(args.height), contentHeight - y))

        if (
          !Number.isFinite(x) ||
          !Number.isFinite(y) ||
          !Number.isFinite(width) ||
          !Number.isFinite(height)
        ) {
          return { error: 'Invalid capture bounds' }
        }

        const image = await win.webContents.capturePage({ x, y, width, height })
        if (image.isEmpty()) return { error: 'Failed to capture window region' }

        return {
          data: image.toPNG().toString('base64'),
          mediaType: 'image/png'
        }
      } catch (err) {
        return { error: String(err) }
      }
    })

    registerBinaryInvokeHandler<ImagePersistGeneratedArgs>(
      'image:persist-generated',
      handleImagePersistGenerated
    )

    registerBinaryInvokeHandler<ImageFetchBase64Args>('image:fetch-base64', handleImageFetchBase64)

    registerMessagePackHandler<{ url: string; defaultName?: string }>(
      'image:download',
      async (args) => {
        const win = BrowserWindow.getFocusedWindow()
        if (!win) return { canceled: true }
        try {
          const buffer = await downloadRemoteImage(args.url)
          const rawName =
            args.defaultName?.trim() ||
            `image-${Date.now()}${extname(args.url.split('?')[0]) || '.png'}`
          const result = await dialog.showSaveDialog(win, {
            defaultPath: rawName,
            filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }]
          })
          if (result.canceled || !result.filePath) return { canceled: true }
          writeFileSync(result.filePath, buffer)
          return { success: true, filePath: result.filePath }
        } catch (err) {
          return { error: String(err) }
        }
      }
    )

    // Auto-start plugins with autoStart feature enabled
    void autoStartChannels(channelManager)
    void autoConnectMcpServers(mcpManager)

    setMacDockIcon()
    scheduleUsageEventsStartupCleanup()

    createTray()
    void installBuiltinPets()

    recordStartupStep('app_when_ready', 'success')

    app.on('activate', function () {
      // On macOS it's common to re-create a window in the app when the

      // dock icon is clicked and there are no other windows open.

      if (!mainWindow) createWindow()
      else showMainWindow()
    })
  })
}

// Quit when all windows are closed, except on macOS. There, it's common

// for applications and their menu bar to stay active until the user quits

// explicitly with Cmd + Q.

app.on('window-all-closed', () => {
  // Closing UI windows is distinct from exiting Ola. The Main process keeps
  // the scheduler, channel routes and protected runtime socket alive so a
  // running chat, Cron job or CLI client can finish and be reopened from tray.
  console.log('[Main] All windows closed; background runtime remains active')
})

// In this file you can include the rest of your app's specific main process

// code. You can also put them in separate files and require them here.
