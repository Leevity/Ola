import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { auditWorktreeCleanup, parseWorktreePorcelain } from '../../src/runtime/host/worktree-audit'

const temporaryRoots: string[] = []

async function makeRepository() {
  const root = await mkdtemp(join(tmpdir(), 'ola-worktree-audit-'))
  temporaryRoots.push(root)
  const repo = join(root, 'repo')
  await mkdir(repo)
  execFileSync('git', ['init', '-b', 'main'], { cwd: repo })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo })
  await writeFile(join(repo, 'README.md'), 'base')
  execFileSync('git', ['add', 'README.md'], { cwd: repo })
  execFileSync('git', ['commit', '-m', 'base'], { cwd: repo })
  const worktree = join(root, 'worker')
  execFileSync('git', ['worktree', 'add', '-b', 'agent/task', worktree, 'HEAD'], { cwd: repo })
  return { repo, worktree }
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((path) => rm(path, { recursive: true, force: true }))
  )
})

describe('worktree audit', () => {
  it('parses porcelain metadata and linked branches', () => {
    const entries = parseWorktreePorcelain(
      'worktree /repo\nHEAD abc123\nbranch refs/heads/main\n\nworktree /repo/task\nHEAD def456\nbranch refs/heads/agent/task\nlocked in use\n',
      '/repo'
    )
    expect(entries).toHaveLength(2)
    expect(entries[0]).toMatchObject({ branch: 'main', isMain: true })
    expect(entries[1]).toMatchObject({ branch: 'agent/task', isLocked: true, lockReason: 'in use' })
  })

  it('allows a clean merged worktree and rejects changed branch identity', async () => {
    const { repo, worktree } = await makeRepository()
    const clean = await auditWorktreeCleanup(repo, worktree, 'agent/task', 'main')
    expect(clean.safeToRemove, JSON.stringify(clean)).toBe(true)
    const mismatch = await auditWorktreeCleanup(repo, worktree, 'agent/other', 'main')
    expect(mismatch.safeToRemove).toBe(false)
    expect(mismatch.blockReasons).toContain('identity_mismatch')
  })

  it('blocks untracked and uncommitted changes', async () => {
    const { repo, worktree } = await makeRepository()
    await writeFile(join(worktree, 'README.md'), 'changed')
    await writeFile(join(worktree, 'untracked.txt'), 'keep me')
    const audit = await auditWorktreeCleanup(repo, worktree, 'agent/task', 'main')
    expect(audit.safeToRemove).toBe(false)
    expect(audit.blockReasons, JSON.stringify(audit)).toContain('uncommitted_changes')
    expect(audit.blockReasons).toContain('untracked_files')
  })
})
