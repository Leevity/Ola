import {
  createECDH,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  randomBytes,
  sign,
  verify,
  type KeyObject
} from 'node:crypto'

export const P256_POINT_LENGTH = 65
export const P256_SIGNATURE_LENGTH = 64
export const SHA256_LENGTH = 32
export const AES256_KEY_LENGTH = 32
const FIELD_P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn
const CURVE_B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567'

function bytesToBigInt(bytes: Uint8Array): bigint {
  return BigInt(`0x${Buffer.from(bytes).toString('hex') || '0'}`)
}

function fixedBigInt(value: bigint, length: number): Buffer {
  const hex = value.toString(16).padStart(length * 2, '0')
  if (hex.length > length * 2) throw new Error('Integer does not fit in requested byte length')
  return Buffer.from(hex, 'hex')
}

export function assertValidP256Point(point: Uint8Array): void {
  if (point.length !== P256_POINT_LENGTH || point[0] !== 0x04) {
    throw new Error('P-256 public key must be a 65 byte uncompressed point')
  }
  const x = bytesToBigInt(point.subarray(1, 33))
  const y = bytesToBigInt(point.subarray(33, 65))
  if (x >= FIELD_P || y >= FIELD_P) throw new Error('P-256 point coordinate is out of range')
  const left = (y * y) % FIELD_P
  const right = (((((x * x) % FIELD_P) * x - 3n * x + CURVE_B) % FIELD_P) + FIELD_P) % FIELD_P
  if (left !== right) throw new Error('Point is not on the P-256 curve')
}

export function sha256(...parts: Uint8Array[]): Buffer {
  const hash = createHash('sha256')
  for (const part of parts) hash.update(part)
  return hash.digest()
}

