import { describe, expect, it, vi } from 'vitest'
import {
  CRON_DEVICE_CLASS_DELAY_MS,
  CRON_LEASE_DEFAULT_TTL_SECONDS,
  CronLeaseClient,
  isLocalOnlyCronJob,
  isWithinCronCatchupWindow
} from './cron-lease-client'
import { BriefSyncWriter, buildBriefRecordId } from './brief-sync-writer'

describe('WP-2.4 CronLeaseClient & BriefSyncWriter', () => {
  it('acquires lease immediately on desktop, renews, and completes with resultRecordId', async () => {
    const calls: Array<{ method: string; path: string; body?: Record<string, unknown> }> = []
    const client = new CronLeaseClient({
      request: async <T = Record<string, unknown>>(
        method: 'GET' | 'POST',
        path: string,
        body?: Record<string, unknown>
      ) => {
        calls.push({ method, path, body })
        if (path.endsWith('/acquire')) {
          return { acquired: true, leaseId: 'lease-1', expiresAt: Date.now() + 600_000 } as T
        }
        if (path.endsWith('/renew')) {
          return { renewed: true, expiresAt: Date.now() + 600_000 } as T
        }
        if (path.endsWith('/complete')) {
          return { completed: true } as T
        }
        return { status: 'completed', leaseId: 'lease-1', resultRecordId: 'Brief:daily:1000' } as T
      }
    })

    expect(client.getAcquireDelayMs()).toBe(0)
    expect(CRON_DEVICE_CLASS_DELAY_MS).toEqual({ desktop: 0, android: 20_000, ios: 40_000 })

    const acq = await client.acquire({ jobKey: 'daily', scheduledFor: 1000 })
    expect(acq.acquired).toBe(true)
    expect(acq.mode).toBe('leased')
    expect(acq.leaseId).toBe('lease-1')
    expect(calls[0].body).toMatchObject({
      jobKey: 'daily',
      scheduledFor: 1000,
      deviceClass: 'desktop',
      ttlSeconds: CRON_LEASE_DEFAULT_TTL_SECONDS
    })

    expect(await client.renew({ jobKey: 'daily', scheduledFor: 1000, leaseId: 'lease-1' })).toBe(
      true
    )

    const sink = vi.fn()
    const writer = new BriefSyncWriter({ deviceId: 'dev-mac-1', sink })
    const brief = await writer.writeBrief({
      jobKey: 'daily',
      jobId: 'job-1',
      title: 'Morning Brief',
      summary: 'All clear',
      scheduledFor: 1000
    })
    expect(brief.id).toBe(buildBriefRecordId('daily', 1000))
    expect(sink).toHaveBeenCalledTimes(1)

    expect(
      await client.complete({
        jobKey: 'daily',
        scheduledFor: 1000,
        leaseId: 'lease-1',
        resultRecordId: brief.id
      })
    ).toBe(true)

    const status = await client.getStatus('daily', 1000)
    expect(status?.status).toBe('completed')
  })

  it('skips when another device holds the lease and falls back locally when offline', async () => {
    const heldClient = new CronLeaseClient({
      request: async <T = Record<string, unknown>>() =>
        ({ acquired: false, holderDeviceId: 'android-1', status: 'active' }) as T
    })
    const held = await heldClient.acquire({ jobKey: 'daily', scheduledFor: 2000 })
    expect(held.acquired).toBe(false)
    expect(held.mode).toBe('skipped_held')

    const offlineClient = new CronLeaseClient({
      isOnline: () => false,
      request: async () => {
        throw new Error('should not call network when offline')
      }
    })
    const offline = await offlineClient.acquire({ jobKey: 'daily', scheduledFor: 2000 })
    expect(offline.acquired).toBe(true)
    expect(offline.mode).toBe('offline_fallback')

    expect(isLocalOnlyCronJob({ working_folder: '/tmp/repo' })).toBe(true)
    expect(isLocalOnlyCronJob({ working_folder: null, ssh_connection_id: null })).toBe(false)
    expect(isWithinCronCatchupWindow(1000, 1000 + 3 * 3600 * 1000)).toBe(true)
    expect(isWithinCronCatchupWindow(1000, 1000 + 7 * 3600 * 1000)).toBe(false)
  })
})
