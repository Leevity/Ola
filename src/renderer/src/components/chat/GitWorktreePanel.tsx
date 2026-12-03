import { useEffect, useState } from 'react'
import {
  Bot,
  ChevronDown,
  ChevronRight,
  GitFork,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Badge } from '@renderer/components/ui/badge'
import { Button } from '@renderer/components/ui/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger
} from '@renderer/components/ui/collapsible'
import { Input } from '@renderer/components/ui/input'
import { useAcpStore } from '@renderer/stores/acp-store'
import { useGitStore } from '@renderer/stores/git-store'
import type { GitWorktreeEntry, WorktreeCleanupAudit } from '../../../../shared/git/worktree'

const EMPTY_WORKTREES: GitWorktreeEntry[] = []

type BlockReason = WorktreeCleanupAudit['blockReasons'][number]

const REASON_DEFAULTS: Record<BlockReason, string> = {
  main_worktree: 'Main worktree cannot be removed',
  locked: 'Worktree is locked',
  uncommitted_changes: 'Uncommitted changes present',
  untracked_files: 'Untracked files present',
  unpushed_commits: 'Unpushed commits ahead of default branch',
  unmerged_branch: 'Branch is not merged into default branch',
  identity_mismatch: 'Branch identity does not match expected branch',
  operation_in_progress: 'Git operation in progress',
  unresolved_default_ref: 'Default branch could not be resolved'
}

