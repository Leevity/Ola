/**
 * WP-SEC-1: Hierarchical E2EE Key Management (Electron-free, shared by desktop & ola-node).
 *
 * Cross-platform frozen wire formats (`contracts/protocol/test-vectors.json`):
 * - DEK derivation: HKDF-SHA256(ikm=ark, salt="ola-ark-hkdf-v2", info="ola-dek-v2|${collection}|${keyVersion}", len=32)
 * - X25519 key wrap: Base64(ephPub32 || nonce12 || ct || tag16) with
 *     salt="ola-x25519-wrap-v2", info=AAD="ola-wrap-v2|${recipientDeviceId}|${keyVersion}|${keyScope}"
 * - Recovery code: CrockfordBase32(ARK(32B) || SHA256(ARK)[0..2]) formatted in 5-char groups
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  pbkdf2Sync,
  randomBytes
} from 'node:crypto'
import type { ProtocolKeyEnvelopeScope } from '../../shared/protocol/frozen-protocol'

const KEY_BYTES = 32
const NONCE_BYTES = 12
const TAG_BYTES = 16
const RECOVERY_SALT_BYTES = 16
const RECOVERY_PBKDF2_ITERATIONS = 210_000

export const DEK_HKDF_SALT = 'ola-ark-hkdf-v2'
export const X25519_WRAP_HKDF_SALT = 'ola-x25519-wrap-v2'
export const CROCKFORD_BASE32_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

// X25519 SPKI DER header (12 bytes) and PKCS8 DER header (16 bytes) for 32-byte raw keys.
const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex')
const X25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex')

export interface DeviceCryptoIdentity {
  /** Unpadded base64url of raw 32-byte Ed25519 public key (per device-keys-auth.schema.json) */
  signingPublicKey: string
  /** Unpadded base64url of PKCS8 DER Ed25519 private key */
  signingPrivateKey: string
  /** Unpadded base64url of raw 32-byte X25519 public key (per device-keys-auth.schema.json) */
  encryptionPublicKey: string
  /** Unpadded base64url of PKCS8 DER X25519 private key */
  encryptionPrivateKey: string
}

export interface RecoveryWrappedArk {
  v: 2
  alg: 'PBKDF2-SHA256-A256GCM'
  salt: string
  nonce: string
  ciphertext: string
}

export interface ActiveDevicePublicKey {
  deviceId: string
  encryptionPublicKey: string
  status: 'active' | 'revoked'
}

export interface WrappedDeviceKeyEnvelopePayload {
  recipientDeviceId: string
  keyVersion: number
  wrappedKey: string
  alg: 'X25519-HKDF-A256GCM'
  keyScope: ProtocolKeyEnvelopeScope
}

export interface DekRotationResult {
  nextKeyVersion: number
  newDek: Buffer
  wrappedEnvelopes: WrappedDeviceKeyEnvelopePayload[]
  excludedDeviceIds: string[]
}

export function generateDeviceCryptoIdentity(): DeviceCryptoIdentity {
  const ed = generateKeyPairSync('ed25519')
  const edSpki = ed.publicKey.export({ type: 'spki', format: 'der' })
  const edRawPub = edSpki.subarray(edSpki.length - 32).toString('base64url')
  const edPriv = ed.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url')

  const x = generateKeyPairSync('x25519')
  const xSpki = x.publicKey.export({ type: 'spki', format: 'der' })
  const xRawPub = xSpki.subarray(xSpki.length - 32).toString('base64url')
  const xPriv = x.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url')

  return {
    signingPublicKey: edRawPub,
    signingPrivateKey: edPriv,
    encryptionPublicKey: xRawPub,
    encryptionPrivateKey: xPriv
  }
}

export function generateAccountRootKey(): Buffer {
  return randomBytes(KEY_BYTES)
}