export function base32LowercaseNoPad(input: Uint8Array): string {
  let buffer = 0
  let bits = 0
  let output = ''
  for (const byte of input) {
    buffer = (buffer << 8) | byte
    bits += 8
    while (bits >= 5) {
      output += BASE32[(buffer >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) output += BASE32[(buffer << (5 - bits)) & 31]
  return output
}

export function deriveDeviceId(publicPoint: Uint8Array): string {
  assertValidP256Point(publicPoint)
  return base32LowercaseNoPad(sha256(publicPoint).subarray(0, 16))
}

function base64Url(value: Uint8Array): string {
  return Buffer.from(value).toString('base64url')
}

export function createP256PrivateKey(
  privateScalar: Uint8Array,
  publicPoint: Uint8Array
): KeyObject {
  assertValidP256Point(publicPoint)
  if (privateScalar.length !== 32 || bytesToBigInt(privateScalar) === 0n) {
    throw new Error('P-256 private scalar must be 32 nonzero bytes')
  }
  const ecdh = createECDH('prime256v1')
  ecdh.setPrivateKey(privateScalar)
  if (!ecdh.getPublicKey(undefined, 'uncompressed').equals(Buffer.from(publicPoint))) {
    throw new Error('P-256 private scalar does not match its public point')
  }
  return createPrivateKey({
    format: 'jwk',
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: base64Url(publicPoint.subarray(1, 33)),
      y: base64Url(publicPoint.subarray(33, 65)),
      d: base64Url(privateScalar)
    }
  })
}

export function createP256PublicKey(publicPoint: Uint8Array): KeyObject {
  assertValidP256Point(publicPoint)
  return createPublicKey({
    format: 'jwk',
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: base64Url(publicPoint.subarray(1, 33)),
      y: base64Url(publicPoint.subarray(33, 65))
    }
  })
}

export function signP256(privateKey: KeyObject, message: Uint8Array): Buffer {
  const signature = sign('sha256', message, { key: privateKey, dsaEncoding: 'ieee-p1363' })
  return assertIeeeP1363Signature(signature)
}

export function verifyP256(
  publicPoint: Uint8Array,
  message: Uint8Array,
  signature: Uint8Array
): boolean {
  const p1363 = assertIeeeP1363Signature(signature)
  return verify(
    'sha256',
    message,
    { key: createP256PublicKey(publicPoint), dsaEncoding: 'ieee-p1363' },
    p1363
  )
}

export function assertIeeeP1363Signature(signature: Uint8Array): Buffer {
  if (signature.length !== P256_SIGNATURE_LENGTH)
    throw new Error('P-256 signature must be 64 byte IEEE P1363')
  const r = bytesToBigInt(signature.subarray(0, 32))
  const s = bytesToBigInt(signature.subarray(32, 64))
  if (r === 0n || s === 0n) throw new Error('P-256 signature scalar cannot be zero')
  return Buffer.from(signature)
}

function derLength(length: number): Buffer {
  if (length < 0x80) return Buffer.from([length])
  const bytes: number[] = []
  for (let value = length; value > 0; value >>>= 8) bytes.unshift(value & 0xff)
  return Buffer.from([0x80 | bytes.length, ...bytes])
}

function derInteger(value: Uint8Array): Buffer {
  let offset = 0
  while (offset < value.length - 1 && value[offset] === 0) offset++
  let integer = Buffer.from(value.subarray(offset))
  if (integer[0] & 0x80) integer = Buffer.concat([Buffer.from([0]), integer])
  return Buffer.concat([Buffer.from([0x02]), derLength(integer.length), integer])
}

export function p1363ToDer(signature: Uint8Array): Buffer {
  const raw = assertIeeeP1363Signature(signature)
  const body = Buffer.concat([derInteger(raw.subarray(0, 32)), derInteger(raw.subarray(32, 64))])
  return Buffer.concat([Buffer.from([0x30]), derLength(body.length), body])
}

export function derToP1363(der: Uint8Array): Buffer {
  const bytes = Buffer.from(der)
  let cursor = 0
  const readLength = (): number => {
    const first = bytes[cursor++]
    if (first === undefined) throw new Error('Malformed DER signature length')
    if (first < 0x80) return first
    const count = first & 0x7f
    if (count === 0 || count > 2 || cursor + count > bytes.length)
      throw new Error('Malformed DER signature length')
    let result = 0
    for (let index = 0; index < count; index++) result = result * 256 + bytes[cursor++]
    if (result < 0x80) throw new Error('Non-canonical DER signature length')
    return result
  }
  if (bytes[cursor++] !== 0x30) throw new Error('DER signature must be a sequence')
  const sequenceLength = readLength()
  if (cursor + sequenceLength !== bytes.length)
    throw new Error('DER signature sequence length mismatch')
  const readInt = (): Buffer => {
    if (bytes[cursor++] !== 0x02) throw new Error('DER signature value must be an integer')
    const length = readLength()
    if (!length || cursor + length > bytes.length) throw new Error('Malformed DER integer')
    let value = bytes.subarray(cursor, cursor + length)
    cursor += length
    if (value[0] & 0x80) throw new Error('DER integer cannot be negative')
    if (value.length > 1 && value[0] === 0 && !(value[1] & 0x80))
      throw new Error('Non-canonical DER integer')
    if (value[0] === 0) value = value.subarray(1)
    if (value.length > 32) throw new Error('DER integer exceeds P-256 scalar width')
    return Buffer.concat([Buffer.alloc(32 - value.length), value])
  }
  const r = readInt()
  const s = readInt()
  if (cursor !== bytes.length) throw new Error('Unexpected bytes after DER signature')
  return assertIeeeP1363Signature(Buffer.concat([r, s]))
}

export function hkdfExtract(salt: Uint8Array, inputKeyMaterial: Uint8Array): Buffer {
  return createHmac('sha256', salt).update(inputKeyMaterial).digest()
}

export function hkdfExpand(prk: Uint8Array, info: Uint8Array, length: number): Buffer {
  if (!Number.isInteger(length) || length < 0 || length > 255 * SHA256_LENGTH) {
    throw new Error('HKDF output length is invalid')
  }
  const blocks: Buffer[] = []
  let previous = Buffer.alloc(0)
  for (let counter = 1; Buffer.concat(blocks).length < length; counter++) {
    previous = createHmac('sha256', prk)
      .update(previous)
      .update(info)
      .update(Buffer.from([counter]))
      .digest()
    blocks.push(previous)
  }
  return Buffer.concat(blocks).subarray(0, length)
}

export function randomP256Entropy(length: number): Buffer {
  return randomBytes(length)
}

export function fixedWidthBigInt(value: bigint): Buffer {
  return fixedBigInt(value, 32)
}
