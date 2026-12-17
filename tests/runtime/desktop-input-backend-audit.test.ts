import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  audit: [] as Array<{ action: string; success: boolean; error?: string }>,
  availability: { available: true } as { available: boolean; error?: string },
  sendRemoteInputSync: vi.fn(() => ({ success: true as const })),
  setRemoteControlActive: vi.fn()
}))

vi.mock('electron', () => ({
  screen: {
    getAllDisplays: () => [{ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }],
    getPrimaryDisplay: () => ({ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } })
  },
  systemPreferences: { isTrustedAccessibilityClient: () => true }
}))

vi.mock('../../src/main/remote/remote-audit', () => ({
  recordRemoteAudit: (entry: { action: string; success: boolean; error?: string }) => {
    mocks.audit.push(entry)
  }
}))

vi.mock('../../src/main/desktop-engine/engine', () => ({
  getDesktopEngineService: () => ({
    isRemoteInputAvailable: () => mocks.availability,
    sendRemoteInputSync: mocks.sendRemoteInputSync,
    setRemoteControlActive: mocks.setRemoteControlActive
  })
}))

async function loadInputController() {
  vi.resetModules()
  return await import('../../src/main/remote/input-controller')
}

beforeEach(() => {
  mocks.audit.length = 0
  mocks.availability = { available: true }
  mocks.sendRemoteInputSync.mockReset()
  mocks.sendRemoteInputSync.mockReturnValue({ success: true })
  mocks.setRemoteControlActive.mockReset()
})

describe('desktop input backend availability audit', () => {
  it('records the unavailable native helper instead of only logging it', async () => {
    mocks.availability = {
      available: false,
      error: 'Embedded ola-desktop-helper binary is not installed.'
    }
    const { desktopInputClick } = await loadInputController()

    const result = desktopInputClick({ x: 10, y: 20 })

    expect(result.success).toBe(false)
    expect(mocks.audit).toEqual([
      {
        action: 'input_backend_unavailable',
        success: false,
        error: 'Embedded ola-desktop-helper binary is not installed.'
      }
    ])
  })

  it('records the failure once per process, not once per input attempt', async () => {
    mocks.availability = {
      available: false,
      error: 'Desktop input is unsupported on this platform.'
    }
    const { desktopInputClick } = await loadInputController()

    desktopInputClick({ x: 10, y: 20 })
    desktopInputClick({ x: 30, y: 40 })
    desktopInputClick({ x: 50, y: 60 })

    expect(mocks.audit).toHaveLength(1)
  })

  it('stays silent when the native helper is available and the click succeeds', async () => {
    const { desktopInputClick } = await loadInputController()

    const result = desktopInputClick({ x: 10, y: 20 })

    expect(result).toEqual({ success: true, x: 10, y: 20, button: 'left', action: 'click' })
    expect(mocks.sendRemoteInputSync).toHaveBeenCalledWith({
      kind: 'pointerButton',
      x: 10,
      y: 20,
      button: 'left',
      pressed: true
    })
    expect(mocks.sendRemoteInputSync).toHaveBeenCalledWith({
      kind: 'pointerButton',
      x: 10,
      y: 20,
      button: 'left',
      pressed: false
    })
    expect(mocks.audit).toEqual([])
  })

  it('does not blame the backend for a rejected coordinate', async () => {
    const { desktopInputClick } = await loadInputController()

    const result = desktopInputClick({ x: 99999, y: 20 })

    expect(result.success).toBe(false)
    expect(mocks.audit).toEqual([])
  })
})
