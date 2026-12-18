import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_DESKTOP_HUD_SNAPSHOT } from '../../../src/shared/desktop-automation'

const { mockWindows, mockAppFocus, MockBrowserWindow } = vi.hoisted(() => {
  const mockWindows: MockBrowserWindow[] = []
  const mockAppFocus = vi.fn()

  class MockBrowserWindow {
    static getAllWindows = vi.fn(() => mockWindows)
    readonly options: Record<string, unknown>
    private destroyed = false
    private visible = false
    private bounds = { x: 0, y: 0, width: 460, height: 56 }
    private listeners = new Map<string, Array<(...args: unknown[]) => void>>()
    readonly webContents = {
      once: vi.fn((event: string, cb: () => void) => {
        if (event === 'did-finish-load') cb()
      }),
      isDestroyed: vi.fn(() => false),
      send: vi.fn()
    }

    setContentProtection = vi.fn()
    setAlwaysOnTop = vi.fn()
    setVisibleOnAllWorkspaces = vi.fn()
    show = vi.fn(() => {
      this.visible = true
    })
    showInactive = vi.fn(() => {
      this.visible = true
    })
    hide = vi.fn(() => {
      this.visible = false
    })
    destroy = vi.fn(() => {
      this.destroyed = true
    })
    loadURL = vi.fn(async () => {})
    loadFile = vi.fn(async () => {})
    setBounds = vi.fn((b: { x: number; y: number; width: number; height: number }) => {
      this.bounds = { ...b }
    })
    getBounds = vi.fn(() => ({ ...this.bounds }))
    isVisible = vi.fn(() => this.visible)
    isDestroyed = vi.fn(() => this.destroyed)
    isMinimized = vi.fn(() => false)
    restore = vi.fn()
    moveTop = vi.fn()
    focus = vi.fn()

    constructor(options: Record<string, unknown>) {
      this.options = options
      this.bounds = {
        x: Number(options.x ?? 0),
        y: Number(options.y ?? 0),
        width: Number(options.width ?? 460),
        height: Number(options.height ?? 56)
      }
      mockWindows.push(this)
    }

    on(event: string, cb: (...args: unknown[]) => void): this {
      const arr = this.listeners.get(event) ?? []
      arr.push(cb)
      this.listeners.set(event, arr)
      return this
    }
  }

  return { mockWindows, mockAppFocus, MockBrowserWindow }
})

vi.mock('electron', () => ({
  app: {
    focus: mockAppFocus
  },
  BrowserWindow: MockBrowserWindow,
  globalShortcut: {
    register: vi.fn(() => true),
    unregister: vi.fn()
  },
  screen: {
    getPrimaryDisplay: vi.fn(() => ({
      workArea: { x: 0, y: 25, width: 1920, height: 1055 }
    })),
    getAllDisplays: vi.fn(() => [{ workArea: { x: 0, y: 25, width: 1920, height: 1055 } }])
  }
}))

const { registerTrustedRendererUrlMock } = vi.hoisted(() => ({
  registerTrustedRendererUrlMock: vi.fn()
}))

vi.mock('../../../src/main/renderer-security', () => ({
  registerTrustedRendererUrl: registerTrustedRendererUrlMock
}))

vi.mock('../../../src/main/window-ipc', () => ({
  safeSendMessagePackToWindow: vi.fn()
}))

import { DesktopEngineService } from '../../../src/main/desktop-engine/engine'
import {
  DesktopHudController,
  HUD_COLLAPSED_HEIGHT,
  HUD_COLLAPSED_WIDTH,
  HUD_EXPANDED_HEIGHT,
  HUD_EXPANDED_WIDTH
} from '../../../src/main/desktop-engine/hud-window'

