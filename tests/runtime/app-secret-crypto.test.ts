import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({ root: '' }))

vi.mock('electron', () => ({
  app: {
    isReady: () => true,
    isPackaged: false,
    getVersion: () => '1.1.2',
    getPath: (name: string) =>
      name === 'sessionData' ? join(fixture.root, 'session-data') : fixture.root
  },
  shell: {
    openExternal: vi.fn(async () => undefined)
  },
  safeStorage: {
    isEncryptionAvailable: vi.fn(() => true),
    getSelectedStorageBackend: vi.fn(() => 'dpapi'),
    encryptString: vi.fn((value: string) => Buffer.from(`safe:${value}`, 'utf8')),
    decryptString: vi.fn((value: Buffer) => {
      const text = value.toString('utf8')
      if (!text.startsWith('safe:')) throw new Error('Invalid safeStorage payload')
      return text.slice('safe:'.length)
    })
  }
}))

const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
const originalOptIn = process.env.OLA_USE_MACOS_KEYCHAIN

function setPlatform(value: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value, configurable: true })
}

beforeEach(async () => {
  fixture.root = await mkdtemp(join(tmpdir(), 'ola-app-secret-crypto-'))
  delete process.env.OLA_USE_MACOS_KEYCHAIN
  vi.resetModules()
})

afterEach(async () => {
  if (originalPlatform) {
    Object.defineProperty(process, 'platform', originalPlatform)
  }
  if (originalOptIn === undefined) delete process.env.OLA_USE_MACOS_KEYCHAIN
  else process.env.OLA_USE_MACOS_KEYCHAIN = originalOptIn
  vi.restoreAllMocks()
  await rm(fixture.root, { recursive: true, force: true })
})

