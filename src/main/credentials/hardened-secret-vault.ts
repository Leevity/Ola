/**
 * WP-SEC-5: Unified Desktop Secret Vault & Non-Destructive Plaintext Migration.
 *
 * - Primary backend: Electron `safeStorage` (OS keychain / DPAPI / libsecret).
 * - Explicit fallback: `0600` AES-256-GCM protected file with `0600` master keyfile
 *   and explicit caller warning (NEVER silent plaintext).
 * - Non-destructive migration: read plaintext -> store -> read back & verify -> scrub plaintext.
 *   Never logs secret values.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const FILE_MAGIC = Buffer.from('OLAV2', 'ascii')
const NONCE_BYTES = 12
const TAG_BYTES = 16
const KEY_BYTES = 32

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean
  encryptString(plaintext: string): Buffer
  decryptString(encrypted: Buffer): string
}

export type SecretStorageMode = 'safeStorage' | 'protected-file-0600'

export interface HardenedSecretVaultOptions {
  vaultDir: string
  safeStorage?: SafeStorageLike | null
  onFallbackWarning?: (reason: string) => void
}

export interface SecretMigrationResult {
  migratedKeys: string[]
  skippedKeys: string[]
  storageMode: SecretStorageMode
  verified: boolean
}

export class HardenedSecretVault {
  private readonly vaultDir: string
  private readonly vaultFilePath: string
  private readonly masterKeyPath: string
  private readonly safeStorage: SafeStorageLike | null
  private readonly onFallbackWarning?: (reason: string) => void
  private fallbackWarned = false

  constructor(options: HardenedSecretVaultOptions) {
    this.vaultDir = path.resolve(options.vaultDir)
    this.vaultFilePath = path.join(this.vaultDir, 'vault.enc')
    this.masterKeyPath = path.join(this.vaultDir, '.vault-master.key')
    this.safeStorage = options.safeStorage ?? null
    this.onFallbackWarning = options.onFallbackWarning
  }

  getStorageMode(): SecretStorageMode {
    if (this.safeStorage && this.safeStorage.isEncryptionAvailable()) {
      return 'safeStorage'
    }
    return 'protected-file-0600'
  }

  private ensureVaultDir(): void {
    fs.mkdirSync(this.vaultDir, { recursive: true, mode: 0o700 })
    if (process.platform !== 'win32') {
      try {
        fs.chmodSync(this.vaultDir, 0o700)
      } catch {
        // Best-effort permission hardening.
      }
    }
  }

  private loadOrCreateFallbackMasterKey(): Buffer {
    this.ensureVaultDir()
    if (fs.existsSync(this.masterKeyPath)) {
      const key = fs.readFileSync(this.masterKeyPath)
      if (key.length !== KEY_BYTES) {
        throw new Error('Protected vault master key is corrupted')
      }
      if (process.platform !== 'win32') {
        fs.chmodSync(this.masterKeyPath, 0o600)
      }
      return key
    }
    const key = randomBytes(KEY_BYTES)
    fs.writeFileSync(this.masterKeyPath, key, { mode: 0o600 })
    if (process.platform !== 'win32') {
      fs.chmodSync(this.masterKeyPath, 0o600)
    }
    return key
  }

  private encryptRecordMap(records: Record<string, string>): Buffer {
    const serialized = JSON.stringify(records)
    const mode = this.getStorageMode()
    if (mode === 'safeStorage' && this.safeStorage) {
      const cipherBuf = this.safeStorage.encryptString(serialized)
      return Buffer.concat([FILE_MAGIC, Buffer.from([1]), cipherBuf])
    }

    if (!this.fallbackWarned) {
      this.fallbackWarned = true
      this.onFallbackWarning?.(
        'OS safeStorage is unavailable; storing encrypted secrets in a 0600 protected vault file.'
      )
    }
    const masterKey = this.loadOrCreateFallbackMasterKey()
    const nonce = randomBytes(NONCE_BYTES)
    const cipher = createCipheriv('aes-256-gcm', masterKey, nonce, { authTagLength: TAG_BYTES })
    cipher.setAAD(Buffer.from('ola-vault-fallback-v2', 'utf8'))
    const encrypted = Buffer.concat([cipher.update(serialized, 'utf8'), cipher.final()])
    const tag = cipher.getAuthTag()
    return Buffer.concat([FILE_MAGIC, Buffer.from([2]), nonce, tag, encrypted])
  }

  private decryptRecordMap(payload: Buffer): Record<string, string> {
    if (
      payload.length < FILE_MAGIC.length + 1 ||
      !payload.subarray(0, FILE_MAGIC.length).equals(FILE_MAGIC)
    ) {
      throw new Error('Corrupted secret vault header')
    }
    const modeByte = payload[FILE_MAGIC.length]
    const body = payload.subarray(FILE_MAGIC.length + 1)
    let serialized: string
    if (modeByte === 1) {
      if (!this.safeStorage || !this.safeStorage.isEncryptionAvailable()) {
        throw new Error('safeStorage is required to decrypt safeStorage-backed vault')
      }
      serialized = this.safeStorage.decryptString(body)
    } else if (modeByte === 2) {
      if (body.length < NONCE_BYTES + TAG_BYTES) {
        throw new Error('Corrupted protected-file vault payload')
      }
      const masterKey = this.loadOrCreateFallbackMasterKey()
      const nonce = body.subarray(0, NONCE_BYTES)
      const tag = body.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES)
      const ciphertext = body.subarray(NONCE_BYTES + TAG_BYTES)
      const decipher = createDecipheriv('aes-256-gcm', masterKey, nonce, {
        authTagLength: TAG_BYTES
      })
      decipher.setAAD(Buffer.from('ola-vault-fallback-v2', 'utf8'))
      decipher.setAuthTag(tag)
      serialized = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
    } else {
      throw new Error(`Unsupported vault storage mode byte: ${modeByte}`)
    }
    const parsed = JSON.parse(serialized) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Invalid secret vault structure')
    }
    return parsed as Record<string, string>
  }

  private readAll(): Record<string, string> {
    if (!fs.existsSync(this.vaultFilePath)) return {}
    return this.decryptRecordMap(fs.readFileSync(this.vaultFilePath))
  }

  private writeAll(records: Record<string, string>): void {
    this.ensureVaultDir()
    const encrypted = this.encryptRecordMap(records)
    const tmpPath = `${this.vaultFilePath}.${process.pid}.${Date.now()}.tmp`
    fs.writeFileSync(tmpPath, encrypted, { mode: 0o600 })
    if (process.platform !== 'win32') {
      fs.chmodSync(tmpPath, 0o600)
    }
    fs.renameSync(tmpPath, this.vaultFilePath)
    if (process.platform !== 'win32') {
      fs.chmodSync(this.vaultFilePath, 0o600)
    }
  }

  setSecret(key: string, value: string): void {
    const trimmedKey = key.trim()
    if (!trimmedKey) throw new Error('Secret key must be non-empty')
    const records = this.readAll()
    records[trimmedKey] = value
    this.writeAll(records)
  }

  getSecret(key: string): string | null {
    const records = this.readAll()
    return Object.prototype.hasOwnProperty.call(records, key) ? records[key] : null
  }

  deleteSecret(key: string): boolean {
    const records = this.readAll()
    if (!Object.prototype.hasOwnProperty.call(records, key)) return false
    delete records[key]
    this.writeAll(records)
    return true
  }

  listKeys(): string[] {
    return Object.keys(this.readAll()).sort()
  }
}

/**
 * One-time non-destructive plaintext secret migration:
 *   1. Read legacy plaintext fields from `configPath`
 *   2. Store each field into `vault`
 *   3. Read back from `vault` and verify exact equality
 *   4. ONLY after verified read-back, remove plaintext fields from `configPath` atomically
 */
