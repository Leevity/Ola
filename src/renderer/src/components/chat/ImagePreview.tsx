import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { X, Download, Copy, Check, FolderOpen, ImageOff, Loader2 } from 'lucide-react'
import { motion, AnimatePresence } from 'framer-motion'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import { IPC } from '@renderer/lib/ipc/channels'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { writeTextToClipboard } from '@renderer/lib/utils/clipboard'
import {
  buildImageDimensionCacheKey,
  cacheImageDimensions,
  getCachedImageDimensions,
  useImageDisplayState,
  type ImageDimensions
} from './use-image-display-src'

interface ImagePreviewProps {
  src: string
  alt?: string
  filePath?: string
  actions?: ImagePreviewAction[]
}

export interface ImagePreviewAction {
  key: string
  label: string
  icon: ReactNode
  onClick: () => void
}

function getDownloadExtension(imageSrc: string): string {
  if (imageSrc.startsWith('data:')) {
    const mimeType = imageSrc.slice(5, imageSrc.indexOf(';'))
    if (mimeType === 'image/jpeg') return '.jpg'
    if (mimeType === 'image/webp') return '.webp'
    if (mimeType === 'image/gif') return '.gif'
    if (mimeType === 'image/bmp') return '.bmp'
    if (mimeType === 'image/svg+xml') return '.svg'
    return '.png'
  }

  const fileExt = imageSrc.split('?')[0].split('.').pop()?.toLowerCase()
  return fileExt ? `.${fileExt}` : '.png'
}

function getFileName(filePath: string): string {
  const parts = filePath.split(/[\\/]/)
  return parts[parts.length - 1] || `image-${Date.now()}.png`
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result)
      else reject(new Error('Failed to encode image data'))
    }
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read image blob'))
    reader.readAsDataURL(blob)
  })
}

async function downloadPersistedImage(
  filePath: string,
  defaultName: string
): Promise<{ canceled?: boolean }> {
  const readResult = (await ipcClient.invoke(IPC.FS_READ_FILE_BINARY, {
    path: filePath
  })) as { data?: string; error?: string }

  if (readResult.error || !readResult.data) {
    throw new Error(readResult.error || 'Failed to read image file')
  }

  const saveResult = (await ipcClient.invoke(IPC.FS_SELECT_SAVE_FILE, {
    defaultPath: defaultName,
    filters: [
      {
        name: 'Images',
        extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg']
      }
    ]
  })) as { path?: string; canceled?: boolean }

  if (saveResult.canceled || !saveResult.path) {
    return { canceled: true }
  }

  const writeResult = (await ipcClient.invoke(IPC.FS_WRITE_FILE_BINARY, {
    path: saveResult.path,
    data: readResult.data
  })) as { success?: boolean; error?: string }

  if (writeResult.error) {
    throw new Error(writeResult.error)
  }

  return { canceled: false }
}

async function saveDataUrlThroughMain(
  dataUrl: string,
  defaultName: string
): Promise<{ canceled?: boolean }> {
  const result = (await ipcClient.invoke(IPC.FS_SAVE_IMAGE, {
    defaultName,
    dataUrl
  })) as { success?: boolean; canceled?: boolean; error?: string }
  if (result?.canceled) return { canceled: true }
  if (result?.error || !result?.success) {
    throw new Error(result?.error || 'Failed to save image')
  }
  return { canceled: false }
}

