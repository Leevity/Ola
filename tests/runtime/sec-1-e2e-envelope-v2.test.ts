import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildAccountSyncAad,
  buildAccountSyncAadV2,
  decodeEnvelopeFromBase64,
  decryptAccountSyncEnvelope,
  encodeEnvelopeToBase64,
  encryptAccountSyncEnvelope,
  encryptAccountSyncEnvelopeV2,
  generateAccountSyncKey
} from '../../src/main/sync/account-sync-crypto'
import {
  deriveCollectionDek,
  generateAccountRootKey,
  generateDeviceCryptoIdentity,
  generateRecoveryCode,
  migrateLegacyAskToEpoch1,
  rotateDekOnDeviceRevocation,
  unwrapArkWithRecoveryCode,
  unwrapKeyForDeviceX25519,
  wrapArkWithRecoveryCode,
  wrapKeyForDeviceX25519
} from '../../src/main/sync/hierarchical-key-manager'

const vectorsPath = path.resolve(__dirname, '../../contracts/protocol/test-vectors.json')
const vectors = JSON.parse(fs.readFileSync(vectorsPath, 'utf8'))

describe('WP-SEC-1 E2EE envelope v2, canonical AAD, hierarchical keys & revocation rotation', () => {
  it('matches frozen cross-platform test-vectors.json byte-for-byte for AAD v1, AAD v2, and Envelope v2', () => {
    const aadV1 = buildAccountSyncAad(vectors.aadV1.input)
    expect(aadV1.toString('utf8')).toBe(vectors.aadV1.utf8)
    expect(aadV1.toString('hex')).toBe(vectors.aadV1.hex)

    const v2 = vectors.envelopeV2
    const aadV2 = buildAccountSyncAadV2(v2.input)
    expect(aadV2.toString('hex')).toBe(v2.aadV2Hex)
    expect(aadV2.toString('base64')).toBe(v2.aadV2Base64)

    const key = Buffer.from(v2.keyHex, 'hex')
    const nonce = Buffer.from(v2.nonceHex, 'hex')
    const plaintextObj = JSON.parse(v2.plaintextUtf8)
    const encrypted = encryptAccountSyncEnvelopeV2(
      key,
      plaintextObj,
      {
        accountId: v2.input.accountId,
        collection: v2.input.collection,
        recordId: v2.input.recordId,
        baseVersion: v2.input.baseVersion
      },
      v2.input.keyVersion,
      nonce
    )
    expect(encrypted).toEqual(v2.envelope)

    const decrypted = decryptAccountSyncEnvelope(key, v2.envelope, {
      accountId: v2.input.accountId,
      collection: v2.input.collection,
      recordId: v2.input.recordId,
      baseVersion: v2.input.baseVersion
    })
    expect(decrypted).toEqual(plaintextObj)
  })

  it('rejects tampering on every AAD v2 field (accountId, collection, recordId, baseVersion, keyVersion, nonce)', () => {
    const key = generateAccountSyncKey()
    const ctx = {
      accountId: 'acc-1',
      collection: 'message',
      recordId: 'msg-100',
      baseVersion: 5
    }
    const env = encryptAccountSyncEnvelopeV2(key, { text: 'secret' }, ctx, 2)

    expect(() =>
      decryptAccountSyncEnvelope(key, env, { ...ctx, accountId: 'acc-2' })
    ).toThrow()
    expect(() =>
      decryptAccountSyncEnvelope(key, env, { ...ctx, collection: 'session' })
    ).toThrow()
    expect(() =>
      decryptAccountSyncEnvelope(key, env, { ...ctx, recordId: 'msg-101' })
    ).toThrow()
    expect(() =>
      decryptAccountSyncEnvelope(key, env, { ...ctx, baseVersion: 4 })
    ).toThrow()
    expect(() =>
      decryptAccountSyncEnvelope(key, { ...env, keyVersion: 3 }, ctx)
    ).toThrow()
    const otherNonce = Buffer.alloc(12, 0xaa).toString('base64')
    expect(() =>
      decryptAccountSyncEnvelope(key, { ...env, nonce: otherNonce }, ctx)
    ).toThrow()
  })

  it('prevents delimiter injection attacks with length-prefixed AAD v2', () => {
    const key = generateAccountSyncKey()
    const ctxA = { accountId: 'a|b', collection: 'c', recordId: 'd', baseVersion: 0 }
    const ctxB = { accountId: 'a', collection: 'b|c', recordId: 'd', baseVersion: 0 }
    const env = encryptAccountSyncEnvelopeV2(key, { ok: true }, ctxA, 1)
    expect(() => decryptAccountSyncEnvelope(key, env, ctxB)).toThrow()
  })

  it('preserves v1 envelope read/write compatibility alongside v2', () => {
    const key = generateAccountSyncKey()
    const ctx = { accountId: 'acc-1', collection: 'brief', recordId: 'b-1', baseVersion: 0 }
    const v1 = encryptAccountSyncEnvelope(key, { legacy: true }, ctx, 1)
    const v2 = encryptAccountSyncEnvelopeV2(key, { hardened: true }, ctx, 2)

    const decodedV1 = decodeEnvelopeFromBase64(encodeEnvelopeToBase64(v1))
    const decodedV2 = decodeEnvelopeFromBase64(encodeEnvelopeToBase64(v2))
    expect(decodedV1.v).toBe(1)
    expect(decodedV2.v).toBe(2)
    expect(decryptAccountSyncEnvelope(key, decodedV1, ctx)).toEqual({ legacy: true })
    expect(decryptAccountSyncEnvelope(key, decodedV2, ctx)).toEqual({ hardened: true })
  })

  it('supports ARK recovery code wrap/unwrap, legacy ASK epoch-1 migration, and collection DEK derivation', () => {
    const ark = generateAccountRootKey()
    const recoveryCode = generateRecoveryCode()
    expect(recoveryCode.split('-')).toHaveLength(8)

    const wrappedArk = wrapArkWithRecoveryCode(ark, recoveryCode)
    expect(unwrapArkWithRecoveryCode(wrappedArk, recoveryCode).equals(ark)).toBe(true)
    expect(() => unwrapArkWithRecoveryCode(wrappedArk, 'AAAA-BBBB-CCCC-DDDD-EEEE-FFFF-2222-3333')).toThrow()

    const legacyAsk = generateAccountSyncKey()
    const migrated = migrateLegacyAskToEpoch1(legacyAsk)
    expect(migrated.keyVersion).toBe(1)
    expect(migrated.dek.equals(legacyAsk)).toBe(true)

    const msgDek = deriveCollectionDek(migrated.dek, 'message', 1)
    const briefDek = deriveCollectionDek(migrated.dek, 'brief', 1)
    expect(msgDek.length).toBe(32)
    expect(msgDek.equals(briefDek)).toBe(false)
  })

  it('rotates DEK on device revocation and wraps new keyVersion ONLY for active devices', () => {
    const devA = generateDeviceCryptoIdentity()
    const devB = generateDeviceCryptoIdentity()
    const devRevoked = generateDeviceCryptoIdentity()

    const rotation = rotateDekOnDeviceRevocation({
      currentKeyVersion: 1,
      devices: [
        { deviceId: 'dev-a', encryptionPublicKey: devA.encryptionPublicKey, status: 'active' },
        { deviceId: 'dev-b', encryptionPublicKey: devB.encryptionPublicKey, status: 'active' },
        { deviceId: 'dev-revoked', encryptionPublicKey: devRevoked.encryptionPublicKey, status: 'active' }
      ],
      revokedDeviceIds: ['dev-revoked']
    })

    expect(rotation.nextKeyVersion).toBe(2)
    expect(rotation.excludedDeviceIds).toEqual(['dev-revoked'])
    expect(rotation.wrappedEnvelopes.map((e) => e.recipientDeviceId)).toEqual(['dev-a', 'dev-b'])

    // Active device unwraps new epoch DEK and decrypts new v2 record
    const envForA = rotation.wrappedEnvelopes.find((e) => e.recipientDeviceId === 'dev-a')!
    const unwrappedByA = unwrapKeyForDeviceX25519(
      envForA.wrappedKey,
      devA.encryptionPrivateKey,
      2,
      'dek'
    )
    expect(unwrappedByA.equals(rotation.newDek)).toBe(true)

    // Revoked device cannot unwrap dev-a's envelope
    expect(() =>
      unwrapKeyForDeviceX25519(envForA.wrappedKey, devRevoked.encryptionPrivateKey, 2, 'dek')
    ).toThrow()

    // Direct X25519 wrap/unwrap rejects wrong keyVersion or wrong keyScope
    const wrappedArk = wrapKeyForDeviceX25519(rotation.newDek, devB.encryptionPublicKey, 2, 'ark')
    expect(() =>
      unwrapKeyForDeviceX25519(wrappedArk, devB.encryptionPrivateKey, 2, 'dek')
    ).toThrow()
    expect(() =>
      unwrapKeyForDeviceX25519(wrappedArk, devB.encryptionPrivateKey, 3, 'ark')
    ).toThrow()
  })
})
