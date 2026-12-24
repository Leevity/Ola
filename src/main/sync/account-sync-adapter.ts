import { createHash, randomUUID } from 'node:crypto'
import type { SyncRecord, SyncTombstone } from '../../shared/sync-types'
import {
  ACCOUNT_SYNC_ENVELOPE_V2,
  decodeEnvelopeFromBase64,
  decryptAccountSyncEnvelope,
  encodeEnvelopeToBase64,
  encryptAccountSyncEnvelopeWithVersion
} from './account-sync-crypto'
import {
  desktopDomainToCollection,
  desktopRecordToPortableCollection,
  fromPortableRecordToDesktop,
  isAppendOnlyCollection,
  mergePortableRecordsLww,
  toPortableRecord,
  type PortableRecordPayload
} from './account-sync-mapping'
import type {
  AccountSyncProvider,
  AccountSyncPullRecord,
  AccountSyncPushRecord
} from './account-sync-provider'

export interface AccountSyncRecordState {
  collection: string
  recordId: string
  hash: string
  version: number
  deleted?: boolean
}

export interface AccountSyncPersistedState {
  cursor: number
  keyVersion: number
  records: Record<string, AccountSyncRecordState>
}

export interface AccountSyncLocalStore {
  captureRecords: () => Promise<SyncRecord[]>
  applyMerge: (args: {
    recordsToApply: SyncRecord[]
    recordsToDelete: Array<Pick<SyncTombstone, 'domain' | 'recordId'>>
  }) => Promise<void>
  loadState: () => Promise<AccountSyncPersistedState>
  saveState: (state: AccountSyncPersistedState) => Promise<void>
}

export interface AccountSyncAdapterOptions {
  accountId: string
  deviceId: string
  provider: AccountSyncProvider
  localStore: AccountSyncLocalStore
  getSyncKey: () => Promise<{ key: Uint8Array; keyVersion: number } | null>
  getSyncKeyByVersion?: (keyVersion: number) => Promise<Uint8Array | null>
  envelopeVersion?: 1 | 2
  emitPortableRecords?: boolean
  maxConflictRetries?: number
  extraRecordsProvider?: () => Promise<
    Array<{
      collection: string
      recordId: string
      payload: unknown
      deleted?: boolean
      scopeKind?: 'account' | 'assistant' | 'workspace' | 'task'
      scopeHash?: string
    }>
  >
}

export interface AccountSyncCycleResult {
  status: 'success' | 'skipped_offline' | 'error'
  pushed: number
  pulled: number
  deleted: number
  conflictsResolved: number
  nextCursor: number
  error?: string
}

function stateKey(collection: string, recordId: string): string {
  return `${collection}\0${recordId}`
}

function stableHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export class AccountSyncAdapter {
  private readonly accountId: string
  private readonly deviceId: string
  private readonly provider: AccountSyncProvider
  private readonly localStore: AccountSyncLocalStore
  private readonly getSyncKey: AccountSyncAdapterOptions['getSyncKey']
  private readonly getSyncKeyByVersion?: AccountSyncAdapterOptions['getSyncKeyByVersion']
  private readonly envelopeVersion: 1 | 2
  private readonly emitPortableRecords: boolean
  private readonly maxConflictRetries: number
  private readonly extraRecordsProvider?: AccountSyncAdapterOptions['extraRecordsProvider']

  constructor(options: AccountSyncAdapterOptions) {
    this.accountId = options.accountId
    this.deviceId = options.deviceId
    this.provider = options.provider
    this.localStore = options.localStore
    this.getSyncKey = options.getSyncKey
    this.getSyncKeyByVersion = options.getSyncKeyByVersion
    this.envelopeVersion = options.envelopeVersion ?? ACCOUNT_SYNC_ENVELOPE_V2
    this.emitPortableRecords = options.emitPortableRecords ?? true
    this.maxConflictRetries = Math.max(1, options.maxConflictRetries ?? 3)
    this.extraRecordsProvider = options.extraRecordsProvider
  }

  async syncOnce(mode: 'sync' | 'push' | 'pull' = 'sync'): Promise<AccountSyncCycleResult> {
    const keyInfo = await this.getSyncKey()
    if (!keyInfo) {
      const state = await this.localStore.loadState()
      return {
        status: 'skipped_offline',
        pushed: 0,
        pulled: 0,
        deleted: 0,
        conflictsResolved: 0,
        nextCursor: state.cursor
      }
    }

    const state = await this.localStore.loadState()
    const nextState: AccountSyncPersistedState = {
      cursor: state.cursor,
      keyVersion: keyInfo.keyVersion,
      records: { ...state.records }
    }

    let pushed = 0
    let pulled = 0
    let deleted = 0
    let conflictsResolved = 0

    try {
      if (mode !== 'pull') {
        const pushStats = await this.pushLocalChanges(keyInfo.key, keyInfo.keyVersion, nextState)
        pushed += pushStats.pushed
        conflictsResolved += pushStats.conflictsResolved
        await this.localStore.saveState(nextState)
      }

      if (mode !== 'push') {
        const pullStats = await this.pullRemoteChanges(keyInfo.key, nextState)
        pulled += pullStats.pulled
        deleted += pullStats.deleted
        // Save cursor ONLY after applyMerge has succeeded
        await this.localStore.saveState(nextState)
      }

      return {
        status: 'success',
        pushed,
        pulled,
        deleted,
        conflictsResolved,
        nextCursor: nextState.cursor
      }
    } catch (error) {
      return {
        status: 'error',
        pushed,
        pulled,
        deleted,
        conflictsResolved,
        nextCursor: state.cursor,
        error: error instanceof Error ? error.message : String(error)
      }
    }
  }

  private async pushLocalChanges(
    key: Uint8Array,
    keyVersion: number,
    state: AccountSyncPersistedState
  ): Promise<{ pushed: number; conflictsResolved: number }> {
    const localRecords = await this.localStore.captureRecords()
    const currentByKey = new Map<
      string,
      {
        collection: string
        recordId: string
        hash: string
        payload: unknown
        deleted: boolean
        scopeKind?: 'account' | 'assistant' | 'workspace' | 'task'
        scopeHash?: string
      }
    >()

    for (const rec of localRecords) {
      const collection = desktopDomainToCollection(rec.domain)
      const hash = rec.hash || stableHash(rec.value)
      currentByKey.set(stateKey(collection, rec.recordId), {
        collection,
        recordId: rec.recordId,
        hash,
        payload: { ...rec, hash },
        deleted: false
      })

      if (this.emitPortableRecords) {
        const portableCollection = desktopRecordToPortableCollection(rec.domain)
        if (portableCollection) {
          const portable = toPortableRecord(portableCollection, rec)
          const portableHash = stableHash(portable)
          currentByKey.set(stateKey(portableCollection, portable.recordId), {
            collection: portableCollection,
            recordId: portable.recordId,
            hash: portableHash,
            payload: portable,
            deleted: false
          })
        }
      }
    }

    if (this.extraRecordsProvider) {
      const extras = await this.extraRecordsProvider()
      for (const extra of extras) {
        currentByKey.set(stateKey(extra.collection, extra.recordId), {
          collection: extra.collection,
          recordId: extra.recordId,
          hash: stableHash(extra.payload),
          payload: extra.payload,
          deleted: Boolean(extra.deleted),
          scopeKind: extra.scopeKind,
          scopeHash: extra.scopeHash
        })
      }
    }

    const dirtyEntries: Array<{
      key: string
      collection: string
      recordId: string
      hash: string
      baseVersion: number
      deleted: boolean
      payload: unknown
      scopeKind?: 'account' | 'assistant' | 'workspace' | 'task'
      scopeHash?: string
    }> = []

    for (const [keyStr, current] of currentByKey.entries()) {
      const prev = state.records[keyStr]
      if (!prev || prev.hash !== current.hash || Boolean(prev.deleted) !== current.deleted) {
        dirtyEntries.push({
          key: keyStr,
          collection: current.collection,
          recordId: current.recordId,
          hash: current.hash,
          baseVersion: prev?.version ?? 0,
          deleted: current.deleted,
          payload: current.payload,
          scopeKind: current.scopeKind,
          scopeHash: current.scopeHash
        })
      }
    }

    // Detect deletions (tombstones) for previously synced desktop records that disappeared locally
    for (const [keyStr, prev] of Object.entries(state.records)) {
      if (prev.deleted) continue
      if (!currentByKey.has(keyStr)) {
        const tombstonePayload: SyncTombstone = {
          domain: prev.collection,
          recordId: prev.recordId,
          deletedAt: Date.now(),
          originDeviceId: this.deviceId
        }
        dirtyEntries.push({
          key: keyStr,
          collection: prev.collection,
          recordId: prev.recordId,
          hash: stableHash(tombstonePayload),
          baseVersion: prev.version,
          deleted: true,
          payload: tombstonePayload
        })
      }
    }

    if (dirtyEntries.length === 0) {
      return { pushed: 0, conflictsResolved: 0 }
    }

    let pushed = 0
    let conflictsResolved = 0
    let pending = dirtyEntries

    for (let attempt = 0; attempt < this.maxConflictRetries && pending.length > 0; attempt += 1) {
      const records: AccountSyncPushRecord[] = pending.map((item) => {
        const envelope = encryptAccountSyncEnvelopeWithVersion(
          key,
          item.payload,
          {
            accountId: this.accountId,
            collection: item.collection,
            recordId: item.recordId,
            baseVersion: item.baseVersion
          },
          keyVersion,
          this.envelopeVersion
        )
        return {
          collection: item.collection,
          recordId: item.recordId,
          baseVersion: item.baseVersion,
          deleted: item.deleted,
          envelope: encodeEnvelopeToBase64(envelope),
          ...(item.scopeKind ? { scopeKind: item.scopeKind } : {}),
          ...(item.scopeHash ? { scopeHash: item.scopeHash } : {})
        }
      })

      const response = await this.provider.push({
        batchId: randomUUID(),
        keyVersion,
        records
      })

      const nextPending: typeof pending = []
      const pendingByRecordId = new Map(pending.map((entry) => [entry.recordId, entry]))

      for (const outcome of response.results) {
        const entry = pendingByRecordId.get(outcome.recordId)
        if (!entry) continue

        if (outcome.outcome === 'Success') {
          pushed += 1
          state.records[entry.key] = {
            collection: entry.collection,
            recordId: entry.recordId,
            hash: entry.hash,
            version: outcome.version,
            deleted: entry.deleted
          }
          continue
        }

        if (outcome.outcome === 'Conflict') {
          // Tombstone wins over late modification
          if (outcome.server.deleted) {
            state.records[entry.key] = {
              collection: entry.collection,
              recordId: entry.recordId,
              hash: entry.hash,
              version: outcome.server.version,
              deleted: true
            }
            conflictsResolved += 1
            continue
          }

          // Append-only collections keep first writer on conflict
          if (isAppendOnlyCollection(entry.collection)) {
            state.records[entry.key] = {
              collection: entry.collection,
              recordId: entry.recordId,
              hash: entry.hash,
              version: outcome.server.version,
              deleted: false
            }
            conflictsResolved += 1
            continue
          }

          let mergedPayload = entry.payload
          try {
            const serverEnvelope = decodeEnvelopeFromBase64(outcome.server.envelope)
            const decryptKey =
              (this.getSyncKeyByVersion
                ? await this.getSyncKeyByVersion(serverEnvelope.keyVersion)
                : null) ?? key
            const serverPlain = decryptAccountSyncEnvelope<unknown>(decryptKey, serverEnvelope, {
              accountId: this.accountId,
              collection: entry.collection,
              recordId: entry.recordId,
              baseVersion: Math.max(0, outcome.server.version - 1)
            })
            if (
              !entry.deleted &&
              isPortablePayload(entry.payload) &&
              isPortablePayload(serverPlain)
            ) {
              mergedPayload = mergePortableRecordsLww(entry.payload, serverPlain)
            }
          } catch {
            // If server envelope used a different AAD/version, retry with local payload on new baseVersion
          }

          conflictsResolved += 1
          nextPending.push({
            ...entry,
            payload: mergedPayload,
            hash: stableHash(mergedPayload),
            baseVersion: outcome.server.version
          })
        }
      }

      pending = nextPending
    }

    return { pushed, conflictsResolved }
  }

  private async pullRemoteChanges(
    key: Uint8Array,
    state: AccountSyncPersistedState
  ): Promise<{ pulled: number; deleted: number }> {
    let cursor = state.cursor
    let hasMore = true
    let pulled = 0
    let deleted = 0

    const recordsToApply: SyncRecord[] = []
    const recordsToDelete: Array<Pick<SyncTombstone, 'domain' | 'recordId'>> = []

    while (hasMore) {
      const page = await this.provider.pull({ cursor, limit: 500 })
      if (page.resetRequired) {
        cursor = 0
        continue
      }

      for (const remote of page.records) {
        const applied = await this.decodePullRecord(key, remote)
        const keyStr = stateKey(remote.collection, remote.recordId)

        if (remote.deleted) {
          if (remote.collection.startsWith('db:')) {
            recordsToDelete.push({
              domain: remote.collection,
              recordId: remote.recordId
            })
            deleted += 1
          }
          state.records[keyStr] = {
            collection: remote.collection,
            recordId: remote.recordId,
            hash: state.records[keyStr]?.hash ?? '',
            version: remote.version,
            deleted: true
          }
          continue
        }

        if (applied) {
          const hash = applied.hash || stableHash(applied.value)
          recordsToApply.push({ ...applied, hash })
          pulled += 1
          state.records[keyStr] = {
            collection: remote.collection,
            recordId: remote.recordId,
            hash,
            version: remote.version,
            deleted: false
          }
        }
      }

      cursor = Math.max(cursor, page.nextCursor)
      hasMore = page.hasMore && page.records.length > 0
    }

    if (recordsToApply.length > 0 || recordsToDelete.length > 0) {
      await this.localStore.applyMerge({
        recordsToApply,
        recordsToDelete
      })
    }

    state.cursor = cursor
    return { pulled, deleted }
  }

  private async decodePullRecord(
    key: Uint8Array,
    remote: AccountSyncPullRecord
  ): Promise<SyncRecord | null> {
    if (remote.deleted) return null
    const envelope = decodeEnvelopeFromBase64(remote.envelope)
    const decryptKey =
      (this.getSyncKeyByVersion ? await this.getSyncKeyByVersion(envelope.keyVersion) : null) ?? key
    const plain = decryptAccountSyncEnvelope<unknown>(decryptKey, envelope, {
      accountId: this.accountId,
      collection: remote.collection,
      recordId: remote.recordId,
      baseVersion: Math.max(0, remote.version - 1)
    })

    if (remote.collection.startsWith('db:') && isDesktopSyncRecord(plain)) {
      return plain
    }
    if (isPortablePayload(plain)) {
      return fromPortableRecordToDesktop(plain)
    }
    return null
  }
}

function isPortablePayload(value: unknown): value is PortableRecordPayload {
  return Boolean(
    value &&
      typeof value === 'object' &&
      (value as PortableRecordPayload).schemaVersion === 1 &&
      typeof (value as PortableRecordPayload).collection === 'string' &&
      typeof (value as PortableRecordPayload).recordId === 'string' &&
      typeof (value as PortableRecordPayload).fields === 'object'
  )
}

function isDesktopSyncRecord(value: unknown): value is SyncRecord {
  return Boolean(
    value &&
      typeof value === 'object' &&
      typeof (value as SyncRecord).domain === 'string' &&
      typeof (value as SyncRecord).recordId === 'string'
  )
}