export function ImagePreview({
  src,
  alt = 'Generated image',
  filePath,
  actions = []
}: ImagePreviewProps): React.JSX.Element {
  const { t } = useTranslation('chat')
  const [isOpen, setIsOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const [imgElementError, setImgElementError] = useState(false)
  const { displaySrc, isLoading, error: loadError } = useImageDisplayState(src, filePath)
  const effectiveSrc = displaySrc || (filePath ? '' : src)
  const imageDimensionKey = buildImageDimensionCacheKey(src, filePath)
  const cachedImageDimensions = getCachedImageDimensions(src, filePath, effectiveSrc)
  const [imageDimensionState, setImageDimensionState] = useState<{
    key: string
    dimensions: ImageDimensions | null
  }>(() => ({
    key: imageDimensionKey,
    dimensions: cachedImageDimensions
  }))
  const imageDimensions =
    imageDimensionState.key === imageDimensionKey
      ? (imageDimensionState.dimensions ?? cachedImageDimensions)
      : cachedImageDimensions

  useEffect(() => {
    setImgElementError(false)
  }, [imageDimensionKey, effectiveSrc])

  useEffect(() => {
    if (!isOpen) return
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setIsOpen(false)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isOpen])

  const handleImageLoad = useCallback(
    (event: React.SyntheticEvent<HTMLImageElement>) => {
      setImgElementError(false)
      const { naturalWidth, naturalHeight, currentSrc } = event.currentTarget
      if (!naturalWidth || !naturalHeight) return

      const nextDimensions = { width: naturalWidth, height: naturalHeight }
      setImageDimensionState((current) => {
        if (
          current.key === imageDimensionKey &&
          current.dimensions?.width === nextDimensions.width &&
          current.dimensions?.height === nextDimensions.height
        ) {
          return current
        }
        return {
          key: imageDimensionKey,
          dimensions: cacheImageDimensions(src, nextDimensions, {
            filePath,
            displaySrc: currentSrc
          })
        }
      })
    },
    [filePath, imageDimensionKey, src]
  )

  // Always save via Main-process native dialog IPC (G1: never use <a download> on cross-origin/custom URLs).
  const handleDownload = async (): Promise<void> => {
    try {
      const defaultName = filePath
        ? getFileName(filePath)
        : `image-${Date.now()}${getDownloadExtension(effectiveSrc || src)}`

      if (filePath) {
        const result = await downloadPersistedImage(filePath, defaultName)
        if (result.canceled) return
      } else if ((effectiveSrc || src).startsWith('data:')) {
        const result = await saveDataUrlThroughMain(effectiveSrc || src, defaultName)
        if (result.canceled) return
      } else if (/^https?:\/\//i.test(src)) {
        const result = await window.api.downloadImage({ url: src, defaultName })
        if (result.error) throw new Error(result.error)
        if (result.canceled) return
      } else if (effectiveSrc.startsWith('blob:')) {
        const response = await fetch(effectiveSrc)
        const dataUrl = await blobToDataUrl(await response.blob())
        const result = await saveDataUrlThroughMain(dataUrl, defaultName)
        if (result.canceled) return
      } else {
        throw new Error('Unsupported image source for download')
      }

      toast.success(t('drawPage.downloadSuccess', { ns: 'layout', defaultValue: '下载成功' }))
    } catch (error) {
      console.error('Download failed:', error)
      toast.error(t('drawPage.downloadFailed', { ns: 'layout', defaultValue: '下载失败' }), {
        description: error instanceof Error ? error.message : String(error)
      })
    }
  }

  const handleCopy = async (): Promise<void> => {
    try {
      let imageBase64: string

      if (filePath) {
        const result = (await ipcClient.invoke(IPC.FS_READ_FILE_BINARY, {
          path: filePath
        })) as { data?: string; error?: string }
        if (result.error || !result.data) {
          throw new Error(result.error || 'Failed to read image file')
        }
        imageBase64 = result.data
      } else if ((effectiveSrc || src).startsWith('data:')) {
        const parts = (effectiveSrc || src).split(',', 2)
        if (parts.length !== 2) throw new Error('Invalid data URL')
        imageBase64 = parts[1]
      } else {
        const result = await window.api.fetchImageBase64({ url: src })
        if (result.error || !result.data) {
          throw new Error(result.error || 'Failed to fetch image data')
        }
        imageBase64 = result.data
      }

      const result = await window.api.writeImageToClipboard({ data: imageBase64 })
      if (result.error) throw new Error(result.error)

      setCopied(true)
      toast.success(t('input.imageCopied'))
      setTimeout(() => setCopied(false), 2000)
    } catch (error) {
      console.error('Copy failed:', error)
      toast.error(t('input.imageCopyFailed'))
    }
  }

  const handleCopyPath = async (): Promise<void> => {
    const target = filePath || src
    if (!target) return
    const ok = await writeTextToClipboard(target)
    if (ok) {
      toast.success(t('userMessage.copied', { defaultValue: '已复制' }))
    }
  }

  const handleShowInFolder = async (): Promise<void> => {
    if (!filePath) return
    try {
      await ipcClient.invoke(IPC.SHELL_SHOW_ITEM_IN_FOLDER, filePath)
    } catch (error) {
      toast.error(t('input.imageOpenFolderFailed', { defaultValue: '无法打开所在文件夹' }), {
        description: error instanceof Error ? error.message : String(error)
      })
    }
  }

  const hasFailed = Boolean(loadError || imgElementError || (!isLoading && !effectiveSrc))

  if (hasFailed) {
    return (
      <div
        data-testid="image-preview-error"
        className="my-2 flex max-w-lg flex-col gap-2 rounded-lg border border-border/70 bg-muted/30 p-3 text-xs text-muted-foreground"
      >
        <div className="flex items-center gap-2 text-foreground/85">
          <ImageOff className="size-4 shrink-0 text-muted-foreground" />
          <span className="font-medium">
            {t('imagePreview.loadFailed', {
              defaultValue: '图片加载失败，文件可能已被移动或删除'
            })}
          </span>
        </div>
        {filePath ? (
          <div className="truncate font-mono text-[11px] text-muted-foreground/80" title={filePath}>
            {getFileName(filePath)}
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-1.5">
          {filePath ? (
            <button
              type="button"
              onClick={() => void handleShowInFolder()}
              className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-background px-2 py-1 text-[11px] text-foreground transition-colors hover:bg-accent"
            >
              <FolderOpen className="size-3.5" />
              {t('imagePreview.openFolder', { defaultValue: '打开所在文件夹' })}
            </button>
          ) : null}
          {filePath || src ? (
            <button
              type="button"
              onClick={() => void handleCopyPath()}
              className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-background px-2 py-1 text-[11px] text-foreground transition-colors hover:bg-accent"
            >
              <Copy className="size-3.5" />
              {t('imagePreview.copyPath', { defaultValue: '复制路径' })}
            </button>
          ) : null}
        </div>
      </div>
    )
  }

  return (
    <>
      {/* Thumbnail */}
      <div
        className="relative my-2 max-w-lg cursor-zoom-in overflow-hidden rounded-lg border border-border/50 transition-colors group hover:border-primary/50"
        style={
          imageDimensions
            ? { aspectRatio: `${imageDimensions.width} / ${imageDimensions.height}` }
            : undefined
        }
        onClick={() => {
          if (effectiveSrc) setIsOpen(true)
        }}
      >
        {actions.length > 0 && (
          <div className="absolute right-2 top-2 z-10 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
            {actions.map((action) => (
              <button
                key={action.key}
                type="button"
                onClick={(event) => {
                  event.stopPropagation()
                  action.onClick()
                }}
                className="flex size-8 items-center justify-center rounded-md bg-black/55 text-white transition-colors hover:bg-black/70"
                title={action.label}
                aria-label={action.label}
              >
                {action.icon}
              </button>
            ))}
          </div>
        )}
        {effectiveSrc ? (
          <img
            src={effectiveSrc}
            alt={alt}
            className="block w-full h-auto"
            loading="lazy"
            onLoad={handleImageLoad}
            onError={() => setImgElementError(true)}
            {...(imageDimensions
              ? { width: imageDimensions.width, height: imageDimensions.height }
              : {})}
          />
        ) : (
          <div className="flex aspect-video w-full items-center justify-center gap-2 bg-muted/20 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            <span>{t('imageClickToEnlarge.loading', { defaultValue: '正在加载图片...' })}</span>
          </div>
        )}
        {effectiveSrc ? (
          <div className="absolute inset-0 bg-black/0 group-hover:bg-black/10 transition-colors flex items-center justify-center">
            <div className="opacity-0 group-hover:opacity-100 transition-opacity text-white text-sm font-medium bg-black/50 px-3 py-1.5 rounded-full">
              {t('imageClickToEnlarge.label', { defaultValue: '点击查看大图' })}
            </div>
          </div>
        ) : null}
      </div>

      {/* Full screen lightbox */}
      <AnimatePresence>
        {isOpen && (
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label={alt}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 px-4 pb-12 pt-16"
            onClick={() => setIsOpen(false)}
          >
            {/* Toolbar */}
            <div className="absolute right-4 top-4 z-20 flex items-center gap-2">
              {actions.map((action) => (
                <button
                  key={action.key}
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation()
                    action.onClick()
                  }}
                  className="p-2 rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors"
                  title={action.label}
                  aria-label={action.label}
                >
                  {action.icon}
                </button>
              ))}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  void handleCopy()
                }}
                className="p-2 rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors"
                title={t('imagePreview.copyImage', { defaultValue: '复制图片' })}
                aria-label={t('imagePreview.copyImage', { defaultValue: '复制图片' })}
              >
                {copied ? <Check className="size-5" /> : <Copy className="size-5" />}
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  void handleDownload()
                }}
                className="p-2 rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors"
                title={t('imagePreview.saveAs', { defaultValue: '另存为' })}
                aria-label={t('imagePreview.saveAs', { defaultValue: '另存为' })}
              >
                <Download className="size-5" />
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  setIsOpen(false)
                }}
                className="p-2 rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors"
                title={t('action.close', { ns: 'common', defaultValue: '关闭' })}
                aria-label={t('action.close', { ns: 'common', defaultValue: '关闭' })}
              >
                <X className="size-5" />
              </button>
            </div>

            {/* Image */}
            <motion.img
              initial={{ scale: 0.9 }}
              animate={{ scale: 1 }}
              exit={{ scale: 0.9 }}
              src={effectiveSrc}
              alt={alt}
              className="max-h-[calc(100vh-7rem)] max-w-[calc(100vw-2rem)] object-contain"
              onLoad={handleImageLoad}
              onClick={(e) => e.stopPropagation()}
              {...(imageDimensions
                ? { width: imageDimensions.width, height: imageDimensions.height }
                : {})}
            />

            {/* Close hint */}
            <div className="absolute bottom-4 left-1/2 z-10 -translate-x-1/2 text-sm text-white/60">
              {t('imagePreview.closeHint', { defaultValue: '点击空白处或按 Esc 关闭' })}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  )
}
