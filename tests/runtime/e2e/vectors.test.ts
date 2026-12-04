import { createECDH } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import vector from '../fixtures/octopus-e2e-vectors.json'
import { hkdfExpand, hkdfExtract, sha256 } from '../../../src/main/remote/e2e/crypto-primitives'
import {
  computeSecureChannelSas,
  deriveAccessPasswordKey
} from '../../../src/main/remote/e2e/secure-channel'

function p256Point(scalarValue: number): Buffer {
  const scalar = Buffer.alloc(32)
  scalar[31] = scalarValue
  const ecdh = createECDH('prime256v1')
  ecdh.setPrivateKey(scalar)
  return ecdh.getPublicKey(undefined, 'uncompressed')
}

describe('P-256 interoperability vectors', () => {
  it('matches the handshake frame prefixes and committed hello bytes', () => {
    const initiatorPoint = p256Point(2)
    const initiatorEphemeral = p256Point(1)
    const initiatorNonce = Buffer.alloc(32, 0x11)
    const hello = Buffer.concat([
      Buffer.from([1, 1, 0]),
      sha256(
        Buffer.from('octopus-remote/1 commit'),
        initiatorEphemeral,
        initiatorNonce,
        initiatorPoint
      )
    ])
    const replyPrefix = Buffer.concat([
      Buffer.from([2, 1]),
      p256Point(4),
      Buffer.alloc(32, 0x22),
      p256Point(3)
    ])
    const revealPrefix = Buffer.concat([Buffer.from([3]), initiatorEphemeral, initiatorNonce])

    expect(hello.toString('hex')).toBe(vector.hello)
    expect(replyPrefix.toString('hex')).toBe(vector.replyPrefix)
    expect(revealPrefix.toString('hex')).toBe(vector.revealPrefix)
    expect(Buffer.from(vector.resultPlaintext, 'hex')).toEqual(
      Buffer.concat([Buffer.from([4, 0, 1, 4]), Buffer.from('Host')])
    )
  })

  it('matches HKDF, six-digit SAS, and password derivation vectors', () => {
    const transcript = Buffer.from(vector.transcript, 'hex')
    const prk = hkdfExtract(transcript, Buffer.from(vector.sharedSecret, 'hex'))

    expect(prk.toString('hex')).toBe(vector.prk)
    expect(hkdfExpand(prk, Buffer.from('octopus-remote/1 key i2r'), 32).toString('hex')).toBe(
      vector.initiatorKey
    )
    expect(hkdfExpand(prk, Buffer.from('octopus-remote/1 key r2i'), 32).toString('hex')).toBe(
      vector.responderKey
    )
    expect(computeSecureChannelSas(transcript, Buffer.from(vector.sasIdentity, 'hex'))).toBe(
      vector.sas
    )
    expect(
      deriveAccessPasswordKey(
        'ABCD-EFGH',
        Buffer.from(vector.passwordHostPublicPoint, 'hex')
      ).toString('hex')
    ).toBe(vector.passwordKey)
    expect(() =>
      deriveAccessPasswordKey('ABCD\u2003EFGH', Buffer.from(vector.passwordHostPublicPoint, 'hex'))
    ).toThrow()
  })
})
