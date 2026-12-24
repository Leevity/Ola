import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { generateAccountSyncKey } from '../../src/main/sync/account-sync-crypto'
import { AccountSyncProvider } from '../../src/main/sync/account-sync-provider'
import {
  BlobHashMismatchError,
  buildBlobChunkAad,
  downloadAndDecryptBlob,
  uploadEncryptedBlob,
  type BlobTransport
} from '../../src/main/sync/encrypted-blob-store'
import {
  createAndCommitSnapshot,
  recoverCollectionFromResetRequired,
  type SnapshotCompactionTransport,
  type SnapshotRecord
} from '../../src/main/sync/snapshot-compaction-client'

const vectorsPath = path.resolve(__dirname, '../../contracts/protocol/test-vectors.json')
const vectors = JSON.parse(fs.readFileSync(vectorsPath, 'utf8'))

describe('WP-ARCH-2 chunked encrypted blobs, checkpoint snapshot compaction & HTTP provider', () => {
  it('matches frozen test-vectors.json blobChunkAadV1 byte-for-byte (DEF-3END-01)', () => {
    const bc = vectors.blobChunkAadV1
    const aad = buildBlobChunkAad(bc.input.index, bc.input.totalBytes)
    expect(aad.toString('utf8')).toBe(bc.utf8)
    expect(aad.toString('hex')).toBe(bc.hex)
    expect(aad.toString('base64')).toBe(bc.base64)
  })

  it('chunks, encrypts, deduplicates, lazily downloads, verifies SHA-256, and reassembles large blobs', async () => {
    const store = new Map<string, Buffer>()
    const transport: BlobTransport = {
      uploadChunk: async (sha256, ciphertext) => {
        const existed = store.has(sha256)
        store.set(sha256, Buffer.from(ciphertext))
        return {
          sha256,
          sizeBytes: ciphertext.length,
          createdAt: '2026-12-24T12:00:00Z',
          deduplicated: existed
        }
      },
      downloadChunk: async (sha256) => {
        const buf = store.get(sha256)
        if (!buf) throw new Error('blob_not_found')
        return Buffer.from(buf)
      }
    }

    // 200 KiB payload with 64 KiB chunk size -> 4 chunks
    const original = randomBytes(200 * 1024)
    const { manifest } = await uploadEncryptedBlob(original, transport, {
      mimeType: 'application/octet-stream',
      chunkSize: 65_536
    })

    expect(manifest.v).toBe(1)
    expect(manifest.totalBytes).toBe(original.length)
    expect(manifest.chunks).toHaveLength(4)
    expect(store.size).toBe(4)

    // Ciphertext stored on server never matches plaintext
    for (const ct of store.values()) {
      expect(ct.equals(original.subarray(0, ct.length))).toBe(false)
    }

    const restored = await downloadAndDecryptBlob(manifest, transport)
    expect(restored.equals(original)).toBe(true)

    // Tamper with one chunk on server -> rejected with BlobHashMismatchError BEFORE decrypt
    const targetSha = manifest.chunks[1].sha256
    const tampered = Buffer.from(store.get(targetSha)!)
    tampered[0] ^= 0xff
    store.set(targetSha, tampered)

    await expect(downloadAndDecryptBlob(manifest, transport)).rejects.toThrow(BlobHashMismatchError)
  })

  it('commits encrypted checkpoint snapshot, triggers compaction, and recovers cleanly on resetRequired', async () => {
    const syncKey = generateAccountSyncKey()
    const snapshots = new Map<string, { meta: SnapshotRecord; envelopeBase64: string }>()

    const transport: SnapshotCompactionTransport = {
      registerSnapshot: async (req, envelopeBase64) => {
        const meta: SnapshotRecord = {
          collection: req.collection,
          snapshotRecordId: req.snapshotRecordId,
          coveredUpToSeq: req.coveredUpToSeq,
          originDeviceId: 'dev-desktop-1',
          sizeBytes: req.sizeBytes,
          createdAt: '2026-12-24T12:00:00Z'
        }
        snapshots.set(req.collection, { meta, envelopeBase64 })
        return meta
      },
      getLatestSnapshot: async (collection) => snapshots.get(collection) ?? null,
      requestCompact: async (req) => ({
        minSeq: req.compactBeforeSeq,
        prunedChanges: 120,
        prunedTombstones: req.pruneTombstones ? 15 : 0,
        safeWatermarkSeq: req.compactBeforeSeq
      })
    }

    const committed = await createAndCommitSnapshot({
      accountId: 'acc-1',
      collection: 'message',
      snapshotRecordId: 'snap-message-seq-500',
      coveredUpToSeq: 500,
      records: [
        { recordId: 'msg-1', version: 3, payload: { text: 'hello' } },
        { recordId: 'msg-2', version: 1, payload: { text: 'world' } }
      ],
      syncKey,
      keyVersion: 2,
      transport,
      triggerCompact: true
    })

    expect(committed.snapshot.coveredUpToSeq).toBe(500)
    expect(committed.compact?.minSeq).toBe(500)
    expect(committed.compact?.prunedChanges).toBe(120)

    const recovered = await recoverCollectionFromResetRequired<{ text: string }>({
      accountId: 'acc-1',
      collection: 'message',
      syncKey,
      transport
    })

    expect(recovered.restored).toBe(true)
    expect(recovered.resumeFromSeq).toBe(500)
    expect(recovered.records).toEqual([
      { recordId: 'msg-1', version: 3, payload: { text: 'hello' } },
      { recordId: 'msg-2', version: 1, payload: { text: 'world' } }
    ])
  })

  it('wires DEF-3END-04 HTTP client methods in AccountSyncProvider for public keys, revoke, blobs, snapshots & compact', async () => {
    const calls: Array<{ method: string; url: string }> = []
    const baseScheme = 'https'
    const provider = new AccountSyncProvider({
      getAuth: async () => ({
        baseUrl: `${baseScheme}://sync.example.test`,
        accessToken: 'acc-jwt-123',
        deviceToken: 'dev-jwt-456',
        accountId: 'acc-1',
        deviceId: 'dev-1'
      }),
      fetchImpl: async (url, init) => {
        calls.push({ method: init?.method ?? 'GET', url })
        if (url.includes('/blobs/') && init?.method === 'GET') {
          return new Response(Buffer.from('encrypted-bytes'), { status: 200 })
        }
        return new Response(
          JSON.stringify({
            ok: true,
            revoked: true,
            deviceId: 'dev-2',
            revokedAt: '2026-12-24T12:00:00Z',
            devices: [],
            snapshots: [],
            sha256: 'a'.repeat(64),
            sizeBytes: 15,
            createdAt: '2026-12-24T12:00:00Z',
            deduplicated: false,
            deleted: true,
            minSeq: 100,
            prunedChanges: 5,
            prunedTombstones: 0
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
    })

    await provider.registerDevicePublicKeys({
      signingPublicKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      encryptionPublicKey: 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB'
    })
    await provider.listDevicePublicKeys()
    await provider.revokeDevice('dev-2', 'lost')
    await provider.uploadBlobChunk('a'.repeat(64), Buffer.from('encrypted-bytes'))
    const downloaded = await provider.downloadBlobChunk('a'.repeat(64))
    expect(downloaded.toString('utf8')).toBe('encrypted-bytes')
    await provider.deleteBlobChunk('a'.repeat(64))
    await provider.registerSnapshot({
      collection: 'message',
      snapshotRecordId: 'snap-1',
      coveredUpToSeq: 100
    })
    await provider.listSnapshots('message')
    await provider.compactSyncLog({ collection: 'message', compactBeforeSeq: 100 })

    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      'POST /api/sync/v1/devices/public-keys',
      'GET /api/sync/v1/devices/public-keys',
      'POST /api/sync/v1/devices/dev-2/revoke',
      `POST /api/sync/v1/blobs/${'a'.repeat(64)}`,
      `GET /api/sync/v1/blobs/${'a'.repeat(64)}`,
      `DELETE /api/sync/v1/blobs/${'a'.repeat(64)}`,
      'POST /api/sync/v1/snapshots',
      'GET /api/sync/v1/snapshots',
      'POST /api/sync/v1/compact'
    ])
  })
})
