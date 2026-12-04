import { createECDH, generateKeyPairSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import vector from '../fixtures/octopus-e2e-vectors.json'
import {
  hkdfExpand,
  hkdfExtract,
  sha256,
  verifyP256
} from '../../../src/main/remote/e2e/crypto-primitives'
import { SecureRecordCipher } from '../../../src/main/remote/e2e/secure-record'
import type { SecureChannelTransport } from '../../../src/main/remote/e2e/secure-channel'
import {
  computeSecureChannelSas,
  deriveAccessPasswordKey,
  type SecureChannelEntropy,
  SecureChannel
} from '../../../src/main/remote/e2e/secure-channel'

class MemoryTransport implements SecureChannelTransport {
  peer?: MemoryTransport
  sent: Buffer[] = []
  private waiting: ((value: Buffer | null) => void)[] = []
  private queued: Buffer[] = []
  private ended = false

  async send(message: Uint8Array): Promise<void> {
    this.sent.push(Buffer.from(message))
    if (this.peer?.ended) throw new Error('peer closed')
    const target = this.peer
    if (!target) throw new Error('transport pair incomplete')
    const receive = target.waiting.shift()
    if (receive) receive(Buffer.from(message))
    else target.queued.push(Buffer.from(message))
  }

  receive(maxLength: number): Promise<Buffer | null> {
    const item = this.queued.shift()
    if (item) {
      if (item.length > maxLength) throw new Error('message too large')
      return Promise.resolve(item)
    }
    if (this.ended) return Promise.resolve(null)
    return new Promise((resolve) => this.waiting.push(resolve))
  }

  async close(): Promise<void> {
    this.ended = true
    for (const resolve of this.waiting.splice(0)) resolve(null)
    if (this.peer) {
      this.peer.ended = true
      for (const resolve of this.peer.waiting.splice(0)) resolve(null)
    }
  }
}

function identity() {
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const privateJwk = pair.privateKey.export({ format: 'jwk' })
  const publicJwk = pair.publicKey.export({ format: 'jwk' })
  if (!privateJwk.d || !publicJwk.x || !publicJwk.y) throw new Error('key export failed')
  return {
    privateScalar: Buffer.from(privateJwk.d, 'base64url'),
    publicPoint: Buffer.concat([
      Buffer.from([4]),
      Buffer.from(publicJwk.x, 'base64url'),
      Buffer.from(publicJwk.y, 'base64url')
    ])
  }
}

function identityWithScalar(scalarValue: number) {
  const privateScalar = Buffer.alloc(32)
  privateScalar[31] = scalarValue
  const key = createECDH('prime256v1')
  key.setPrivateKey(privateScalar)
  return { privateScalar, publicPoint: key.getPublicKey(undefined, 'uncompressed') }
}

function p256Point(scalarValue: number): Buffer {
  return identityWithScalar(scalarValue).publicPoint
}

function pair(): [MemoryTransport, MemoryTransport] {
  const a = new MemoryTransport()
  const b = new MemoryTransport()
  a.peer = b
  b.peer = a
  return [a, b]
}

describe('P-256 secure channel', () => {
  it('reproduces the fixed M1 commitment from the interoperability vector', async () => {
    const clientIdentity = identityWithScalar(2)
    const hostIdentity = identityWithScalar(3)
    const [clientTransport, hostTransport] = pair()
    const entropy = (scalar: number, nonceByte: number): SecureChannelEntropy => ({
      ephemeralScalar: () => {
        const value = Buffer.alloc(32)
        value[31] = scalar
        return value
      },
      nonce: () => Buffer.alloc(32, nonceByte),
      sign: (_privateScalar, _publicPoint, message) => {
        const digestHex = sha256(message).toString('hex')
        if (digestHex === vector.responderDigest)
          return Buffer.from(vector.responderSignature, 'hex')
        if (digestHex === vector.initiatorDigest)
          return Buffer.from(vector.initiatorSignature, 'hex')
        throw new Error(`Unexpected signature digest: ${digestHex}`)
      }
    })
    const accepting = SecureChannel.accept(
      hostTransport,
      hostIdentity,
      { name: 'Host', entropy: entropy(4, 0x22) },
      { isPaired: (point) => point.equals(clientIdentity.publicPoint) }
    )
    const connecting = SecureChannel.connect(clientTransport, clientIdentity, {
      name: 'Client',
      expectedPublicPoint: hostIdentity.publicPoint,
      entropy: entropy(1, 0x11)
    })
    const [clientChannel, hostChannel] = await Promise.all([connecting, accepting])
    expect(clientTransport.sent[0].toString('hex')).toBe(vector.hello)
    expect(hostTransport.sent[0].toString('hex')).toBe(vector.reply)
    expect(hostTransport.sent[0].subarray(0, -64).toString('hex')).toBe(vector.replyPrefix)
    expect(clientTransport.sent[1].toString('hex')).toBe(vector.reveal)
    expect(clientTransport.sent[1].subarray(0, 98).toString('hex')).toBe(vector.revealPrefix)
    expect(hostTransport.sent[1].toString('hex')).toBe(vector.resultFrame)

    const clientEphemeral = p256Point(1)
    const hostEphemeral = p256Point(4)
    const clientNonce = Buffer.alloc(32, 0x11)
    const transcript = sha256(
      Buffer.from('octopus-remote/1 transcript'),
      clientTransport.sent[0],
      hostTransport.sent[0],
      clientEphemeral,
      clientNonce
    )
    expect(transcript.toString('hex')).toBe(vector.transcript)
    const sharedSecret = createECDH('prime256v1')
    const clientEphemeralScalar = Buffer.alloc(32)
    clientEphemeralScalar[31] = 1
    sharedSecret.setPrivateKey(clientEphemeralScalar)
    const prk = hkdfExtract(transcript, sharedSecret.computeSecret(hostEphemeral))
    const initiatorKey = hkdfExpand(prk, Buffer.from('octopus-remote/1 key i2r'), 32)
    const responderKey = hkdfExpand(prk, Buffer.from('octopus-remote/1 key r2i'), 32)
    expect(initiatorKey.toString('hex')).toBe(vector.initiatorKey)
    expect(responderKey.toString('hex')).toBe(vector.responderKey)
    const initiatorProof = new SecureRecordCipher(initiatorKey).open(
      clientTransport.sent[1].subarray(98),
      transcript
    )
    expect(initiatorProof.subarray(0, 65)).toEqual(clientIdentity.publicPoint)
    expect(
      verifyP256(
        clientIdentity.publicPoint,
        Buffer.concat([
          Buffer.from('octopus-remote/1 auth initiator'),
          transcript,
          clientIdentity.publicPoint
        ]),
        initiatorProof.subarray(65, 129)
      )
    ).toBe(true)
    expect(initiatorProof.subarray(129).toString('hex')).toBe('0106436c69656e7400')
    expect(new SecureRecordCipher(responderKey).open(hostTransport.sent[1]).toString('hex')).toBe(
      vector.resultPlaintext
    )
    await Promise.all([clientChannel.close(), hostChannel.close()])
  })

  it('authenticates paired devices and encrypts bidirectional records', async () => {
    const clientIdentity = identity()
    const hostIdentity = identity()
    const [clientTransport, hostTransport] = pair()
    const host = SecureChannel.accept(
      hostTransport,
      hostIdentity,
      { name: 'Host' },
      { isPaired: (point) => point.equals(clientIdentity.publicPoint) }
    )
    const client = SecureChannel.connect(clientTransport, clientIdentity, {
      name: 'Client',
      expectedPublicPoint: hostIdentity.publicPoint
    })
    const [clientChannel, hostChannel] = await Promise.all([client, host])
    expect(clientChannel.sas).toBe(hostChannel.sas)
    await clientChannel.send(Buffer.from('secret'))
    await expect(hostChannel.receive()).resolves.toEqual(Buffer.from('secret'))
    await hostChannel.send(Buffer.from('reply'))
    await expect(clientChannel.receive()).resolves.toEqual(Buffer.from('reply'))
    await Promise.all([clientChannel.close(), hostChannel.close()])
  })

  it('rejects an unexpected responder identity before revealing the initiator key', async () => {
    const clientIdentity = identity()
    const hostIdentity = identity()
    const unexpectedIdentity = identity()
    const [clientTransport, hostTransport] = pair()
    const accepting = SecureChannel.accept(
      hostTransport,
      unexpectedIdentity,
      { name: 'Impostor' },
      { isPaired: () => true }
    )
    await expect(
      SecureChannel.connect(clientTransport, clientIdentity, {
        name: 'Client',
        expectedPublicPoint: hostIdentity.publicPoint
      })
    ).rejects.toThrow('does not match the expected device')
    await expect(accepting).rejects.toThrow()
  })

  it('requires explicit pairing approval for unknown devices', async () => {
    const clientIdentity = identity()
    const hostIdentity = identity()
    const [clientTransport, hostTransport] = pair()
    const accepting = SecureChannel.accept(
      hostTransport,
      hostIdentity,
      { name: 'Host' },
      { isPaired: () => false, allowPairing: async () => false }
    )
    await expect(
      SecureChannel.connect(clientTransport, clientIdentity, {
        name: 'Client',
        requestPairing: true
      })
    ).rejects.toThrow('was rejected')
    await expect(accepting).rejects.toThrow('not authorized')
  })

  it('proves access passwords without sending them and matches the shared SAS vector', async () => {
    const clientIdentity = identity()
    const hostIdentity = identity()
    const [clientTransport, hostTransport] = pair()
    const host = SecureChannel.accept(
      hostTransport,
      hostIdentity,
      { name: 'Host', password: 'ABCD-EFGH' },
      { isPaired: () => false }
    )
    const client = SecureChannel.connect(clientTransport, clientIdentity, {
      name: 'Client',
      expectedPublicPoint: hostIdentity.publicPoint,
      password: 'abcd efgh'
    })
    const [clientChannel, hostChannel] = await Promise.all([client, host])
    expect(clientChannel.sas).toBe(hostChannel.sas)
    expect(deriveAccessPasswordKey('ABCD-EFGH', hostIdentity.publicPoint)).toHaveLength(32)
    await Promise.all([clientChannel.close(), hostChannel.close()])

    const transcript = Buffer.from(vector.transcript, 'hex')
    const sharedSecret = Buffer.from(vector.sharedSecret, 'hex')
    const prk = hkdfExtract(transcript, sharedSecret)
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
  })

  it('rejects an incorrect access password', async () => {
    const clientIdentity = identity()
    const hostIdentity = identity()
    const [clientTransport, hostTransport] = pair()
    const accepting = SecureChannel.accept(
      hostTransport,
      hostIdentity,
      { name: 'Host', password: 'ABCD-EFGH' },
      { isPaired: () => false }
    )
    const connecting = SecureChannel.connect(clientTransport, clientIdentity, {
      name: 'Client',
      expectedPublicPoint: hostIdentity.publicPoint,
      password: 'WRONG123'
    })
    await expect(connecting).rejects.toThrow('Secure channel was rejected')
    await expect(accepting).rejects.toThrow('not authorized')
  })

  it('serializes concurrent send() calls and waits for in-flight send on close()', async () => {
    const clientIdentity = identity()
    const hostIdentity = identity()
    const [clientTransport, hostTransport] = pair()
    const originalSend = clientTransport.send.bind(clientTransport)
    let firstSendStarted = false
    let releaseFirstSend!: () => void
    const firstSendGate = new Promise<void>((resolve) => {
      releaseFirstSend = resolve
    })
    let handshakeDone = false
    clientTransport.send = async (message) => {
      if (handshakeDone && !firstSendStarted) {
        firstSendStarted = true
        await firstSendGate
      }
      await originalSend(message)
    }

    const [clientChannel, hostChannel] = await Promise.all([
      SecureChannel.connect(clientTransport, clientIdentity, {
        name: 'Client',
        expectedPublicPoint: hostIdentity.publicPoint
      }),
      SecureChannel.accept(
        hostTransport,
        hostIdentity,
        { name: 'Host' },
        { isPaired: (point) => point.equals(clientIdentity.publicPoint) }
      )
    ])
    handshakeDone = true

    const sendA = clientChannel.send(Buffer.from('first'))
    const sendB = clientChannel.send(Buffer.from('second'))
    const closing = clientChannel.close()
    releaseFirstSend()

    await Promise.all([sendA, sendB, closing])
    expect((await hostChannel.receive())?.toString()).toBe('first')
    expect((await hostChannel.receive())?.toString()).toBe('second')
    await expect(clientChannel.send(Buffer.from('after-close'))).rejects.toThrow('closed')
    await hostChannel.close()
  })
})
