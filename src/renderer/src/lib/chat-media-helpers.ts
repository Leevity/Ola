import type { ImageBlock } from '@renderer/lib/api/types'

export const LOCAL_IMAGE_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.bmp',
  '.svg'
])

const LOCAL_IMAGE_PATH_RE =
  /(?:file:\/\/\/?[^\s"'`<>()[\]]+|(?:[A-Za-z]:[\\/]|\\\\|\/)[^\s"'`<>()[\]]+?)\.(?:png|jpe?g|webp|gif|bmp|svg)(?:[?#][^\s"'`<>()[\]]*)?/gi

function stripTrailingPunctuation(raw: string): string {
  return raw.replace(/[.,;:!?)}\]]+$/, '')
}

export function isLocalImageFilePath(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed) return false
  const withoutQuery = trimmed.split(/[?#]/, 1)[0].toLowerCase()
  const dotIndex = withoutQuery.lastIndexOf('.')
  if (dotIndex < 0) return false
  return LOCAL_IMAGE_EXTENSIONS.has(withoutQuery.slice(dotIndex))
}

export function extractLocalImagePathsFromText(text: string): string[] {
  if (!text) return []
  const matches = text.match(LOCAL_IMAGE_PATH_RE)
  if (!matches) return []
  const unique = new Set<string>()
  for (const raw of matches) {
    const cleaned = stripTrailingPunctuation(raw.trim())
    if (cleaned && isLocalImageFilePath(cleaned)) {
      unique.add(cleaned)
    }
  }
  return Array.from(unique)
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/**
 * Extracts ImageBlock entries from an ImageGenerate tool result payload.
 * Supports both structured objects and JSON-encoded strings emitted by the TS runtime.
 */
export function extractOlaImageResultBlocks(value: unknown): ImageBlock[] {
  let candidate: unknown = value
  if (typeof candidate === 'string') {
    const trimmed = candidate.trim()
    if (!trimmed.startsWith('{') || !trimmed.includes('__olaImageResult')) return []
    try {
      candidate = JSON.parse(trimmed)
    } catch {
      return []
    }
  }

  const item = asRecord(candidate)
  if (!item || item.__olaImageResult !== true || !Array.isArray(item.images)) return []

  const blocks: ImageBlock[] = []
  for (const entry of item.images) {
    const row = asRecord(entry)
    if (!row) continue
    const filePath = typeof row.filePath === 'string' ? row.filePath.trim() : ''
    const url = typeof row.url === 'string' ? row.url.trim() : ''
    const data = typeof row.data === 'string' ? row.data.trim() : ''
    const mediaType =
      typeof row.mediaType === 'string' && row.mediaType.trim() ? row.mediaType.trim() : 'image/png'

    if (filePath || data) {
      blocks.push({
        type: 'image',
        source: {
          type: 'base64',
          mediaType,
          ...(data ? { data } : {}),
          ...(filePath ? { filePath } : {})
        }
      })
    } else if (url) {
      blocks.push({
        type: 'image',
        source: {
          type: 'url',
          mediaType,
          url
        }
      })
    }
  }
  return blocks
}

export function getImageBaseName(filePath: string): string {
  const parts = filePath.split(/[\\/]/)
  return parts[parts.length - 1] || 'image.png'
}
