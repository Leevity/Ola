import { randomUUID } from 'node:crypto'
import type { RemoteTerminalLeaseInfo } from '../../../shared/remote-agent-protocol'
import { RemoteAgentError } from './agent-session-types'

export type TerminalLeaseMode = 'read-only' | 'read-write'

interface ActiveTerminalLease extends RemoteTerminalLeaseInfo {
  connectionId: string
  expiresAtMs: number
}

export interface TerminalInputLeaseOptions {
  leaseTtlMs?: number
}

/**
 * Manages exclusive terminal write leases (T21).
 *
 * Rules:
 * - At most ONE active `read-write` lease per terminal session across all remote connections.
 * - `read-only` leases may coexist without blocking local or remote writers.
 * - Local desktop user typing calls `reclaimLocal(sessionId)`, which immediately
 *   revokes any remote `read-write` lease and bumps the session generation so
 *   stale remote writes fail fast with `LEASE_CONFLICT`.
 */
export class TerminalInputLeaseManager {
  private readonly leaseTtlMs: number
  private readonly leasesById = new Map<string, ActiveTerminalLease>()
  private readonly writeLeaseBySession = new Map<string, string>()
  private readonly generationBySession = new Map<string, number>()

  constructor(options?: TerminalInputLeaseOptions) {
    this.leaseTtlMs = Math.max(15_000, options?.leaseTtlMs ?? 120_000)
  }

  acquire(
    connectionId: string,
    sessionId: string,
    mode: TerminalLeaseMode,
    nowMs = Date.now()
  ): RemoteTerminalLeaseInfo {
    this.pruneExpired(nowMs)

    if (mode === 'read-write') {
      const existingWriteId = this.writeLeaseBySession.get(sessionId)
      if (existingWriteId) {
        const existing = this.leasesById.get(existingWriteId)
        if (existing && existing.connectionId !== connectionId) {
          throw new RemoteAgentError(
            'LEASE_CONFLICT',
            `Terminal ${sessionId} already has an active write lease held by another client`
          )
        }
        if (existing && existing.connectionId === connectionId) {
          // Renew existing write lease for the same connection
          existing.expiresAtMs = nowMs + this.leaseTtlMs
          existing.expiresAt = new Date(existing.expiresAtMs).toISOString()
          return this.toPublicInfo(existing)
        }
      }
    }

    const generation = (this.generationBySession.get(sessionId) ?? 0) + 1
    this.generationBySession.set(sessionId, generation)

    const leaseId = `lease-${randomUUID().slice(0, 12)}`
    const expiresAtMs = nowMs + this.leaseTtlMs
    const lease: ActiveTerminalLease = {
      leaseId,
      sessionId,
      mode,
      generation,
      expiresAt: new Date(expiresAtMs).toISOString(),
      connectionId,
      expiresAtMs
    }
    this.leasesById.set(leaseId, lease)
    if (mode === 'read-write') {
      this.writeLeaseBySession.set(sessionId, leaseId)
    }
    return this.toPublicInfo(lease)
  }

  release(connectionId: string, sessionId: string, leaseId: string): boolean {
    const lease = this.leasesById.get(leaseId)
    if (!lease || lease.connectionId !== connectionId || lease.sessionId !== sessionId) {
      return false
    }
    this.leasesById.delete(leaseId)
    if (this.writeLeaseBySession.get(sessionId) === leaseId) {
      this.writeLeaseBySession.delete(sessionId)
    }
    return true
  }

  /**
   * Immediately reclaims input control for the local desktop user.
   * Any remote `read-write` lease for `sessionId` is invalidated instantly.
   */
  reclaimLocal(sessionId: string): boolean {
    const activeId = this.writeLeaseBySession.get(sessionId)
    this.generationBySession.set(sessionId, (this.generationBySession.get(sessionId) ?? 0) + 1)
    if (!activeId) return false
    this.writeLeaseBySession.delete(sessionId)
    this.leasesById.delete(activeId)
    return true
  }

  assertWriteLease(
    connectionId: string,
    sessionId: string,
    leaseId: string,
    nowMs = Date.now()
  ): RemoteTerminalLeaseInfo {
    this.pruneExpired(nowMs)
    const lease = this.leasesById.get(leaseId)
    if (!lease) {
      throw new RemoteAgentError(
        'LEASE_CONFLICT',
        'Terminal write lease is missing, expired, or was reclaimed by desktop'
      )
    }
    if (
      lease.connectionId !== connectionId ||
      lease.sessionId !== sessionId ||
      lease.mode !== 'read-write' ||
      this.writeLeaseBySession.get(sessionId) !== leaseId
    ) {
      throw new RemoteAgentError(
        'LEASE_CONFLICT',
        'Terminal write lease does not grant write access to this connection'
      )
    }
    return this.toPublicInfo(lease)
  }

  releaseConnection(connectionId: string): void {
    for (const [leaseId, lease] of this.leasesById.entries()) {
      if (lease.connectionId !== connectionId) continue
      this.leasesById.delete(leaseId)
      if (this.writeLeaseBySession.get(lease.sessionId) === leaseId) {
        this.writeLeaseBySession.delete(lease.sessionId)
      }
    }
  }

  isManaged(sessionId: string, leaseId: string): boolean {
    return this.leasesById.has(leaseId) || this.generationBySession.has(sessionId)
  }

  getActiveWriteLease(sessionId: string, nowMs = Date.now()): RemoteTerminalLeaseInfo | undefined {
    this.pruneExpired(nowMs)
    const id = this.writeLeaseBySession.get(sessionId)
    if (!id) return undefined
    const lease = this.leasesById.get(id)
    return lease ? this.toPublicInfo(lease) : undefined
  }

  private pruneExpired(nowMs: number): void {
    for (const [leaseId, lease] of this.leasesById.entries()) {
      if (lease.expiresAtMs <= nowMs) {
        this.leasesById.delete(leaseId)
        if (this.writeLeaseBySession.get(lease.sessionId) === leaseId) {
          this.writeLeaseBySession.delete(lease.sessionId)
        }
      }
    }
  }

  private toPublicInfo(lease: ActiveTerminalLease): RemoteTerminalLeaseInfo {
    return {
      leaseId: lease.leaseId,
      sessionId: lease.sessionId,
      mode: lease.mode,
      generation: lease.generation,
      expiresAt: lease.expiresAt
    }
  }
}
