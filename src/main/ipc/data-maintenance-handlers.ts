import { shell } from 'electron'
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { IPC } from '../../shared/ipc/contract'
import { registerMessagePackHandler } from './messagepack-handler'
import { getDataDir } from '../db/database'
import { businessWriteCanary } from '../db/business-write-canary'

export interface DataStorageStats {
  dataDir: string
  dbSizeBytes: number
  walSizeBytes: number
  attachmentsSizeBytes: number
  attachmentFileCount: number
  sessionCount: number
  messageCount: number
  activeRuns: number
}

export interface DataVacuumResult {
  ok: boolean
  beforeBytes: number
  afterBytes: number
  reclaimedBytes: number
  error?: string
}

export interface DataCleanupPreview {
  kind: 'age' | 'orphans' | 'history'
  sessionCount: number
  messageCount: number
  orphanFileCount: number
  reclaimableBytes: number
}

export interface DataCleanupExecuteResult {
  ok: boolean
  deletedSessions: number
  deletedMessages: number
  deletedFiles: number
  reclaimedBytes: number
  error?: string
}

export function safeFileSize(filePath: string): number {
  try {
    return statSync(filePath).size
  } catch {
    return 0
  }
}

export function computeDirectoryStats(dirPath: string): {
  totalBytes: number
  fileCount: number
} {
  if (!existsSync(dirPath)) return { totalBytes: 0, fileCount: 0 }
  let totalBytes = 0
  let fileCount = 0
  const stack = [dirPath]
  while (stack.length > 0) {
    const current = stack.pop()!
    let entries
    try {
      entries = readdirSync(current, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const fullPath = join(current, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        stack.push(fullPath)
      } else if (entry.isFile()) {
        totalBytes += safeFileSize(fullPath)
        fileCount += 1
      }
    }
  }
  return { totalBytes, fileCount }
}

const ATTACHMENT_SUBDIRS = ['attachments', 'uploads', 'media']

export function findOrphanAttachmentEntries(
  dataDir: string,
  validSessionIds: ReadonlySet<string>
): Array<{ path: string; sizeBytes: number; fileCount: number }> {
  const orphans: Array<{ path: string; sizeBytes: number; fileCount: number }> = []
  for (const sub of ATTACHMENT_SUBDIRS) {
    const root = join(dataDir, sub)
    if (!existsSync(root)) continue
    let entries
    try {
      entries = readdirSync(root, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const fullPath = join(root, entry.name)
      // Subdirectories named by session id (e.g. oc_... or uuid) that no longer exist in sessions table
      if (entry.isDirectory() && !validSessionIds.has(entry.name)) {
        const stats = computeDirectoryStats(fullPath)
        orphans.push({
          path: fullPath,
          sizeBytes: stats.totalBytes,
          fileCount: stats.fileCount
        })
      }
    }
  }
  return orphans
}

export function deleteOrphanAttachmentEntries(
  entries: Array<{ path: string; sizeBytes: number; fileCount: number }>
): { deletedFiles: number; reclaimedBytes: number } {
  let deletedFiles = 0
  let reclaimedBytes = 0
  for (const item of entries) {
    try {
      rmSync(item.path, { recursive: true, force: true })
      deletedFiles += Math.max(1, item.fileCount)
      reclaimedBytes += item.sizeBytes
    } catch {
      // Skip locked or already-removed entries gracefully
    }
  }
  return { deletedFiles, reclaimedBytes }
}

function computeAttachmentsTotals(dataDir: string): {
  totalBytes: number
  fileCount: number
} {
  let totalBytes = 0
  let fileCount = 0
  for (const sub of ATTACHMENT_SUBDIRS) {
    const stats = computeDirectoryStats(join(dataDir, sub))
    totalBytes += stats.totalBytes
    fileCount += stats.fileCount
  }
  return { totalBytes, fileCount }
}

function getDbTotalBytes(dataDir: string): { dbSizeBytes: number; walSizeBytes: number } {
  const dbPath = join(dataDir, 'data.db')
  const walPath = `${dbPath}-wal`
  return {
    dbSizeBytes: safeFileSize(dbPath),
    walSizeBytes: safeFileSize(walPath)
  }
}

export function registerDataMaintenanceHandlers(): void {
  registerMessagePackHandler<{ workspaceId?: string } | undefined, DataStorageStats>(
    IPC.DATA_STORAGE_STATS,
    async (args) => {
      const dataDir = getDataDir()
      const { dbSizeBytes, walSizeBytes } = getDbTotalBytes(dataDir)
      const attachments = computeAttachmentsTotals(dataDir)
      const repo = businessWriteCanary()
      const counts = repo
        ? await repo.dataStorageCounts(args?.workspaceId)
        : { sessionCount: 0, messageCount: 0, activeRuns: 0, sessionIds: [] }
      return {
        dataDir,
        dbSizeBytes,
        walSizeBytes,
        attachmentsSizeBytes: attachments.totalBytes,
        attachmentFileCount: attachments.fileCount,
        sessionCount: counts.sessionCount,
        messageCount: counts.messageCount,
        activeRuns: counts.activeRuns
      }
    }
  )

  registerMessagePackHandler<void, { ok: boolean; path: string; error?: string }>(
    IPC.DATA_OPEN_DIRECTORY,
    async () => {
      const dataDir = getDataDir()
      const errMsg = await shell.openPath(dataDir)
      if (errMsg) return { ok: false, path: dataDir, error: errMsg }
      return { ok: true, path: dataDir }
    }
  )

  registerMessagePackHandler<void, DataVacuumResult>(IPC.DATA_VACUUM, async () => {
    const dataDir = getDataDir()
    const before = getDbTotalBytes(dataDir)
    const beforeBytes = before.dbSizeBytes + before.walSizeBytes
    const repo = businessWriteCanary()
    if (!repo) {
      return {
        ok: false,
        beforeBytes,
        afterBytes: beforeBytes,
        reclaimedBytes: 0,
        error: 'DATABASE_UNAVAILABLE'
      }
    }
    try {
      const res = await repo.dataVacuum()
      const after = getDbTotalBytes(dataDir)
      const afterBytes = after.dbSizeBytes + after.walSizeBytes
      if (!res.ok) {
        return {
          ok: false,
          beforeBytes,
          afterBytes,
          reclaimedBytes: 0,
          error: res.error
        }
      }
      return {
        ok: true,
        beforeBytes,
        afterBytes,
        reclaimedBytes: Math.max(0, beforeBytes - afterBytes)
      }
    } catch (error) {
      return {
        ok: false,
        beforeBytes,
        afterBytes: beforeBytes,
        reclaimedBytes: 0,
        error: error instanceof Error ? error.message : String(error)
      }
    }
  })

  registerMessagePackHandler<
    { kind: 'age' | 'orphans' | 'history'; olderThanDays?: number; workspaceId?: string },
    DataCleanupPreview
  >(IPC.DATA_CLEANUP_PREVIEW, async (args) => {
    const dataDir = getDataDir()
    const repo = businessWriteCanary()
    if (!repo) {
      return {
        kind: args.kind,
        sessionCount: 0,
        messageCount: 0,
        orphanFileCount: 0,
        reclaimableBytes: 0
      }
    }
    if (args.kind === 'orphans') {
      const counts = await repo.dataStorageCounts()
      const orphans = findOrphanAttachmentEntries(dataDir, new Set(counts.sessionIds))
      const orphanFileCount = orphans.reduce((sum, item) => sum + Math.max(1, item.fileCount), 0)
      const reclaimableBytes = orphans.reduce((sum, item) => sum + item.sizeBytes, 0)
      return {
        kind: 'orphans',
        sessionCount: 0,
        messageCount: 0,
        orphanFileCount,
        reclaimableBytes
      }
    }
    const dbPreview = await repo.dataCleanupPreview({
      kind: args.kind,
      olderThanDays: args.olderThanDays,
      workspaceId: args.workspaceId
    })
    return {
      kind: args.kind,
      sessionCount: dbPreview.sessionCount,
      messageCount: dbPreview.messageCount,
      orphanFileCount: 0,
      reclaimableBytes: 0
    }
  })

  registerMessagePackHandler<
    { kind: 'age' | 'orphans' | 'history'; olderThanDays?: number; workspaceId?: string },
    DataCleanupExecuteResult
  >(IPC.DATA_CLEANUP_EXECUTE, async (args) => {
    const dataDir = getDataDir()
    const repo = businessWriteCanary()
    if (!repo) {
      return {
        ok: false,
        deletedSessions: 0,
        deletedMessages: 0,
        deletedFiles: 0,
        reclaimedBytes: 0,
        error: 'DATABASE_UNAVAILABLE'
      }
    }
    if (args.kind === 'orphans') {
      const counts = await repo.dataStorageCounts()
      if (counts.activeRuns > 0) {
        return {
          ok: false,
          deletedSessions: 0,
          deletedMessages: 0,
          deletedFiles: 0,
          reclaimedBytes: 0,
          error: 'ACTIVE_RUNS_IN_PROGRESS'
        }
      }
      const orphans = findOrphanAttachmentEntries(dataDir, new Set(counts.sessionIds))
      const deleted = deleteOrphanAttachmentEntries(orphans)
      return {
        ok: true,
        deletedSessions: 0,
        deletedMessages: 0,
        deletedFiles: deleted.deletedFiles,
        reclaimedBytes: deleted.reclaimedBytes
      }
    }
    const res = await repo.dataCleanupExecute({
      kind: args.kind,
      olderThanDays: args.olderThanDays,
      workspaceId: args.workspaceId
    })
    return {
      ok: res.ok,
      deletedSessions: res.deletedSessions,
      deletedMessages: res.deletedMessages,
      deletedFiles: 0,
      reclaimedBytes: 0,
      error: res.error
    }
  })
}
