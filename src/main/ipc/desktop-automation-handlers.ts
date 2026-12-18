/**
 * Main-process IPC handlers for Ola's unified Desktop Automation control center.
 * All handlers enforce trusted renderer sender & window workspace binding.
 */

import { BrowserWindow, shell, type IpcMainInvokeEvent } from 'electron'
import type { DesktopAutomationConfig } from '../../shared/desktop-automation'
import { IPC } from '../../shared/ipc/contract'
import { createLogger } from '../../shared/logger'
import { getDesktopEngineService } from '../desktop-engine/engine'
import { getDesktopHudController } from '../desktop-engine/hud-window'
import { isTrustedRendererIpcEvent } from '../renderer-security'
import { desktopRuntime } from '../runtime/desktop-runtime'
import { getRegisteredWindowWorkspace, safeSendMessagePackToWindow } from '../window-ipc'
import { registerMessagePackHandler } from './messagepack-handler'
import { readSettings, setSettingsValue } from './settings-handlers'

const DESKTOP_AUTOMATION_CONFIG_SETTINGS_KEY = 'desktopAutomationConfig'

const log = createLogger('desktop-automation-ipc')

const MAC_PRIVACY_PANES: Record<string, string> = {
  screenRecording: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
  accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  inputMonitoring: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent'
}

function isTrustedDesktopAutomationSender(
  event: IpcMainInvokeEvent,
  workspaceId?: string
): boolean {
  if (!isTrustedRendererIpcEvent(event)) return false
  const win = BrowserWindow.fromWebContents(event.sender)
  if (!win || win.isDestroyed() || win.webContents !== event.sender) return false
  if (event.senderFrame !== event.sender.mainFrame) return false
  if (workspaceId && getRegisteredWindowWorkspace(win) !== workspaceId) return false
  return true
}

function sanitizeConfigPatch(raw: unknown): Partial<DesktopAutomationConfig> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const input = raw as Record<string, unknown>
  const patch: Partial<DesktopAutomationConfig> = {}
  if (
    input.executionMode === 'dry-run' ||
    input.executionMode === 'background' ||
    input.executionMode === 'drive' ||
    input.executionMode === 'guide'
  ) {
    patch.executionMode = input.executionMode
  }
  if (typeof input.driveConsentGranted === 'boolean') {
    patch.driveConsentGranted = input.driveConsentGranted
  }
  if (input.captureMode === 'screen' || input.captureMode === 'app') {
    patch.captureMode = input.captureMode
  }
  if (input.privateTargetApp === null || typeof input.privateTargetApp === 'string') {
    patch.privateTargetApp =
      typeof input.privateTargetApp === 'string' && input.privateTargetApp.trim()
        ? input.privateTargetApp.trim().slice(0, 128)
        : null
  }
  if (Array.isArray(input.excludedApps)) {
    patch.excludedApps = input.excludedApps
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .map((v) => v.trim().slice(0, 128))
      .slice(0, 64)
  }
  if (typeof input.passwordMaskingEnabled === 'boolean') {
    patch.passwordMaskingEnabled = input.passwordMaskingEnabled
  }
  if (typeof input.doubleEscEmergencyStop === 'boolean') {
    patch.doubleEscEmergencyStop = input.doubleEscEmergencyStop
  }
  if (typeof input.confirmHighRisk === 'boolean') {
    patch.confirmHighRisk = input.confirmHighRisk
  }
  if (typeof input.fastModelRiskEvalEnabled === 'boolean') {
    patch.fastModelRiskEvalEnabled = input.fastModelRiskEvalEnabled
  }
  if (
    typeof input.riskThreshold === 'number' &&
    Number.isFinite(input.riskThreshold) &&
    input.riskThreshold >= 0.1 &&
    input.riskThreshold <= 0.95
  ) {
    patch.riskThreshold = input.riskThreshold
  }
  return patch
}

function isTrustedDesktopHudSender(event: IpcMainInvokeEvent): boolean {
  if (!isTrustedRendererIpcEvent(event)) return false
  const win = BrowserWindow.fromWebContents(event.sender)
  if (!win || win.isDestroyed() || win.webContents !== event.sender) return false
  if (event.senderFrame !== event.sender.mainFrame) return false
  const hudWin = getDesktopHudController().getWindow()
  if (hudWin && win === hudWin) return true
  return Boolean(getRegisteredWindowWorkspace(win))
}

