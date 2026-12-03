import {
  createECDH,
  createHmac,
  diffieHellman,
  pbkdf2Sync,
  randomBytes,
  timingSafeEqual
} from 'node:crypto'
import {
  assertIeeeP1363Signature,
  createP256PrivateKey,
  createP256PublicKey,
  deriveDeviceId,
  hkdfExpand,
  hkdfExtract,
  sha256,
  signP256,
  verifyP256
} from './crypto-primitives'
import { SecureRecordCipher } from './secure-record'

const VERSION = 1
const HELLO = 1
const REPLY = 2
const REVEAL = 3
const RESULT = 4
const LABEL_COMMIT = Buffer.from('octopus-remote/1 commit')
const LABEL_AUTH_RESPONDER = Buffer.from('octopus-remote/1 auth responder')
const LABEL_AUTH_INITIATOR = Buffer.from('octopus-remote/1 auth initiator')
const LABEL_TRANSCRIPT = Buffer.from('octopus-remote/1 transcript')
const LABEL_INITIATOR_KEY = Buffer.from('octopus-remote/1 key i2r')
const LABEL_RESPONDER_KEY = Buffer.from('octopus-remote/1 key r2i')
const LABEL_SAS = Buffer.from('octopus-remote/1 sas')
const LABEL_PASSWORD_SALT = Buffer.from('octopus-remote/1 access password')
const LABEL_PASSWORD_INITIATOR = Buffer.from('octopus-remote/1 password initiator')
const LABEL_PASSWORD_RESPONDER = Buffer.from('octopus-remote/1 password responder')
const NONCE_LENGTH = 32
const TAG_LENGTH = 16
const POINT_LENGTH = 65
const SIGNATURE_LENGTH = 64
const MAX_MESSAGE_LENGTH = 1 << 20

export interface SecureChannelTransport {
  send(message: Uint8Array): Promise<void>
  receive(maxLength: number): Promise<Buffer | null>
  close(): Promise<void>
}

export interface SecureChannelIdentity {
  publicPoint: Uint8Array
  privateScalar: Uint8Array
}

export interface SecureChannelEntropy {
  ephemeralScalar(): Uint8Array
  nonce(): Uint8Array
  /** Replays a fixed P1363 signature in vector tests; production uses Node's SHA-256 ECDSA signer. */
  sign?(privateScalar: Uint8Array, publicPoint: Uint8Array, message: Uint8Array): Uint8Array
}

export interface SecureChannelOptions {
  name: string
  kind?: 'desktop' | 'phone'
  password?: string
  entropy?: SecureChannelEntropy
}

export interface SecureChannelAcceptPolicy {
  isPaired(publicPoint: Buffer): boolean
  allowPairing?: (request: {
    publicPoint: Buffer
    deviceId: string
    sas: string
    name: string
  }) => Promise<boolean>
}

export class SecureChannel {
  private disposed = false
  private resourcesDisposed = false
  private sendQueue: Promise<void> = Promise.resolve()

  private constructor(
    private readonly transport: SecureChannelTransport,
    private readonly sendCipher: SecureRecordCipher,
    private readonly receiveCipher: SecureRecordCipher,
    public readonly peerPublicPoint: Buffer,
    public readonly peerDeviceId: string,
    public readonly peerName: string,
    public readonly sas: string
  ) {}

