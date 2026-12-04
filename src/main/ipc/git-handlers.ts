import { ipcMain } from 'electron'
import { assertTrustedRendererIpcEvent } from '../renderer-security'
import { execSshCommand } from './ssh-handlers'
import {
  currentSshWorkspaceId,
  initializeSshConfigCache,
  withSshWorkspace
} from '../ssh/ssh-config'
import { authorizeSshWorkspace } from '../ssh/ssh-workspace-authorization'
import { loadOfflineWorkspaceIds } from '../remote/account-client'
import { scanLocalGitRepositories } from '../../runtime/host/git-scan'
import { getLocalGitStatusDetailed } from '../../runtime/host/git-status'
import {
  executeLocalGitMutation,
  requireSafeGitPaths,
  requireSafeGitReference
} from '../../runtime/host/git-mutation'
import { executeGit } from '../../runtime/host/git-executor'
import {
  auditWorktreeCleanup,
  detectGitOperationState,
  listGitWorktrees
} from '../../runtime/host/worktree-audit'
import { basename, dirname, join, resolve } from 'node:path'
import { mkdir } from 'node:fs/promises'
import type { WorktreeCleanupAudit } from '../../shared/git/worktree'
import {
  queryLocalGit,
  type LocalGitQuery,
  type LocalGitQueryOptions
} from '../../runtime/host/git-query'
import {
  decodeMessagePackPayload,
  encodeMessagePackPayload,
  toMessagePackChannel
} from '../../shared/messagepack/binary-ipc'

const DEFAULT_SCAN_DEPTH = 3
const GIT_QUERY_FAST_TTL_MS = 1_500
const GIT_QUERY_STABLE_TTL_MS = 5_000
const GIT_QUERY_MAX_CACHE_ENTRIES = 256

interface GitExecResult {
  success: boolean
  stdout: string
  stderr: string
  exitCode: number
  errorType?: GitErrorType
  stdoutTruncated?: boolean
  stderrTruncated?: boolean
}

type GitErrorType =
  | 'NOT_GIT_REPO'
  | 'SSH_DISCONNECTED'
  | 'AUTH_REQUIRED'
  | 'MERGE_CONFLICT'
  | 'UNCOMMITTED_CHANGES_BLOCKING'
  | 'NON_FAST_FORWARD'
  | 'VALIDATION'
  | 'TIMEOUT'
  | 'SPAWN'
  | 'OUTPUT_LIMIT'
  | 'UNKNOWN'

interface GitTarget {
  cwd: string
  sshConnectionId?: string | null
  workspaceId?: string
}

interface ScanRepositoriesArgs extends GitTarget {
  rootPath: string
  maxDepth?: number
  excludeDirs?: string[]
}

interface GitRepositorySummary {
  name: string
  fullPath: string
  relativePath: string
  branch: string
  isRootRepo: boolean
  sshConnectionId?: string
}

interface GitStatusFile {
  path: string
  stagedStatus: string
  unstagedStatus: string
  originalPath?: string
}

interface GitStatusDetailed {
  branch: string
  upstream?: string
  ahead: number
  behind: number
  staged: GitStatusFile[]
  unstaged: GitStatusFile[]
  untracked: GitStatusFile[]
  conflicted: GitStatusFile[]
}

interface GitCommitHistoryItem {
  hash: string
  shortHash: string
  author: string
  email: string
  date: string
  subject: string
}

interface GitBranchItem {
  name: string
  fullName: string
  type: 'local' | 'remote'
  isCurrent: boolean
}

interface GitRepoSummary {
  branch: string
  upstream?: string
  ahead: number
  behind: number
}

type RemoteGitStatusDetailedResult =
  | ({ success: true } & { status: GitStatusDetailed })
  | {
      success: false
      error: string
      errorType: GitErrorType
      exitCode?: number
      stdout?: string
      stderr?: string
    }

type RemoteGitQueryResult =
  | ({
      success: true
      commitId?: string
      commits?: string[]
      files?: string[]
      dirty?: boolean
      diff?: string
      isBinary?: boolean
      content?: string
      exists?: boolean
      stat?: string
      patch?: string
      empty?: boolean
      history?: GitCommitHistoryItem[]
      branches?: GitBranchItem[]
      current?: string | null
      added?: number
      deleted?: number
      binary?: number
    } & Record<string, unknown>)
  | {
      success: false
      error: string
      errorType: GitErrorType
      exitCode?: number
      stdout?: string
      stderr?: string
    }

