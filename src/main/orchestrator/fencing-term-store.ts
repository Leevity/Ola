/**
 * WP-ARCH-1: Persistent Monotonic `max_seen_term` Store for Execution Nodes.
 * Zero Electron imports. Shared by Desktop Ola and headless `ola-node`.
 *
 * Ensures that if a split-brain or stale coordinator with `fencingTerm < max_seen_term`
 * dispatches a subtask (even across execution node restarts), the node rejects it with
 * `STALE_COORDINATOR_TERM`.
 */
import fs from 'node:fs'
import path from 'node:path'

export interface FencingTermEntry {
  maxSeenTerm: number
  updatedAt: string
}

export type FencingTermCheckResult =
  | {
      ok: true
      maxSeenTerm: number
      advanced: boolean
    }
  | {
      ok: false
      code: 'STALE_COORDINATOR_TERM'
      maxSeenTerm: number
      receivedTerm: number
      message: string
    }

export class FencingTermStore {
  private readonly filePath?: string
  private readonly entries = new Map<string, FencingTermEntry>()

  constructor(filePath?: string) {
    this.filePath = filePath
    this.loadFromDisk()
  }

  private loadFromDisk(): void {
    if (!this.filePath || !fs.existsSync(this.filePath)) return
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Record<
        string,
        FencingTermEntry
      >
      if (raw && typeof raw === 'object') {
        for (const [jobId, entry] of Object.entries(raw)) {
          if (entry && Number.isInteger(entry.maxSeenTerm) && entry.maxSeenTerm >= 1) {
            this.entries.set(jobId, {
              maxSeenTerm: entry.maxSeenTerm,
              updatedAt:
                typeof entry.updatedAt === 'string' ? entry.updatedAt : new Date().toISOString()
            })
          }
        }
      }
    } catch {
      // Ignore corrupt cache and start clean.
    }
  }

  private persistToDisk(): void {
    if (!this.filePath) return
    const dir = path.dirname(this.filePath)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const obj: Record<string, FencingTermEntry> = {}
    for (const [k, v] of this.entries.entries()) {
      obj[k] = v
    }
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`
    fs.writeFileSync(tmpPath, `${JSON.stringify(obj, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600
    })
    if (process.platform !== 'win32') {
      fs.chmodSync(tmpPath, 0o600)
    }
    fs.renameSync(tmpPath, this.filePath)
  }

  getMaxSeenTerm(jobId: string): number {
    return this.entries.get(jobId)?.maxSeenTerm ?? 0
  }

  /**
   * Validates `fencingTerm` against persisted `max_seen_term` for `jobId`.
   * Rejects any `fencingTerm < maxSeenTerm` (or non-positive integer) with `STALE_COORDINATOR_TERM`.
   * Persists monotonically increasing terms to disk immediately.
   */
  checkAndAdvanceTerm(jobId: string, fencingTerm: number): FencingTermCheckResult {
    const current = this.getMaxSeenTerm(jobId)
    if (!Number.isInteger(fencingTerm) || fencingTerm < 1 || fencingTerm < current) {
      return {
        ok: false,
        code: 'STALE_COORDINATOR_TERM',
        maxSeenTerm: current,
        receivedTerm: fencingTerm,
        message: `Rejected stale coordinator fencingTerm=${fencingTerm} for job=${jobId} (maxSeenTerm=${current})`
      }
    }

    const advanced = fencingTerm > current
    if (advanced) {
      this.entries.set(jobId, {
        maxSeenTerm: fencingTerm,
        updatedAt: new Date().toISOString()
      })
      this.persistToDisk()
    }
    return {
      ok: true,
      maxSeenTerm: fencingTerm,
      advanced
    }
  }
}
