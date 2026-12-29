import {
  createCipheriv,
  createDecipheriv,
  createECDH,
  hkdfSync,
  pbkdf2Sync,
  randomBytes
} from 'node:crypto'
import {
  AES_GCM_NONCE_LENGTH,
  AES_GCM_TAG_LENGTH,
  SecureRecordCipher
} from '../remote/e2e/secure-record'
import { SYNC_AAD_V2_PREFIX } from '../../shared/protocol/frozen-protocol'

export const ACCOUNT_SYNC_ENVELOPE_VERSION = 1
export const ACCOUNT_SYNC_ENVELOPE_V2 = 2
export const ACCOUNT_SYNC_ALG = 'A256GCM'
export const ACCOUNT_SYNC_KEY_BYTES = 32
const PBKDF2_ITERATIONS = 210_000
const PBKDF2_SALT_BYTES = 16

export interface AccountSyncEnvelopeV1 {
  v: 1
  alg: 'A256GCM'
  keyVersion: number
  nonce: string
  ciphertext: string
}

export interface AccountSyncEnvelopeV2 {
  v: 2
  alg: 'A256GCM'
  keyVersion: number
  nonce: string
  ciphertext: string
}

export type AccountSyncEnvelope = AccountSyncEnvelopeV1 | AccountSyncEnvelopeV2

export interface AccountSyncAadContext {
  accountId: string
  collection: string
  recordId: string
  baseVersion: number
}

export interface AccountSyncAadV2Context extends AccountSyncAadContext {
  keyVersion: number
  nonce: string
}

export interface WrappedAccountSyncKey {
  v: 1
  scheme: 'passphrase-pbkdf2-a256gcm' | 'p256-ecdh-hkdf-a256gcm'
  keyVersion: number
  salt?: string
  ephemeralPublicPoint?: string
  nonce: string
  ciphertext: string
}

export function generateAccountSyncKey(): Buffer {
  return randomBytes(ACCOUNT_SYNC_KEY_BYTES)
}