describe('DesktopHudController window invariants (hud-window)', () => {
  beforeEach(() => {
    mockWindows.length = 0
    vi.clearAllMocks()
  })

  afterEach(() => {
    mockWindows.length = 0
  })

  it('lazy-creates with focusable:false, setContentProtection(true), registers trusted URL, and uses showInactive() only', () => {
    const controller = new DesktopHudController()

    // Hidden snapshot must not create a window
    controller.handleSnapshot({ ...DEFAULT_DESKTOP_HUD_SNAPSHOT, visible: false })
    expect(mockWindows).toHaveLength(0)

    // Visible snapshot creates HUD window lazily
    controller.handleSnapshot({
      ...DEFAULT_DESKTOP_HUD_SNAPSHOT,
      visible: true,
      status: 'running',
      currentAction: '正在查看 Chrome…',
      stepCount: 1,
      startedAt: Date.now()
    })

    expect(mockWindows).toHaveLength(1)
    const hudWin = mockWindows[0]
    expect(hudWin.options.focusable).toBe(false)
    expect(hudWin.options.alwaysOnTop).toBe(true)
    expect(hudWin.options.transparent).toBe(true)
    expect(hudWin.options.acceptFirstMouse).toBe(true)
    expect(hudWin.setContentProtection).toHaveBeenCalledWith(true)
    expect(registerTrustedRendererUrlMock).toHaveBeenCalledWith(
      hudWin,
      expect.stringContaining('desktop-hud.html')
    )
    expect(hudWin.showInactive).toHaveBeenCalledTimes(1)
    expect(hudWin.show).not.toHaveBeenCalled()

    // Resize expanded & collapsed keeps top-left x/y and updates height
    const expandedDims = controller.resize(true)
    expect(expandedDims).toEqual({ width: HUD_EXPANDED_WIDTH, height: HUD_EXPANDED_HEIGHT })
    expect(hudWin.setBounds).toHaveBeenLastCalledWith(
      expect.objectContaining({ width: HUD_EXPANDED_WIDTH, height: HUD_EXPANDED_HEIGHT })
    )

    const collapsedDims = controller.resize(false)
    expect(collapsedDims).toEqual({ width: HUD_COLLAPSED_WIDTH, height: HUD_COLLAPSED_HEIGHT })
    expect(hudWin.setBounds).toHaveBeenLastCalledWith(
      expect.objectContaining({ width: HUD_COLLAPSED_WIDTH, height: HUD_COLLAPSED_HEIGHT })
    )

    // Hiding hides window; dispose destroys it cleanly
    controller.handleSnapshot({ ...DEFAULT_DESKTOP_HUD_SNAPSHOT, visible: false })
    expect(hudWin.hide).toHaveBeenCalledTimes(1)

    controller.dispose()
    expect(hudWin.destroy).toHaveBeenCalledTimes(1)
    expect(controller.getWindow()).toBeNull()
  })

  it('restores Ola main window to foreground when a foreground/drive desktop session ends', () => {
    const mainWin = new MockBrowserWindow({ width: 1200, height: 800 })
    const engine = new DesktopEngineService({
      initialConfig: { executionMode: 'drive', driveConsentGranted: true }
    })
    const controller = new DesktopHudController()
    controller.attach(engine)

    engine.beginHudStep({
      runId: 'run-fg-1',
      tool: 'desktop_open',
      targetApp: 'Google Chrome',
      label: '正在切换到 Google Chrome…'
    })

    expect(mainWin.focus).not.toHaveBeenCalled()

    engine.endHudSession('run-fg-1', 0)

    expect(mainWin.show).toHaveBeenCalledTimes(1)
    expect(mainWin.moveTop).toHaveBeenCalledTimes(1)
    expect(mainWin.focus).toHaveBeenCalledTimes(1)
    if (process.platform === 'darwin') {
      expect(mockAppFocus).toHaveBeenCalledWith({ steal: true })
    }

    controller.dispose()
  })

  it('does NOT steal focus when a pure background observe session ends', () => {
    const mainWin = new MockBrowserWindow({ width: 1200, height: 800 })
    const engine = new DesktopEngineService({
      initialConfig: { executionMode: 'background', driveConsentGranted: false }
    })
    const controller = new DesktopHudController()
    controller.attach(engine)

    engine.beginHudStep({
      runId: 'run-bg-1',
      tool: 'desktop_observe',
      targetApp: 'Google Chrome',
      label: '正在查看 Google Chrome…'
    })

    engine.endHudSession('run-bg-1', 0)

    expect(mainWin.focus).not.toHaveBeenCalled()
    controller.dispose()
  })
})