let statusForwarderAttached = false

export function hydrateDesktopAutomationConfig(): void {
  try {
    const raw = readSettings()[DESKTOP_AUTOMATION_CONFIG_SETTINGS_KEY]
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const patch = sanitizeConfigPatch(raw)
      if (Object.keys(patch).length > 0) {
        getDesktopEngineService().updateConfig(patch)
      }
    }
  } catch (err) {
    log.warn('Failed to hydrate desktop automation config from settings', { err })
  }
}

export function registerDesktopAutomationHandlers(): void {
  const engine = getDesktopEngineService()
  const hud = getDesktopHudController()
  hud.attach(engine)

  if (!statusForwarderAttached) {
    statusForwarderAttached = true
    engine.on('status-changed', (snapshot) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) {
          safeSendMessagePackToWindow(win, IPC.DESKTOP_AUTOMATION_STATUS_CHANGED, snapshot)
        }
      }
    })
  }

  registerMessagePackHandler<{ workspaceId?: string } | undefined>(
    IPC.DESKTOP_AUTOMATION_STATUS,
    (args, event) => {
      if (!isTrustedDesktopAutomationSender(event, args?.workspaceId)) {
        throw new Error('UNAUTHORIZED_DESKTOP_AUTOMATION_IPC')
      }
      return engine.getStatus()
    }
  )

  registerMessagePackHandler<{ workspaceId?: string } | undefined>(
    IPC.DESKTOP_AUTOMATION_CONFIG_GET,
    (args, event) => {
      if (!isTrustedDesktopAutomationSender(event, args?.workspaceId)) {
        throw new Error('UNAUTHORIZED_DESKTOP_AUTOMATION_IPC')
      }
      return engine.getConfig()
    }
  )

  registerMessagePackHandler<{ workspaceId?: string; patch?: unknown }>(
    IPC.DESKTOP_AUTOMATION_CONFIG_UPDATE,
    (args, event) => {
      if (!isTrustedDesktopAutomationSender(event, args?.workspaceId)) {
        throw new Error('UNAUTHORIZED_DESKTOP_AUTOMATION_IPC')
      }
      const patch = sanitizeConfigPatch(args?.patch)
      const updated = engine.updateConfig(patch)
      void setSettingsValue(DESKTOP_AUTOMATION_CONFIG_SETTINGS_KEY, updated).catch((err) => {
        log.warn('Failed to persist desktop automation config', { err })
      })
      return updated
    }
  )

  registerMessagePackHandler<{ workspaceId?: string } | undefined>(
    IPC.DESKTOP_AUTOMATION_CHECK_PERMISSIONS,
    async (args, event) => {
      if (!isTrustedDesktopAutomationSender(event, args?.workspaceId)) {
        throw new Error('UNAUTHORIZED_DESKTOP_AUTOMATION_IPC')
      }
      return await engine.checkPermissions()
    }
  )

  registerMessagePackHandler<{ workspaceId?: string; pane?: string }>(
    IPC.DESKTOP_AUTOMATION_OPEN_PERMISSION_SETTINGS,
    async (args, event) => {
      if (!isTrustedDesktopAutomationSender(event, args?.workspaceId)) {
        throw new Error('UNAUTHORIZED_DESKTOP_AUTOMATION_IPC')
      }
      if (process.platform === 'darwin') {
        const url =
          MAC_PRIVACY_PANES[args?.pane ?? 'accessibility'] ?? MAC_PRIVACY_PANES.accessibility
        await shell.openExternal(url)
        return { opened: true }
      }
      return { opened: false }
    }
  )

  registerMessagePackHandler<{ workspaceId?: string } | undefined>(
    IPC.DESKTOP_AUTOMATION_DRY_RUN,
    async (args, event) => {
      if (!isTrustedDesktopAutomationSender(event, args?.workspaceId)) {
        throw new Error('UNAUTHORIZED_DESKTOP_AUTOMATION_IPC')
      }
      return await engine.runDryRunSelfCheck()
    }
  )

  registerMessagePackHandler<{ workspaceId?: string } | undefined>(
    IPC.DESKTOP_AUTOMATION_AUDIT_LIST,
    (args, event) => {
      if (!isTrustedDesktopAutomationSender(event, args?.workspaceId)) {
        throw new Error('UNAUTHORIZED_DESKTOP_AUTOMATION_IPC')
      }
      return engine.getAuditLog()
    }
  )

  registerMessagePackHandler<{ workspaceId?: string; reason?: string } | undefined>(
    IPC.DESKTOP_AUTOMATION_STOP,
    async (args, event) => {
      if (
        !isTrustedDesktopAutomationSender(event, args?.workspaceId) &&
        !isTrustedDesktopHudSender(event)
      ) {
        throw new Error('UNAUTHORIZED_DESKTOP_AUTOMATION_IPC')
      }
      const reason = typeof args?.reason === 'string' ? args.reason.slice(0, 120) : 'user stop'
      const snap = engine.getHudSnapshot()
      const res = engine.stopExecution(reason)
      if (snap.activeRunId && snap.activeWorkspaceId) {
        try {
          await desktopRuntime.request('run.cancel', {
            workspaceId: snap.activeWorkspaceId,
            runId: snap.activeRunId
          })
        } catch (err) {
          log.warn('Failed to cancel active TS Runtime run on desktop stop', {
            runId: snap.activeRunId,
            error: err instanceof Error ? err.message : String(err)
          })
        }
      }
      return res
    }
  )

  registerMessagePackHandler<undefined>(IPC.DESKTOP_AUTOMATION_HUD_STATE_GET, (_args, event) => {
    if (!isTrustedDesktopHudSender(event)) {
      throw new Error('UNAUTHORIZED_DESKTOP_AUTOMATION_IPC')
    }
    return engine.getHudSnapshot()
  })

  registerMessagePackHandler<{ reason?: string } | undefined>(
    IPC.DESKTOP_AUTOMATION_PAUSE,
    (args, event) => {
      if (!isTrustedDesktopHudSender(event)) {
        throw new Error('UNAUTHORIZED_DESKTOP_AUTOMATION_IPC')
      }
      const reason =
        typeof args?.reason === 'string' ? args.reason.slice(0, 120) : 'paused from HUD'
      engine.pauseForUser(reason)
      return { ok: true }
    }
  )

  registerMessagePackHandler<undefined>(IPC.DESKTOP_AUTOMATION_RESUME, (_args, event) => {
    if (!isTrustedDesktopHudSender(event)) {
      throw new Error('UNAUTHORIZED_DESKTOP_AUTOMATION_IPC')
    }
    engine.resumeFromUserPause()
    return { ok: true }
  })

  registerMessagePackHandler<{ expanded?: boolean } | undefined>(
    IPC.DESKTOP_AUTOMATION_HUD_RESIZE,
    (args, event) => {
      if (!isTrustedDesktopHudSender(event)) {
        throw new Error('UNAUTHORIZED_DESKTOP_AUTOMATION_IPC')
      }
      return hud.resize(Boolean(args?.expanded))
    }
  )

  registerMessagePackHandler<undefined>(IPC.DESKTOP_AUTOMATION_HUD_FOCUS_MAIN, (_args, event) => {
    if (!isTrustedDesktopHudSender(event)) {
      throw new Error('UNAUTHORIZED_DESKTOP_AUTOMATION_IPC')
    }
    return { focused: hud.focusMainWindow() }
  })

  registerMessagePackHandler<{ workspaceId?: string } | undefined>(
    IPC.DESKTOP_AUTOMATION_WORKSPACE_SWITCH,
    (args, event) => {
      if (!isTrustedDesktopAutomationSender(event, args?.workspaceId)) {
        throw new Error('UNAUTHORIZED_DESKTOP_AUTOMATION_IPC')
      }
      engine.onWorkspaceSwitch()
      return { ok: true }
    }
  )

  log.info('Desktop automation IPC handlers registered')
}

export async function shutdownDesktopEngineOnQuit(): Promise<void> {
  try {
    getDesktopHudController().dispose()
    await getDesktopEngineService().shutdown()
  } catch (error) {
    log.warn('Failed to shutdown desktop engine cleanly:', error)
  }
}