const gitQueryInflight = new Map<string, Promise<RemoteGitQueryResult>>()
const gitQueryCache = new Map<string, { expiresAt: number; result: RemoteGitQueryResult }>()
const gitQueryRevisionByTarget = new Map<string, number>()

class GitRouteError extends Error {
  constructor(
    message: string,
    readonly errorType: GitErrorType = 'UNKNOWN'
  ) {
    super(message)
  }
}

function gitTraceEnabled(): boolean {
  return process.env.OLA_GIT_TRACE === '1' || process.env.OLA_NATIVE_DEBUG === '1'
}

function traceGitQuery(event: string, payload: Record<string, unknown>): void {
  if (!gitTraceEnabled()) return
  console.debug('[GitQuery]', event, payload)
}

function stableQueryValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableQueryValue)
  if (!value || typeof value !== 'object') return value

  const normalized: Record<string, unknown> = {}
  for (const key of Object.keys(value).sort()) {
    const nested = (value as Record<string, unknown>)[key]
    if (nested !== undefined) normalized[key] = stableQueryValue(nested)
  }
  return normalized
}

function gitTargetKey(target: GitTarget): string {
  return `${currentSshWorkspaceId()}\u0000${target.sshConnectionId?.trim() || 'local'}\u0000${target.cwd}`
}

function gitQueryKey(target: GitTarget, params: Record<string, unknown>): string {
  return `${gitTargetKey(target)}\u0000${JSON.stringify(stableQueryValue(params))}`
}

function gitQueryRevision(target: GitTarget): number {
  return gitQueryRevisionByTarget.get(gitTargetKey(target)) ?? 0
}

function gitQueryTtl(params: Record<string, unknown>): number {
  switch (params.operation) {
    case 'get-file-diff':
    case 'get-file-diff-at-commit':
    case 'get-file-content-at-ref':
    case 'get-file-history':
    case 'get-commit-history':
    case 'list-branches':
      return GIT_QUERY_STABLE_TTL_MS
    default:
      return GIT_QUERY_FAST_TTL_MS
  }
}

function pruneGitQueryCache(now = Date.now()): void {
  if (gitQueryCache.size <= GIT_QUERY_MAX_CACHE_ENTRIES) return

  for (const [key, entry] of gitQueryCache) {
    if (entry.expiresAt <= now) gitQueryCache.delete(key)
  }

  while (gitQueryCache.size > GIT_QUERY_MAX_CACHE_ENTRIES) {
    const oldestKey = gitQueryCache.keys().next().value
    if (!oldestKey) break
    gitQueryCache.delete(oldestKey)
  }
}

