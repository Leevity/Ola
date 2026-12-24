import { useEffect, useState } from 'react'
import { IPC } from '@renderer/lib/ipc/channels'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'

export interface ImageDimensions {
  width: number
  height: number
}

export interface ImageDisplayState {
  displaySrc: string
  isLoading: boolean
  error: string | null
}

const imageDimensionCache = new Map<string, ImageDimensions>()

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value)
}

function isDataUrl(value: string): boolean {
  return value.startsWith('data:')
}

function isFileUrl(value: string): boolean {
  return /^file:\/\//i.test(value)
}

function guessMimeTypeFromPath(value: string): string {
  const pathWithoutQuery = value.split(/[?#]/, 1)[0].toLowerCase()
  if (pathWithoutQuery.endsWith('.jpg') || pathWithoutQuery.endsWith('.jpeg')) {
    return 'image/jpeg'
  }
  if (pathWithoutQuery.endsWith('.webp')) return 'image/webp'
  if (pathWithoutQuery.endsWith('.gif')) return 'image/gif'
  if (pathWithoutQuery.endsWith('.bmp')) return 'image/bmp'
  if (pathWithoutQuery.endsWith('.svg')) return 'image/svg+xml'
  return 'image/png'
}

function fileUrlToFilePath(fileUrl: string): string {
  try {
    const parsed = new URL(fileUrl)
    if (parsed.protocol !== 'file:') return ''

    const decodedPath = decodeURIComponent(parsed.pathname)
    if (parsed.hostname) {
      return `//${parsed.hostname}${decodedPath}`
    }
    return decodedPath.replace(/^\/([A-Za-z]:\/)/, '$1')
  } catch {
    return ''
  }
}

export function buildImageDimensionCacheKey(src: string, filePath?: string): string {
  return filePath?.trim() ? `file:${filePath}` : `src:${src}`
}

export function dataUrlToBlob(dataUrl: string): Blob {
  const commaIndex = dataUrl.indexOf(',')
  if (commaIndex === -1) throw new Error('Invalid data URL')

  const metadata = dataUrl.slice(5, commaIndex)
  const data = dataUrl.slice(commaIndex + 1)
  const mimeType = metadata.split(';')[0] || 'application/octet-stream'

  if (metadata.includes(';base64')) {
    const binary = window.atob(data)
    const bytes = new Uint8Array(binary.length)

    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index)
    }

    return new Blob([bytes], { type: mimeType })
  }

  return new Blob([decodeURIComponent(data)], { type: mimeType })
}

export function filePathToFileUrl(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/')
  const withLeadingSlash =
    /^[A-Za-z]:\//.test(normalized) || normalized.startsWith('/')
      ? `/${normalized.replace(/^\/+/, '')}`
      : `/${normalized}`
  return encodeURI(`file://${withLeadingSlash}`)
}

export function getCachedImageDimensions(
  src: string,
  filePath?: string,
  displaySrc?: string
): ImageDimensions | null {
  const sourceDimensions = imageDimensionCache.get(buildImageDimensionCacheKey(src, filePath))
  if (sourceDimensions) return sourceDimensions
  return displaySrc ? (imageDimensionCache.get(`display:${displaySrc}`) ?? null) : null
}

export function cacheImageDimensions(
  src: string,
  dimensions: ImageDimensions,
  options?: {
    filePath?: string
    displaySrc?: string
  }
): ImageDimensions {
  imageDimensionCache.set(buildImageDimensionCacheKey(src, options?.filePath), dimensions)
  if (options?.displaySrc) {
    imageDimensionCache.set(`display:${options.displaySrc}`, dimensions)
  }
  return dimensions
}

export function useImageDisplayState(src?: string, filePath?: string): ImageDisplayState {
  const rawSrc = src ?? ''
  const sourceKey = buildImageDimensionCacheKey(rawSrc, filePath)
  const localPath = filePath?.trim() || (isFileUrl(rawSrc) ? fileUrlToFilePath(rawSrc) : '')
  const directSrc = (() => {
    if (
      rawSrc.startsWith('blob:') ||
      isDataUrl(rawSrc) ||
      rawSrc.startsWith('ola-media://') ||
      rawSrc.startsWith('ola-draw-asset://')
    ) {
      return rawSrc
    }
    if (!rawSrc || isHttpUrl(rawSrc) || isFileUrl(rawSrc) || localPath) return ''
    return rawSrc
  })()
  const fallbackSrc = isHttpUrl(rawSrc) ? rawSrc : ''
  const [displayState, setDisplayState] = useState<{
    key: string
    src: string
    loading: boolean
    error: string | null
  }>({
    key: '',
    src: '',
    loading: false,
    error: null
  })

  useEffect(() => {
    let cancelled = false

    const cleanup = (): void => {
      cancelled = true
    }

    if (directSrc) {
      return cleanup
    }

    if (localPath) {
      setDisplayState({ key: sourceKey, src: '', loading: true, error: null })
      void ipcClient
        .invoke(IPC.FS_READ_FILE_BINARY, { path: localPath })
        .then((result) => {
          if (cancelled) return
          const readResult = result as { data?: string; error?: string }
          if (!readResult?.data) {
            setDisplayState({
              key: sourceKey,
              src: '',
              loading: false,
              error: readResult?.error || 'Failed to read local image'
            })
            return
          }
          setDisplayState({
            key: sourceKey,
            src: `data:${guessMimeTypeFromPath(localPath)};base64,${readResult.data}`,
            loading: false,
            error: null
          })
        })
        .catch((err) => {
          if (cancelled) return
          setDisplayState({
            key: sourceKey,
            src: '',
            loading: false,
            error: err instanceof Error ? err.message : String(err)
          })
        })

      return cleanup
    }

    if (!rawSrc || !isHttpUrl(rawSrc)) {
      return cleanup
    }

    setDisplayState({ key: sourceKey, src: '', loading: true, error: null })
    void window.api
      .fetchImageBase64({ url: rawSrc })
      .then((result) => {
        if (cancelled) return
        if (result.data) {
          setDisplayState({
            key: sourceKey,
            src: `data:${result.mimeType || 'image/png'};base64,${result.data}`,
            loading: false,
            error: null
          })
        } else {
          setDisplayState({ key: sourceKey, src: '', loading: false, error: null })
        }
      })
      .catch(() => {
        if (cancelled) return
        setDisplayState({ key: sourceKey, src: '', loading: false, error: null })
      })

    return cleanup
  }, [directSrc, localPath, rawSrc, sourceKey])

  const matched = displayState.key === sourceKey
  const resolvedSrc = directSrc || (matched ? displayState.src : '') || fallbackSrc
  const isLoading =
    !resolvedSrc && Boolean(localPath || isHttpUrl(rawSrc)) && (!matched || displayState.loading)
  const error = !resolvedSrc && matched ? displayState.error : null

  return {
    displaySrc: resolvedSrc,
    isLoading,
    error
  }
}

export function useImageDisplaySrc(src?: string, filePath?: string): string {
  return useImageDisplayState(src, filePath).displaySrc
}
