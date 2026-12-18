import {
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  type IpcMainInvokeEvent
} from 'electron'
import { extname, join } from 'path'
import { writeFileSync } from 'fs'
import { randomUUID } from 'crypto'
import { ensureGeneratedImagesDirectory } from '../lib/generated-image-path'
import { authorizeGeneratedImageWorkspace } from '../ipc/generated-image-workspace'
import { loadOfflineWorkspaceIds } from '../remote/account-client'
import { olaDataRoot } from '../lib/ola-data-root'
import { getRegisteredWindowWorkspace, getTrustedWorkspaceRegistrationWindow } from '../window-ipc'
import { registerMessagePackHandler } from '../ipc/messagepack-handler'
import {
  decodeMessagePackPayload,
  encodeMessagePackPayload,
  toMessagePackChannel
} from '../../shared/messagepack/binary-ipc'
import { assertTrustedRendererIpcEvent } from '../renderer-security'

export type ClipboardWriteImageArgs = { data: string }
export type ClipboardWriteTextArgs = { text: string }
export type ImagePersistGeneratedArgs = {
  workspaceId: string
  data?: string
  mediaType?: string
  url?: string
}
export type ImageFetchBase64Args = { url: string }

export function getGeneratedImagesDir(workspaceId: string): string {
  return ensureGeneratedImagesDirectory(olaDataRoot(), workspaceId)
}

export function guessMimeTypeFromExtension(ext: string): string {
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

export function guessExtensionFromMimeType(mediaType?: string): string {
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

export function persistGeneratedImageFile(args: {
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

export function registerBinaryInvokeHandler<TArgs>(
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

export function handleClipboardWriteImage(args: ClipboardWriteImageArgs): {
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

export function handleClipboardWriteText(args: ClipboardWriteTextArgs): {
  success?: boolean
  error?: string
} {
  try {
    if (typeof args?.text !== 'string') {
      return { error: 'Invalid clipboard text' }
    }
    clipboard.writeText(args.text)
    return { success: true }
  } catch (err) {
    return { error: String(err) }
  }
}

export async function downloadRemoteImage(url: string): Promise<Buffer> {
  const { FeishuApi } = await import('../channels/providers/feishu/feishu-api')
  return await FeishuApi.downloadUrl(url)
}

export async function handleImagePersistGenerated(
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

export async function handleImageFetchBase64(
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

export function registerImageAndClipboardHandlers(): void {
  // Clipboard/image payloads can be large; renderer callers use MessagePack where possible.
  registerBinaryInvokeHandler<ClipboardWriteImageArgs>(
    'clipboard:write-image',
    handleClipboardWriteImage
  )

  registerMessagePackHandler<ClipboardWriteTextArgs>(
    'clipboard:write-text',
    handleClipboardWriteText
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
}
