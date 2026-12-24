import { createECDH } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  decodeEnvelopeFromBase64,
  decryptAccountSyncEnvelope,
  encodeEnvelopeToBase64,
  encryptAccountSyncEnvelope,
  generateAccountSyncKey,
  unwrapAccountSyncKeyForDevice,
  unwrapAccountSyncKeyWithPassphrase,
  wrapAccountSyncKeyForDevice,
  wrapAccountSyncKeyWithPassphrase
} from './account-sync-crypto'

describe('account-sync-crypto', () => {
  it('encrypts and decrypts E2EE envelope with AAD binding and rejects tampered AAD', () => {
    const ask = generateAccountSyncKey()
    const payload = { title: '秘密会话', messages: ['hello'] }
    const ctx = {
      accountId: 'acc-1',
      collection: 'session',
      recordId: 'SessionV2:s1',
      baseVersion: 0
    }

    const envelope = encryptAccountSyncEnvelope(ask, payload, ctx, 1)
    expect(envelope.v).toBe(1)
    expect(envelope.alg).toBe('A256GCM')
    expect(envelope.keyVersion).toBe(1)

    const wire = encodeEnvelopeToBase64(envelope)
    expect(wire).not.toContain('秘密会话')
    expect(wire).not.toContain('hello')

    const decoded = decodeEnvelopeFromBase64(wire)
    expect(decryptAccountSyncEnvelope(ask, decoded, ctx)).toEqual(payload)

    // Tampering with recordId in AAD must fail authentication
    expect(() =>
      decryptAccountSyncEnvelope(ask, decoded, {
        ...ctx,
        recordId: 'SessionV2:other'
      })
    ).toThrow()
  })

  it('wraps and unwraps ASK via PBKDF2 passphrase and P-256 ECDH device key', () => {
    const ask = generateAccountSyncKey()
    const wrappedPass = wrapAccountSyncKeyWithPassphrase(ask, 'correct-horse-battery', 2)
    expect(unwrapAccountSyncKeyWithPassphrase(wrappedPass, 'correct-horse-battery')).toEqual(ask)
    expect(() => unwrapAccountSyncKeyWithPassphrase(wrappedPass, 'wrong-passphrase')).toThrow()

    const recipient = createECDH('prime256v1')
    recipient.generateKeys()
    const wrappedDevice = wrapAccountSyncKeyForDevice(ask, recipient.getPublicKey(), 2)
    const unwrapped = unwrapAccountSyncKeyForDevice(wrappedDevice, recipient.getPrivateKey())
    expect(unwrapped).toEqual(ask)
  })
})
