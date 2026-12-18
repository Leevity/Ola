import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { IPC } from '@renderer/lib/ipc/channels'

function copyTextViaExecCommand(text: string): boolean {
  if (typeof document === 'undefined' || !document.body) return false
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.top = '-9999px'
  textarea.style.left = '-9999px'
  textarea.style.opacity = '0'
  document.body.appendChild(textarea)
  try {
    textarea.focus()
    textarea.select()
    textarea.setSelectionRange(0, textarea.value.length)
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    document.body.removeChild(textarea)
  }
}

/**
 * Reliably copy text to the system clipboard without ever throwing an unhandled rejection.
 *
 * 1. Tries `navigator.clipboard.writeText(text)` when available.
 * 2. Falls back to Electron main-process `clipboard.writeText` via IPC (immune to
 *    Chromium focus/permission issues inside dropdown menus or after app switching).
 * 3. Falls back to a hidden `<textarea>` + `document.execCommand('copy')`.
 */
export async function writeTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // Fall through to Electron native clipboard IPC
    }
  }

  try {
    const result = (await ipcClient.invoke(IPC.CLIPBOARD_WRITE_TEXT, { text })) as
      | { success?: boolean; error?: string }
      | undefined
    if (result?.success) {
      return true
    }
  } catch {
    // Fall through to execCommand fallback
  }

  return copyTextViaExecCommand(text)
}