  static async connect(
    transport: SecureChannelTransport,
    identity: SecureChannelIdentity,
    options: SecureChannelOptions & { expectedPublicPoint?: Uint8Array; requestPairing?: boolean }
  ): Promise<SecureChannel> {
    const entropy = options.entropy ?? systemEntropy
    try {
      const ownPoint = Buffer.from(identity.publicPoint)
      const ephemeral = makeEphemeral(entropy.ephemeralScalar())
      const nonce = exact(entropy.nonce(), NONCE_LENGTH, 'nonce')
      const hello = Buffer.concat([
        Buffer.from([
          HELLO,
          VERSION,
          (options.requestPairing ? 1 : 0) | (options.password ? 2 : 0)
        ]),
        sha256(LABEL_COMMIT, ephemeral.publicPoint, nonce, ownPoint)
      ])
      await transport.send(hello)
      const reply = await read(
        transport,
        2 + POINT_LENGTH + NONCE_LENGTH + POINT_LENGTH + SIGNATURE_LENGTH
      )
      if (
        reply.length !== 2 + POINT_LENGTH + NONCE_LENGTH + POINT_LENGTH + SIGNATURE_LENGTH ||
        reply[0] !== REPLY ||
        reply[1] !== VERSION
      ) {
        throw new Error('Secure channel reply is malformed')
      }
      const peerEphemeral = reply.subarray(2, 2 + POINT_LENGTH)
      const peerNonce = reply.subarray(2 + POINT_LENGTH, 2 + POINT_LENGTH + NONCE_LENGTH)
      const peerPoint = reply.subarray(
        2 + POINT_LENGTH + NONCE_LENGTH,
        2 + POINT_LENGTH + NONCE_LENGTH + POINT_LENGTH
      )
      if (
        options.expectedPublicPoint &&
        !Buffer.from(options.expectedPublicPoint).equals(peerPoint)
      ) {
        throw new Error('Secure channel peer identity does not match the expected device')
      }
      const signature = reply.subarray(-SIGNATURE_LENGTH)
      if (
        !verifyP256(
          peerPoint,
          Buffer.concat([LABEL_AUTH_RESPONDER, hello, peerEphemeral, peerNonce, peerPoint]),
          signature
        )
      ) {
        throw new Error('Secure channel responder signature is invalid')
      }
      const transcript = sha256(LABEL_TRANSCRIPT, hello, reply, ephemeral.publicPoint, nonce)
      const [sendKey, receiveKey] = deriveKeys(ephemeral.privateScalar, peerEphemeral, transcript)
      const sendCipher = new SecureRecordCipher(sendKey)
      const receiveCipher = new SecureRecordCipher(receiveKey)
      const name = encodeName(options.name)
      const passwordKey = options.password
        ? deriveAccessPasswordKey(options.password, peerPoint)
        : undefined
      const token = passwordKey
        ? passwordProof(passwordKey, LABEL_PASSWORD_INITIATOR, transcript, ownPoint)
        : Buffer.alloc(0)
      const proof = Buffer.concat([
        ownPoint,
        signHandshake(
          identity,
          ownPoint,
          Buffer.concat([LABEL_AUTH_INITIATOR, transcript, ownPoint]),
          entropy
        ),
        Buffer.from([options.kind === 'phone' ? 2 : 1, name.length]),
        name,
        Buffer.from([token.length]),
        token
      ])
      const sealed = sendCipher.seal(proof, transcript)
      await transport.send(
        Buffer.concat([Buffer.from([REVEAL]), ephemeral.publicPoint, nonce, sealed])
      )
      const encryptedResult = await read(transport, 1024)
      const result = receiveCipher.open(encryptedResult)
      if (result.length < 4 || result[0] !== RESULT || result[1] !== 0)
        throw new Error('Secure channel was rejected')
      const nameLength = result[3]
      const proofLength = passwordKey ? 32 : 0
      if (result.length !== 4 + nameLength + proofLength)
        throw new Error('Secure channel result is malformed')
      if (passwordKey) {
        const expectedProof = passwordProof(
          passwordKey,
          LABEL_PASSWORD_RESPONDER,
          transcript,
          ownPoint
        )
        if (!timingSafeEqual(expectedProof, result.subarray(4 + nameLength))) {
          throw new Error('Secure channel responder did not prove the access password')
        }
      }
      const peerName = decodeName(result.subarray(4, 4 + nameLength))
      return new SecureChannel(
        transport,
        sendCipher,
        receiveCipher,
        peerPoint,
        deriveDeviceId(peerPoint),
        peerName,
        sas(transcript, ownPoint)
      )
    } catch (error) {
      await transport.close().catch(() => undefined)
      throw error
    }
  }

