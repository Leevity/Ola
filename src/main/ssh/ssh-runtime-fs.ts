import type { Stats } from 'ssh2'
import {
  buildFileSnapshot,
  buildOpaqueExistingSnapshot,
  type FileSnapshot
} from '../ipc/agent-change-handlers'
import {
  sftpDeleteFile,
  sftpGlob,
  sftpReadDirectory,
  sftpReadFile,
  sftpRealPath,
  sftpWriteFile
} from './sftp-ops'
import { withSftp } from './ssh-connection-config'
import { resolveSshScenarioPath } from './ssh-scenario-scope'

export type SearchLimitReason = 'max_results' | 'max_output_bytes' | 'timeout' | 'max_depth' | null
export type GrepMatchKind = 'match' | 'context'
export type GrepOutputMode = 'matches' | 'files_with_matches' | 'files_without_matches' | 'count'
export type SearchEngine = string

export type SearchMeta = {
  backend: 'ssh'
  engine?: SearchEngine
  searchRoot: string
  pathStyle: 'absolute' | 'relative_to_search_root'
  truncated: boolean
  timedOut: boolean
  limitReason: SearchLimitReason
  pattern: string
  include?: string | null
  exclude?: string | null
  outputMode?: GrepOutputMode
  hiddenIncluded: boolean
  ignoredDefaultsApplied: boolean
  respectGitignore?: boolean
  followSymlinks?: boolean
  warnings?: string[]
  maxDepth?: number | null
  beforeContext?: number
  afterContext?: number
  maxResults?: number
}

export type SshGlobResult = {
  kind: 'glob'
  matches: Array<{ path: string; type?: 'file' | 'directory' }>
  meta: SearchMeta
  error?: string
}

export type SshGrepResult = {
  kind: 'grep'
  matches: Array<{
    path: string
    line?: number
    text?: string
    kind?: GrepMatchKind
    count?: number
  }>
  meta: SearchMeta
  error?: string
}

