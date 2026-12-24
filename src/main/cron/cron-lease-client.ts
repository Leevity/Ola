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
  leaseId?: string
  holderDeviceId?: string
  expiresAt?: number
  reason?: string
}

export interface CronLeaseRenewInput {
  jobKey: string
  scheduledFor: number
  leaseId?: string
  ttlSeconds?: number
}

export interface CronLeaseCompleteInput {
  jobKey: string
  scheduledFor: number
  leaseId?: string
  resultRecordId?: string
  status?: 'completed' | 'failed'
}

export interface CronLeaseStatus {
  jobKey: string
  scheduledFor: number
  status: 'none' | 'active' | 'completed' | 'expired'
  leaseId?: string
  holderDeviceId?: string
  expiresAt?: number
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
          scheduledFor: input.scheduledFor,
          deviceClass: input.deviceClass ?? this.deviceClass,
          ttlSeconds: input.ttlSeconds ?? this.ttlSeconds
        }
      )

      if (res.acquired === true) {
        return {
          acquired: true,
          mode: 'leased',
          leaseId: typeof res.leaseId === 'string' ? res.leaseId : undefined,
          holderDeviceId: typeof res.holderDeviceId === 'string' ? res.holderDeviceId : undefined,
          expiresAt: typeof res.expiresAt === 'number' ? res.expiresAt : undefined
        }
      }

      const status = typeof res.status === 'string' ? res.status : ''
      if (status === 'completed') {
        return {
          acquired: false,
          mode: 'skipped_completed',
          holderDeviceId: typeof res.holderDeviceId === 'string' ? res.holderDeviceId : undefined,
          reason: 'Skipped: scheduled slot already completed by another device'
        }
      }

      return {
        acquired: false,
        mode: 'skipped_held',
        holderDeviceId: typeof res.holderDeviceId === 'string' ? res.holderDeviceId : undefined,
        expiresAt: typeof res.expiresAt === 'number' ? res.expiresAt : undefined,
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
          scheduledFor: input.scheduledFor,
          ...(input.leaseId ? { leaseId: input.leaseId } : {}),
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
          scheduledFor: input.scheduledFor,
          ...(input.leaseId ? { leaseId: input.leaseId } : {}),
          ...(input.resultRecordId ? { resultRecordId: input.resultRecordId } : {}),
          status: input.status ?? 'completed'
        }
      )
      return res.completed === true
    } catch {
      return false
    }
  }

  async getStatus(jobKey: string, scheduledFor: number): Promise<CronLeaseStatus | null> {
    if (!this.isOnline()) return null
    try {
      const query = new URLSearchParams({
        jobKey,
        scheduledFor: String(scheduledFor)
      }).toString()
      const res = await this.request<Record<string, unknown>>(
        'GET',
        `/api/sync/v1/leases?${query}`
      )
      const status =
        res.status === 'active' || res.status === 'completed' || res.status === 'expired'
          ? res.status
          : 'none'
      return {
        jobKey,
        scheduledFor,
        status,
        leaseId: typeof res.leaseId === 'string' ? res.leaseId : undefined,
        holderDeviceId: typeof res.holderDeviceId === 'string' ? res.holderDeviceId : undefined,
        expiresAt: typeof res.expiresAt === 'number' ? res.expiresAt : undefined,
        resultRecordId: typeof res.resultRecordId === 'string' ? res.resultRecordId : undefined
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
