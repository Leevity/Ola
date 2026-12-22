import crypto from 'node:crypto'
import fs from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { narrowWorkspacePath } from '../../shared/extension-capabilities'

export const MAX_TEXT_FILE_BYTES = 5 * 1024 * 1024 // 5 MB
export const DEFAULT_MAX_BASE64_BYTES = 20 * 1024 * 1024 // 20 MB

export const ALLOWED_BINARY_EXTENSIONS = new Set([
  '.pdf',
  '.docx',
  '.doc',
  '.md',
  '.txt',
  '.json',
  '.jsonl',
  '.csv',
  '.png'
])

export interface ExtensionFileEntry {
  name: string
  path: string
  size: number
  updatedAt: number
  isDirectory: boolean
}

export interface ExtensionFileStat {
  exists: boolean
  size: number
  updatedAt: number
  sha256?: string
}

export interface ExtensionFilesBridge {
  list(relDir?: string): Promise<ExtensionFileEntry[]>
  stat(relPath: string): Promise<ExtensionFileStat>
  readText(relPath: string): Promise<string>
  writeText(relPath: string, content: string): Promise<{ path: string; size: number }>
  writeBase64(
    relPath: string,
    base64: string,
    options?: { maxBytes?: number }
  ): Promise<{ path: string; size: number; sha256: string }>
  remove(relPath: string): Promise<{ removed: boolean }>
  resolveUploadPath(relPath: string): string
}

function sha256Hex(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex')
}

function assertInsideRealRoot(realRoot: string, candidateRealPath: string): void {
  const rel = path.relative(realRoot, candidateRealPath)
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error('Path escapes extension data directory via symlink')
  }
}

/**
 * Walks up from `targetAbs` to find the nearest existing ancestor and verifies its realpath
 * stays within `realRoot`. This blocks symlink escapes for both existing files and new writes.
 */
function verifyRealPathBoundary(realRoot: string, targetAbs: string): void {
  let cursor = targetAbs
  while (true) {
    if (fs.existsSync(cursor)) {
      const realCursor = fs.realpathSync(cursor)
      assertInsideRealRoot(realRoot, realCursor)
      return
    }
    const parent = path.dirname(cursor)
    if (parent === cursor) {
      throw new Error('Unable to verify path boundary')
    }
    cursor = parent
  }
}

function normalizeRelPath(
  rootDir: string,
  relPath: string,
  allowEmpty = false
): {
  rel: string
  abs: string
} {
  if (typeof relPath !== 'string') {
    throw new Error('Invalid relative path')
  }
  const trimmed = relPath.trim()
  if (!trimmed || trimmed === '.') {
    if (allowEmpty) {
      return { rel: '', abs: path.resolve(rootDir) }
    }
    throw new Error('Relative path is required')
  }
  const narrowed = narrowWorkspacePath(rootDir, trimmed)
  if (narrowed === null) {
    throw new Error(`Path traversal denied: ${relPath}`)
  }
  const abs = path.resolve(rootDir, narrowed)
  const realRoot = fs.realpathSync(rootDir)
  verifyRealPathBoundary(realRoot, abs)
  return { rel: narrowed.replace(/\\/g, '/'), abs }
}

function assertAllowedExtension(relPath: string): void {
  const ext = path.extname(relPath).toLowerCase()
  if (!ALLOWED_BINARY_EXTENSIONS.has(ext)) {
    throw new Error(`Disallowed file extension: ${ext || '(none)'}`)
  }
}

/**
 * Creates a sandboxed file bridge rooted at an extension's private data directory.
 * Every operation enforces lexical normalization (`narrowWorkspacePath`) AND `fs.realpathSync`
 * boundary checks to prevent `..` traversal and symlink escapes.
 */
