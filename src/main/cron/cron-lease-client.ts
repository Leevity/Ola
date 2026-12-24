export type CronDeviceClass = 'desktop' | 'android' | 'ios'

export const CRON_LEASE_DEFAULT_TTL_SECONDS = 600
export const CRON_LEASE_RENEW_INTERVAL_MS = 120_000
export const CRON_CATCHUP_WINDOW_MS = 6 * 60 * 60 * 1000

export const CRON_DEVICE_CLASS_DELAY_MS: Record<CronDeviceClass, number> = {
  desktop: 0,
  android: 20_000,
  ios: 40_000
}

export interface CronLeaseAcquireInput {
  jobKey: string
  scheduledFor: number
  deviceClass?: CronDeviceClass
  ttlSeconds?: number
}

export interface CronLeaseAcquireResult {
  acquired: boolean
  mode: 'leased' | 'skipped_held' | 'skipped_completed' | 'offline_fallback' | 'local_only'
  holderDeviceId?: string
  holderDeviceClass?: string
  expiresAt?: number
  fencingTerm?: number
  resultRecordId?: string
  reason?: string
}

export interface CronLeaseRenewInput {
  jobKey: string
  scheduledFor: number
  ttlSeconds?: number
}

export interface CronLeaseCompleteInput {
  jobKey: string
  scheduledFor: number
  resultRecordId?: string
  status?: 'completed' | 'failed' | 'released'
}

export type CronLeaseState = 'none' | 'held' | 'completed' | 'failed' | 'expired'

export interface CronLeaseStatus {
  jobKey: string
  scheduledFor: number
  status: CronLeaseState
  holderDeviceId?: string
  holderDeviceClass?: string
  expiresAt?: number
  fencingTerm?: number
  resultRecordId?: string
}

export type CronLeaseRequestFn = <T = Record<string, unknown>>(
  method: 'GET' | 'POST',
  path: string,
  body?: Record<string, unknown>
) => Promise<T>

export interface CronLeaseClientOptions {
  request: CronLeaseRequestFn
  deviceClass?: CronDeviceClass
  ttlSeconds?: number
  renewIntervalMs?: number
  /** Return false when offline so acquire falls back locally without blocking. */
  isOnline?: () => boolean
}

export interface CronLeaseRenewalHandle {
  stop(): void
}

function toRfc3339(epochMs: number): string {
  return new Date(epochMs).toISOString()
}

function parseRfc3339Ms(value: unknown): number | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : undefined
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function normalizeLeaseStatus(rawStatus: unknown, expiresAtMs?: number): CronLeaseState {
  if (rawStatus === 'completed' || rawStatus === 'failed' || rawStatus === 'expired') {
    return rawStatus
  }
  if (rawStatus === 'held') {
    if (typeof expiresAtMs === 'number' && expiresAtMs <= Date.now()) {
      return 'expired'
    }
    return 'held'
  }
  return 'none'
}

/**
 * Determine whether a cron job is bound to a local-only environment (e.g. local folder or SSH)
 * and therefore must skip cross-device lease coordination.
 */
export function isLocalOnlyCronJob(job: {
  working_folder?: string | null
  ssh_connection_id?: string | null
}): boolean {
  return Boolean(job.working_folder?.trim() || job.ssh_connection_id?.trim())
}

/**
 * Check whether a missed fire timestamp is still within the 6-hour catch-up window.
 */
export function isWithinCronCatchupWindow(
  scheduledFor: number,
  now = Date.now(),
  windowMs = CRON_CATCHUP_WINDOW_MS
): boolean {
  const delta = now - scheduledFor
  return delta >= 0 && delta <= windowMs
}

export class CronLeaseClient {
  private readonly request: CronLeaseRequestFn
  private readonly deviceClass: CronDeviceClass
  private readonly ttlSeconds: number
  private readonly renewIntervalMs: number
  private readonly isOnline: () => boolean

  constructor(options: CronLeaseClientOptions) {
    this.request = options.request
    this.deviceClass = options.deviceClass ?? 'desktop'
    this.ttlSeconds = options.ttlSeconds ?? CRON_LEASE_DEFAULT_TTL_SECONDS
    this.renewIntervalMs = options.renewIntervalMs ?? CRON_LEASE_RENEW_INTERVAL_MS
    this.isOnline = options.isOnline ?? (() => true)
  }

  getAcquireDelayMs(): number {
    return CRON_DEVICE_CLASS_DELAY_MS[this.deviceClass]
  }