export function migratePlaintextSecretsToVault(params: {
  configPath: string
  vault: HardenedSecretVault
  secretFieldNames: readonly string[]
}): SecretMigrationResult {
  const { configPath, vault, secretFieldNames } = params
  if (!fs.existsSync(configPath)) {
    return {
      migratedKeys: [],
      skippedKeys: [...secretFieldNames],
      storageMode: vault.getStorageMode(),
      verified: true
    }
  }

  const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Record<string, unknown>
  const toMigrate: Array<{ field: string; value: string }> = []
  const skippedKeys: string[] = []

  for (const field of secretFieldNames) {
    const val = raw[field]
    if (typeof val === 'string' && val.length > 0) {
      toMigrate.push({ field, value: val })
    } else {
      skippedKeys.push(field)
    }
  }

  if (toMigrate.length === 0) {
    return {
      migratedKeys: [],
      skippedKeys,
      storageMode: vault.getStorageMode(),
      verified: true
    }
  }

  // Step 2: Store all secrets into encrypted vault
  for (const item of toMigrate) {
    vault.setSecret(item.field, item.value)
  }

  // Step 3: Verify exact read-back BEFORE touching original config file
  for (const item of toMigrate) {
    const readBack = vault.getSecret(item.field)
    if (readBack !== item.value) {
      throw new Error(
        `Secret migration verification failed for field "${item.field}"; plaintext preserved.`
      )
    }
  }

  // Step 4: Scrub plaintext fields atomically only after verification succeeded
  const cleaned: Record<string, unknown> = { ...raw }
  for (const item of toMigrate) {
    delete cleaned[item.field]
  }
  cleaned.secretsMigratedAt = new Date().toISOString()

  const tmpPath = `${configPath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmpPath, `${JSON.stringify(cleaned, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600
  })
  if (process.platform !== 'win32') {
    fs.chmodSync(tmpPath, 0o600)
  }
  fs.renameSync(tmpPath, configPath)

  return {
    migratedKeys: toMigrate.map((i) => i.field),
    skippedKeys,
    storageMode: vault.getStorageMode(),
    verified: true
  }
}
