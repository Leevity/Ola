export interface GitWorktreeEntry {
  path: string
  headSha: string
  branch: string | null
  isBare: boolean
  isMain: boolean
  isLocked: boolean
  lockReason?: string
  prunableReason?: string
}

export type GitInProgressOperation =
  | 'none'
  | 'merge'
  | 'rebase'
  | 'cherry-pick'
  | 'revert'
  | 'squash-merge'
  | 'bisect'

export interface WorktreeCleanupAudit {
  worktreePath: string
  expectedBranch: string
  observedBranch: string | null
  hasUncommittedChanges: boolean
  hasUntrackedFiles: boolean
  aheadCount: number
  isMergedIntoDefault: boolean
  identityMatched: boolean
  safeToRemove: boolean
  blockReasons: Array<
    | 'main_worktree'
    | 'locked'
    | 'uncommitted_changes'
    | 'untracked_files'
    | 'unpushed_commits'
    | 'unmerged_branch'
    | 'identity_mismatch'
    | 'operation_in_progress'
    | 'unresolved_default_ref'
  >
}