export function GitWorktreePanel({
  repoPath,
  defaultRef
}: {
  repoPath: string
  defaultRef: string
}): React.JSX.Element {
  const { t } = useTranslation()
  const details = useGitStore((state) => state.repoDetailsByPath[repoPath])
  const loadWorktrees = useGitStore((state) => state.loadWorktrees)
  const addWorktree = useGitStore((state) => state.addWorktree)
  const auditWorktree = useGitStore((state) => state.auditWorktree)
  const removeWorktree = useGitStore((state) => state.removeWorktree)
  const pruneWorktrees = useGitStore((state) => state.pruneWorktrees)

  const [open, setOpen] = useState(false)
  const [branch, setBranch] = useState('')
  const [startPoint, setStartPoint] = useState('')
  const [busy, setBusy] = useState(false)
  const [auditsByPath, setAuditsByPath] = useState<Record<string, WorktreeCleanupAudit>>({})

  const worktrees = details?.worktrees ?? EMPTY_WORKTREES
  const operationState = details?.operationState ?? 'none'

  useEffect(() => {
    void loadWorktrees(repoPath)
  }, [loadWorktrees, repoPath])

  useEffect(() => {
    if (operationState !== 'none') {
      setOpen(true)
    }
  }, [operationState])

  const formatReasons = (reasons: BlockReason[]): string =>
    reasons
      .map((reason) => t(`worktree.reason.${reason}`, { defaultValue: REASON_DEFAULTS[reason] }))
      .join(' · ')

  const handleAdd = async (): Promise<void> => {
    const trimmed = branch.trim()
    if (!trimmed) return
    setBusy(true)
    try {
      const result = await addWorktree(repoPath, trimmed, startPoint.trim() || undefined)
      if (!result.success) {
        toast.error(result.error ?? 'Failed to add worktree')
        return
      }
      setBranch('')
      setStartPoint('')
      toast.success(
        t('worktree.created', {
          path: result.path ?? trimmed,
          defaultValue: 'Worktree created at {{path}}'
        })
      )
    } finally {
      setBusy(false)
    }
  }

  const handlePrune = async (): Promise<void> => {
    setBusy(true)
    try {
      const result = await pruneWorktrees(repoPath)
      if (!result.success) {
        toast.error(result.error ?? 'Failed to prune worktrees')
        return
      }
      setAuditsByPath({})
      toast.success(t('worktree.pruned', { defaultValue: 'Pruned stale worktree entries' }))
    } finally {
      setBusy(false)
    }
  }

  const handleAudit = async (entry: GitWorktreeEntry): Promise<void> => {
    if (!entry.branch) return
    setBusy(true)
    try {
      const result = await auditWorktree(repoPath, entry.path, entry.branch, defaultRef)
      if (!result.success || !result.audit) {
        toast.error(result.error ?? 'Failed to audit worktree')
        return
      }
      const audit = result.audit
      setAuditsByPath((prev) => ({ ...prev, [entry.path]: audit }))
      if (audit.safeToRemove) {
        toast.success(t('worktree.auditPassed', { defaultValue: 'Safe to remove' }))
      } else {
        toast.warning(
          t('worktree.auditBlocked', {
            reasons: formatReasons(audit.blockReasons),
            defaultValue: 'Blocked: {{reasons}}'
          })
        )
      }
    } finally {
      setBusy(false)
    }
  }

  const handleRemove = async (entry: GitWorktreeEntry): Promise<void> => {
    if (!entry.branch) return
    setBusy(true)
    try {
      const result = await removeWorktree(repoPath, entry.path, entry.branch, defaultRef)
      if (result.audit) {
        const audit = result.audit
        setAuditsByPath((prev) => ({ ...prev, [entry.path]: audit }))
      }
      if (!result.success) {
        const reasons = result.audit?.blockReasons.length
          ? formatReasons(result.audit.blockReasons)
          : result.error || 'blocked'
        toast.error(
          t('worktree.auditBlocked', {
            reasons,
            defaultValue: 'Blocked: {{reasons}}'
          })
        )
        return
      }
      setAuditsByPath((prev) => {
        const next = { ...prev }
        delete next[entry.path]
        return next
      })
      toast.success(t('worktree.removed', { defaultValue: 'Worktree removed safely' }))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="border-t border-border">
      <div className="flex items-center justify-between gap-1 px-2 py-1.5">
        <CollapsibleTrigger className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[11px] font-semibold uppercase tracking-wide text-muted-foreground hover:text-foreground">
          {open ? (
            <ChevronDown className="size-3.5 shrink-0" />
          ) : (
            <ChevronRight className="size-3.5 shrink-0" />
          )}
          <GitFork className="size-3.5 shrink-0" />
          <span className="truncate">{t('worktree.title', { defaultValue: 'Worktrees' })}</span>
          <span className="text-[10px]">({worktrees.length})</span>
          {operationState !== 'none' ? (
            <Badge variant="destructive" className="h-4 px-1 text-[9px]">
              {operationState}
            </Badge>
          ) : null}
        </CollapsibleTrigger>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 px-1.5 text-[10px]"
            disabled={busy}
            onClick={() => void handlePrune()}
          >
            {t('worktree.prune', { defaultValue: 'Prune' })}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-6"
            disabled={busy}
            aria-label={t('worktree.refresh', { defaultValue: 'Refresh' })}
            onClick={() => void loadWorktrees(repoPath)}
          >
            <RefreshCw className="size-3" />
          </Button>
        </div>
      </div>

      <CollapsibleContent className="px-2 pb-2">
        {operationState !== 'none' ? (
          <div className="mb-2 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-700 dark:text-amber-300">
            {t('worktree.operationInProgress', {
              operation: operationState,
              defaultValue: 'Operation in progress: {{operation}}'
            })}
          </div>
        ) : null}

        <div className="mb-2 flex gap-1">
          <Input
            value={branch}
            onChange={(event) => setBranch(event.target.value)}
            placeholder={t('worktree.newBranchPlaceholder', { defaultValue: 'feat/new-worktree' })}
            className="h-7 min-w-0 flex-1 text-xs"
            disabled={busy}
          />
          <Input
            value={startPoint}
            onChange={(event) => setStartPoint(event.target.value)}
            placeholder={t('worktree.baseRefPlaceholder', { defaultValue: 'HEAD' })}
            className="h-7 w-16 text-xs"
            disabled={busy}
          />
          <Button
            type="button"
            size="sm"
            className="h-7 px-2 text-xs"
            disabled={busy || !branch.trim()}
            onClick={() => void handleAdd()}
          >
            <Plus className="size-3.5" />
          </Button>
        </div>

        <div className="space-y-1.5">
          {worktrees.length === 0 ? (
            <div className="py-1 text-[11px] text-muted-foreground">
              {t('worktree.empty', { defaultValue: 'No linked worktrees' })}
            </div>
          ) : (
            worktrees.map((entry) => {
              const audit = auditsByPath[entry.path]
              return (
                <div
                  key={entry.path}
                  className="rounded border border-border/60 bg-background/60 px-2 py-1.5 text-[11px]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1">
                        <span className="truncate font-mono font-medium">
                          {entry.branch ?? entry.headSha.slice(0, 7)}
                        </span>
                        {entry.isMain ? (
                          <Badge variant="secondary" className="h-4 px-1 text-[9px]">
                            {t('worktree.mainBadge', { defaultValue: 'Main' })}
                          </Badge>
                        ) : null}
                        {entry.isLocked ? (
                          <Badge variant="outline" className="h-4 px-1 text-[9px]">
                            {t('worktree.lockedBadge', { defaultValue: 'Locked' })}
                          </Badge>
                        ) : null}
                        {entry.prunableReason ? (
                          <Badge variant="destructive" className="h-4 px-1 text-[9px]">
                            {t('worktree.prunableBadge', { defaultValue: 'Prunable' })}
                          </Badge>
                        ) : null}
                      </div>
                      <div
                        className="truncate text-[10px] text-muted-foreground"
                        title={entry.path}
                      >
                        {entry.path}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-0.5">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-6"
                        disabled={busy}
                        title={t('worktree.openAcp', { defaultValue: 'Open in external agent' })}
                        aria-label={t('worktree.openAcp', {
                          defaultValue: 'Open in external agent'
                        })}
                        onClick={() => useAcpStore.getState().openDialogWithCwd(entry.path)}
                      >
                        <Bot className="size-3" />
                      </Button>
                      {!entry.isMain && entry.branch ? (
                        <>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="size-6"
                            disabled={busy}
                            title={t('worktree.audit', { defaultValue: 'Audit' })}
                            aria-label={t('worktree.audit', { defaultValue: 'Audit' })}
                            onClick={() => void handleAudit(entry)}
                          >
                            <ShieldCheck className="size-3" />
                          </Button>
                          <Button
                            type="button"
                            variant={audit?.safeToRemove ? 'destructive' : 'ghost'}
                            size="icon"
                            className={`size-6 ${audit?.safeToRemove ? '' : 'text-destructive hover:text-destructive'}`}
                            disabled={busy}
                            title={t('worktree.remove', { defaultValue: 'Remove' })}
                            aria-label={t('worktree.remove', { defaultValue: 'Remove' })}
                            onClick={() => void handleRemove(entry)}
                          >
                            <Trash2 className="size-3" />
                          </Button>
                        </>
                      ) : null}
                    </div>
                  </div>

                  {audit ? (
                    <div
                      className={`mt-1.5 rounded px-1.5 py-1 text-[10px] ${
                        audit.safeToRemove
                          ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                          : 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
                      }`}
                    >
                      {audit.safeToRemove ? (
                        <span>{t('worktree.auditPassed', { defaultValue: 'Safe to remove' })}</span>
                      ) : (
                        <span>{formatReasons(audit.blockReasons)}</span>
                      )}
                    </div>
                  ) : null}
                </div>
              )
            })
          )}
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}
