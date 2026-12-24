/**
 * WP-ARCH-2: Client-Side Chunked Encrypted Blob Store (Zero Electron imports).
 * Aligned with `contracts/protocol/blobs-and-snapshots.schema.json`.
 *
 * Security guarantees:
 * - Each blob gets a fresh random 32-byte `objectKey` (AES-256-GCM).
 * - Plaintext is split into chunks <= 4 MiB; each chunk is encrypted with a unique 12-byte nonce
 *   and AAD binding chunk index and plaintext length.
 * - Chunks are content-addressed by lowercase hex SHA-256 of CIPHERTEXT bytes only.
 * - The `EncryptedBlobManifest` (including `objectKey`, `mimeType`, chunk list) is stored ONLY
 *   inside an E2EE sync record envelope; Ola-admin never sees plaintext or object keys.
 * - Lazy download verifies ciphertext SHA-256 BEFORE decryption.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { BLOB_MAX_CHUNK_BYTES } from '../../shared/protocol/frozen-protocol'

const OBJECT_KEY_BYTES = 32
const NONCE_BYTES = 12
const TAG_BYTES = 16
const MIN_CHUNK_BYTES = 65_536
const DEFAULT_CHUNK_BYTES = 1_048_576 // 1 MiB plaintext chunk (ciphertext + 16B tag <= 4 MiB)

export interface EncryptedBlobChunkDescriptor {
  index: number
  sha256: string
  sizeBytes: number
  nonce: string
}

export interface EncryptedBlobManifest {
  v: 1
  mimeType?: string
  totalBytes: number
  chunkSize: number
  objectKey: string
  chunks: EncryptedBlobChunkDescriptor[]
}

export interface EncryptedChunkBlob {
  index: number
  sha256: string
  ciphertext: Buffer
}

export interface BlobUploadResponse {
  sha256: string
  sizeBytes: number
  createdAt: string
  deduplicated: boolean
}

export interface BlobTransport {
  uploadChunk(sha256: string, ciphertext: Buffer): Promise<BlobUploadResponse>
  downloadChunk(sha256: string): Promise<Buffer>
}

export class BlobHashMismatchError extends Error {
  readonly code = 'BLOB_HASH_MISMATCH'

  constructor(expectedSha256: string, actualSha256: string) {
    super(`Blob chunk SHA-256 mismatch: expected ${expectedSha256}, got ${actualSha256}`)
    this.name = 'BlobHashMismatchError'
  }
}

function sha256Hex(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

export function buildBlobChunkAad(index: number, totalBytes: number): Buffer {
  return Buffer.from(`ola-blob-chunk-v1|${index}|${totalBytes}`, 'utf8')
}

export function encryptAndChunkBlob(
  plaintext: Uint8Array,
  options?: { mimeType?: string; chunkSize?: number }
): { manifest: EncryptedBlobManifest; encryptedChunks: EncryptedChunkBlob[] } {
  if (plaintext.length === 0) {
    throw new Error('Cannot encrypt empty blob (totalBytes must be >= 1)')
  }
  const chunkSize = options?.chunkSize ?? DEFAULT_CHUNK_BYTES
  if (
    !Number.isInteger(chunkSize) ||
    chunkSize < MIN_CHUNK_BYTES ||
    chunkSize + TAG_BYTES > BLOB_MAX_CHUNK_BYTES
  ) {
    throw new Error(
      `chunkSize must be between ${MIN_CHUNK_BYTES} and ${BLOB_MAX_CHUNK_BYTES - TAG_BYTES} bytes`
    )
  }

  const objectKey = randomBytes(OBJECT_KEY_BYTES)
  const chunks: EncryptedBlobChunkDescriptor[] = []
  const encryptedChunks: EncryptedChunkBlob[] = []

  let index = 0
  for (let offset = 0; offset < plaintext.length; offset += chunkSize) {
    const slice = plaintext.subarray(offset, Math.min(offset + chunkSize, plaintext.length))
    const nonce = randomBytes(NONCE_BYTES)
    const cipher = createCipheriv('aes-256-gcm', objectKey, nonce, { authTagLength: TAG_BYTES })
    cipher.setAAD(buildBlobChunkAad(index, plaintext.length))
    const ciphertext = Buffer.concat([cipher.update(slice), cipher.final(), cipher.getAuthTag()])
    const hash = sha256Hex(ciphertext)

    chunks.push({
      index,
      sha256: hash,
      sizeBytes: ciphertext.length,
      nonce: nonce.toString('base64')
    })
    encryptedChunks.push({
      index,
      sha256: hash,
      ciphertext
    })
    index += 1
  }

  const manifest: EncryptedBlobManifest = {
    v: 1,
    ...(options?.mimeType ? { mimeType: options.mimeType } : {}),
    totalBytes: plaintext.length,
    chunkSize,
    objectKey: objectKey.toString('base64'),
    chunks
  }

  return { manifest, encryptedChunks }
}

export async function uploadEncryptedBlob(
  plaintext: Uint8Array,
  transport: BlobTransport,
  options?: { mimeType?: string; chunkSize?: number }
): Promise<{ manifest: EncryptedBlobManifest; deduplicatedChunks: number }> {
  const { manifest, encryptedChunks } = encryptAndChunkBlob(plaintext, options)
  let deduplicatedChunks = 0

  for (const chunk of encryptedChunks) {
    const res = await transport.uploadChunk(chunk.sha256, chunk.ciphertext)
    if (res.sha256 !== chunk.sha256) {
      throw new BlobHashMismatchError(chunk.sha256, res.sha256)
    }
    if (res.deduplicated) deduplicatedChunks += 1
  }

  return { manifest, deduplicatedChunks }
}

/**
 * Lazily downloads every chunk referenced by `manifest`, verifies ciphertext SHA-256
 * BEFORE decryption, decrypts each chunk with `manifest.objectKey`, and reassembles plaintext.
 */