describe('app-secret-crypto', () => {
  it('uses local AES-256-GCM on macOS without touching Electron safeStorage', async () => {
    setPlatform('darwin')
    const { safeStorage } = await import('electron')
    const cryptoMod = await import('../../src/main/credentials/app-secret-crypto')

    expect(cryptoMod.shouldUseLocalMacSecretBackend()).toBe(true)
    expect(cryptoMod.isAppSecretEncryptionAvailable()).toBe(true)

    const ciphertext1 = cryptoMod.encryptAppSecret('super-secret-api-key')
    const ciphertext2 = cryptoMod.encryptAppSecret('super-secret-api-key')

    expect(ciphertext1.subarray(0, 4).toString('ascii')).toBe('OLA1')
    expect(ciphertext1.toString('utf8')).not.toContain('super-secret-api-key')
    // Random IV ensures identical plaintexts encrypt differently.
    expect(ciphertext1.equals(ciphertext2)).toBe(false)
    expect(cryptoMod.decryptAppSecret(ciphertext1)).toBe('super-secret-api-key')
    expect(cryptoMod.decryptAppSecret(ciphertext2)).toBe('super-secret-api-key')

    // Must never invoke macOS Keychain via Electron safeStorage.
    expect(safeStorage.isEncryptionAvailable).not.toHaveBeenCalled()
    expect(safeStorage.encryptString).not.toHaveBeenCalled()
    expect(safeStorage.decryptString).not.toHaveBeenCalled()

    // Master key file must be user-private (0o600).
    const keyStat = await stat(join(fixture.root, 'credentials', '.master-key'))
    expect(keyStat.size).toBe(32)
    expect(keyStat.mode & 0o777).toBe(0o600)

    // Tampered ciphertext must fail authentication.
    const tampered = Buffer.from(ciphertext1)
    tampered[tampered.length - 1] ^= 0xff
    expect(() => cryptoMod.decryptAppSecret(tampered)).toThrow()
  })

  it('persists the macOS local master key across reloads', async () => {
    setPlatform('darwin')
    const first = await import('../../src/main/credentials/app-secret-crypto')
    const ciphertext = first.encryptAppSecret('persisted-token')

    vi.resetModules()
    const second = await import('../../src/main/credentials/app-secret-crypto')
    expect(second.decryptAppSecret(ciphertext)).toBe('persisted-token')
  })

  it('delegates to Electron safeStorage on non-macOS platforms', async () => {
    setPlatform('win32')
    const { safeStorage } = await import('electron')
    const cryptoMod = await import('../../src/main/credentials/app-secret-crypto')

    expect(cryptoMod.shouldUseLocalMacSecretBackend()).toBe(false)
    expect(cryptoMod.isAppSecretEncryptionAvailable()).toBe(true)
    const encrypted = cryptoMod.encryptAppSecret('win-secret')
    expect(encrypted.toString('utf8')).toBe('safe:win-secret')
    expect(cryptoMod.decryptAppSecret(encrypted)).toBe('win-secret')
    expect(safeStorage.encryptString).toHaveBeenCalledWith('win-secret')
    expect(safeStorage.decryptString).toHaveBeenCalledTimes(1)
  })

  it('throws a typed incompatible format error for legacy macOS safeStorage blobs', async () => {
    setPlatform('darwin')
    const cryptoMod = await import('../../src/main/credentials/app-secret-crypto')
    const legacyBlob = Buffer.from('v10legacy-keychain-ciphertext', 'utf8')

    let caught: unknown
    try {
      cryptoMod.decryptAppSecret(legacyBlob)
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(cryptoMod.IncompatibleAppSecretFormatError)
    expect(cryptoMod.isIncompatibleAppSecretError(caught)).toBe(true)
  })

  it('auto-recovers legacy incompatible auth, mesh identity, and p256 identity files on macOS', async () => {
    setPlatform('darwin')
    const legacyBlob = Buffer.from('v10legacy-keychain-ciphertext', 'utf8')
    const remoteAuthFile = join(fixture.root, 'remote-auth.bin')
    const meshIdentityFile = join(fixture.root, 'mesh-node-identity.bin')
    const p256IdentityFile = join(fixture.root, 'e2e-p256-identity.bin')

    await writeFile(remoteAuthFile, legacyBlob)
    await writeFile(meshIdentityFile, legacyBlob)
    await writeFile(p256IdentityFile, legacyBlob)

    const accountClient = await import('../../src/main/remote/account-client')
    const meshNode = await import('../../src/main/remote/mesh-node')
    const p256 = await import('../../src/main/remote/e2e/p256-identity')

    const hydrated = await accountClient.invokeRemoteAccount({
      apiBaseUrl: 'https://lbxai.cn',
      operation: 'hydrate'
    })
    expect(hydrated).toEqual({ account: null, device: null })
    expect(existsSync(remoteAuthFile)).toBe(false)

    const meshIdentity = await meshNode.loadDesktopMeshIdentity()
    expect(meshIdentity.nodeKeyId).toMatch(/^key-/)
    const meshRaw = await readFile(meshIdentityFile)
    expect(meshRaw.subarray(0, 4).toString('ascii')).toBe('OLA1')
    expect(await meshNode.loadDesktopMeshIdentity()).toEqual(meshIdentity)

    const p256Identity = await p256.loadP256DeviceIdentity()
    expect(p256Identity.deviceId.length).toBeGreaterThan(0)
    const p256Raw = await readFile(p256IdentityFile)
    expect(p256Raw.subarray(0, 4).toString('ascii')).toBe('OLA1')
    expect((await p256.loadP256DeviceIdentity()).deviceId).toBe(p256Identity.deviceId)
  })

  it('auto-recovers legacy incompatible provider and MCP secret stores on macOS by backing them up', async () => {
    setPlatform('darwin')
    const legacyBlob = Buffer.from('v10legacy-keychain-ciphertext', 'utf8')
    const providerSecretsFile = join(fixture.root, 'providers-secrets.bin')
    const mcpOAuthFile = join(fixture.root, 'mcp-oauth.bin')

    await writeFile(providerSecretsFile, legacyBlob)
    await writeFile(mcpOAuthFile, legacyBlob)

    const { EncryptedExtensionSecretStore } = await import(
      '../../src/main/extensions/extension-secret-store'
    )
    const { McpOAuthCredentialStore } = await import('../../src/main/mcp/mcp-oauth-store')

    const providerStore = new EncryptedExtensionSecretStore(providerSecretsFile)
    expect(await providerStore.get('provider-deepseek', 'auth-v1')).toBe('')
    expect(existsSync(`${providerSecretsFile}.legacy-keychain.bak`)).toBe(true)
    expect(await readFile(`${providerSecretsFile}.legacy-keychain.bak`)).toEqual(legacyBlob)

    await providerStore.set('provider-deepseek', 'auth-v1', JSON.stringify({ apiKey: 'sk-fresh' }))
    const freshProviderRaw = await readFile(providerSecretsFile)
    expect(freshProviderRaw.subarray(0, 4).toString('ascii')).toBe('OLA1')
    expect(await providerStore.get('provider-deepseek', 'auth-v1')).toBe(
      JSON.stringify({ apiKey: 'sk-fresh' })
    )

    const mcpStore = new McpOAuthCredentialStore(mcpOAuthFile)
    expect(await mcpStore.read('server-1')).toEqual({})
    expect(existsSync(`${mcpOAuthFile}.legacy-keychain.bak`)).toBe(true)
    await mcpStore.patch('server-1', { state: 'oauth-state-1' })
    const freshMcpRaw = await readFile(mcpOAuthFile)
    expect(freshMcpRaw.subarray(0, 4).toString('ascii')).toBe('OLA1')
    expect((await mcpStore.read('server-1')).state).toBe('oauth-state-1')
  })
})
