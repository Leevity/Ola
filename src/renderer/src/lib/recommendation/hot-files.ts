export const HOT_FILES_MAX_PER_ROOT = 30

export type HotFile = {
  workspaceId: string
  root: string
  relativePath: string
  lastUsed: number
}

const hotFilesByRoot = new Map<string, HotFile[]>()

function normalizeSlashes(value: string): string {
  return value.replace(/\\/g, '/')
}

export function normalizeRootPath(root: string): string {
  return normalizeSlashes(root).replace(/\/+$/u, '')
}

function rootBucketKey(workspaceId: string, root: string): string {
  return JSON.stringify([workspaceId, normalizeRootPath(root)])
}

export function isUnsafeFileToken(token: string): boolean {
  const normalized = normalizeSlashes(token.trim())
  if (!normalized) return true
  if (normalized.startsWith('/') || normalized.startsWith('\\')) return true
  if (/^[a-zA-Z]:[/\\]/u.test(token)) return true
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//u.test(normalized) || /^www\./iu.test(normalized)) {
    return true
  }
  const segments = normalized.split('/')
  return segments.some((segment) => segment === '..')
}

export function toSafeRelativePath(root: string, filePath: string): string | null {
  const normalizedRoot = normalizeRootPath(root)
  const normalizedFile = normalizeSlashes(filePath.trim())
  if (!normalizedRoot || !normalizedFile) return null

  let candidate = normalizedFile
  if (candidate.startsWith(`${normalizedRoot}/`)) {
    candidate = candidate.slice(normalizedRoot.length + 1)
  } else if (candidate.toLowerCase().startsWith(`${normalizedRoot.toLowerCase()}/`)) {
    candidate = candidate.slice(normalizedRoot.length + 1)
  }

  candidate = candidate.replace(/^\.\//u, '')
  if (!candidate || isUnsafeFileToken(candidate)) return null
  return candidate
}

export function recordHotFile(input: {
  workspaceId: string
  root: string
  filePath: string
  now?: number
}): HotFile | null {
  const relativePath = toSafeRelativePath(input.root, input.filePath)
  if (!relativePath) return null

  const normalizedRoot = normalizeRootPath(input.root)
  const key = rootBucketKey(input.workspaceId, normalizedRoot)
  const nextEntry: HotFile = {
    workspaceId: input.workspaceId,
    root: normalizedRoot,
    relativePath,
    lastUsed: input.now ?? Date.now()
  }

  const existing = hotFilesByRoot.get(key) ?? []
  const deduped = existing.filter(
    (item) => item.relativePath.toLowerCase() !== relativePath.toLowerCase()
  )
  const next = [nextEntry, ...deduped].slice(0, HOT_FILES_MAX_PER_ROOT)
  hotFilesByRoot.set(key, next)
  return nextEntry
}

export function getHotFiles(workspaceId: string, root: string): readonly HotFile[] {
  const normalizedRoot = normalizeRootPath(root)
  if (!workspaceId || !normalizedRoot) return []
  return hotFilesByRoot.get(rootBucketKey(workspaceId, normalizedRoot)) ?? []
}

export function clearHotFilesForTest(): void {
  hotFilesByRoot.clear()
}

export interface TrailingFileToken {
  token: string
  start: number
  end: number
}

export function extractTrailingFileToken(
  text: string,
  selectionStart: number,
  selectionEnd: number
): TrailingFileToken | null {
  if (selectionStart !== selectionEnd || selectionEnd !== text.length) return null
  if (!text || text.endsWith('\n') || /\s$/u.test(text)) return null

  let start = text.length
  while (start > 0 && !/\s/u.test(text[start - 1] ?? '')) {
    start -= 1
  }
  const token = text.slice(start)
  if (!token || token.startsWith('@') || token.startsWith('/')) return null
  if (Array.from(token).length < 3) return null
  if (isUnsafeFileToken(token)) return null

  const hasSeparator = token.includes('/') || token.includes('\\')
  const hasExtensionDot = /[^./\\]\.[a-zA-Z0-9]{1,12}$/u.test(token) || token.includes('.')
  if (!hasSeparator && !hasExtensionDot) return null

  return { token, start, end: text.length }
}

export function matchHotFile(prefix: string, files: readonly HotFile[]): HotFile | null {
  const trimmed = prefix.trim()
  if (Array.from(trimmed).length < 3 || isUnsafeFileToken(trimmed)) return null

  const normalizedPrefix = normalizeSlashes(trimmed).replace(/^\.\//u, '').toLowerCase()
  const hasSeparator = normalizedPrefix.includes('/')
  const hasDot = normalizedPrefix.includes('.')
  if (!hasSeparator && !hasDot) return null

  const sorted = [...files].sort((a, b) => b.lastUsed - a.lastUsed)
  const matches = sorted.filter((file) => {
    const rel = normalizeSlashes(file.relativePath).toLowerCase()
    if (rel.startsWith(normalizedPrefix)) return true
    if (!hasSeparator) {
      const base = rel.split('/').at(-1) ?? rel
      return base.startsWith(normalizedPrefix)
    }
    return false
  })

  if (matches.length === 0) return null
  if (matches.length === 1) return matches[0]

  const exact = matches.find(
    (file) => normalizeSlashes(file.relativePath).toLowerCase() === normalizedPrefix
  )
  return exact ?? null
}

export function matchesSearchResultPath(
  candidateRelativePath: string,
  workingFolder: string,
  searchPaths: readonly string[]
): string | null {
  const expected = normalizeSlashes(candidateRelativePath).toLowerCase()
  for (const rawPath of searchPaths) {
    const rel = toSafeRelativePath(workingFolder, rawPath)
    if (rel && rel.toLowerCase() === expected) {
      return rawPath
    }
  }
  return null
}