export function buildAccountSyncAad(ctx: AccountSyncAadContext): Buffer {
  return Buffer.from(
    `${ctx.accountId}|${ctx.collection}|${ctx.recordId}|${ctx.baseVersion}`,
    'utf8'
  )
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
 * Canonical length-prefixed AAD v2 per `contracts/protocol/sync-envelope.schema.json`:
 * `uint32_be(len("ola-sync-aad-v2")) || utf8("ola-sync-aad-v2") || concat_i(uint32_be(len(field_i)) || utf8(field_i))`
 * Field order: accountId, collection, recordId, baseVersion, keyVersion, nonce (canonical base64).
 */
export function buildAccountSyncAadV2(ctx: AccountSyncAadV2Context): Buffer {
  if (!Number.isInteger(ctx.baseVersion) || ctx.baseVersion < 0) {
    throw new Error('AAD v2 baseVersion must be a non-negative integer')
  }
  if (!Number.isInteger(ctx.keyVersion) || ctx.keyVersion < 1) {
    throw new Error('AAD v2 keyVersion must be a positive integer')
  }
  const nonceBytes = Buffer.from(ctx.nonce, 'base64')
  if (nonceBytes.length !== AES_GCM_NONCE_LENGTH || nonceBytes.toString('base64') !== ctx.nonce) {
    throw new Error('AAD v2 nonce must be canonical RFC 4648 base64 of 12 bytes')
  }
  return encodeLengthPrefixedParts([
    SYNC_AAD_V2_PREFIX,
    ctx.accountId,
    ctx.collection,
    ctx.recordId,
    String(ctx.baseVersion),
    String(ctx.keyVersion),
    ctx.nonce
  ])
}

function assertValidKey(key: Uint8Array): void {
  if (key.length !== ACCOUNT_SYNC_KEY_BYTES) {
    throw new Error(`Account sync key must be ${ACCOUNT_SYNC_KEY_BYTES} bytes`)
  }
}

/**
 * Encrypts a record payload into the v1 E2EE envelope format:
 * `{ v: 1, alg: 'A256GCM', keyVersion, nonce (12B b64), ciphertext (ct+16B tag b64) }`.
 */
export function encryptAccountSyncEnvelope(
  key: Uint8Array,
  plaintextJson: unknown,
  ctx: AccountSyncAadContext,
  keyVersion = 1,
  nonceOverride?: Uint8Array
): AccountSyncEnvelopeV1 {
  assertValidKey(key)
  const nonce = nonceOverride ? Buffer.from(nonceOverride) : randomBytes(AES_GCM_NONCE_LENGTH)
  if (nonce.length !== AES_GCM_NONCE_LENGTH) {
    throw new Error(`AES-256-GCM nonce must be ${AES_GCM_NONCE_LENGTH} bytes`)
  }
  const aad = buildAccountSyncAad(ctx)
  const plaintext = Buffer.from(JSON.stringify(plaintextJson), 'utf8')
  const cipher = createCipheriv('aes-256-gcm', key, nonce, {
    authTagLength: AES_GCM_TAG_LENGTH
  })
  cipher.setAAD(aad)
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const tag = cipher.getAuthTag()
  return {
    v: ACCOUNT_SYNC_ENVELOPE_VERSION,
    alg: ACCOUNT_SYNC_ALG,
    keyVersion,
    nonce: nonce.toString('base64'),
    ciphertext: Buffer.concat([encrypted, tag]).toString('base64')
  }
}

/**
 * Encrypts a record payload into the hardened v2 E2EE envelope format with canonical
 * length-prefixed AAD binding accountId, collection, recordId, baseVersion, keyVersion, and nonce.
 */
export function encryptAccountSyncEnvelopeV2(
  key: Uint8Array,
  plaintextJson: unknown,
  ctx: AccountSyncAadContext,
  keyVersion = 1,
  nonceOverride?: Uint8Array
): AccountSyncEnvelopeV2 {
  assertValidKey(key)
  if (!Number.isInteger(keyVersion) || keyVersion < 1) {
    throw new Error('Envelope v2 keyVersion must be a positive integer')
  }
  const nonce = nonceOverride ? Buffer.from(nonceOverride) : randomBytes(AES_GCM_NONCE_LENGTH)
  if (nonce.length !== AES_GCM_NONCE_LENGTH) {
    throw new Error(`AES-256-GCM nonce must be ${AES_GCM_NONCE_LENGTH} bytes`)
  }
  const nonceB64 = nonce.toString('base64')
  const aad = buildAccountSyncAadV2({
    ...ctx,
    keyVersion,
    nonce: nonceB64
  })
  const plaintext = Buffer.from(JSON.stringify(plaintextJson), 'utf8')
  const cipher = createCipheriv('aes-256-gcm', key, nonce, {
    authTagLength: AES_GCM_TAG_LENGTH
  })
  cipher.setAAD(aad)
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const tag = cipher.getAuthTag()
  return {
    v: ACCOUNT_SYNC_ENVELOPE_V2,
    alg: ACCOUNT_SYNC_ALG,
    keyVersion,
    nonce: nonceB64,
    ciphertext: Buffer.concat([encrypted, tag]).toString('base64')
  }
}

export function encryptAccountSyncEnvelopeWithVersion(
  key: Uint8Array,
  plaintextJson: unknown,
  ctx: AccountSyncAadContext,
  keyVersion = 1,
  envelopeVersion: 1 | 2 = ACCOUNT_SYNC_ENVELOPE_V2,
  nonceOverride?: Uint8Array
): AccountSyncEnvelope {
  if (envelopeVersion === 1) {
    return encryptAccountSyncEnvelope(key, plaintextJson, ctx, keyVersion, nonceOverride)
  }
  return encryptAccountSyncEnvelopeV2(key, plaintextJson, ctx, keyVersion, nonceOverride)
}

/**
 * Decrypts both v1 (legacy transition) and v2 (hardened canonical AAD) envelopes.
 */
export function decryptAccountSyncEnvelope<T = unknown>(
  key: Uint8Array,
  envelope: AccountSyncEnvelope,
  ctx: AccountSyncAadContext
): T {
  assertValidKey(key)
  if (
    (envelope.v !== ACCOUNT_SYNC_ENVELOPE_VERSION && envelope.v !== ACCOUNT_SYNC_ENVELOPE_V2) ||
    envelope.alg !== ACCOUNT_SYNC_ALG
  ) {
    throw new Error(
      `Unsupported sync envelope version/algorithm: v=${envelope.v} alg=${envelope.alg}`
    )
  }
  const nonce = Buffer.from(envelope.nonce, 'base64')
  if (nonce.length !== AES_GCM_NONCE_LENGTH) {
    throw new Error('Invalid sync envelope nonce length')
  }
  const combined = Buffer.from(envelope.ciphertext, 'base64')
  if (combined.length < AES_GCM_TAG_LENGTH) {
    throw new Error('Invalid sync envelope ciphertext length')
  }
  const ciphertext = combined.subarray(0, combined.length - AES_GCM_TAG_LENGTH)
  const tag = combined.subarray(combined.length - AES_GCM_TAG_LENGTH)
  const aad =
    envelope.v === ACCOUNT_SYNC_ENVELOPE_V2
      ? buildAccountSyncAadV2({
          ...ctx,
          keyVersion: envelope.keyVersion,
          nonce: envelope.nonce
        })
      : buildAccountSyncAad(ctx)
  const decipher = createDecipheriv('aes-256-gcm', key, nonce, {
    authTagLength: AES_GCM_TAG_LENGTH
  })
  decipher.setAAD(aad)
  decipher.setAuthTag(tag)
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()])
  return JSON.parse(plaintext.toString('utf8')) as T
}

