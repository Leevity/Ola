import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn()
}))

vi.mock('@renderer/lib/ipc/ipc-client', () => ({
  ipcClient: {
    invoke: invokeMock
  }
}))

import { IPC } from '@renderer/lib/ipc/channels'
import { writeTextToClipboard } from '@renderer/lib/utils/clipboard'

describe('writeTextToClipboard resilient fallback', () => {
  const originalNavigator = globalThis.navigator

  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    Object.defineProperty(globalThis, 'navigator', {
      value: originalNavigator,
      configurable: true
    })
  })

  it('uses navigator.clipboard.writeText when permitted', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(globalThis, 'navigator', {
      value: { clipboard: { writeText } },
      configurable: true
    })

    const ok = await writeTextToClipboard('hello world')

    expect(ok).toBe(true)
    expect(writeText).toHaveBeenCalledWith('hello world')
    expect(invokeMock).not.toHaveBeenCalled()
  })

  it('falls back to Electron IPC clipboard:write-text when navigator.clipboard rejects with Write permission denied', async () => {
    const writeText = vi
      .fn()
      .mockRejectedValue(
        new DOMException(
          "Failed to execute 'writeText' on 'Clipboard': Write permission denied.",
          'NotAllowedError'
        )
      )
    Object.defineProperty(globalThis, 'navigator', {
      value: { clipboard: { writeText } },
      configurable: true
    })
    invokeMock.mockResolvedValue({ success: true })

    const ok = await writeTextToClipboard('复制测试内容')

    expect(ok).toBe(true)
    expect(invokeMock).toHaveBeenCalledWith(IPC.CLIPBOARD_WRITE_TEXT, { text: '复制测试内容' })
  })

  it('returns false without throwing when both navigator.clipboard and IPC fail', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('Write permission denied'))
    Object.defineProperty(globalThis, 'navigator', {
      value: { clipboard: { writeText } },
      configurable: true
    })
    invokeMock.mockRejectedValue(new Error('IPC unavailable'))

    const ok = await writeTextToClipboard('fallback test')

    expect(ok).toBe(false)
  })
})