function encodeCrockfordBase32(bytes: Uint8Array): string {
  let out = ''
  let buffer = 0
  let bitsLeft = 0
  for (let i = 0; i < bytes.length; i += 1) {
    buffer = (buffer << 8) | bytes[i]
    bitsLeft += 8
    while (bitsLeft >= 5) {
      bitsLeft -= 5
      out += CROCKFORD_BASE32_ALPHABET[(buffer >>> bitsLeft) & 0x1f]
    }
  }
  if (bitsLeft > 0) {
    out += CROCKFORD_BASE32_ALPHABET[(buffer << (5 - bitsLeft)) & 0x1f]
  }
  return out
}

function decodeCrockfordBase32(input: string, expectedBytes: number): Buffer {
  const normalized = input
    .toUpperCase()
    .replace(/[\s-]+/g, '')
    .replace(/[IL]/g, '1')
    .replace(/O/g, '0')
  const out: number[] = []
  let buffer = 0
  let bitsLeft = 0
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i]
    const val = CROCKFORD_BASE32_ALPHABET.indexOf(ch)
    if (val === -1) {
      throw new Error(`Invalid Crockford Base32 character: ${ch}`)
    }
    buffer = (buffer << 5) | val
    bitsLeft += 5
    if (bitsLeft >= 8) {
      bitsLeft -= 8
      out.push((buffer >>> bitsLeft) & 0xff)
    }
  }
  if (bitsLeft > 0 && (buffer & ((1 << bitsLeft) - 1)) !== 0) {
    throw new Error('Recovery code checksum/padding verification failed')
  }
  if (out.length !== expectedBytes) {
    throw new Error(
      `Decoded recovery code length mismatch: expected ${expectedBytes} bytes, got ${out.length}`
    )
  }
  return Buffer.from(out)
}

function formatCrockfordGroups(compact: string, groupSize = 5): string {
  const groups: string[] = []
  for (let i = 0; i < compact.length; i += groupSize) {
    groups.push(compact.slice(i, i + groupSize))
  }
  return groups.join('-')
}

/**
 * Encodes a 32-byte ARK into the frozen cross-platform recovery code:
 * `CrockfordBase32(ARK(32B) || SHA256(ARK)[0..2])` (55 chars, formatted in 5-char groups).
 * Never log the returned recovery code.
 */
export function encodeArkRecoveryCode(ark: Uint8Array): { compact: string; formatted: string } {
  if (ark.length !== KEY_BYTES) {
    throw new Error(`ARK must be ${KEY_BYTES} bytes`)
  }
  const checksum = createHash('sha256').update(ark).digest().subarray(0, 2)
  const payload = Buffer.concat([Buffer.from(ark), checksum])
  const compact = encodeCrockfordBase32(payload)
  return { compact, formatted: formatCrockfordGroups(compact, 5) }
}

/**
 * Decodes and verifies a Crockford Base32 ARK recovery code (checking the 2-byte SHA-256 checksum).
 */
export function decodeArkRecoveryCode(recoveryCode: string): Buffer {
  const payload = decodeCrockfordBase32(recoveryCode, KEY_BYTES + 2)
  const ark = payload.subarray(0, KEY_BYTES)
  const embeddedChecksum = payload.subarray(KEY_BYTES, KEY_BYTES + 2)
  const expectedChecksum = createHash('sha256').update(ark).digest().subarray(0, 2)
  if (!embeddedChecksum.equals(expectedChecksum)) {
    throw new Error('Recovery code checksum verification failed')
  }
  return Buffer.from(ark)
}

/**
 * Generates a formatted Crockford Base32 recovery code with 2-byte SHA-256 checksum.
 * When `ark` is provided, encodes that ARK directly; otherwise generates a fresh 32-byte secret.
 */
export function generateRecoveryCode(ark?: Uint8Array): string {
  return encodeArkRecoveryCode(ark ?? generateAccountRootKey()).formatted
}

function normalizeRecoveryCode(code: string): string {
  return code
    .toUpperCase()
    .replace(/[\s-]+/g, '')
    .replace(/[IL]/g, '1')
    .replace(/O/g, '0')
}