export async function downloadAndDecryptBlob(
  manifest: EncryptedBlobManifest,
  transport: BlobTransport
): Promise<Buffer> {
  if (manifest.v !== 1 || !Array.isArray(manifest.chunks) || manifest.chunks.length === 0) {
    throw new Error('Malformed encrypted blob manifest')
  }
  const objectKey = Buffer.from(manifest.objectKey, 'base64')
  if (objectKey.length !== OBJECT_KEY_BYTES) {
    throw new Error('Invalid blob objectKey length')
  }

  const sortedChunks = [...manifest.chunks].sort((a, b) => a.index - b.index)
  const plaintextParts: Buffer[] = []

  for (let i = 0; i < sortedChunks.length; i += 1) {
    const desc = sortedChunks[i]
    if (desc.index !== i) {
      throw new Error(`Missing or out-of-order blob chunk index ${i}`)
    }
    const rawCiphertext = await transport.downloadChunk(desc.sha256)
    const actualHash = sha256Hex(rawCiphertext)
    if (actualHash !== desc.sha256) {
      throw new BlobHashMismatchError(desc.sha256, actualHash)
    }
    if (rawCiphertext.length < TAG_BYTES) {
      throw new Error('Truncated encrypted blob chunk')
    }
    const nonce = Buffer.from(desc.nonce, 'base64')
    if (nonce.length !== NONCE_BYTES) {
      throw new Error('Invalid blob chunk nonce length')
    }
    const ct = rawCiphertext.subarray(0, rawCiphertext.length - TAG_BYTES)
    const tag = rawCiphertext.subarray(rawCiphertext.length - TAG_BYTES)
    const decipher = createDecipheriv('aes-256-gcm', objectKey, nonce, { authTagLength: TAG_BYTES })
    decipher.setAAD(buildBlobChunkAad(desc.index, manifest.totalBytes))
    decipher.setAuthTag(tag)
    plaintextParts.push(Buffer.concat([decipher.update(ct), decipher.final()]))
  }

  const assembled = Buffer.concat(plaintextParts)
  if (assembled.length !== manifest.totalBytes) {
    throw new Error(
      `Reassembled blob size mismatch: expected ${manifest.totalBytes}, got ${assembled.length}`
    )
  }
  return assembled
}
