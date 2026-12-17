import { BrowserWindow, desktopCapturer, type IpcMainInvokeEvent, screen } from 'electron'
import { registerMessagePackHandler } from './messagepack-handler'

export const DESKTOP_SCREENSHOT_CAPTURE = 'desktop:screenshot:capture'

export interface DesktopScreenshotResult {
  success: boolean
  error?: string
  width?: number
  height?: number
  originX?: number
  originY?: number
  displayCount?: number
  mediaType?: string
  data?: string
}

function isTrustedDesktopIpcSender(event: IpcMainInvokeEvent): boolean {
  const ownerWindow = BrowserWindow.fromWebContents(event.sender)
  return (
    ownerWindow !== null &&
    !ownerWindow.isDestroyed() &&
    ownerWindow.webContents === event.sender &&
    event.senderFrame === event.sender.mainFrame
  )
}

export async function captureDesktopScreenshot(): Promise<DesktopScreenshotResult> {
  try {
    const primaryDisplay = screen.getPrimaryDisplay()
    const allDisplays = screen.getAllDisplays()
    const scaleFactor = primaryDisplay.scaleFactor
    const captureWidth = Math.round(primaryDisplay.bounds.width * scaleFactor)
    const captureHeight = Math.round(primaryDisplay.bounds.height * scaleFactor)

    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: captureWidth, height: captureHeight }
    })

    if (sources.length === 0) {
      return { success: false, error: 'No screen sources found.' }
    }

    const primarySource =
      sources.find((s) => s.display_id === String(primaryDisplay.id)) ?? sources[0]

    const pngBuffer = primarySource.thumbnail.toPNG()
    const actualSize = primarySource.thumbnail.getSize()

    return {
      success: true,
      data: pngBuffer.toString('base64'),
      width: actualSize.width,
      height: actualSize.height,
      originX: primaryDisplay.bounds.x,
      originY: primaryDisplay.bounds.y,
      displayCount: allDisplays.length,
      mediaType: 'image/png'
    }
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

export function registerScreenshotHandlers(): void {
  registerMessagePackHandler<undefined>(DESKTOP_SCREENSHOT_CAPTURE, async (_args, event) => {
    if (!isTrustedDesktopIpcSender(event)) {
      return { success: false, error: 'Unauthorized desktop IPC sender' }
    }
    return await captureDesktopScreenshot()
  })
}
