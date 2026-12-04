import { describe, expect, it } from 'vitest'
import {
  assertValidP256Point,
  createP256PrivateKey,
  deriveDeviceId,
  derToP1363,
  hkdfExpand,
  hkdfExtract,
  p1363ToDer,
  sha256,
  signP256,
  verifyP256
} from '../../../src/main/remote/e2e/crypto-primitives'
import { SecureRecordCipher } from '../../../src/main/remote/e2e/secure-record'

const generator = Buffer.from(
  '04' +
    '6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296' +
    '4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5',
  'hex'
)

describe('P-256 E2E primitives', () => {
  it('validates P-256 points and derives a stable 26 character device id', () => {
    expect(() => assertValidP256Point(generator)).not.toThrow()
    expect(deriveDeviceId(generator)).toMatch(/^[a-z2-7]{26}$/)
    expect(() => assertValidP256Point(Buffer.alloc(65))).toThrow()
  })

  it('signs and verifies IEEE P1363 signatures and round trips DER', () => {
    const privateKey = createP256PrivateKey(
      Buffer.concat([Buffer.alloc(31), Buffer.from([1])]),
      generator
    )
    const message = Buffer.from('Ola P-256 signature test')
    const signature = signP256(privateKey, message)
    expect(signature).toHaveLength(64)
    expect(verifyP256(generator, message, signature)).toBe(true)
    expect(verifyP256(generator, Buffer.from('altered'), signature)).toBe(false)
    expect(derToP1363(p1363ToDer(signature))).toEqual(signature)
  })

  it('rejects an identity whose private scalar does not match the advertised point', () => {
    expect(() =>
      createP256PrivateKey(Buffer.concat([Buffer.alloc(31), Buffer.from([2])]), generator)
    ).toThrow('does not match its public point')
  })

  it('matches HKDF SHA-256 extract and expand vector', () => {
    const ikm = Buffer.alloc(22, 0x0b)
    const salt = Buffer.from('000102030405060708090a0b0c', 'hex')
    const info = Buffer.from('f0f1f2f3f4f5f6f7f8f9', 'hex')
    const prk = hkdfExtract(salt, ikm)
    expect(prk.toString('hex')).toBe(
      '077709362c2e32df0ddc3f0dc47bba6390b6c73bb50f9c3122ec844ad7c2b3e5'
    )
    expect(hkdfExpand(prk, info, 42).toString('hex')).toBe(
      '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865'
    )
  })

  it('fails closed on tampered and out of order AES-GCM records', () => {
    const key = sha256(Buffer.from('record test key'))
    const sender = new SecureRecordCipher(key)
    const receiver = new SecureRecordCipher(key)
    const first = sender.seal(Buffer.from('first'))
    const second = sender.seal(Buffer.from('second'))
    expect(receiver.open(first).toString()).toBe('first')
    expect(receiver.open(second).toString()).toBe('second')

    const reorderedReceiver = new SecureRecordCipher(key)
    expect(() => reorderedReceiver.open(second)).toThrow('Secure record authentication failed')

    const tamperedReceiver = new SecureRecordCipher(key)
    const tampered = Buffer.from(first)
    tampered[0] ^= 1
    expect(() => tamperedReceiver.open(tampered)).toThrow('Secure record authentication failed')
    expect(tamperedReceiver.isClosed).toBe(true)
  })
})
