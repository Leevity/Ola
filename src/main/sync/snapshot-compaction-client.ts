/**
 * WP-ARCH-2: Client-Side Encrypted Checkpoint Snapshot & Compaction Recovery (Zero Electron imports).
 * Aligned with `contracts/protocol/blobs-and-snapshots.schema.json`.
 */
import {
  decodeEnvelopeFromBase64,
  decryptAccountSyncEnvelope,
  encodeEnvelopeToBase64,
  encryptAccountSyncEnvelopeV2
} from './account-sync-crypto'

export interface SnapshotPayload<T = unknown> {
  v: 1
  collection: string
  coveredUpToSeq: number
  createdAt: string
  records: Array<{
    recordId: string
    version: number
    payload: T
  }>
}

export interface SnapshotRegisterRequest {
  collection: string
  snapshotRecordId: string
  coveredUpToSeq: number
  sizeBytes?: number
}

export interface SnapshotRecord {
  collection: string
  snapshotRecordId: string
  coveredUpToSeq: number
  originDeviceId: string
  sizeBytes?: number
  createdAt: string
}

export interface CompactRequest {
  collection?: string
  compactBeforeSeq: number
  pruneTombstones?: boolean
}

export interface CompactResponse {
  minSeq: number
  prunedChanges: number
  prunedTombstones: number
  safeWatermarkSeq?: number
}

export interface SnapshotCompactionTransport {
  registerSnapshot(req: SnapshotRegisterRequest, envelopeBase64: string): Promise<SnapshotRecord>
  getLatestSnapshot(
    collection: string
  ): Promise<{ meta: SnapshotRecord; envelopeBase64: string } | null>
  requestCompact(req: CompactRequest): Promise<CompactResponse>
}

export function buildEncryptedSnapshotEnvelope<T = unknown>(params: {
  accountId: string
  collection: string
  snapshotRecordId: string
  coveredUpToSeq: number
  records: Array<{ recordId: string; version: number; payload: T }>
  syncKey: Uint8Array
  keyVersion: number
}): { envelopeBase64: string; sizeBytes: number } {
  const snapshot: SnapshotPayload<T> = {
    v: 1,
    collection: params.collection,
    coveredUpToSeq: params.coveredUpToSeq,
    createdAt: new Date().toISOString(),
    records: params.records
  }
  const envelope = encryptAccountSyncEnvelopeV2(
    params.syncKey,
    snapshot,
    {
      accountId: params.accountId,
      collection: params.collection,
      recordId: params.snapshotRecordId,
      baseVersion: 0
    },
    params.keyVersion
  )
  const envelopeBase64 = encodeEnvelopeToBase64(envelope)
  return {
    envelopeBase64,
    sizeBytes: Buffer.byteLength(envelopeBase64, 'utf8')
  }
}

export function decryptSnapshotEnvelope<T = unknown>(params: {
  accountId: string
  collection: string
  snapshotRecordId: string
  envelopeBase64: string
  syncKey: Uint8Array
}): SnapshotPayload<T> {
  const envelope = decodeEnvelopeFromBase64(params.envelopeBase64)
  return decryptAccountSyncEnvelope<SnapshotPayload<T>>(params.syncKey, envelope, {
    accountId: params.accountId,
    collection: params.collection,
    recordId: params.snapshotRecordId,
    baseVersion: 0
  })
}

export async function createAndCommitSnapshot<T = unknown>(params: {
  accountId: string
  collection: string
  snapshotRecordId: string
  coveredUpToSeq: number
  records: Array<{ recordId: string; version: number; payload: T }>
  syncKey: Uint8Array
  keyVersion: number
  transport: SnapshotCompactionTransport
  triggerCompact?: boolean
  pruneTombstones?: boolean
}): Promise<{ snapshot: SnapshotRecord; compact?: CompactResponse }> {
  const { envelopeBase64, sizeBytes } = buildEncryptedSnapshotEnvelope({
    accountId: params.accountId,
    collection: params.collection,
    snapshotRecordId: params.snapshotRecordId,
    coveredUpToSeq: params.coveredUpToSeq,
    records: params.records,
    syncKey: params.syncKey,
    keyVersion: params.keyVersion
  })

  const snapshot = await params.transport.registerSnapshot(
    {
      collection: params.collection,
      snapshotRecordId: params.snapshotRecordId,
      coveredUpToSeq: params.coveredUpToSeq,
      sizeBytes
    },
    envelopeBase64
  )

  if (!params.triggerCompact) {
    return { snapshot }
  }

  const compact = await params.transport.requestCompact({
    collection: params.collection,
    compactBeforeSeq: params.coveredUpToSeq,
    pruneTombstones: params.pruneTombstones ?? false
  })
  return { snapshot, compact }
}

/**
 * Handles `pull` returning `resetRequired: true` by fetching and decrypting the latest
 * encrypted checkpoint snapshot for `collection`, returning restored records and the
 * `resumeFromSeq` cursor for subsequent incremental pulls.
 */
export async function recoverCollectionFromResetRequired<T = unknown>(params: {
  accountId: string
  collection: string
  syncKey: Uint8Array
  transport: SnapshotCompactionTransport
}): Promise<{
  restored: boolean
  resumeFromSeq: number
  records: Array<{ recordId: string; version: number; payload: T }>
}> {
  const latest = await params.transport.getLatestSnapshot(params.collection)
  if (!latest) {
    return { restored: false, resumeFromSeq: 0, records: [] }
  }
  const payload = decryptSnapshotEnvelope<T>({
    accountId: params.accountId,
    collection: params.collection,
    snapshotRecordId: latest.meta.snapshotRecordId,
    envelopeBase64: latest.envelopeBase64,
    syncKey: params.syncKey
  })
  return {
    restored: true,
    resumeFromSeq: latest.meta.coveredUpToSeq,
    records: payload.records
  }
}
