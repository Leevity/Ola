import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  computeDirectoryStats,
  deleteOrphanAttachmentEntries,
  findOrphanAttachmentEntries
} from '../../src/main/ipc/data-maintenance-handlers'
import { BusinessRepository } from '../../src/runtime/storage/business-repository'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // ignore cleanup failures
    }
  }
})

describe('data maintenance filesystem helpers', () => {
  it('computes recursive file count and byte size accurately', () => {
    const root = makeTempDir('ola-stats-')
    fs.writeFileSync(path.join(root, 'a.txt'), 'hello')
    const sub = path.join(root, 'nested')
    fs.mkdirSync(sub)
    fs.writeFileSync(path.join(sub, 'b.bin'), Buffer.alloc(128, 1))

    const stats = computeDirectoryStats(root)
    expect(stats.fileCount).toBe(2)
    expect(stats.totalBytes).toBe(5 + 128)
  })

  it('finds and deletes only orphaned session attachment directories', () => {
    const dataDir = makeTempDir('ola-orphans-')
    const attachmentsDir = path.join(dataDir, 'attachments')
    fs.mkdirSync(attachmentsDir, { recursive: true })

    const activeDir = path.join(attachmentsDir, 'sess-active')
    const orphanDir = path.join(attachmentsDir, 'sess-orphan')
    fs.mkdirSync(activeDir)
    fs.mkdirSync(orphanDir)
    fs.writeFileSync(path.join(activeDir, 'keep.txt'), 'keep')
    fs.writeFileSync(path.join(orphanDir, 'stale.txt'), 'stale-data')

    const orphans = findOrphanAttachmentEntries(dataDir, new Set(['sess-active']))
    expect(orphans).toHaveLength(1)
    expect(orphans[0].path).toBe(orphanDir)
    expect(orphans[0].fileCount).toBe(1)
    expect(orphans[0].sizeBytes).toBe(10)

    const deleted = deleteOrphanAttachmentEntries(orphans)
    expect(deleted.deletedFiles).toBe(1)
    expect(deleted.reclaimedBytes).toBe(10)
    expect(fs.existsSync(orphanDir)).toBe(false)
    expect(fs.existsSync(activeDir)).toBe(true)
  })
})

describe('BusinessRepository data maintenance operations', () => {
  it('reports storage counts, previews age cleanup, executes cleanup, and vacuums SQLite', async () => {
    const dir = makeTempDir('ola-db-maint-')
    const dbPath = path.join(dir, 'ola.db')
    const repo = new BusinessRepository({ path: dbPath, mode: 'direct' })

    try {
      const now = Date.now()
      const oldTs = now - 45 * 24 * 60 * 60 * 1000
      const workspaceId = 'local-personal'

      await repo.createSession({
        id: 'old-unpinned',
        title: 'Old Unpinned',
        mode: 'chat',
        workspaceId,
        createdAt: oldTs,
        updatedAt: oldTs
      })
      await repo.createSession({
        id: 'old-pinned',
        title: 'Old Pinned',
        mode: 'chat',
        workspaceId,
        pinned: true,
        createdAt: oldTs,
        updatedAt: oldTs
      })
      await repo.createSession({
        id: 'recent-session',
        title: 'Recent',
        mode: 'chat',
        workspaceId,
        createdAt: now,
        updatedAt: now
      })

      await repo.addMessage({
        id: 'm-1',
        sessionId: 'old-unpinned',
        workspaceId,
        role: 'user',
        content: 'hello old',
        createdAt: oldTs,
        sortOrder: 0
      })
      await repo.addMessage({
        id: 'm-2',
        sessionId: 'recent-session',
        workspaceId,
        role: 'user',
        content: 'hello recent',
        createdAt: now,
        sortOrder: 0
      })

      const counts = await repo.dataStorageCounts()
      expect(counts.sessionCount).toBe(3)
      expect(counts.messageCount).toBe(2)

      const preview = await repo.dataCleanupPreview({ kind: 'age', olderThanDays: 30 })
      expect(preview.sessionCount).toBe(1)
      expect(preview.messageCount).toBe(1)

      const executed = await repo.dataCleanupExecute({ kind: 'age', olderThanDays: 30 })
      expect(executed.ok).toBe(true)
      expect(executed.deletedSessions).toBe(1)
      expect(executed.deletedMessages).toBe(1)

      const countsAfter = await repo.dataStorageCounts()
      expect(countsAfter.sessionCount).toBe(2)
      expect(countsAfter.messageCount).toBe(1)

      const vacuumResult = await repo.dataVacuum()
      expect(vacuumResult.ok).toBe(true)
    } finally {
      await repo.close()
    }
  })
})
