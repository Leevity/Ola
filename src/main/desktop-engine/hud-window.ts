/**
 * Cross-platform floating Desktop Control HUD window manager.
 *
 * Red-line invariants:
 * - Never steals focus: `focusable: false`, `alwaysOnTop: true`, shown ONLY via `showInactive()`.
 * - Never pollutes screenshots: `setContentProtection(true)` excludes HUD from ScreenCaptureKit / WGC.
 * - Lazy-created on first `visible === true` snapshot; zero idle renderer overhead.
 * - Dynamically resizes between collapsed capsule (510x56) and expanded drawer (510x248) so
 *   transparent areas never intercept clicks on underlying apps.
 * - Gracefully catches unsupported window-manager calls on Linux/Wayland.
 */

import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, screen } from 'electron'
import type { DesktopHudSnapshot } from '../../shared/desktop-automation'
import { IPC } from '../../shared/ipc/contract'
import { createLogger } from '../../shared/logger'
import { registerTrustedRendererUrl } from '../renderer-security'
import { safeSendMessagePackToWindow } from '../window-ipc'
import { getVoiceService } from '../voice/voice-service'
import type { DesktopEngineService } from './engine'

const log = createLogger('desktop-engine:hud-window')

export const HUD_COLLAPSED_WIDTH = 510
export const HUD_COLLAPSED_HEIGHT = 56
export const HUD_EXPANDED_WIDTH = 510
export const HUD_EXPANDED_HEIGHT = 248
const HUD_TOP_MARGIN = 12

export class DesktopHudController {
  private win: BrowserWindow | null = null
  private engine: DesktopEngineService | null = null
  private expanded = false
  private readyToPush = false
  private savedPosition: { x: number; y: number } | null = null
  private latestSnapshot: DesktopHudSnapshot | null = null
  private readonly onHudStateChanged = (snapshot: DesktopHudSnapshot): void => {
    this.handleSnapshot(snapshot)
  }
  private readonly onHudSessionEnded = (payload?: { restoreMainWindow?: boolean }): void => {
    if (payload?.restoreMainWindow) {
      this.focusMainWindow()
    }
  }

  attach(engine: DesktopEngineService): void {
    if (this.engine === engine) return
    if (this.engine) {
      this.engine.off('hud-state-changed', this.onHudStateChanged)
      this.engine.off('hud-session-ended', this.onHudSessionEnded)
    }
    this.engine = engine
    this.engine.on('hud-state-changed', this.onHudStateChanged)
    this.engine.on('hud-session-ended', this.onHudSessionEnded)
  }

  getWindow(): BrowserWindow | null {
    return this.win && !this.win.isDestroyed() ? this.win : null
  }

  handleSnapshot(snapshot: DesktopHudSnapshot): void {
    this.latestSnapshot = snapshot
    const voiceTakeoverActive = Boolean(
      snapshot.visible && (snapshot.status === 'running' || snapshot.status === 'paused')
    )
    this.syncVoiceTakeoverState(voiceTakeoverActive)
    if (!snapshot.visible) {
      this.expanded = false
      if (this.win && !this.win.isDestroyed()) {
        try {
          this.win.hide()
        } catch (err) {
          log.warn('Failed to hide HUD window', { err })
        }
      }
      return
    }

    const win = this.ensureWindow()
    if (!win) return

    if (!win.isVisible()) {
      this.applyWindowPosition(win)
      try {
        win.showInactive()
      } catch (err) {
        log.warn('Failed to showInactive HUD window', { err })
      }
    }
    this.pushSnapshot(win, snapshot)
  }

  resize(expanded: boolean): { width: number; height: number } {
    this.expanded = expanded
    const width = expanded ? HUD_EXPANDED_WIDTH : HUD_COLLAPSED_WIDTH
    const height = expanded ? HUD_EXPANDED_HEIGHT : HUD_COLLAPSED_HEIGHT
    const win = this.getWindow()
    if (win) {
      try {
        const bounds = win.getBounds()
        win.setBounds({ x: bounds.x, y: bounds.y, width, height })
      } catch (err) {
        log.warn('Failed to resize HUD window', { err })
      }
    }
    return { width, height }
  }

  focusMainWindow(): boolean {
    const hudWin = this.getWindow()
    const mainWin = BrowserWindow.getAllWindows().find((w) => w !== hudWin && !w.isDestroyed())
    if (!mainWin) return false
    try {
      if (mainWin.isMinimized()) {
        mainWin.restore()
      }
      if (process.platform === 'darwin') {
        try {
          app?.focus?.({ steal: true })
        } catch {
          // ignore if unavailable in test environment
        }
      }
      mainWin.show()
      mainWin.moveTop?.()
      mainWin.focus()
      return true
    } catch (err) {
      log.warn('Failed to focus main Ola window', { err })
      return false
    }
  }

  dispose(): void {
    this.syncVoiceTakeoverState(false)
    if (this.engine) {
      this.engine.off('hud-state-changed', this.onHudStateChanged)
      this.engine.off('hud-session-ended', this.onHudSessionEnded)
      this.engine = null
    }
    const win = this.win
    this.win = null
    this.readyToPush = false
    this.expanded = false
    if (win && !win.isDestroyed()) {
      try {
        win.destroy()
      } catch (err) {
        log.warn('Failed to destroy HUD window', { err })
      }
    }
  }