function invalidateGitQueryCache(target?: GitTarget): void {
  if (!target) {
    gitQueryCache.clear()
    gitQueryInflight.clear()
    gitQueryRevisionByTarget.clear()
    return
  }

  const targetKey = gitTargetKey(target)
  gitQueryRevisionByTarget.set(targetKey, gitQueryRevision(target) + 1)
  const prefix = `${targetKey}\u0000`
  for (const key of gitQueryCache.keys()) {
    if (key.startsWith(prefix)) gitQueryCache.delete(key)
  }
  for (const key of gitQueryInflight.keys()) {
    if (key.startsWith(prefix)) gitQueryInflight.delete(key)
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function errorType(error: unknown): GitErrorType {
  return error instanceof GitRouteError ? error.errorType : 'UNKNOWN'
}

function failFromError(error: unknown): {
  success: false
  error: string
  errorType: GitErrorType
} {
  return {
    success: false,
    error: errorMessage(error),
    errorType: errorType(error)
  }
}

function ok<T extends object>(data: T): { success: true } & T {
  return { success: true, ...data }
}

function fail(
  result: GitExecResult,
  fallback: string
): {
  success: false
  error: string
  errorType: GitErrorType
  exitCode: number
  stdout: string
  stderr: string
} {
  return {
    success: false,
    error: result.stderr || fallback,
    errorType: result.errorType ?? 'UNKNOWN',
    exitCode: result.exitCode,
    stdout: result.stdout,
    stderr: result.stderr
  }
}

function okMutation(
  target: GitTarget,
  result: GitExecResult
): { success: true; stdout: string; stderr: string } {
  invalidateGitQueryCache(target)
  return ok({ stdout: result.stdout, stderr: result.stderr })
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}

export function remoteGitCommand(cwd: string, args: string[]): string {
  return ['git', '-C', cwd, ...args].map(shellQuote).join(' ')
}

export function remoteGitOperation(
  operation: string,
  params: Record<string, unknown>
): { args: string[]; parse: (stdout: string) => unknown } {
  const file = typeof params.filePath === 'string' ? params.filePath : ''
  const ref = typeof params.ref === 'string' ? params.ref : ''
  const commitHash = typeof params.commitHash === 'string' ? params.commitHash : ''
  const parseSuccess = (stdout: string): unknown => ({ success: true, stdout })
  switch (operation) {
    case 'get-head':
      return {
        args: ['rev-parse', 'HEAD'],
        parse: (stdout) => ({ success: true, commitId: stdout.trim() })
      }
    case 'get-status':
      return { args: ['status', '--porcelain=v1', '-b'], parse: parseRemoteStatus }
    case 'get-line-summary':
      return { args: ['diff', '--numstat'], parse: (stdout) => ({ success: true, stat: stdout }) }
    case 'get-range-commits':
      return {
        args: [
          'log',
          '--format=%H',
          `${String(params.base ?? '')}..${String(params.head ?? 'HEAD')}`
        ],
        parse: (stdout) => ({ success: true, commits: stdout.split('\n').filter(Boolean) })
      }
    case 'get-changed-files':
      return {
        args: [
          'diff',
          '--name-only',
          `${String(params.base ?? '')}..${String(params.head ?? 'HEAD')}`
        ],
        parse: (stdout) => ({ success: true, files: stdout.split('\n').filter(Boolean) })
      }
    case 'get-file-diff':
      return {
        args: [params.staged ? 'diff' : 'diff', ...(params.staged ? ['--cached'] : []), '--', file],
        parse: (stdout) => ({ success: true, diff: stdout, empty: !stdout })
      }
    case 'get-staged-diff-bundle':
      return {
        args: ['diff', '--cached'],
        parse: (stdout) => ({ success: true, patch: stdout, empty: !stdout })
      }
    case 'get-file-content-at-ref':
      return {
        args: ['show', `${ref}:${file}`],
        parse: (stdout) => ({ success: true, content: stdout, exists: true })
      }
    case 'get-file-diff-at-commit':
      return {
        args: ['show', commitHash, '--', file],
        parse: (stdout) => ({ success: true, diff: stdout })
      }
    case 'get-commit-history':
    case 'get-file-history': {
      const limit = Math.max(1, Math.min(Number(params.limit) || 50, 500))
      const args = ['log', `-${limit}`, '--format=%H%x01%h%x01%an%x01%ae%x01%aI%x01%s']
      if (operation === 'get-file-history') args.push('--', file)
      return {
        args,
        parse: (stdout) => ({
          success: true,
          history: stdout
            .split('\n')
            .filter(Boolean)
            .map((line) => {
              const [hash, shortHash, author, email, date, ...subject] = line.split('\x01')
              return { hash, shortHash, author, email, date, subject: subject.join('\x01') }
            })
        })
      }
    }
    case 'list-branches':
      return {
        args: [
          'for-each-ref',
          '--format=%(refname:short)%x01%(HEAD)%x01%(objectname)',
          'refs/heads',
          'refs/remotes'
        ],
        parse: (stdout) => ({
          success: true,
          branches: stdout
            .split('\n')
            .filter(Boolean)
            .map((line) => {
              const [name, head] = line.split('\x01')
              return {
                name,
                fullName: name,
                type: name.startsWith('origin/') ? 'remote' : 'local',
                isCurrent: head === '*'
              }
            })
        })
      }
    default:
      return { args: [], parse: parseSuccess }
  }
}

export function parseRemoteStatus(stdout: string): unknown {
  const lines = stdout.split('\n').filter(Boolean)
  const branchLine = lines.find((line) => line.startsWith('## '))?.slice(3) ?? ''
  const files = lines.filter((line) => !line.startsWith('## '))
  const staged = files
    .filter((line) => line[0] && line[0] !== ' ' && !line.startsWith('??'))
    .map((line) => ({ path: line.slice(3) }))
  const unstaged = files
    .filter((line) => line[1] && line[1] !== ' ' && !line.startsWith('??'))
    .map((line) => ({ path: line.slice(3) }))
  return {
    success: true,
    status: {
      branch: branchLine.split('...')[0],
      upstream: branchLine.includes('...') ? branchLine.split('...')[1]?.split(' ')[0] : undefined,
      ahead: 0,
      behind: 0,
      staged,
      unstaged,
      untracked: files
        .filter((line) => line.startsWith('??'))
        .map((line) => ({ path: line.slice(3) })),
      conflicted: []
    }
  }
}

async function remoteGitRequest<T>(
  method: string,
  target: GitTarget,
  params: Record<string, unknown> = {},
  timeoutMs?: number
): Promise<T> {
  const connectionId = target.sshConnectionId?.trim()
  if (!connectionId) throw new GitRouteError('SSH connection not found', 'SSH_DISCONNECTED')
  let args: string[] = []
  let parse: (stdout: string) => unknown = (stdout) => ({ success: true, stdout })
  if (method === 'git/exec') {
    args = Array.isArray(params.args) ? params.args.map(String) : []
  } else if (method === 'git/query') {
    const operation = typeof params.operation === 'string' ? params.operation : ''
    const mapped = remoteGitOperation(operation, params)
    args = mapped.args
    parse = mapped.parse
  } else if (method === 'git/status-detailed') {
    args = ['status', '--porcelain=v1', '-b']
    parse = parseRemoteStatus
  } else if (method === 'git/scan-repositories') {
    const rootPath = typeof params.rootPath === 'string' ? params.rootPath : target.cwd
    args = ['-C', rootPath, 'rev-parse', '--show-toplevel']
    parse = (stdout) => ({
      success: true,
      repositories: [
        {
          name: rootPath.split('/').filter(Boolean).at(-1) ?? rootPath,
          fullPath: stdout.trim(),
          relativePath: '.',
          branch: '',
          isRootRepo: true,
          sshConnectionId: connectionId
        }
      ]
    })
  }
  if (!args.length && method !== 'git/exec')
    throw new GitRouteError('Unsupported remote Git operation', 'VALIDATION')
  const result = await execSshCommand(connectionId, remoteGitCommand(target.cwd, args), timeoutMs)
  if (!result.success) return result as unknown as T
  return {
    ...(parse(result.stdout) as Record<string, unknown>),
    stdout: result.stdout,
    stderr: result.stderr
  } as T
}

function queryGit<T extends RemoteGitQueryResult = RemoteGitQueryResult>(
  target: GitTarget,
  params: Record<string, unknown>
): Promise<T> {
  const cacheKey = gitQueryKey(target, params)
  const now = Date.now()
  const cached = gitQueryCache.get(cacheKey)
  if (cached && cached.expiresAt > now) {
    traceGitQuery('cache-hit', {
      cwd: target.cwd,
      sshConnectionId: target.sshConnectionId ?? null,
      operation: params.operation,
      ttlRemainingMs: cached.expiresAt - now
    })
    return Promise.resolve(cached.result as T)
  }
  if (cached) gitQueryCache.delete(cacheKey)

  const pending = gitQueryInflight.get(cacheKey)
  if (pending) {
    traceGitQuery('coalesce', {
      cwd: target.cwd,
      sshConnectionId: target.sshConnectionId ?? null,
      operation: params.operation
    })
    return pending as Promise<T>
  }

  traceGitQuery('request', {
    cwd: target.cwd,
    sshConnectionId: target.sshConnectionId ?? null,
    operation: params.operation
  })
  const requestRevision = gitQueryRevision(target)
  const request = (
    isLocalGitQuery(params.operation) && !target.sshConnectionId
      ? queryLocalGit(target.cwd, params.operation, params as LocalGitQueryOptions).then(
          (result) => result as T
        )
      : remoteGitRequest<T>('git/query', target, params)
  )
    .then((result) => {
      const ttl = gitQueryTtl(params)
      if (gitQueryRevision(target) === requestRevision) {
        gitQueryCache.set(cacheKey, {
          expiresAt: Date.now() + ttl,
          result
        })
        pruneGitQueryCache()
      }
      return result
    })
    .catch((error) => failFromError(error) as T)
    .finally(() => {
      if (gitQueryInflight.get(cacheKey) === request) {
        gitQueryInflight.delete(cacheKey)
      }
    })

  gitQueryInflight.set(cacheKey, request as Promise<RemoteGitQueryResult>)
  return request
}

function isLocalGitQuery(operation: unknown): operation is LocalGitQuery {
  return (
    typeof operation === 'string' &&
    [
      'get-head',
      'get-range-commits',
      'get-changed-files',
      'get-status',
      'get-line-summary',
      'get-file-diff',
      'get-file-diff-at-commit',
      'get-file-content-at-ref',
      'get-staged-diff-bundle',
      'get-commit-history',
      'list-branches',
      'get-file-history'
    ].includes(operation)
  )
}

async function execGit(args: string[], target: GitTarget): Promise<GitExecResult> {
  // Local Git is a Main-owned TS path. Remote targets use the Main-owned SSH
  // transport until the SSH execution host moves, so the two environments do
  // not accidentally share credentials or command semantics.
  if (!target.sshConnectionId) {
    return await executeLocalGitMutation(target.cwd, args)
  }
  return await remoteGitRequest<GitExecResult>(
    'git/exec',
    target,
    {
      args,
      timeoutMs: 60_000,
      maxStdoutChars: 2 * 1024 * 1024,
      maxStderrChars: 64 * 1024
    },
    90_000
  )
}

function registerGitMessagePackHandler<TArgs>(
  channel: string,
  handler: (args: TArgs) => Promise<unknown> | unknown
): void {
  ipcMain.handle(toMessagePackChannel(channel), async (event, bytes: Uint8Array) => {
    assertTrustedRendererIpcEvent(event)
    try {
      const args = decodeMessagePackPayload<TArgs>(bytes)
      const rawWorkspaceId = (args as { workspaceId?: unknown } | null)?.workspaceId
      const workspaceId = await authorizeSshWorkspace(rawWorkspaceId, loadOfflineWorkspaceIds)
      return encodeMessagePackPayload(
        await withSshWorkspace(workspaceId, async () => {
          if ((args as { sshConnectionId?: unknown } | null)?.sshConnectionId)
            await initializeSshConfigCache()
          return handler(args)
        })
      )
    } catch (error) {
      return encodeMessagePackPayload(failFromError(error))
    }
  })
}

export function registerGitHandlers(): void {
  const localWorktreeTarget = (target: GitTarget): void => {
    if (target.sshConnectionId)
      throw new Error('Worktree lifecycle currently supports local repositories only')
  }
  const runWorktreeGit = async (cwd: string, args: string[]) => {
    const result = await executeGit(cwd, args, { timeoutMs: 60_000 })
    if (!result.success) throw new Error(result.stderr || `git ${args[0]} failed`)
    return result.stdout.trim()
  }

  registerGitMessagePackHandler<GitTarget>('git:get-head', async (args) => {
    return await queryGit(args, { operation: 'get-head' })
  })

  registerGitMessagePackHandler<GitTarget & { base: string; head?: string }>(
    'git:get-range-commits',
    async (args) => {
      return await queryGit(args, {
        operation: 'get-range-commits',
        base: args.base,
        head: args.head
      })
    }
  )

  registerGitMessagePackHandler<GitTarget & { base: string; head?: string }>(
    'git:get-changed-files',
    async (args) => {
      return await queryGit(args, {
        operation: 'get-changed-files',
        base: args.base,
        head: args.head
      })
    }
  )

  registerGitMessagePackHandler<GitTarget>('git:get-status', async (args) => {
    return await queryGit(args, { operation: 'get-status' })
  })

  registerGitMessagePackHandler<GitTarget>('git:get-line-summary', async (args) => {
    return await queryGit(args, { operation: 'get-line-summary' })
  })

  registerGitMessagePackHandler<ScanRepositoriesArgs>('git:scan-repositories', async (args) => {
    if (!args.sshConnectionId) {
      return ok({
        repositories: await scanLocalGitRepositories({
          rootPath: args.rootPath,
          maxDepth: args.maxDepth ?? DEFAULT_SCAN_DEPTH,
          excludeDirs: args.excludeDirs ?? []
        })
      })
    }
    const repositories = await remoteGitRequest<GitRepositorySummary[]>(
      'git/scan-repositories',
      args,
      {
        rootPath: args.rootPath,
        maxDepth: args.maxDepth ?? DEFAULT_SCAN_DEPTH,
        excludeDirs: args.excludeDirs ?? []
      },
      90_000
    )
    return ok({ repositories })
  })

  registerGitMessagePackHandler<GitTarget>('git:get-repo-summary', async (args) => {
    const result = args.sshConnectionId
      ? await remoteGitRequest<RemoteGitStatusDetailedResult>('git/status-detailed', args)
      : await getLocalGitStatusDetailed(args.cwd)
    if (!result.success) return result
    const summary: GitRepoSummary = {
      branch: result.status.branch,
      upstream: result.status.upstream,
      ahead: result.status.ahead,
      behind: result.status.behind
    }
    return ok(summary)
  })

  registerGitMessagePackHandler<GitTarget>('git:get-status-detailed', async (args) => {
    return args.sshConnectionId
      ? await remoteGitRequest<RemoteGitStatusDetailedResult>('git/status-detailed', args)
      : await getLocalGitStatusDetailed(args.cwd)
  })

  registerGitMessagePackHandler<GitTarget & { filePath: string; staged?: boolean }>(
    'git:get-file-diff',
    async (args) => {
      return await queryGit(args, {
        operation: 'get-file-diff',
        filePath: args.filePath,
        staged: args.staged
      })
    }
  )

  registerGitMessagePackHandler<GitTarget & { filePath: string; commitHash: string }>(
    'git:get-file-diff-at-commit',
    async (args) => {
      return await queryGit(args, {
        operation: 'get-file-diff-at-commit',
        filePath: args.filePath,
        commitHash: args.commitHash
      })
    }
  )

  registerGitMessagePackHandler<GitTarget & { filePath: string; ref: string }>(
    'git:get-file-content-at-ref',
    async (args) => {
      return await queryGit(args, {
        operation: 'get-file-content-at-ref',
        filePath: args.filePath,
        ref: args.ref
      })
    }
  )

  registerGitMessagePackHandler<GitTarget & { maxPatchChars?: number }>(
    'git:get-staged-diff-bundle',
    async (args) => {
      return await queryGit(args, {
        operation: 'get-staged-diff-bundle',
        maxPatchChars: args.maxPatchChars
      })
    }
  )

  registerGitMessagePackHandler<GitTarget & { limit?: number; skip?: number }>(
    'git:get-commit-history',
    async (args) => {
      return await queryGit(args, {
        operation: 'get-commit-history',
        limit: args.limit,
        skip: args.skip
      })
    }
  )

  registerGitMessagePackHandler<GitTarget>('git:list-branches', async (args) => {
    return await queryGit(args, { operation: 'list-branches' })
  })

  registerGitMessagePackHandler<GitTarget>('git:fetch', async (args) => {
    const result = await execGit(['fetch'], args)
    if (!result.success) return fail(result, 'Failed to fetch repository')
    return okMutation(args, result)
  })

  registerGitMessagePackHandler<GitTarget>('git:pull-rebase', async (args) => {
    const result = await execGit(['pull', '--rebase'], args)
    if (!result.success) return fail(result, 'Failed to pull --rebase')
    return okMutation(args, result)
  })

  registerGitMessagePackHandler<GitTarget>('git:push', async (args) => {
    const result = await execGit(['push'], args)
    if (!result.success) return fail(result, 'Failed to push repository')
    return okMutation(args, result)
  })

  registerGitMessagePackHandler<GitTarget & { filePath: string; limit?: number; skip?: number }>(
    'git:get-file-history',
    async (args) => {
      return await queryGit(args, {
        operation: 'get-file-history',
        filePath: args.filePath,
        limit: args.limit,
        skip: args.skip
      })
    }
  )

  registerGitMessagePackHandler<GitTarget & { name: string; startPoint?: string }>(
    'git:create-branch',
    async (args) => {
      const result = await execGit(
        [
          'branch',
          requireSafeGitReference(args.name, 'branch name'),
          ...(args.startPoint ? [requireSafeGitReference(args.startPoint, 'start point')] : [])
        ],
        args
      )
      if (!result.success) return fail(result, 'Failed to create branch')
      return okMutation(args, result)
    }
  )

  registerGitMessagePackHandler<GitTarget & { name: string }>(
    'git:checkout-branch',
    async (args) => {
      const result = await execGit(
        ['checkout', requireSafeGitReference(args.name, 'branch name')],
        args
      )
      if (!result.success) return fail(result, 'Failed to checkout branch')
      return okMutation(args, result)
    }
  )

  registerGitMessagePackHandler<GitTarget & { ref: string }>('git:merge-branch', async (args) => {
    const result = await execGit(
      ['merge', '--no-edit', requireSafeGitReference(args.ref, 'reference')],
      args
    )
    if (!result.success) return fail(result, 'Failed to merge branch')
    return okMutation(args, result)
  })

  registerGitMessagePackHandler<GitTarget & { ref: string }>('git:rebase-branch', async (args) => {
    const result = await execGit(['rebase', requireSafeGitReference(args.ref, 'reference')], args)
    if (!result.success) return fail(result, 'Failed to rebase branch')
    return okMutation(args, result)
  })

  registerGitMessagePackHandler<GitTarget & { name: string; force?: boolean }>(
    'git:delete-local-branch',
    async (args) => {
      const result = await execGit(
        ['branch', args.force ? '-D' : '-d', requireSafeGitReference(args.name, 'branch name')],
        args
      )
      if (!result.success) return fail(result, 'Failed to delete local branch')
      return okMutation(args, result)
    }
  )

  registerGitMessagePackHandler<GitTarget & { remote: string; branchName: string }>(
    'git:delete-remote-branch',
    async (args) => {
      const result = await execGit(
        [
          'push',
          requireSafeGitReference(args.remote, 'remote name'),
          '--delete',
          requireSafeGitReference(args.branchName, 'branch name')
        ],
        args
      )
      if (!result.success) return fail(result, 'Failed to delete remote branch')
      return okMutation(args, result)
    }
  )

  registerGitMessagePackHandler<GitTarget & { oldName?: string; newName: string }>(
    'git:rename-branch',
    async (args) => {
      const cmd =
        args.oldName !== undefined && args.oldName !== ''
          ? ([
              'branch',
              '-m',
              requireSafeGitReference(args.oldName, 'branch name'),
              requireSafeGitReference(args.newName, 'branch name')
            ] as const)
          : (['branch', '-m', requireSafeGitReference(args.newName, 'branch name')] as const)
      const result = await execGit([...cmd], args)
      if (!result.success) return fail(result, 'Failed to rename branch')
      return okMutation(args, result)
    }
  )

  registerGitMessagePackHandler<GitTarget & { paths: string[] }>(
    'git:stage-files',
    async (args) => {
      const paths = requireSafeGitPaths(args.paths)
      if (!paths.length) return ok({})
      const result = await execGit(['add', '--', ...paths], args)
      if (!result.success) return fail(result, 'Failed to stage files')
      return okMutation(args, result)
    }
  )

  registerGitMessagePackHandler<GitTarget & { paths: string[] }>(
    'git:unstage-files',
    async (args) => {
      const paths = requireSafeGitPaths(args.paths)
      if (!paths.length) return ok({})
      const result = await execGit(['restore', '--staged', '--', ...paths], args)
      if (!result.success) return fail(result, 'Failed to unstage files')
      return okMutation(args, result)
    }
  )

  registerGitMessagePackHandler<GitTarget>('git:stage-all', async (args) => {
    const result = await execGit(['add', '-A'], args)
    if (!result.success) return fail(result, 'Failed to stage all changes')
    return okMutation(args, result)
  })

  registerGitMessagePackHandler<GitTarget>('git:unstage-all', async (args) => {
    const result = await execGit(['reset', 'HEAD'], args)
    if (!result.success) return fail(result, 'Failed to unstage all changes')
    return okMutation(args, result)
  })

  registerGitMessagePackHandler<
    GitTarget & { paths: string[]; scope: 'worktree' | 'full' | 'untracked' }
  >('git:discard-files', async (args) => {
    const paths = requireSafeGitPaths(args.paths)
    if (!paths.length) return ok({})
    if (args.scope === 'untracked') {
      const result = await execGit(['clean', '-fd', '--', ...paths], args)
      if (!result.success) return fail(result, 'Failed to remove untracked files')
      return okMutation(args, result)
    }
    const restoreArgs =
      args.scope === 'full'
        ? (['restore', '--source=HEAD', '--staged', '--worktree', '--', ...paths] as const)
        : (['restore', '--worktree', '--', ...paths] as const)
    const result = await execGit([...restoreArgs], args)
    if (!result.success) return fail(result, 'Failed to discard changes')
    return okMutation(args, result)
  })

  registerGitMessagePackHandler<GitTarget & { message: string }>('git:commit', async (args) => {
    const message = args.message.trim()
    if (!message) {
      return {
        success: false,
        error: 'Commit message is required',
        errorType: 'UNKNOWN' as GitErrorType
      }
    }
    const result = await execGit(['commit', '-m', message], args)
    if (!result.success) return fail(result, 'Failed to commit')
    return okMutation(args, result)
  })

  registerGitMessagePackHandler<GitTarget>('git:worktree:list', async (args) => {
    localWorktreeTarget(args)
    return { success: true, worktrees: await listGitWorktrees(args.cwd) }
  })

  registerGitMessagePackHandler<GitTarget & { branch: string; startPoint?: string }>(
    'git:worktree:add',
    async (args) => {
      localWorktreeTarget(args)
      const branch = requireSafeGitReference(args.branch, 'branch')
      const startPoint = args.startPoint
        ? requireSafeGitReference(args.startPoint, 'start point')
        : 'HEAD'
      const repoRoot = await runWorktreeGit(args.cwd, ['rev-parse', '--show-toplevel'])
      const worktreeDirName = branch.replaceAll('/', '__')
      const path = join(dirname(repoRoot), '.ola-worktrees', basename(repoRoot), worktreeDirName)
      await mkdir(dirname(path), { recursive: true })
      await runWorktreeGit(args.cwd, ['worktree', 'add', path, '-b', branch, startPoint])
      return { success: true, path, branch }
    }
  )

  registerGitMessagePackHandler<GitTarget & { worktreePath?: string }>(
    'git:worktree:prune',
    async (args) => {
      localWorktreeTarget(args)
      await runWorktreeGit(args.cwd, ['worktree', 'prune'])
      return { success: true }
    }
  )

  registerGitMessagePackHandler<
    GitTarget & { worktreePath: string; expectedBranch: string; defaultRef: string }
  >('git:worktree:audit-cleanup', async (args) => {
    localWorktreeTarget(args)
    const expectedBranch = requireSafeGitReference(args.expectedBranch, 'branch')
    const defaultRef = requireSafeGitReference(args.defaultRef, 'default ref')
    const audit = await auditWorktreeCleanup(
      args.cwd,
      resolve(args.worktreePath),
      expectedBranch,
      defaultRef
    )
    return { success: true, audit }
  })

  registerGitMessagePackHandler<
    GitTarget & { worktreePath: string; expectedBranch: string; defaultRef: string }
  >('git:worktree:remove', async (args) => {
    localWorktreeTarget(args)
    const expectedBranch = requireSafeGitReference(args.expectedBranch, 'branch')
    const defaultRef = requireSafeGitReference(args.defaultRef, 'default ref')
    const worktreePath = resolve(args.worktreePath)
    const firstAudit: WorktreeCleanupAudit = await auditWorktreeCleanup(
      args.cwd,
      worktreePath,
      expectedBranch,
      defaultRef
    )
    if (!firstAudit.safeToRemove) return { success: false, audit: firstAudit }
    const secondAudit = await auditWorktreeCleanup(
      args.cwd,
      worktreePath,
      expectedBranch,
      defaultRef
    )
    if (!secondAudit.safeToRemove) return { success: false, audit: secondAudit }
    const operation = await detectGitOperationState(worktreePath)
    if (operation !== 'none') {
      return {
        success: false,
        audit: {
          ...secondAudit,
          safeToRemove: false,
          blockReasons: [...secondAudit.blockReasons, 'operation_in_progress']
        }
      }
    }
    await runWorktreeGit(args.cwd, ['worktree', 'remove', '--', worktreePath])
    return { success: true, removedPath: worktreePath, audit: secondAudit }
  })

  registerGitMessagePackHandler<GitTarget>('git:operation-state', async (args) => {
    localWorktreeTarget(args)
    return { success: true, operation: await detectGitOperationState(args.cwd) }
  })
}
