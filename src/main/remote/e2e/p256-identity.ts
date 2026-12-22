import { app } from 'electron'
import { generateKeyPairSync } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  decryptAppSecret,
  encryptAppSecret,
  isAppSecretEncryptionAvailable,
  isIncompatibleAppSecretError,
  waitForAppSecretKeyPersistence
} from '../../credentials/app-secret-crypto'
import { assertValidP256Point, createP256PrivateKey, deriveDeviceId } from './crypto-primitives'

const IDENTITY_FILE = 'e2e-p256-identity.bin'

export interface P256DeviceIdentity {
  deviceId: string
  publicPoint: Buffer
  privateScalar: Buffer
}

function identityPath(): string {
  return join(app.getPath('userData'), IDENTITY_FILE)
}

function validateIdentity(value: unknown): P256DeviceIdentity {
  if (!value || typeof value !== 'object') throw new Error('Stored P-256 identity is invalid')
  const record = value as Record<string, unknown>
  if (typeof record.publicPoint !== 'string' || typeof record.privateScalar !== 'string') {
    throw new Error('Stored P-256 identity is incomplete')
  }
  const publicPoint = Buffer.from(record.publicPoint, 'base64url')
  const privateScalar = Buffer.from(record.privateScalar, 'base64url')
  assertValidP256Point(publicPoint)
  createP256PrivateKey(privateScalar, publicPoint)
  const deviceId = deriveDeviceId(publicPoint)
  if (record.deviceId !== deviceId)
    throw new Error('Stored P-256 identity does not match its device id')
  return { deviceId, publicPoint, privateScalar }
}

export async function loadP256DeviceIdentity(): Promise<P256DeviceIdentity> {
  if (!isAppSecretEncryptionAvailable())
    throw new Error('OS secure storage is required for P-256 identity')
  try {
    const encrypted = await readFile(identityPath())
    return validateIdentity(JSON.parse(decryptAppSecret(encrypted)) as unknown)
  } catch (error) {
    if (isIncompatibleAppSecretError(error)) {
      console.warn(
        '[P256Identity] Legacy incompatible P-256 identity detected; regenerating with local storage.'
      )
    } else if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error
    }
  }
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const privateJwk = privateKey.export({ format: 'jwk' })
  const publicJwk = publicKey.export({ format: 'jwk' })
  if (!privateJwk.d || !publicJwk.x || !publicJwk.y) throw new Error('P-256 key export failed')
  const publicPoint = Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from(publicJwk.x, 'base64url'),
    Buffer.from(publicJwk.y, 'base64url')
  ])
  const identity = validateIdentity({
    deviceId: deriveDeviceId(publicPoint),
    publicPoint: publicPoint.toString('base64url'),
    privateScalar: Buffer.from(privateJwk.d, 'base64url').toString('base64url')
  })
  await mkdir(app.getPath('userData'), { recursive: true })
  const target = identityPath()
  const temporary = `${target}.${process.pid}.tmp`
  const encrypted = encryptAppSecret(
    JSON.stringify({
      deviceId: identity.deviceId,
      publicPoint: identity.publicPoint.toString('base64url'),
      privateScalar: identity.privateScalar.toString('base64url')
    })
  )
  await waitForAppSecretKeyPersistence()
  await writeFile(temporary, encrypted, { mode: 0o600 })
  await rename(temporary, target)
  return identity
}