export function wrapArkWithRecoveryCode(ark: Uint8Array, recoveryCode: string): RecoveryWrappedArk {
  if (ark.length !== KEY_BYTES) {
    throw new Error(`ARK must be ${KEY_BYTES} bytes`)
  }
  const normalized = normalizeRecoveryCode(recoveryCode)
  if (normalized.length < 20) {
    throw new Error('Recovery code is too short')
  }
  const salt = randomBytes(RECOVERY_SALT_BYTES)
  const nonce = randomBytes(NONCE_BYTES)
  const kek = pbkdf2Sync(normalized, salt, RECOVERY_PBKDF2_ITERATIONS, KEY_BYTES, 'sha256')
  const cipher = createCipheriv('aes-256-gcm', kek, nonce, { authTagLength: TAG_BYTES })
  cipher.setAAD(Buffer.from('ola-ark-recovery-v2', 'utf8'))
  const encrypted = Buffer.concat([cipher.update(ark), cipher.final(), cipher.getAuthTag()])
  return {
    v: 2,
    alg: 'PBKDF2-SHA256-A256GCM',
    salt: salt.toString('base64'),
    nonce: nonce.toString('base64'),
    ciphertext: encrypted.toString('base64')
  }
}

export function unwrapArkWithRecoveryCode(
  wrapped: RecoveryWrappedArk,
  recoveryCode: string
): Buffer {
  if (wrapped.v !== 2 || wrapped.alg !== 'PBKDF2-SHA256-A256GCM') {
    throw new Error('Unsupported recovery-wrapped ARK format')
  }
  const normalized = normalizeRecoveryCode(recoveryCode)
  const salt = Buffer.from(wrapped.salt, 'base64')
  const nonce = Buffer.from(wrapped.nonce, 'base64')
  const combined = Buffer.from(wrapped.ciphertext, 'base64')
  if (nonce.length !== NONCE_BYTES || combined.length < TAG_BYTES) {
    throw new Error('Malformed recovery-wrapped ARK payload')
  }
  const kek = pbkdf2Sync(normalized, salt, RECOVERY_PBKDF2_ITERATIONS, KEY_BYTES, 'sha256')
  const decipher = createDecipheriv('aes-256-gcm', kek, nonce, { authTagLength: TAG_BYTES })
  decipher.setAAD(Buffer.from('ola-ark-recovery-v2', 'utf8'))
  decipher.setAuthTag(combined.subarray(combined.length - TAG_BYTES))
  return Buffer.concat([
    decipher.update(combined.subarray(0, combined.length - TAG_BYTES)),
    decipher.final()
  ])
}

/**
 * Derives a collection-scoped DEK from ARK / epoch master key using the frozen cross-platform formula:
 * `HKDF-SHA256(ikm=ark, salt="ola-ark-hkdf-v2", info="ola-dek-v2|${collection}|${keyVersion}", len=32)`
 */
export function deriveCollectionDek(
  ark: Uint8Array,
  collection: string,
  keyVersion: number
): Buffer {
  if (ark.length !== KEY_BYTES) {
    throw new Error(`ARK / epoch master key must be ${KEY_BYTES} bytes`)
  }
  if (!collection.trim()) {
    throw new Error('Collection name is required for DEK derivation')
  }
  if (!Number.isInteger(keyVersion) || keyVersion < 1) {
    throw new Error('keyVersion must be a positive integer')
  }
  return Buffer.from(
    hkdfSync(
      'sha256',
      ark,
      Buffer.from(DEK_HKDF_SALT, 'utf8'),
      Buffer.from(`ola-dek-v2|${collection}|${keyVersion}`, 'utf8'),
      KEY_BYTES
    )
  )
}

/**
 * Migrates a legacy Account Sync Key (ASK) to epoch 1 DEK without re-encrypting historical records.
 */
export function migrateLegacyAskToEpoch1(legacyAsk: Uint8Array): {
  keyVersion: 1
  dek: Buffer
  source: 'legacy-ask'
} {
  if (legacyAsk.length !== KEY_BYTES) {
    throw new Error(`Legacy ASK must be ${KEY_BYTES} bytes`)
  }
  return {
    keyVersion: 1,
    dek: Buffer.from(legacyAsk),
    source: 'legacy-ask'
  }
}