  static async accept(
    transport: SecureChannelTransport,
    identity: SecureChannelIdentity,
    options: SecureChannelOptions,
    policy: SecureChannelAcceptPolicy
  ): Promise<SecureChannel> {
    const entropy = options.entropy ?? systemEntropy
    try {
      const hello = await read(transport, 3 + 32)
      if (
        hello.length !== 35 ||
        hello[0] !== HELLO ||
        hello[1] !== VERSION ||
        (hello[2] & ~3) !== 0
      ) {
        throw new Error('Secure channel hello is malformed')
      }
      const ephemeral = makeEphemeral(entropy.ephemeralScalar())
      const nonce = exact(entropy.nonce(), NONCE_LENGTH, 'nonce')
      const ownPoint = Buffer.from(identity.publicPoint)
      const unsignedReply = Buffer.concat([
        Buffer.from([REPLY, VERSION]),
        ephemeral.publicPoint,
        nonce,
        ownPoint
      ])
      const reply = Buffer.concat([
        unsignedReply,
        signHandshake(
          identity,
          ownPoint,
          Buffer.concat([LABEL_AUTH_RESPONDER, hello, ephemeral.publicPoint, nonce, ownPoint]),
          entropy
        )
      ])
      await transport.send(reply)
      const reveal = await read(transport, 1 + POINT_LENGTH + NONCE_LENGTH + 512)
      const clearLength = 1 + POINT_LENGTH + NONCE_LENGTH
      if (
        reveal.length < clearLength + POINT_LENGTH + SIGNATURE_LENGTH + 3 + TAG_LENGTH ||
        reveal[0] !== REVEAL
      ) {
        throw new Error('Secure channel reveal is malformed')
      }
      const peerEphemeral = reveal.subarray(1, 1 + POINT_LENGTH)
      const peerNonce = reveal.subarray(1 + POINT_LENGTH, clearLength)
      const transcript = sha256(LABEL_TRANSCRIPT, hello, reply, peerEphemeral, peerNonce)
      const [receiveKey, sendKey] = deriveKeys(ephemeral.privateScalar, peerEphemeral, transcript)
      const receiveCipher = new SecureRecordCipher(receiveKey)
      const sendCipher = new SecureRecordCipher(sendKey)
      const proof = receiveCipher.open(reveal.subarray(clearLength), transcript)
      const peerPoint = proof.subarray(0, POINT_LENGTH)
      const expectedCommitment = sha256(LABEL_COMMIT, peerEphemeral, peerNonce, peerPoint)
      if (!expectedCommitment.equals(hello.subarray(3)))
        throw new Error('Secure channel commitment does not match')
      if (
        !verifyP256(
          peerPoint,
          Buffer.concat([LABEL_AUTH_INITIATOR, transcript, peerPoint]),
          proof.subarray(POINT_LENGTH, POINT_LENGTH + SIGNATURE_LENGTH)
        )
      ) {
        throw new Error('Secure channel initiator signature is invalid')
      }
      const descriptorAt = POINT_LENGTH + SIGNATURE_LENGTH
      const nameLength = proof[descriptorAt + 1]
      const tokenAt = descriptorAt + 2 + nameLength
      if (
        !nameLength ||
        tokenAt >= proof.length ||
        proof[tokenAt] > 32 ||
        tokenAt + 1 + proof[tokenAt] !== proof.length
      ) {
        throw new Error('Secure channel device description is malformed')
      }
      const peerName = decodeName(proof.subarray(descriptorAt + 2, tokenAt))
      const tokenLength = proof[tokenAt]
      const token = proof.subarray(tokenAt + 1)
      if (token.length !== tokenLength || tokenLength > 32)
        throw new Error('Secure channel token is malformed')
      const wantsPassword = (hello[2] & 2) !== 0
      let passwordKey: Buffer | undefined
      if (wantsPassword && options.password) {
        passwordKey = deriveAccessPasswordKey(options.password, ownPoint)
        const expectedToken = passwordProof(
          passwordKey,
          LABEL_PASSWORD_INITIATOR,
          transcript,
          peerPoint
        )
        if (token.length !== expectedToken.length || !timingSafeEqual(token, expectedToken))
          passwordKey = undefined
      }
      const paired = policy.isPaired(peerPoint)
      const accepted = wantsPassword
        ? Boolean(passwordKey)
        : paired ||
          Boolean(
            hello[2] & 1 &&
              (await policy.allowPairing?.({
                publicPoint: Buffer.from(peerPoint),
                deviceId: deriveDeviceId(peerPoint),
                sas: sas(transcript, peerPoint),
                name: peerName
              }))
          )
      const resultName = encodeName(options.name)
      const resultProof =
        accepted && passwordKey
          ? passwordProof(passwordKey, LABEL_PASSWORD_RESPONDER, transcript, peerPoint)
          : Buffer.alloc(0)
      await transport.send(
        sendCipher.seal(
          Buffer.concat([
            Buffer.from([
              RESULT,
              accepted ? 0 : 1,
              options.kind === 'phone' ? 2 : 1,
              resultName.length
            ]),
            resultName,
            resultProof
          ])
        )
      )
      if (!accepted) throw new Error('Secure channel peer was not authorized')
      return new SecureChannel(
        transport,
        sendCipher,
        receiveCipher,
        Buffer.from(peerPoint),
        deriveDeviceId(peerPoint),
        peerName,
        sas(transcript, peerPoint)
      )
    } catch (error) {
      await transport.close().catch(() => undefined)
      throw error
    }
  }

  async send(plaintext: Uint8Array): Promise<void> {
    this.assertOpen()
    if (plaintext.length > MAX_MESSAGE_LENGTH) {
      throw new RangeError(`Secure channel messages are limited to ${MAX_MESSAGE_LENGTH} bytes`)
    }
    const run = this.sendQueue.then(async () => {
      if (this.resourcesDisposed) throw new Error('Secure channel is closed')
      try {
        await this.transport.send(this.sendCipher.seal(plaintext))
      } catch (error) {
        this.disposed = true
        await this.disposeResources().catch(() => undefined)
        throw error
      }
    })
    this.sendQueue = run.catch(() => undefined)
    return run
  }