  private ensureWindow(): BrowserWindow | null {
    if (this.win && !this.win.isDestroyed()) {
      return this.win
    }

    const pos = this.resolveInitialPosition(HUD_COLLAPSED_WIDTH)
    const hudWin = new BrowserWindow({
      width: HUD_COLLAPSED_WIDTH,
      height: HUD_COLLAPSED_HEIGHT,
      x: pos.x,
      y: pos.y,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      focusable: false,
      alwaysOnTop: true,
      acceptFirstMouse: true,
      ...(process.platform === 'darwin' ? { type: 'panel' } : {}),
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false
      }
    })

    // System-level exclusion from screen capture (NSWindowSharingNone / WDA_EXCLUDEFROMCAPTURE)
    try {
      hudWin.setContentProtection(true)
    } catch (err) {
      log.warn('setContentProtection(true) unsupported on this platform', { err })
    }

    try {
      if (process.platform === 'darwin') {
        hudWin.setAlwaysOnTop(true, 'floating')
        hudWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
      } else {
        hudWin.setAlwaysOnTop(true, 'screen-saver')
      }
    } catch (err) {
      log.warn('Failed to configure HUD always-on-top level', { err })
    }

    hudWin.on('moved', () => {
      if (hudWin.isDestroyed()) return
      try {
        const b = hudWin.getBounds()
        this.savedPosition = { x: b.x, y: b.y }
      } catch {
        // ignore
      }
    })

    hudWin.on('closed', () => {
      if (this.win === hudWin) {
        this.win = null
        this.readyToPush = false
      }
    })

    hudWin.webContents.once('did-finish-load', () => {
      this.readyToPush = true
      if (this.latestSnapshot && !hudWin.isDestroyed()) {
        this.pushSnapshot(hudWin, this.latestSnapshot)
      }
    })

    const rendererUrl = process.env.ELECTRON_RENDERER_URL
    if (rendererUrl) {
      const url = `${rendererUrl.replace(/\/$/, '')}/desktop-hud.html`
      registerTrustedRendererUrl(hudWin, url)
      void hudWin.loadURL(url).catch((err) => {
        log.warn('Failed to load HUD dev URL', { url, err })
      })
    } else {
      const fileUrl = pathToFileURL(join(__dirname, '../renderer/desktop-hud.html')).toString()
      registerTrustedRendererUrl(hudWin, fileUrl)
      void hudWin.loadURL(fileUrl).catch((err) => {
        log.warn('Failed to load HUD file URL', { fileUrl, err })
      })
    }

    this.win = hudWin
    this.readyToPush = false
    return hudWin
  }

  private syncVoiceTakeoverState(active: boolean): void {
    try {
      getVoiceService().syncDesktopTakeoverState(active)
    } catch (err) {
      log.warn('Failed to sync voice desktop takeover state', { active, err })
    }
  }

  private pushSnapshot(win: BrowserWindow, snapshot: DesktopHudSnapshot): void {
    if (!this.readyToPush || win.isDestroyed()) return
    safeSendMessagePackToWindow(win, IPC.DESKTOP_AUTOMATION_HUD_STATE_CHANGED, snapshot)
  }

  private resolveInitialPosition(width: number): { x: number; y: number } {
    try {
      const displays = screen.getAllDisplays()
      if (this.savedPosition && displays.length > 0) {
        const inside = displays.some((d) => {
          const wa = d.workArea
          return (
            this.savedPosition!.x >= wa.x - width + 40 &&
            this.savedPosition!.x <= wa.x + wa.width - 40 &&
            this.savedPosition!.y >= wa.y &&
            this.savedPosition!.y <= wa.y + wa.height - 40
          )
        })
        if (inside) return this.savedPosition
      }
      const primary = screen.getPrimaryDisplay()
      const wa = primary.workArea
      return {
        x: Math.round(wa.x + (wa.width - width) / 2),
        y: wa.y + HUD_TOP_MARGIN
      }
    } catch {
      return { x: 400, y: HUD_TOP_MARGIN }
    }
  }

  private applyWindowPosition(win: BrowserWindow): void {
    const width = this.expanded ? HUD_EXPANDED_WIDTH : HUD_COLLAPSED_WIDTH
    const height = this.expanded ? HUD_EXPANDED_HEIGHT : HUD_COLLAPSED_HEIGHT
    const pos = this.resolveInitialPosition(width)
    try {
      win.setBounds({ x: pos.x, y: pos.y, width, height })
    } catch {
      // ignore
    }
  }
}

let hudControllerSingleton: DesktopHudController | null = null

export function getDesktopHudController(): DesktopHudController {
  if (!hudControllerSingleton) {
    hudControllerSingleton = new DesktopHudController()
  }
  return hudControllerSingleton
}

export function resetDesktopHudControllerForTests(): void {
  hudControllerSingleton?.dispose()
  hudControllerSingleton = null
}