function importRawX25519PublicKey(rawPublicKeyB64Url: string) {
  const raw = Buffer.from(rawPublicKeyB64Url, 'base64url')
  if (raw.length !== KEY_BYTES) {
    throw new Error('X25519 raw public key must be 32 bytes')
  }
  return createPublicKey({
    key: Buffer.concat([X25519_SPKI_PREFIX, raw]),
    format: 'der',
    type: 'spki'
  })
}

function importX25519PrivateKey(keyInput: string | Uint8Array) {
  if (keyInput instanceof Uint8Array) {
    const der =
      keyInput.length === KEY_BYTES
        ? Buffer.concat([X25519_PKCS8_PREFIX, Buffer.from(keyInput)])
        : Buffer.from(keyInput)
    return createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })
  }
  const buf = Buffer.from(keyInput, 'base64url')
  const der = buf.length === KEY_BYTES ? Buffer.concat([X25519_PKCS8_PREFIX, buf]) : buf
  return createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })
}

export function buildX25519WrapInfo(
  recipientDeviceId: string,
  keyVersion: number,
  keyScope: ProtocolKeyEnvelopeScope
): Buffer {
  return Buffer.from(`ola-wrap-v2|${recipientDeviceId}|${keyVersion}|${keyScope}`, 'utf8')
}

/**
 * Wraps a 32-byte key (DEK / ARK / ASK) for a recipient device's X25519 public key
 * using the frozen cross-platform wire format:
 *   `Base64(ephPub32 || nonce12 || ct || tag16)`
 *   `salt = "ola-x25519-wrap-v2"`
 *   `info = AAD = "ola-wrap-v2|${recipientDeviceId}|${keyVersion}|${keyScope}"`
 */
export function wrapKeyForDeviceX25519(
  keyMaterial: Uint8Array,
  recipientDeviceId: string,
  recipientEncryptionPublicKeyB64Url: string,
  keyVersion: number,
  keyScope: ProtocolKeyEnvelopeScope = 'dek',
  overrides?: { ephemeralPrivateKey?: Uint8Array; nonce?: Uint8Array }
): string {
  if (keyMaterial.length !== KEY_BYTES) {
    throw new Error(`Key material must be ${KEY_BYTES} bytes`)
  }
  if (!recipientDeviceId.trim()) {
    throw new Error('recipientDeviceId is required')
  }
  if (!Number.isInteger(keyVersion) || keyVersion < 1) {
    throw new Error('keyVersion must be a positive integer')
  }

  const recipientPub = importRawX25519PublicKey(recipientEncryptionPublicKeyB64Url)
  let ephPrivateKey
  let ephRawPub: Buffer
  if (overrides?.ephemeralPrivateKey) {
    ephPrivateKey = importX25519PrivateKey(overrides.ephemeralPrivateKey)
    const ephSpki = createPublicKey(ephPrivateKey).export({ type: 'spki', format: 'der' })
    ephRawPub = ephSpki.subarray(ephSpki.length - KEY_BYTES)
  } else {
    const ephemeral = generateKeyPairSync('x25519')
    ephPrivateKey = ephemeral.privateKey
    const ephSpki = ephemeral.publicKey.export({ type: 'spki', format: 'der' })
    ephRawPub = ephSpki.subarray(ephSpki.length - KEY_BYTES)
  }

  const sharedSecret = diffieHellman({
    privateKey: ephPrivateKey,
    publicKey: recipientPub
  })
  const info = buildX25519WrapInfo(recipientDeviceId, keyVersion, keyScope)
  const wrapKey = Buffer.from(
    hkdfSync('sha256', sharedSecret, Buffer.from(X25519_WRAP_HKDF_SALT, 'utf8'), info, KEY_BYTES)
  )
  const nonce = overrides?.nonce ? Buffer.from(overrides.nonce) : randomBytes(NONCE_BYTES)
  if (nonce.length !== NONCE_BYTES) {
    throw new Error(`Nonce must be ${NONCE_BYTES} bytes`)
  }
  const cipher = createCipheriv('aes-256-gcm', wrapKey, nonce, { authTagLength: TAG_BYTES })
  cipher.setAAD(info)
  const ct = Buffer.concat([cipher.update(keyMaterial), cipher.final()])
  const tag = cipher.getAuthTag()

  return Buffer.concat([ephRawPub, nonce, ct, tag]).toString('base64')
}

