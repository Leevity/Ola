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
  it('acquires lease immediately on desktop, renews, and completes with Ola-admin RFC3339 contract', async () => {
    const scheduledForMs = Date.parse('2026-12-24T00:00:00.000Z')
    const expectedRfc3339 = new Date(scheduledForMs).toISOString()
    const expiresAtRfc3339 = '2026-12-24T00:10:00Z'
    const calls: Array<{ method: string; path: string; body?: Record<string, unknown> }> = []

    const client = new CronLeaseClient({
      request: async <T = Record<string, unknown>>(
        method: 'GET' | 'POST',
        path: string,
        body?: Record<string, unknown>
      ) => {
        calls.push({ method, path, body })
        if (path.endsWith('/acquire')) {
          return { granted: true, leaseExpiresAt: expiresAtRfc3339 } as T
        }
        if (path.endsWith('/renew')) {
          return { renewed: true, leaseExpiresAt: '2026-12-24T00:12:00Z' } as T
        }
        if (path.endsWith('/complete')) {
          return {
            lease: {
              jobKey: 'daily',
              scheduledFor: expectedRfc3339,
              holderDeviceId: 'dev-mac-1',
              holderDeviceClass: 'desktop',
              leaseExpiresAt: '2026-12-24T00:12:00Z',
              status: 'completed',
              resultRecordId: 'Brief:daily:' + scheduledForMs,
              updatedAt: '2026-12-24T00:01:00Z'
            }
          } as T
        }
        return {
          leases: [
            {
              jobKey: 'daily',
              scheduledFor: expectedRfc3339,
              holderDeviceId: 'dev-mac-1',
              holderDeviceClass: 'desktop',
              leaseExpiresAt: '2026-12-24T00:12:00Z',
              status: 'completed',
              resultRecordId: 'Brief:daily:' + scheduledForMs,
              updatedAt: '2026-12-24T00:01:00Z'
            }
          ],
          lease: {
            jobKey: 'daily',
            scheduledFor: expectedRfc3339,
            holderDeviceId: 'dev-mac-1',
            holderDeviceClass: 'desktop',
            leaseExpiresAt: '2026-12-24T00:12:00Z',
            status: 'completed',
            resultRecordId: 'Brief:daily:' + scheduledForMs,
            updatedAt: '2026-12-24T00:01:00Z'
          }
        } as T
      }
    })

    expect(client.getAcquireDelayMs()).toBe(0)
    expect(CRON_DEVICE_CLASS_DELAY_MS).toEqual({ desktop: 0, android: 20_000, ios: 40_000 })

    const acq = await client.acquire({ jobKey: 'daily', scheduledFor: scheduledForMs })
    expect(acq.acquired).toBe(true)
    expect(acq.mode).toBe('leased')
    expect(acq.expiresAt).toBe(Date.parse(expiresAtRfc3339))
    expect(calls[0].body).toEqual({
      jobKey: 'daily',
      scheduledFor: expectedRfc3339,
      deviceClass: 'desktop',
      ttlSeconds: CRON_LEASE_DEFAULT_TTL_SECONDS
    })

    expect(await client.renew({ jobKey: 'daily', scheduledFor: scheduledForMs })).toBe(true)
    expect(calls[1].body).toEqual({
      jobKey: 'daily',
      scheduledFor: expectedRfc3339,
      ttlSeconds: CRON_LEASE_DEFAULT_TTL_SECONDS
    })
    expect('leaseId' in (calls[1].body ?? {})).toBe(false)

    const sink = vi.fn()
    const writer = new BriefSyncWriter({ deviceId: 'dev-mac-1', sink })
    const brief = await writer.writeBrief({
      jobKey: 'daily',
      jobId: 'job-1',
      title: 'Morning Brief',
      summary: 'All clear',
      scheduledFor: scheduledForMs
    })
    expect(brief.id).toBe(buildBriefRecordId('daily', scheduledForMs))
    expect(sink).toHaveBeenCalledTimes(1)

    expect(
      await client.complete({
        jobKey: 'daily',
        scheduledFor: scheduledForMs,
        resultRecordId: brief.id
      })
    ).toBe(true)
    expect(calls[2].body).toEqual({
      jobKey: 'daily',
      scheduledFor: expectedRfc3339,
      status: 'completed',
      resultRecordId: brief.id
    })
    expect('leaseId' in (calls[2].body ?? {})).toBe(false)

    const status = await client.getStatus('daily', scheduledForMs)
    expect(calls[3].path).toContain(encodeURIComponent(expectedRfc3339))
    expect(status?.status).toBe('completed')
    expect(status?.holderDeviceId).toBe('dev-mac-1')
    expect(status?.expiresAt).toBe(Date.parse('2026-12-24T00:12:00Z'))
    expect(status?.resultRecordId).toBe(brief.id)
  })

  it('skips when another device holds or completed the lease and falls back locally when offline', async () => {
    const heldExpiresAt = '2026-12-24T00:10:00Z'
    const heldClient = new CronLeaseClient({
      request: async <T = Record<string, unknown>>() =>
        ({
          granted: false,
          status: 'held',
          holderDeviceClass: 'android',
          leaseExpiresAt: heldExpiresAt
        }) as T
    })
    const held = await heldClient.acquire({
      jobKey: 'daily',
      scheduledFor: Date.parse('2026-12-24T00:00:00Z')
    })
    expect(held.acquired).toBe(false)
    expect(held.mode).toBe('skipped_held')
    expect(held.holderDeviceClass).toBe('android')
    expect(held.expiresAt).toBe(Date.parse(heldExpiresAt))

    const completedClient = new CronLeaseClient({
      request: async <T = Record<string, unknown>>() =>
        ({
          granted: false,
          status: 'completed',
          holderDeviceClass: 'desktop',
          resultRecordId: 'Brief:daily:1766534400000'
        }) as T
    })
    const completed = await completedClient.acquire({
      jobKey: 'daily',
      scheduledFor: Date.parse('2026-12-24T00:00:00Z')
    })
    expect(completed.acquired).toBe(false)
    expect(completed.mode).toBe('skipped_completed')
    expect(completed.resultRecordId).toBe('Brief:daily:1766534400000')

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
