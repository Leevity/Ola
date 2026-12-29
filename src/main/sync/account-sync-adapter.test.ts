import { describe, expect, it } from 'vitest'
import type { SyncRecord, SyncTombstone } from '../../shared/sync-types'
import { AccountSyncAdapter, type AccountSyncPersistedState } from './account-sync-adapter'
import {
  encodeEnvelopeToBase64,
  encryptAccountSyncEnvelope,
  generateAccountSyncKey
} from './account-sync-crypto'
import {
  AccountSyncProvider,
  type AccountSyncPullRecord,
  type AccountSyncPushRequest
} from './account-sync-provider'

describe('AccountSyncAdapter', () => {
  it('detects dirty records, pushes tombstones on deletion, resolves conflict, and saves cursor only after merge', async () => {
    const ask = generateAccountSyncKey()
    const accountId = 'acc-sync-1'
    let serverSeq = 0
    const serverStore = new Map<
      string,
      {
        collection: string
        recordId: string
        version: number
        seq: number
        deleted: boolean
        envelope: string
      }
    >()
    const pushedBatches: AccountSyncPushRequest[] = []

    const fakeFetch = async (url: string, init?: RequestInit): Promise<Response> => {
      if (url.endsWith('/api/sync/v1/push')) {
        const req = JSON.parse(String(init?.body)) as AccountSyncPushRequest
        pushedBatches.push(req)
        const results = req.records.map((rec) => {
          const key = `${rec.collection}\0${rec.recordId}`
          const existing = serverStore.get(key)
          const currentVersion = existing?.version ?? 0
          if (currentVersion !== rec.baseVersion) {
            return {
              recordId: rec.recordId,
              outcome: 'Conflict' as const,
              server: {
                version: currentVersion,
                seq: existing!.seq,
                deleted: existing!.deleted,
                envelope: existing!.envelope
              }
            }
          }
          serverSeq += 1
          const nextVersion = currentVersion + 1
          serverStore.set(key, {
            collection: rec.collection,
            recordId: rec.recordId,
            version: nextVersion,
            seq: serverSeq,
            deleted: rec.deleted,
            envelope: rec.envelope
          })
          return {
            recordId: rec.recordId,
            outcome: 'Success' as const,
            version: nextVersion,
            seq: serverSeq
          }
        })
        return new Response(JSON.stringify({ results, currentSeq: serverSeq }), { status: 200 })
      }

      if (url.includes('/api/sync/v1/pull')) {
        const parsed = new URL(url)
        const cursor = Number(parsed.searchParams.get('cursor') ?? '0')
        const records: AccountSyncPullRecord[] = [...serverStore.values()]
          .filter((item) => item.seq > cursor)
          .sort((a, b) => a.seq - b.seq)
          .map((item) => ({
            ...item,
            updatedAt: '2026-12-23T08:00:00Z'
          }))
        const nextCursor = records.length > 0 ? records[records.length - 1].seq : cursor
        return new Response(
          JSON.stringify({ records, nextCursor, hasMore: false, resetRequired: false }),
          { status: 200 }
        )
      }

      return new Response('not found', { status: 404 })
    }

    const provider = new AccountSyncProvider({
      getAuth: async () => ({
        baseUrl: 'https://sync.ola.test',
        accessToken: 'tok-1',
        deviceToken: 'dev-tok-1',
        accountId,
        deviceId: 'dev-a'
      }),
      fetchImpl: fakeFetch
    })

    let localRecords: SyncRecord[] = [
      {
        domain: 'db:sessions',
        recordId: 's1',
        hash: 'h1',
        value: { id: 's1', title: 'First Session' },
        updatedAt: 1_700_000_000_000
      }
    ]
    const appliedHistory: Array<{
      recordsToApply: SyncRecord[]
      recordsToDelete: Array<Pick<SyncTombstone, 'domain' | 'recordId'>>
    }> = []
    let persistedState: AccountSyncPersistedState = { cursor: 0, keyVersion: 1, records: {} }
    let failNextMerge = false

    const adapter = new AccountSyncAdapter({
      accountId,
      deviceId: 'dev-a',
      provider,
      getSyncKey: async () => ({ key: ask, keyVersion: 1 }),
      emitPortableRecords: true,
      localStore: {
        captureRecords: async () => localRecords,
        applyMerge: async (args) => {
          if (failNextMerge) {
            failNextMerge = false
            throw new Error('disk full')
          }
          appliedHistory.push(args)
        },
        loadState: async () => persistedState,
        saveState: async (next) => {
          persistedState = next
        }
      }
    })

    // 1. Initial push + pull
    const first = await adapter.syncOnce('sync')
    expect(first.status).toBe('success')
    expect(first.pushed).toBe(2) // db:sessions + portable session
    expect(persistedState.cursor).toBe(serverSeq)

    // 2. Simulate concurrent server update causing Conflict, adapter must retry with new baseVersion
    const existingServer = serverStore.get('db:sessions\0s1')!
    serverSeq += 1
    serverStore.set('db:sessions\0s1', {
      ...existingServer,
      version: existingServer.version + 1,
      seq: serverSeq,
      envelope: encodeEnvelopeToBase64(
        encryptAccountSyncEnvelope(
          ask,
          {
            domain: 'db:sessions',
            recordId: 's1',
            hash: 'h-srv',
            value: { id: 's1', title: 'Server Edit' }
          },
          {
            accountId,
            collection: 'db:sessions',
            recordId: 's1',
            baseVersion: existingServer.version
          },
          1
        )
      )
    })

    localRecords = [
      {
        domain: 'db:sessions',
        recordId: 's1',
        hash: 'h2',
        value: { id: 's1', title: 'Local Edit' },
        updatedAt: 1_700_000_010_000
      }
    ]
    const second = await adapter.syncOnce('push')
    expect(second.status).toBe('success')
    expect(second.conflictsResolved).toBeGreaterThanOrEqual(1)
    expect(second.pushed).toBeGreaterThanOrEqual(1)

    // 3. Delete locally -> tombstone pushed
    localRecords = []
    const third = await adapter.syncOnce('push')
    expect(third.status).toBe('success')
    expect(serverStore.get('db:sessions\0s1')?.deleted).toBe(true)

    // 4. Cursor must NOT advance if applyMerge fails
    const cursorBeforeFail = persistedState.cursor
    serverSeq += 1
    serverStore.set('db:sessions\0s2', {
      collection: 'db:sessions',
      recordId: 's2',
      version: 1,
      seq: serverSeq,
      deleted: false,
      envelope: encodeEnvelopeToBase64(
        encryptAccountSyncEnvelope(
          ask,
          {
            domain: 'db:sessions',
            recordId: 's2',
            hash: 'h-s2',
            value: { id: 's2', title: 'Remote S2' }
          },
          { accountId, collection: 'db:sessions', recordId: 's2', baseVersion: 0 },
          1
        )
      )
    })
    failNextMerge = true
    const failedPull = await adapter.syncOnce('pull')
    expect(failedPull.status).toBe('error')
    expect(persistedState.cursor).toBe(cursorBeforeFail)

    const retryPull = await adapter.syncOnce('pull')
    expect(retryPull.status).toBe('success')
    expect(persistedState.cursor).toBe(serverSeq)
    expect(appliedHistory.at(-1)?.recordsToApply.some((r) => r.recordId === 's2')).toBe(true)
  })
})