export function shellEscape(str: string): string {
  return "'" + str.replace(/'/g, "'\\''") + "'"
}

export async function readSshTextSnapshot(
  connectionId: string,
  filePath: string
): Promise<FileSnapshot> {
  return await withSftp(connectionId, async (sftp) => {
    let stats: Stats
    try {
      stats = await new Promise<Stats>((resolve, reject) => {
        sftp.stat(filePath, (error, value) => (error ? reject(error) : resolve(value)))
      })
    } catch {
      return buildFileSnapshot(false)
    }
    if (stats.isDirectory()) return buildOpaqueExistingSnapshot()
    const content = await sftpReadFile(sftp, filePath)
    return buildFileSnapshot(true, content.toString('utf8'))
  })
}

export async function writeSshTextFile(
  connectionId: string,
  filePath: string,
  content: string
): Promise<void> {
  await withSftp(connectionId, async (sftp) => await sftpWriteFile(sftp, filePath, content))
}

export async function deleteSshFile(connectionId: string, filePath: string): Promise<void> {
  await withSftp(connectionId, async (sftp) => await sftpDeleteFile(sftp, filePath))
}

/** Narrow Main-owned SSH filesystem primitives used by the TS agent runtime. */
export async function readSshRuntimeFile(
  connectionId: string,
  filePath: string,
  offset = 1,
  limit = 2000,
  scenarioRoot?: string
): Promise<string> {
  const content = await withSftp(connectionId, async (sftp) => {
    const safePath = scenarioRoot
      ? await resolveSshScenarioPath((input) => sftpRealPath(sftp, input), scenarioRoot, filePath)
      : filePath
    return await sftpReadFile(sftp, safePath)
  })
  const lines = content.toString('utf8').replace(/\r\n/g, '\n').split('\n')
  const start = Math.max(0, offset - 1)
  const end = Math.min(lines.length, start + Math.max(1, Math.min(limit, 2000)))
  return lines
    .slice(start, end)
    .map((line, index) => `${String(start + index + 1).padStart(6)}\t${line}`)
    .join('\n')
}

export async function readSshRuntimeText(connectionId: string, filePath: string): Promise<string> {
  const content = await withSftp(connectionId, async (sftp) => await sftpReadFile(sftp, filePath))
  return content.toString('utf8')
}

export async function writeSshRuntimeFile(
  connectionId: string,
  filePath: string,
  content: string
): Promise<void> {
  await withSftp(connectionId, async (sftp) => await sftpWriteFile(sftp, filePath, content))
}

export async function listSshRuntimeDirectory(
  connectionId: string,
  filePath: string,
  scenarioRoot?: string
): Promise<unknown[]> {
  return await withSftp(connectionId, async (sftp) => {
    const safePath = scenarioRoot
      ? await resolveSshScenarioPath((input) => sftpRealPath(sftp, input), scenarioRoot, filePath)
      : filePath
    const entries = await sftpReadDirectory(sftp, safePath)
    return entries.slice(0, 1000)
  })
}

export async function globSshRuntimeFiles(
  connectionId: string,
  pattern: string,
  filePath = '.',
  scenarioRoot?: string
): Promise<unknown> {
  return await withSftp(connectionId, async (sftp) => {
    const searchRoot = scenarioRoot
      ? await resolveSshScenarioPath((input) => sftpRealPath(sftp, input), scenarioRoot, filePath)
      : filePath
    const matches = await sftpGlob(sftp, searchRoot, pattern, Boolean(scenarioRoot))
    return {
      kind: 'glob',
      matches,
      meta: {
        backend: 'ssh',
        engine: 'ssh2-sftp',
        searchRoot,
        pathStyle: 'absolute',
        truncated: matches.length >= 1000,
        timedOut: false,
        limitReason: matches.length >= 1000 ? 'max_results' : null,
        pattern,
        hiddenIncluded: true,
        ignoredDefaultsApplied: false
      }
    } satisfies SshGlobResult
  })
}

export async function grepSshRuntimeFiles(
  connectionId: string,
  input: Record<string, unknown>,
  scenarioRoot?: string
): Promise<unknown> {
  const pattern = typeof input.pattern === 'string' ? input.pattern : ''
  if (!pattern.trim()) throw new Error('Grep pattern is required')
  const searchRoot = typeof input.path === 'string' && input.path.trim() ? input.path : '.'
  const maxResults =
    typeof input.maxResults === 'number' && Number.isSafeInteger(input.maxResults)
      ? Math.max(1, Math.min(input.maxResults, 1000))
      : 1000
  const flags = input.caseSensitive === false ? 'i' : ''
  let matcher: RegExp
  try {
    matcher = new RegExp(pattern, flags)
  } catch {
    matcher = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags)
  }
  const outputMode =
    input.outputMode === 'files_with_matches' ||
    input.outputMode === 'files_without_matches' ||
    input.outputMode === 'count'
      ? input.outputMode
      : 'matches'

  return await withSftp(connectionId, async (sftp) => {
    const safeSearchRoot = scenarioRoot
      ? await resolveSshScenarioPath((path) => sftpRealPath(sftp, path), scenarioRoot, searchRoot)
      : searchRoot
    const candidates = (await sftpGlob(sftp, safeSearchRoot, '**/*', Boolean(scenarioRoot))).filter(
      (entry) => entry.type === 'file'
    )
    const matches: SshGrepResult['matches'] = []
    const matchingFiles = new Set<string>()
    const maxBytes = 256 * 1024
    for (const candidate of candidates) {
      if (matches.length >= maxResults) break
      let text: string
      try {
        const bytes = await sftpReadFile(sftp, candidate.path)
        if (bytes.byteLength > maxBytes) continue
        text = bytes.toString('utf8')
      } catch {
        continue
      }
      const lines = text.replace(/\r\n/g, '\n').split('\n')
      const fileMatches = lines.flatMap((line, index) => {
        matcher.lastIndex = 0
        return matcher.test(line)
          ? [{ path: candidate.path, line: index + 1, text: line, kind: 'match' as const }]
          : []
      })
      if (fileMatches.length > 0) matchingFiles.add(candidate.path)
      if (outputMode === 'matches')
        matches.push(...fileMatches.slice(0, maxResults - matches.length))
    }
    const resultMatches =
      outputMode === 'matches'
        ? matches
        : [...matchingFiles].slice(0, maxResults).map((path) => ({ path }))
    if (outputMode === 'files_without_matches') {
      const matched = new Set(matchingFiles)
      resultMatches.splice(
        0,
        resultMatches.length,
        ...candidates
          .filter((candidate) => !matched.has(candidate.path))
          .slice(0, maxResults)
          .map((candidate) => ({ path: candidate.path }))
      )
    }
    if (outputMode === 'count') {
      resultMatches.splice(
        0,
        resultMatches.length,
        ...[...matchingFiles]
          .slice(0, maxResults)
          .map((path) => ({ path, count: matches.filter((match) => match.path === path).length }))
      )
    }
    return {
      kind: 'grep',
      matches: resultMatches,
      meta: {
        backend: 'ssh',
        engine: 'ssh2-sftp',
        searchRoot: safeSearchRoot,
        pathStyle: 'absolute',
        truncated: candidates.length > maxResults || matches.length >= maxResults,
        timedOut: false,
        limitReason:
          candidates.length > maxResults || matches.length >= maxResults ? 'max_results' : null,
        pattern,
        hiddenIncluded: true,
        ignoredDefaultsApplied: false,
        outputMode
      }
    } satisfies SshGrepResult
  })
}
