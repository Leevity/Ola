import { app, safeStorage } from 'electron'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { waitForSafeStorageKeyPersistence } from './safe-storage-key-persistence'
import { canPersistSecrets } from './secure-storage-policy'

const ENVELOPE_MAGIC = Buffer.from('OLA1', 'ascii')
const IV_LENGTH = 12
const AUTH_TAG_LENGTH = 16
const MASTER_KEY_LENGTH = 32
const HEADER_LENGTH = ENVELOPE_MAGIC.length + IV_LENGTH + AUTH_TAG_LENGTH
const MASTER_KEY_DIR = 'credentials'
const MASTER_KEY_FILE = '.master-key'

let cachedKeyPath: string | null = null
let cachedMasterKey: Buffer | null = null

/**
 * On macOS, Chromium/Electron's `safeStorage` uses the legacy Login Keychain
 * (`<AppName> Safe Storage`), which prompts users for their macOS login
 * password on launch whenever signatures, helper ACLs, or prior installs differ.
 * Pairing `--use-mock-keychain` with an app-managed AES-256-GCM master key
 * avoids keychain prompts while keeping secrets encrypted at rest.
 */
export function shouldUseLocalMacSecretBackend(): boolean {
  return process.platform === 'darwin' && process.env.OLA_USE_MACOS_KEYCHAIN !== '1'
}

function resolveUserDataRoot(): string {
  try {
    if (typeof app?.getPath === 'function') {
      const userData = app.getPath('userData')
      if (userData) return userData
    }
  } catch {
    // Fall back to tmpdir only when called before Electron initializes userData.
  }
  return tmpdir()
}

function getMasterKeyPath(): string {
  const dir = join(resolveUserDataRoot(), MASTER_KEY_DIR)
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
  }
  try {
    chmodSync(dir, 0o700)
  } catch {
    // Best-effort permission hardening.
  }
  return join(dir, MASTER_KEY_FILE)
}

function loadOrCreateMasterKey(): Buffer {
  const keyPath = getMasterKeyPath()
  if (cachedMasterKey && cachedKeyPath === keyPath) {
    return cachedMasterKey
  }

  if (existsSync(keyPath)) {
    const existing = readFileSync(keyPath)
    if (existing.length !== MASTER_KEY_LENGTH) {
      throw new Error('Local secret master key is corrupted')
    }
    try {
      chmodSync(keyPath, 0o600)
    } catch {
      // Best-effort permission hardening.
    }
    cachedKeyPath = keyPath
    cachedMasterKey = existing
    return existing
  }

  const generated = randomBytes(MASTER_KEY_LENGTH)
  try {
    writeFileSync(keyPath, generated, { mode: 0o600, flag: 'wx' })
    cachedKeyPath = keyPath
    cachedMasterKey = generated
    return generated
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      const existing = readFileSync(keyPath)
      if (existing.length !== MASTER_KEY_LENGTH) {
        throw new Error('Local secret master key is corrupted')
      }
      cachedKeyPath = keyPath
      cachedMasterKey = existing
      return existing
    }
    throw error
  }
}

export function isAppSecretEncryptionAvailable(): boolean {
  if (shouldUseLocalMacSecretBackend()) {
    return true
  }
  return canPersistSecrets(safeStorage)
}

export function encryptAppSecret(plaintext: string): Buffer {
  if (!shouldUseLocalMacSecretBackend()) {
    return safeStorage.encryptString(plaintext)
  }
  const key = loadOrCreateMasterKey()
  const iv = randomBytes(IV_LENGTH)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const authTag = cipher.getAuthTag()
  return Buffer.concat([ENVELOPE_MAGIC, iv, authTag, ciphertext])
}

export const INCOMPATIBLE_APP_SECRET_FORMAT_CODE = 'INCOMPATIBLE_APP_SECRET_FORMAT'

export class IncompatibleAppSecretFormatError extends Error {
  readonly code = INCOMPATIBLE_APP_SECRET_FORMAT_CODE

  constructor(message = 'Encrypted secret format is incompatible with local macOS storage') {
    super(message)
    this.name = 'IncompatibleAppSecretFormatError'
  }
}

export function isIncompatibleAppSecretError(error: unknown): boolean {
  if (error instanceof IncompatibleAppSecretFormatError) return true
  return (
    error instanceof Error &&
    (error as { code?: unknown }).code === INCOMPATIBLE_APP_SECRET_FORMAT_CODE
  )
}

export function decryptAppSecret(payload: Buffer): string {
  if (payload.length >= HEADER_LENGTH && payload.subarray(0, 4).equals(ENVELOPE_MAGIC)) {
    const key = loadOrCreateMasterKey()
    const iv = payload.subarray(4, 4 + IV_LENGTH)
    const authTag = payload.subarray(4 + IV_LENGTH, HEADER_LENGTH)
    const ciphertext = payload.subarray(HEADER_LENGTH)
    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(authTag)
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
  }

  if (shouldUseLocalMacSecretBackend()) {
    throw new IncompatibleAppSecretFormatError()
  }
  return safeStorage.decryptString(payload)
}

export async function waitForAppSecretKeyPersistence(): Promise<void> {
  if (shouldUseLocalMacSecretBackend()) return
  await waitForSafeStorageKeyPersistence()
}

export function _resetAppSecretCryptoCacheForTests(): void {
  cachedKeyPath = null
  cachedMasterKey = null
}
