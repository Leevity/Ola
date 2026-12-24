/**
 * WP-SEC-1: Hierarchical E2EE Key Management (Electron-free, shared by desktop & ola-node).
 *
 * Hierarchy:
 *   - Device Keypair: Ed25519 (signing) + X25519 (key agreement / wrapping)
 *   - Account Root Key (ARK): 32-byte root secret, backed up by one-time high-entropy recovery code
 *   - Epoch / Collection DEK: 32-byte symmetric key versioned by `keyVersion` (epoch 1 = legacy ASK migration)
 *   - Revocation Rotation: on device revocation, bump `keyVersion + 1`, generate fresh DEK, wrap ONLY for active devices
 */
import {
  createCipheriv,
  createDecipheriv,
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
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

// X25519 SPKI DER header (12 bytes) before the 32-byte raw public key.
const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex')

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

/**
 * Generates a 32-character (~160 bits of entropy) human-readable one-time recovery code
 * formatted in 8 groups of 4 characters (e.g. `ABCD-EFGH-...`). Never log this value.
 */
export function generateRecoveryCode(): string {
  const bytes = randomBytes(32)
  const chars: string[] = []
  for (let i = 0; i < 32; i += 1) {
    chars.push(RECOVERY_ALPHABET[bytes[i] % RECOVERY_ALPHABET.length])
  }
  const groups: string[] = []
  for (let i = 0; i < chars.length; i += 4) {
    groups.push(chars.slice(i, i + 4).join(''))
  }
  return groups.join('-')
}

function normalizeRecoveryCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, '')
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
 * Derives a collection-scoped DEK from an epoch master DEK using HKDF-SHA256.
 */
export function deriveCollectionDek(
  epochMasterKey: Uint8Array,
  collection: string,
  keyVersion: number
): Buffer {
  if (epochMasterKey.length !== KEY_BYTES) {
    throw new Error(`Epoch master key must be ${KEY_BYTES} bytes`)
  }
  if (!collection.trim()) {
    throw new Error('Collection name is required for DEK derivation')
  }
  return Buffer.from(
    hkdfSync(
      'sha256',
      epochMasterKey,
      Buffer.from(`ola-epoch-${keyVersion}`, 'utf8'),
      Buffer.from(`ola-dek-v2:${collection}`, 'utf8'),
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

interface SerializedX25519Wrap {
  v: 2
  ephemeralPublicKey: string
  nonce: string
  ciphertext: string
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

/**
 * Wraps a 32-byte key (DEK / ARK / ASK) for a recipient device's X25519 public key.
 * Returns base64 JSON ciphertext suitable for `SyncKeyEnvelopeUploadRequest.wrappedKey`.
 */
export function wrapKeyForDeviceX25519(
  keyMaterial: Uint8Array,
  recipientEncryptionPublicKeyB64Url: string,
  keyVersion: number,
  keyScope: ProtocolKeyEnvelopeScope = 'dek'
): string {
  if (keyMaterial.length !== KEY_BYTES) {
    throw new Error(`Key material must be ${KEY_BYTES} bytes`)
  }
  if (!Number.isInteger(keyVersion) || keyVersion < 1) {
    throw new Error('keyVersion must be a positive integer')
  }
  const recipientPub = importRawX25519PublicKey(recipientEncryptionPublicKeyB64Url)
  const ephemeral = generateKeyPairSync('x25519')
  const ephSpki = ephemeral.publicKey.export({ type: 'spki', format: 'der' })
  const ephRawPub = ephSpki.subarray(ephSpki.length - 32)
  const sharedSecret = diffieHellman({
    privateKey: ephemeral.privateKey,
    publicKey: recipientPub
  })
  const aad = Buffer.from(`ola-key-wrap-x25519-v2:${keyScope}:${keyVersion}`, 'utf8')
  const kek = Buffer.from(hkdfSync('sha256', sharedSecret, ephRawPub, aad, KEY_BYTES))
  const nonce = randomBytes(NONCE_BYTES)
  const cipher = createCipheriv('aes-256-gcm', kek, nonce, { authTagLength: TAG_BYTES })
  cipher.setAAD(aad)
  const encrypted = Buffer.concat([cipher.update(keyMaterial), cipher.final(), cipher.getAuthTag()])
  const payload: SerializedX25519Wrap = {
    v: 2,
    ephemeralPublicKey: ephRawPub.toString('base64url'),
    nonce: nonce.toString('base64'),
    ciphertext: encrypted.toString('base64')
  }
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64')
}

export function unwrapKeyForDeviceX25519(
  wrappedKeyB64: string,
  recipientEncryptionPrivateKeyPkcs8B64Url: string,
  expectedKeyVersion: number,
  expectedKeyScope: ProtocolKeyEnvelopeScope = 'dek'
): Buffer {
  const payload = JSON.parse(
    Buffer.from(wrappedKeyB64, 'base64').toString('utf8')
  ) as Partial<SerializedX25519Wrap>
  if (
    payload.v !== 2 ||
    typeof payload.ephemeralPublicKey !== 'string' ||
    typeof payload.nonce !== 'string' ||
    typeof payload.ciphertext !== 'string'
  ) {
    throw new Error('Malformed X25519 wrapped key envelope')
  }
  const ephPub = importRawX25519PublicKey(payload.ephemeralPublicKey)
  const ephRawPub = Buffer.from(payload.ephemeralPublicKey, 'base64url')
  const recipientPriv = createPrivateKey({
    key: Buffer.from(recipientEncryptionPrivateKeyPkcs8B64Url, 'base64url'),
    format: 'der',
    type: 'pkcs8'
  })
  const sharedSecret = diffieHellman({
    privateKey: recipientPriv,
    publicKey: ephPub
  })
  const aad = Buffer.from(`ola-key-wrap-x25519-v2:${expectedKeyScope}:${expectedKeyVersion}`, 'utf8')
  const kek = Buffer.from(hkdfSync('sha256', sharedSecret, ephRawPub, aad, KEY_BYTES))
  const nonce = Buffer.from(payload.nonce, 'base64')
  const combined = Buffer.from(payload.ciphertext, 'base64')
  if (nonce.length !== NONCE_BYTES || combined.length < TAG_BYTES) {
    throw new Error('Malformed X25519 wrapped key ciphertext')
  }
  const decipher = createDecipheriv('aes-256-gcm', kek, nonce, { authTagLength: TAG_BYTES })
  decipher.setAAD(aad)
  decipher.setAuthTag(combined.subarray(combined.length - TAG_BYTES))
  return Buffer.concat([
    decipher.update(combined.subarray(0, combined.length - TAG_BYTES)),
    decipher.final()
  ])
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