  async acquire(input: CronLeaseAcquireInput): Promise<CronLeaseAcquireResult> {
    if (!this.isOnline()) {
      return {
        acquired: true,
        mode: 'offline_fallback',
        reason: 'Offline: executing cron job locally without remote lease'
      }
    }

    try {
      const res = await this.request<Record<string, unknown>>(
        'POST',
        '/api/sync/v1/leases/acquire',
        {
          jobKey: input.jobKey,
          scheduledFor: toRfc3339(input.scheduledFor),
          deviceClass: input.deviceClass ?? this.deviceClass,
          ttlSeconds: input.ttlSeconds ?? this.ttlSeconds
        }
      )

      const expiresAt = parseRfc3339Ms(res.leaseExpiresAt)
      const fencingTerm =
        typeof res.fencingTerm === 'number' && Number.isInteger(res.fencingTerm) && res.fencingTerm >= 1
          ? res.fencingTerm
          : undefined
      if (res.granted === true) {
        return {
          acquired: true,
          mode: 'leased',
          holderDeviceClass:
            typeof res.holderDeviceClass === 'string'
              ? res.holderDeviceClass
              : (input.deviceClass ?? this.deviceClass),
          expiresAt,
          ...(fencingTerm !== undefined ? { fencingTerm } : {})
        }
      }

      const status = typeof res.status === 'string' ? res.status : ''
      if (status === 'completed') {
        return {
          acquired: false,
          mode: 'skipped_completed',
          holderDeviceClass:
            typeof res.holderDeviceClass === 'string' ? res.holderDeviceClass : undefined,
          resultRecordId: typeof res.resultRecordId === 'string' ? res.resultRecordId : undefined,
          reason: 'Skipped: scheduled slot already completed by another device'
        }
      }

      return {
        acquired: false,
        mode: 'skipped_held',
        holderDeviceClass:
          typeof res.holderDeviceClass === 'string' ? res.holderDeviceClass : undefined,
        expiresAt,
        reason: 'Skipped: lease held by another device'
      }
    } catch {
      // Network/relay failure: degrade gracefully to local execution (offline-first).
      return {
        acquired: true,
        mode: 'offline_fallback',
        reason: 'Lease service unavailable: executing locally'
      }
    }
  }

  async renew(input: CronLeaseRenewInput): Promise<boolean> {
    if (!this.isOnline()) return false
    try {
      const res = await this.request<Record<string, unknown>>(
        'POST',
        '/api/sync/v1/leases/renew',
        {
          jobKey: input.jobKey,
          scheduledFor: toRfc3339(input.scheduledFor),
          ttlSeconds: input.ttlSeconds ?? this.ttlSeconds
        }
      )
      return res.renewed === true
    } catch {
      return false
    }
  }

  async complete(input: CronLeaseCompleteInput): Promise<boolean> {
    if (!this.isOnline()) return false
    try {
      const res = await this.request<Record<string, unknown>>(
        'POST',
        '/api/sync/v1/leases/complete',
        {
          jobKey: input.jobKey,
          scheduledFor: toRfc3339(input.scheduledFor),
          status: input.status ?? 'completed',
          ...(input.resultRecordId ? { resultRecordId: input.resultRecordId } : {})
        }
      )
      const lease = asRecord(res.lease)
      return Boolean(lease && typeof lease.status === 'string')
    } catch {
      return false
    }
  }

  async getStatus(jobKey: string, scheduledFor: number): Promise<CronLeaseStatus | null> {
    if (!this.isOnline()) return null
    try {
      const query = new URLSearchParams({
        jobKey,
        scheduledFor: toRfc3339(scheduledFor)
      }).toString()
      const res = await this.request<Record<string, unknown>>(
        'GET',
        `/api/sync/v1/leases?${query}`
      )
      const lease =
        asRecord(res.lease) ??
        (Array.isArray(res.leases) && res.leases.length > 0 ? asRecord(res.leases[0]) : null)
      if (!lease) {
        return {
          jobKey,
          scheduledFor,
          status: 'none'
        }
      }
      const expiresAt = parseRfc3339Ms(lease.leaseExpiresAt)
      const fencingTerm =
        typeof lease.fencingTerm === 'number' &&
        Number.isInteger(lease.fencingTerm) &&
        lease.fencingTerm >= 1
          ? lease.fencingTerm
          : undefined
      return {
        jobKey: typeof lease.jobKey === 'string' ? lease.jobKey : jobKey,
        scheduledFor: parseRfc3339Ms(lease.scheduledFor) ?? scheduledFor,
        status: normalizeLeaseStatus(lease.status, expiresAt),
        holderDeviceId: typeof lease.holderDeviceId === 'string' ? lease.holderDeviceId : undefined,
        holderDeviceClass:
          typeof lease.holderDeviceClass === 'string' ? lease.holderDeviceClass : undefined,
        expiresAt,
        ...(fencingTerm !== undefined ? { fencingTerm } : {}),
        resultRecordId:
          typeof lease.resultRecordId === 'string' && lease.resultRecordId
            ? lease.resultRecordId
            : undefined
      }
    } catch {
      return null
    }
  }

  startRenewalLoop(input: CronLeaseRenewInput): CronLeaseRenewalHandle {
    let stopped = false
    const timer = setInterval(() => {
      if (stopped) return
      void this.renew(input)
    }, this.renewIntervalMs)
    if (typeof timer.unref === 'function') timer.unref()
    return {
      stop: () => {
        if (stopped) return
        stopped = true
        clearInterval(timer)
      }
    }
  }
}