export function encodeEnvelopeToBase64(envelope: AccountSyncEnvelope): string {
  return Buffer.from(JSON.stringify(envelope), 'utf8').toString('base64')
}

export function decodeEnvelopeFromBase64(encoded: string): AccountSyncEnvelope {
  const parsed = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')) as AccountSyncEnvelope
  if (
    !parsed ||
    (parsed.v !== ACCOUNT_SYNC_ENVELOPE_VERSION && parsed.v !== ACCOUNT_SYNC_ENVELOPE_V2) ||
    parsed.alg !== ACCOUNT_SYNC_ALG ||
    !Number.isInteger(parsed.keyVersion) ||
    parsed.keyVersion < 1 ||
    typeof parsed.nonce !== 'string' ||
    typeof parsed.ciphertext !== 'string'
  ) {
    throw new Error('Malformed base64 sync envelope')
  }
  return parsed
}

/**
 * Wraps an Account Sync Key (ASK) with a user recovery passphrase using
 * PBKDF2-SHA256 + SecureRecordCipher (AES-256-GCM).
 */
export function wrapAccountSyncKeyWithPassphrase(
  ask: Uint8Array,
  passphrase: string,
  keyVersion = 1
): WrappedAccountSyncKey {
  assertValidKey(ask)
  if (!passphrase || passphrase.length < 8) {
    throw new Error('Recovery passphrase must be at least 8 characters')
  }
  const salt = randomBytes(PBKDF2_SALT_BYTES)
  const kek = pbkdf2Sync(passphrase, salt, PBKDF2_ITERATIONS, ACCOUNT_SYNC_KEY_BYTES, 'sha256')
  const cipher = new SecureRecordCipher(kek)
  const sealed = cipher.seal(ask, Buffer.from(`ola-ask-passphrase-v1:${keyVersion}`, 'utf8'))
  cipher.close()
  return {
    v: 1,
    scheme: 'passphrase-pbkdf2-a256gcm',
    keyVersion,
    salt: salt.toString('base64'),
    nonce: Buffer.alloc(AES_GCM_NONCE_LENGTH).toString('base64'),
    ciphertext: sealed.toString('base64')
  }
}

