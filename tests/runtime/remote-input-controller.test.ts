import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { sendRemoteInputSync, setRemoteControlActive, isRemoteInputAvailable } = vi.hoisted(() => ({
  sendRemoteInputSync: vi.fn(() => ({ success: true as const })),
  setRemoteControlActive: vi.fn(),
  isRemoteInputAvailable: vi.fn(() => ({ available: true }))
}))

vi.mock('electron', () => ({
  screen: {
    getAllDisplays: () => [{ id: 1, bounds: { x: 100, y: 200, width: 800, height: 600 } }],
    getPrimaryDisplay: () => ({ id: 1, bounds: { x: 100, y: 200, width: 800, height: 600 } })
  },
  systemPreferences: {
    isTrustedAccessibilityClient: () => true
  }
}))

vi.mock('../../src/main/desktop-engine/engine', () => ({
  getDesktopEngineService: () => ({
    sendRemoteInputSync,
    setRemoteControlActive,
    isRemoteInputAvailable
  })
}))

import { setRemoteControlAllowed } from '../../src/main/remote/authorization-state'
import {
  clearRemoteInputSession,
  clearRemoteInputSessionIfOwned,
  dispatchRemoteInput,
  setRemoteInputSession
} from '../../src/main/remote/input-controller'

describe('remote desktop input revocation', () => {
  beforeEach(() => {
    setRemoteControlAllowed(false)
    vi.clearAllMocks()
    setRemoteControlAllowed(true)
    setRemoteInputSession('remote-session-1', '1', 41)
  })

  afterEach(() => {
    setRemoteInputSession(null)
    setRemoteControlAllowed(false)
  })

  it('activates and deactivates DesktopEngineService remote mutex on session lifecycle', () => {
    expect(setRemoteControlActive).toHaveBeenCalledWith(true)
    setRemoteInputSession(null)
    expect(setRemoteControlActive).toHaveBeenCalledWith(false)
  })

  it('releases held keyboard and pointer inputs immediately when remote control is revoked', () => {
    expect(
      dispatchRemoteInput({
        sessionId: 'remote-session-1',
        event: { type: 'key', key: 'A', action: 'down' }
      })
    ).toEqual({ success: true })
    expect(
      dispatchRemoteInput({
        sessionId: 'remote-session-1',
        event: { type: 'pointerButton', x: 0.5, y: 0.5, button: 'left', action: 'down' }
      })
    ).toEqual({ success: true })

    setRemoteControlAllowed(false)

    expect(sendRemoteInputSync).toHaveBeenCalledWith({
      kind: 'key',
      key: 'a',
      pressed: false,
      modifiers: undefined
    })
    expect(sendRemoteInputSync).toHaveBeenCalledWith({
      kind: 'pointerButton',
      x: 500,
      y: 500,
      button: 'left',
      pressed: false
    })
    expect(sendRemoteInputSync).toHaveBeenCalledWith({ kind: 'releaseAll' })
    expect(
      dispatchRemoteInput({
        sessionId: 'remote-session-1',
        event: { type: 'key', key: 'B', action: 'down' }
      })
    ).toMatchObject({ success: false })
  })

  it('releases held inputs when the owning renderer disconnects its session', () => {
    dispatchRemoteInput({
      sessionId: 'remote-session-1',
      event: { type: 'key', key: 'Enter', action: 'down' }
    })

    expect(clearRemoteInputSessionIfOwned('remote-session-1', 41)).toBe(true)

    expect(sendRemoteInputSync).toHaveBeenCalledWith({
      kind: 'key',
      key: 'return',
      pressed: false,
      modifiers: undefined
    })
    expect(
      dispatchRemoteInput({
        sessionId: 'remote-session-1',
        event: { type: 'key', key: 'Enter', action: 'down' }
      })
    ).toMatchObject({ success: false })
  })

  it('does not let another renderer clear the active owner session', () => {
    expect(clearRemoteInputSession(99)).toBe(false)
    expect(
      dispatchRemoteInput({
        sessionId: 'remote-session-1',
        event: { type: 'pointerMove', x: 0.25, y: 0.75 }
      })
    ).toEqual({ success: true })
    expect(sendRemoteInputSync).toHaveBeenCalledWith({ kind: 'pointerMove', x: 300, y: 650 })
  })
})