  async receive(maxLength = 1 << 20): Promise<Buffer | null> {
    this.assertOpen()
    if (!Number.isInteger(maxLength) || maxLength < 0 || maxLength > MAX_MESSAGE_LENGTH) {
      throw new RangeError(
        `Secure channel receive limit must be between 0 and ${MAX_MESSAGE_LENGTH}`
      )
    }
    const record = await this.transport.receive(maxLength + TAG_LENGTH)
    if (record === null) return null
    try {
      return this.receiveCipher.open(record)
    } catch (error) {
      await this.close().catch(() => undefined)
      throw error
    }
  }

  async close(): Promise<void> {
    if (this.disposed) {
      await this.disposeResources()
      return
    }
    this.disposed = true
    await this.sendQueue
    await this.disposeResources()
  }

  private async disposeResources(): Promise<void> {
    if (this.resourcesDisposed) return
    this.resourcesDisposed = true
    this.sendCipher.close()
    this.receiveCipher.close()
    await this.transport.close()
  }

  private assertOpen(): void {
    if (this.disposed) throw new Error('Secure channel is closed')
  }
}

const systemEntropy: SecureChannelEntropy = {
  ephemeralScalar: () => randomBytes(32),
  nonce: () => randomBytes(NONCE_LENGTH)
}

function signHandshake(
  identity: SecureChannelIdentity,
  publicPoint: Buffer,
  message: Buffer,
  entropy: SecureChannelEntropy
): Buffer {
  if (entropy.sign) {
    return assertIeeeP1363Signature(entropy.sign(identity.privateScalar, publicPoint, message))
  }
  return signP256(createP256PrivateKey(identity.privateScalar, publicPoint), message)
}

function exact(input: Uint8Array, length: number, label: string): Buffer {
  if (input.length !== length) throw new Error(`Secure channel ${label} has an invalid length`)
  return Buffer.from(input)
}

function makeEphemeral(scalarInput: Uint8Array): { privateScalar: Buffer; publicPoint: Buffer } {
  const privateScalar = exact(scalarInput, 32, 'ephemeral scalar')
  const ecdh = createECDH('prime256v1')
  ecdh.setPrivateKey(privateScalar)
  return { privateScalar, publicPoint: ecdh.getPublicKey(undefined, 'uncompressed') }
}

function deriveKeys(
  privateScalar: Uint8Array,
  peerPoint: Uint8Array,
  transcript: Uint8Array
): [Buffer, Buffer] {
  const privateKey = makeEphemeral(privateScalar).privateScalar
  const privateObject = createP256PrivateKey(privateKey, makeEphemeral(privateKey).publicPoint)
  const shared = diffieHellman({
    privateKey: privateObject,
    publicKey: createP256PublicKey(peerPoint)
  })
  const prk = hkdfExtract(transcript, shared)
  return [hkdfExpand(prk, LABEL_INITIATOR_KEY, 32), hkdfExpand(prk, LABEL_RESPONDER_KEY, 32)]
}

async function read(transport: SecureChannelTransport, maxLength: number): Promise<Buffer> {
  const message = await transport.receive(maxLength)
  if (!message || message.length > maxLength)
    throw new Error('Secure channel message is missing or too large')
  return message
}

function encodeName(name: string): Buffer {
  let bytes = Buffer.from(name, 'utf8')
  if (bytes.length > 64) {
    let length = 64
    while (length > 0 && (bytes[length] & 0xc0) === 0x80) length--
    bytes = bytes.subarray(0, length)
  }
  return bytes
}

function decodeName(input: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: true }).decode(input)
}

function sas(transcript: Uint8Array, initiatorPoint: Uint8Array): string {
  return computeSecureChannelSas(transcript, initiatorPoint)
}

export function computeSecureChannelSas(
  transcript: Uint8Array,
  initiatorPoint: Uint8Array
): string {
  return (sha256(LABEL_SAS, transcript, initiatorPoint).readUInt32BE(0) % 1_000_000)
    .toString()
    .padStart(6, '0')
}

export function deriveAccessPasswordKey(
  passwordInput: string,
  hostPublicPoint: Uint8Array
): Buffer {
  const normalized = passwordInput.replace(/[ \-\u00a0\t]/g, '').toUpperCase()
  if (!/^[A-Z0-9]{8}$/.test(normalized))
    throw new Error('Access password must contain eight letters or digits')
  return pbkdf2Sync(
    Buffer.from(normalized, 'ascii'),
    Buffer.concat([LABEL_PASSWORD_SALT, Buffer.from(hostPublicPoint)]),
    600_000,
    32,
    'sha256'
  )
}

function passwordProof(
  key: Uint8Array,
  label: Uint8Array,
  transcript: Uint8Array,
  initiatorPoint: Uint8Array
): Buffer {
  return createHmac('sha256', key).update(label).update(transcript).update(initiatorPoint).digest()
}