/**
 * Unwraps a `Base64(ephPub32 || nonce12 || ct || tag16)` X25519 key envelope.
 * Accepts either a PKCS8 DER base64url private key or a raw 32-byte X25519 private key.
 */
export function unwrapKeyForDeviceX25519(
  wrappedKeyB64: string,
  recipientDeviceId: string,
  recipientEncryptionPrivateKey: string | Uint8Array,
  expectedKeyVersion: number,
  expectedKeyScope: ProtocolKeyEnvelopeScope = 'dek'
): Buffer {
  const wire = Buffer.from(wrappedKeyB64, 'base64')
  const minLen = KEY_BYTES + NONCE_BYTES + TAG_BYTES + 1
  if (wire.length < minLen) {
    throw new Error('Malformed X25519 wrapped key wire payload')
  }
  const ephRawPub = wire.subarray(0, KEY_BYTES)
  const nonce = wire.subarray(KEY_BYTES, KEY_BYTES + NONCE_BYTES)
  const ct = wire.subarray(KEY_BYTES + NONCE_BYTES, wire.length - TAG_BYTES)
  const tag = wire.subarray(wire.length - TAG_BYTES)

  const ephPub = importRawX25519PublicKey(ephRawPub.toString('base64url'))
  const recipientPriv = importX25519PrivateKey(recipientEncryptionPrivateKey)
  const sharedSecret = diffieHellman({
    privateKey: recipientPriv,
    publicKey: ephPub
  })
  const info = buildX25519WrapInfo(recipientDeviceId, expectedKeyVersion, expectedKeyScope)
  const wrapKey = Buffer.from(
    hkdfSync('sha256', sharedSecret, Buffer.from(X25519_WRAP_HKDF_SALT, 'utf8'), info, KEY_BYTES)
  )
  const decipher = createDecipheriv('aes-256-gcm', wrapKey, nonce, { authTagLength: TAG_BYTES })
  decipher.setAAD(info)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(ct), decipher.final()])
}

/**
 * Generates a fresh DEK for `currentKeyVersion + 1` and wraps it ONLY for active, non-revoked devices.
 */
export function rotateDekOnDeviceRevocation(params: {
  currentKeyVersion: number
  devices: readonly ActiveDevicePublicKey[]
  revokedDeviceIds: readonly string[]
}): DekRotationResult {
  if (!Number.isInteger(params.currentKeyVersion) || params.currentKeyVersion < 1) {
    throw new Error('currentKeyVersion must be a positive integer')
  }
  const revokedSet = new Set(params.revokedDeviceIds)
  const nextKeyVersion = params.currentKeyVersion + 1
  const newDek = randomBytes(KEY_BYTES)
  const wrappedEnvelopes: WrappedDeviceKeyEnvelopePayload[] = []
  const excludedDeviceIds: string[] = []

  for (const device of params.devices) {
    if (device.status !== 'active' || revokedSet.has(device.deviceId)) {
      excludedDeviceIds.push(device.deviceId)
      continue
    }
    wrappedEnvelopes.push({
      recipientDeviceId: device.deviceId,
      keyVersion: nextKeyVersion,
      wrappedKey: wrapKeyForDeviceX25519(
        newDek,
        device.deviceId,
        device.encryptionPublicKey,
        nextKeyVersion,
        'dek'
      ),
      alg: 'X25519-HKDF-A256GCM',
      keyScope: 'dek'
    })
  }

  return {
    nextKeyVersion,
    newDek,
    wrappedEnvelopes,
    excludedDeviceIds
  }
}
