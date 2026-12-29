/**
 * WP-SEC-2: Mesh Subtask Ed25519 Command Signing, Verification & Nonce Anti-Replay Cache.
 * Aligned strictly with `contracts/protocol/leases-and-subtask.schema.json` and `test-vectors.json`.
 * Zero Electron imports.
 */
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  randomBytes,
  sign,
  verify
} from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  SUBTASK_SIGNATURE_V1_PREFIX,
  type SubtaskCommandErrorCode
} from '../../shared/protocol/frozen-protocol'
import type { FencingTermStore } from './fencing-term-store'

export const DEFAULT_SUBTASK_CLOCK_SKEW_MS = 5 * 60 * 1000 // ±5 minutes
export const DEFAULT_NONCE_TTL_MS = 10 * 60 * 1000 // 10 minutes
export const DEFAULT_NONCE_MAX_ENTRIES = 10_000

// Ed25519 SPKI DER prefix (12 bytes) before 32-byte raw public key.
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')

export interface UnsignedSubtaskEnvelope {
  jobId: string
  subtaskId: string
  issuerDeviceId: string
  issuedAt: string
  nonce: string
  fencingTerm: number
  workspaceHash: string
  payload: string
}

export interface SignedSubtaskEnvelope extends UnsignedSubtaskEnvelope {
  signature: string
}

export interface IssuerDeviceKeyInfo {
  deviceId: string
  /** Unpadded base64url of raw 32-byte Ed25519 public key */
  signingPublicKey: string
  status: 'active' | 'revoked'
}

export type SubtaskVerifyResult =
  | {
      ok: true
      envelope: SignedSubtaskEnvelope
    }
  | {
      ok: false
      code: SubtaskCommandErrorCode
      message: string
    }

function encodeLengthPrefixedParts(parts: readonly string[]): Buffer {
  const chunks: Buffer[] = []
  for (const part of parts) {
    const bytes = Buffer.from(part, 'utf8')
    const len = Buffer.allocUnsafe(4)
    len.writeUInt32BE(bytes.length, 0)
    chunks.push(len, bytes)
  }
  return Buffer.concat(chunks)
}

/**
 * Computes the canonical SHA-256 signing digest per `contracts/protocol/leases-and-subtask.schema.json`:
 * `sha256(uint32_be(len("ola-subtask-sig-v1")) || utf8("ola-subtask-sig-v1") || concat_i(uint32_be(len(field_i)) || utf8(field_i)))`
 */
export function computeSubtaskSigningDigest(input: UnsignedSubtaskEnvelope): Buffer {
  const encoded = encodeLengthPrefixedParts([
    SUBTASK_SIGNATURE_V1_PREFIX,
    input.jobId,
    input.subtaskId,
    input.issuerDeviceId,
    input.issuedAt,
    input.nonce,
    String(input.fencingTerm),
    input.workspaceHash,
    input.payload
  ])
  return createHash('sha256').update(encoded).digest()
}

export function generateSubtaskNonce(bytes = 24): string {
  return randomBytes(bytes).toString('base64url')
}

export function signSubtaskEnvelope(
  unsigned: UnsignedSubtaskEnvelope,
  signingPrivateKeyPkcs8B64Url: string
): SignedSubtaskEnvelope {
  const digest = computeSubtaskSigningDigest(unsigned)
  const privKey = createPrivateKey({
    key: Buffer.from(signingPrivateKeyPkcs8B64Url, 'base64url'),
    format: 'der',
    type: 'pkcs8'
  })
  const signature = sign(null, digest, privKey).toString('base64url')
  return {
    ...unsigned,
    signature
  }
}

export class SubtaskNonceReplayCache {
  private readonly maxEntries: number
  private readonly ttlMs: number
  private readonly persistPath?: string
  private readonly seen = new Map<string, number>()

  constructor(options?: { maxEntries?: number; ttlMs?: number; persistPath?: string }) {
    this.maxEntries = options?.maxEntries ?? DEFAULT_NONCE_MAX_ENTRIES
    this.ttlMs = options?.ttlMs ?? DEFAULT_NONCE_TTL_MS
    this.persistPath = options?.persistPath
    this.load()
  }

  private cacheKey(issuerDeviceId: string, nonce: string): string {
    return `${issuerDeviceId}\0${nonce}`
  }

  private prune(now: number): void {
    for (const [key, expiresAt] of this.seen.entries()) {
      if (expiresAt <= now) {
        this.seen.delete(key)
      }
    }
    while (this.seen.size > this.maxEntries) {
      const oldestKey = this.seen.keys().next().value
      if (oldestKey === undefined) break
      this.seen.delete(oldestKey)
    }
  }

  private load(): void {
    if (!this.persistPath || !fs.existsSync(this.persistPath)) return
    try {
      const raw = JSON.parse(fs.readFileSync(this.persistPath, 'utf8')) as Record<string, number>
      const now = Date.now()
      for (const [k, exp] of Object.entries(raw)) {
        if (typeof exp === 'number' && exp > now) {
          this.seen.set(k, exp)
        }
      }
    } catch {
      // Ignore corrupt replay cache.
    }
  }

  private save(): void {
    if (!this.persistPath) return
    const dir = path.dirname(this.persistPath)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const obj: Record<string, number> = {}
    for (const [k, v] of this.seen.entries()) {
      obj[k] = v
    }
    const tmpPath = `${this.persistPath}.${process.pid}.${Date.now()}.tmp`
    fs.writeFileSync(tmpPath, JSON.stringify(obj), { encoding: 'utf8', mode: 0o600 })
    fs.renameSync(tmpPath, this.persistPath)
  }