export function unwrapAccountSyncKeyWithPassphrase(
  wrapped: WrappedAccountSyncKey,
  passphrase: string
): Buffer {
  if (wrapped.scheme !== 'passphrase-pbkdf2-a256gcm' || !wrapped.salt) {
    throw new Error('Invalid passphrase-wrapped ASK payload')
  }
  const salt = Buffer.from(wrapped.salt, 'base64')
  const kek = pbkdf2Sync(passphrase, salt, PBKDF2_ITERATIONS, ACCOUNT_SYNC_KEY_BYTES, 'sha256')
  const cipher = new SecureRecordCipher(kek)
  try {
    return cipher.open(
      Buffer.from(wrapped.ciphertext, 'base64'),
      Buffer.from(`ola-ask-passphrase-v1:${wrapped.keyVersion}`, 'utf8')
    )
  } finally {
    cipher.close()
  }
}

/**
 * Wraps an ASK for a recipient device's P-256 uncompressed public point using
 * ephemeral ECDH + HKDF-SHA256 + SecureRecordCipher.
 */
export function wrapAccountSyncKeyForDevice(
  ask: Uint8Array,
  recipientPublicPoint: Uint8Array,
  keyVersion = 1
): WrappedAccountSyncKey {
  assertValidKey(ask)
  const ecdh = createECDH('prime256v1')
  ecdh.generateKeys()
  const sharedSecret = ecdh.computeSecret(recipientPublicPoint)
  const ephemeralPublicPoint = ecdh.getPublicKey()
  const kek = Buffer.from(
    hkdfSync(
      'sha256',
      sharedSecret,
      ephemeralPublicPoint,
      Buffer.from(`ola-ask-device-v1:${keyVersion}`, 'utf8'),
      ACCOUNT_SYNC_KEY_BYTES
    )
  )
  const cipher = new SecureRecordCipher(kek)
  const sealed = cipher.seal(ask, Buffer.from(`ola-ask-device-v1:${keyVersion}`, 'utf8'))
  cipher.close()
  return {
    v: 1,
    scheme: 'p256-ecdh-hkdf-a256gcm',
    keyVersion,
    ephemeralPublicPoint: ephemeralPublicPoint.toString('base64'),
    nonce: Buffer.alloc(AES_GCM_NONCE_LENGTH).toString('base64'),
    ciphertext: sealed.toString('base64')
  }
}

export function unwrapAccountSyncKeyForDevice(
  wrapped: WrappedAccountSyncKey,
  recipientPrivateScalar: Uint8Array
): Buffer {
  if (wrapped.scheme !== 'p256-ecdh-hkdf-a256gcm' || !wrapped.ephemeralPublicPoint) {
    throw new Error('Invalid device-wrapped ASK payload')
  }
  const ecdh = createECDH('prime256v1')
  ecdh.setPrivateKey(recipientPrivateScalar)
  const ephemeralPublicPoint = Buffer.from(wrapped.ephemeralPublicPoint, 'base64')
  const sharedSecret = ecdh.computeSecret(ephemeralPublicPoint)
  const kek = Buffer.from(
    hkdfSync(
      'sha256',
      sharedSecret,
      ephemeralPublicPoint,
      Buffer.from(`ola-ask-device-v1:${wrapped.keyVersion}`, 'utf8'),
      ACCOUNT_SYNC_KEY_BYTES
    )
  )
  const cipher = new SecureRecordCipher(kek)
  try {
    return cipher.open(
      Buffer.from(wrapped.ciphertext, 'base64'),
      Buffer.from(`ola-ask-device-v1:${wrapped.keyVersion}`, 'utf8')
    )
  } finally {
    cipher.close()
  }
}
