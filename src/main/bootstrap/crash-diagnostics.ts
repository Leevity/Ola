import type { BrowserWindow } from 'electron'
import { writeCrashLog } from '../crash-logger'
import { createLogger } from '../../shared/logger'

const log = createLogger('Main')

export function recordCrash(event: string, details: unknown): void {
  writeCrashLog(event, details)
}

export function recordStartupStep(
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

export function runLoggedStartupStep<T>(step: string, task: () => T): T {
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

export async function runLoggedStartupStepAsync<T>(
  step: string,
  task: () => Promise<T>
): Promise<T> {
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

export function attachWindowCrashLogging(window: BrowserWindow): void {
  const webContents = window.webContents
  let attemptedOomReload = false
  let lastOomReloadAt = 0

  webContents.on('did-finish-load', () => {
    const loadInfo = getWindowDiagnosticContext(window)
    log.info('Renderer finished loading:', loadInfo)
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