  has(issuerDeviceId: string, nonce: string, now = Date.now()): boolean {
    this.prune(now)
    const exp = this.seen.get(this.cacheKey(issuerDeviceId, nonce))
    return typeof exp === 'number' && exp > now
  }

  record(issuerDeviceId: string, nonce: string, now = Date.now()): void {
    this.prune(now)
    const key = this.cacheKey(issuerDeviceId, nonce)
    this.seen.delete(key)
    this.seen.set(key, now + this.ttlMs)
    this.prune(now)
    this.save()
  }
}

export interface VerifySubtaskEnvelopeOptions {
  resolveIssuerKey: (deviceId: string) => IssuerDeviceKeyInfo | null
  nonceCache: SubtaskNonceReplayCache
  fencingTermStore?: FencingTermStore
  nowMs?: number
  maxClockSkewMs?: number
}

export function verifySubtaskEnvelope(
  rawEnvelope: Partial<SignedSubtaskEnvelope> | null | undefined,
  options: VerifySubtaskEnvelopeOptions
): SubtaskVerifyResult {
  if (!rawEnvelope || typeof rawEnvelope !== 'object') {
    return { ok: false, code: 'UNSIGNED_COMMAND', message: 'Missing subtask command envelope' }
  }

  const {
    jobId,
    subtaskId,
    issuerDeviceId,
    issuedAt,
    nonce,
    fencingTerm,
    workspaceHash,
    payload,
    signature
  } = rawEnvelope

  if (
    typeof signature !== 'string' ||
    !signature.trim() ||
    typeof jobId !== 'string' ||
    !jobId.trim() ||
    typeof subtaskId !== 'string' ||
    !subtaskId.trim() ||
    typeof issuerDeviceId !== 'string' ||
    !issuerDeviceId.trim() ||
    typeof issuedAt !== 'string' ||
    !issuedAt.trim() ||
    typeof nonce !== 'string' ||
    nonce.length < 16 ||
    !Number.isInteger(fencingTerm) ||
    typeof workspaceHash !== 'string' ||
    !/^[0-9a-f]{64}$/.test(workspaceHash) ||
    typeof payload !== 'string' ||
    !payload.trim()
  ) {
    return {
      ok: false,
      code: 'UNSIGNED_COMMAND',
      message: 'Subtask command is missing required signature or envelope fields'
    }
  }

  const nowMs = options.nowMs ?? Date.now()
  const maxSkew = options.maxClockSkewMs ?? DEFAULT_SUBTASK_CLOCK_SKEW_MS
  const issuedMs = Date.parse(issuedAt)
  if (!Number.isFinite(issuedMs) || Math.abs(nowMs - issuedMs) > maxSkew) {
    return {
      ok: false,
      code: 'COMMAND_EXPIRED',
      message: `Subtask command issuedAt=${issuedAt} is outside the allowed ±${Math.round(maxSkew / 1000)}s window`
    }
  }

  const issuer = options.resolveIssuerKey(issuerDeviceId)
  if (!issuer) {
    return {
      ok: false,
      code: 'INVALID_SIGNATURE',
      message: `Unknown issuer device ${issuerDeviceId}`
    }
  }
  if (issuer.status === 'revoked') {
    return {
      ok: false,
      code: 'ISSUER_DEVICE_REVOKED',
      message: `Issuer device ${issuerDeviceId} has been revoked`
    }
  }

  let sigValid = false
  try {
    const rawPub = Buffer.from(issuer.signingPublicKey, 'base64url')
    if (rawPub.length === 32) {
      const pubKey = createPublicKey({
        key: Buffer.concat([ED25519_SPKI_PREFIX, rawPub]),
        format: 'der',
        type: 'spki'
      })
      const digest = computeSubtaskSigningDigest({
        jobId,
        subtaskId,
        issuerDeviceId,
        issuedAt,
        nonce,
        fencingTerm: fencingTerm as number,
        workspaceHash,
        payload
      })
      sigValid = verify(null, digest, pubKey, Buffer.from(signature, 'base64url'))
    }
  } catch {
    sigValid = false
  }

  if (!sigValid) {
    return {
      ok: false,
      code: 'INVALID_SIGNATURE',
      message: 'Ed25519 signature verification failed for subtask command'
    }
  }

  if (options.nonceCache.has(issuerDeviceId, nonce, nowMs)) {
    return {
      ok: false,
      code: 'COMMAND_REPLAYED',
      message: `Subtask command nonce already consumed for issuer ${issuerDeviceId}`
    }
  }

  if (options.fencingTermStore) {
    const termRes = options.fencingTermStore.checkAndAdvanceTerm(jobId, fencingTerm as number)
    if (!termRes.ok) {
      return {
        ok: false,
        code: termRes.code,
        message: termRes.message
      }
    }
  }

  // Record nonce ONLY after signature and term verification succeeded
  options.nonceCache.record(issuerDeviceId, nonce, nowMs)

  return {
    ok: true,
    envelope: {
      jobId,
      subtaskId,
      issuerDeviceId,
      issuedAt,
      nonce,
      fencingTerm: fencingTerm as number,
      workspaceHash,
      payload,
      signature
    }
  }
}