export function createExtensionFilesBridge(rootDir: string): ExtensionFilesBridge {
  const resolvedRoot = path.resolve(rootDir)
  fs.mkdirSync(resolvedRoot, { recursive: true, mode: 0o700 })

  return {
    async list(relDir = ''): Promise<ExtensionFileEntry[]> {
      const { rel, abs } = normalizeRelPath(resolvedRoot, relDir, true)
      if (!fs.existsSync(abs)) return []
      const entries = await readdir(abs, { withFileTypes: true })
      const results: ExtensionFileEntry[] = []
      const realRoot = fs.realpathSync(resolvedRoot)

      for (const entry of entries) {
        if (entry.name.endsWith('.tmp')) continue
        const childAbs = path.join(abs, entry.name)
        try {
          const childReal = fs.realpathSync(childAbs)
          assertInsideRealRoot(realRoot, childReal)
          const info = await stat(childReal)
          const childRel = rel ? `${rel}/${entry.name}` : entry.name
          results.push({
            name: entry.name,
            path: childRel,
            size: info.size,
            updatedAt: info.mtimeMs,
            isDirectory: info.isDirectory()
          })
        } catch {
          // Skip broken or escaping symlinks rather than exposing them
        }
      }
      return results.sort((a, b) => a.path.localeCompare(b.path))
    },

    async stat(relPath: string): Promise<ExtensionFileStat> {
      const { abs } = normalizeRelPath(resolvedRoot, relPath, false)
      if (!fs.existsSync(abs)) {
        return { exists: false, size: 0, updatedAt: 0 }
      }
      const realRoot = fs.realpathSync(resolvedRoot)
      const realAbs = fs.realpathSync(abs)
      assertInsideRealRoot(realRoot, realAbs)
      const info = await stat(realAbs)
      if (info.isDirectory()) {
        return { exists: true, size: info.size, updatedAt: info.mtimeMs }
      }
      const buf = info.size <= DEFAULT_MAX_BASE64_BYTES ? await readFile(realAbs) : null
      return {
        exists: true,
        size: info.size,
        updatedAt: info.mtimeMs,
        ...(buf ? { sha256: sha256Hex(buf) } : {})
      }
    },

    async readText(relPath: string): Promise<string> {
      const { abs } = normalizeRelPath(resolvedRoot, relPath, false)
      const realRoot = fs.realpathSync(resolvedRoot)
      const realAbs = fs.realpathSync(abs)
      assertInsideRealRoot(realRoot, realAbs)
      const info = await stat(realAbs)
      if (info.size > MAX_TEXT_FILE_BYTES) {
        throw new Error(`File exceeds max text size (${MAX_TEXT_FILE_BYTES} bytes)`)
      }
      return await readFile(realAbs, 'utf8')
    },

    async writeText(relPath: string, content: string): Promise<{ path: string; size: number }> {
      if (typeof content !== 'string') {
        throw new Error('Content must be a string')
      }
      const byteSize = Buffer.byteLength(content, 'utf8')
      if (byteSize > MAX_TEXT_FILE_BYTES) {
        throw new Error(`Content exceeds max text size (${MAX_TEXT_FILE_BYTES} bytes)`)
      }
      const { rel, abs } = normalizeRelPath(resolvedRoot, relPath, false)
      const dir = path.dirname(abs)
      await mkdir(dir, { recursive: true, mode: 0o700 })
      const realRoot = fs.realpathSync(resolvedRoot)
      verifyRealPathBoundary(realRoot, abs)

      const tmpPath = `${abs}.${crypto.randomBytes(6).toString('hex')}.tmp`
      await writeFile(tmpPath, content, 'utf8')
      await rename(tmpPath, abs)
      return { path: rel, size: byteSize }
    },

    async writeBase64(
      relPath: string,
      base64: string,
      options?: { maxBytes?: number }
    ): Promise<{ path: string; size: number; sha256: string }> {
      if (typeof base64 !== 'string') {
        throw new Error('Base64 payload must be a string')
      }
      const { rel, abs } = normalizeRelPath(resolvedRoot, relPath, false)
      assertAllowedExtension(rel)

      const cleaned = base64.includes(',') ? base64.slice(base64.indexOf(',') + 1) : base64
      const buffer = Buffer.from(cleaned.trim(), 'base64')
      const maxBytes = Math.min(
        options?.maxBytes ?? DEFAULT_MAX_BASE64_BYTES,
        DEFAULT_MAX_BASE64_BYTES
      )
      if (buffer.byteLength > maxBytes) {
        throw new Error(`File exceeds size limit (${maxBytes} bytes)`)
      }

      const dir = path.dirname(abs)
      await mkdir(dir, { recursive: true, mode: 0o700 })
      const realRoot = fs.realpathSync(resolvedRoot)
      verifyRealPathBoundary(realRoot, abs)

      const tmpPath = `${abs}.${crypto.randomBytes(6).toString('hex')}.tmp`
      await writeFile(tmpPath, buffer)
      await rename(tmpPath, abs)
      return {
        path: rel,
        size: buffer.byteLength,
        sha256: sha256Hex(buffer)
      }
    },

    async remove(relPath: string): Promise<{ removed: boolean }> {
      const { abs } = normalizeRelPath(resolvedRoot, relPath, false)
      if (!fs.existsSync(abs)) {
        return { removed: false }
      }
      const realRoot = fs.realpathSync(resolvedRoot)
      const realAbs = fs.realpathSync(abs)
      assertInsideRealRoot(realRoot, realAbs)
      await rm(realAbs, { recursive: false, force: true })
      return { removed: true }
    },

    resolveUploadPath(relPath: string): string {
      const { abs } = normalizeRelPath(resolvedRoot, relPath, false)
      if (!fs.existsSync(abs)) {
        throw new Error(`Upload file does not exist: ${relPath}`)
      }
      const realRoot = fs.realpathSync(resolvedRoot)
      const realAbs = fs.realpathSync(abs)
      assertInsideRealRoot(realRoot, realAbs)
      return realAbs
    }
  }
}
