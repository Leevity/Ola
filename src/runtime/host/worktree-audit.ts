import { access, realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import { executeGit } from './git-executor'
import type {
  GitInProgressOperation,
  GitWorktreeEntry,
  WorktreeCleanupAudit
} from '../../shared/git/worktree'

const READ_ONLY_ENV = { GIT_OPTIONAL_LOCKS: '0' }

async function canonicalPath(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch {
    return resolve(path)
  }
}

async function git(cwd: string, args: string[]) {
  const result = await executeGit(cwd, args, { env: READ_ONLY_ENV, timeoutMs: 15_000 })
  if (!result.success) throw new Error(result.stderr || `git ${args[0]} failed`)
  return result.stdout.replace(/[\r\n]+$/, '')
}

export function parseWorktreePorcelain(text: string, mainPath: string): GitWorktreeEntry[] {
  const records = text.split(/\r?\n\r?\n/).filter(Boolean)
  return records.map((record) => {
    const entry: GitWorktreeEntry = {
      path: '',
      headSha: '',
      branch: null,
      isBare: false,
      isMain: false,
      isLocked: false
    }
    for (const line of record.split(/\r?\n/)) {
      if (line.startsWith('worktree ')) entry.path = line.slice(9)
      else if (line.startsWith('HEAD ')) entry.headSha = line.slice(5)
      else if (line.startsWith('branch refs/heads/')) entry.branch = line.slice(18)
      else if (line === 'bare') entry.isBare = true
      else if (line === 'locked') entry.isLocked = true
      else if (line.startsWith('locked ')) {
        entry.isLocked = true
        entry.lockReason = line.slice(7)
      } else if (line.startsWith('prunable ')) entry.prunableReason = line.slice(9)
    }
    entry.isMain = resolve(entry.path) === resolve(mainPath)
    return entry
  })
}

export async function listGitWorktrees(cwd: string): Promise<GitWorktreeEntry[]> {
  const [raw, mainPath] = await Promise.all([
    git(cwd, ['worktree', 'list', '--porcelain']),
    git(cwd, ['rev-parse', '--show-toplevel'])
  ])
  return parseWorktreePorcelain(raw, mainPath)
}

export async function detectGitOperationState(cwd: string): Promise<GitInProgressOperation> {
  const gitDir = await git(cwd, ['rev-parse', '--git-dir'])
  const paths: Array<[GitInProgressOperation, string[]]> = [
    ['rebase', ['rebase-merge']],
    ['rebase', ['rebase-apply']],
    ['merge', ['MERGE_HEAD']],
    ['cherry-pick', ['CHERRY_PICK_HEAD']],
    ['revert', ['REVERT_HEAD']],
    ['squash-merge', ['SQUASH_MSG']],
    ['bisect', ['BISECT_LOG']]
  ]
  for (const [operation, relative] of paths) {
    try {
      await access(resolve(cwd, gitDir, ...relative))
      return operation
    } catch {
      // Missing marker means this operation is not in progress.
    }
  }
  return 'none'
}

export async function auditWorktreeCleanup(
  repoRoot: string,
  worktreePath: string,
  expectedBranch: string,
  defaultRef: string
): Promise<WorktreeCleanupAudit> {
  const worktrees = await listGitWorktrees(repoRoot)
  const targetPath = await canonicalPath(worktreePath)
  const entry = await (async () => {
    for (const candidate of worktrees) {
      if ((await canonicalPath(candidate.path)) === targetPath) return candidate
    }
    return undefined
  })()
  const status = entry ? await git(targetPath, ['status', '--porcelain=v1', '-z']) : ''
  const statusEntries = status.split('\0').filter(Boolean)
  const hasUntrackedFiles = statusEntries.some((line) => line.startsWith('??'))
  const hasUncommittedChanges = statusEntries.some((line) => !line.startsWith('??'))
  let aheadCount = 0
  let isMergedIntoDefault = false
  let defaultResolved = false
  if (entry) {
    const resolvedDefault = await executeGit(
      targetPath,
      ['rev-parse', '--verify', `${defaultRef}^{commit}`],
      { env: READ_ONLY_ENV }
    )
    if (resolvedDefault.success) {
      defaultResolved = true
      const defaultSha = resolvedDefault.stdout.trim()
      aheadCount =
        Number(await git(targetPath, ['rev-list', '--count', `${defaultSha}..HEAD`])) || 0
      const ancestor = await executeGit(
        targetPath,
        ['merge-base', '--is-ancestor', 'HEAD', defaultSha],
        { env: READ_ONLY_ENV }
      )
      if (ancestor.success) isMergedIntoDefault = true
      else {
        const cherry = await git(targetPath, ['cherry', defaultSha, 'HEAD'])
        isMergedIntoDefault = cherry
          .split(/\r?\n/)
          .filter(Boolean)
          .every((line) => line.startsWith('-'))
      }
    }
  }
  const identityMatched = Boolean(entry && entry.branch === expectedBranch)
  const operation = entry ? await detectGitOperationState(targetPath) : 'none'
  const blockReasons: WorktreeCleanupAudit['blockReasons'] = []
  if (entry?.isMain) blockReasons.push('main_worktree')
  if (entry?.isLocked) blockReasons.push('locked')
  if (hasUncommittedChanges) blockReasons.push('uncommitted_changes')
  if (hasUntrackedFiles) blockReasons.push('untracked_files')
  if (aheadCount > 0 && !isMergedIntoDefault) blockReasons.push('unpushed_commits')
  if (!isMergedIntoDefault) blockReasons.push('unmerged_branch')
  if (!identityMatched) blockReasons.push('identity_mismatch')
  if (operation !== 'none') blockReasons.push('operation_in_progress')
  if (!defaultResolved) blockReasons.push('unresolved_default_ref')
  return {
    worktreePath,
    expectedBranch,
    observedBranch: entry?.branch ?? null,
    hasUncommittedChanges,
    hasUntrackedFiles,
    aheadCount,
    isMergedIntoDefault,
    identityMatched,
    safeToRemove: blockReasons.length === 0,
    blockReasons
  }
}
