import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  HardenedSecretVault,
  migratePlaintextSecretsToVault,
  type SafeStorageLike
} from '../../src/main/credentials/hardened-secret-vault'
import {
  assertStrictKeyFilePermissions,
  InsecureKeyFilePermissionsError,
  loadNodeCredential
} from '../../src/node/node-secret-loader'
import { loadOrCreateNodeIdentity, parseOlaNodeArgs } from '../../src/node/ola-node'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeMockSafeStorage(available: boolean): SafeStorageLike {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plaintext: string) =>
      Buffer.concat([Buffer.from('MOCKSS:'), Buffer.from(plaintext, 'utf8').reverse()]),
    decryptString: (encrypted: Buffer) => {
      const prefix = Buffer.from('MOCKSS:')
      if (!encrypted.subarray(0, prefix.length).equals(prefix)) {
        throw new Error('Bad mock safeStorage payload')
      }
      return Buffer.from(encrypted.subarray(prefix.length)).reverse().toString('utf8')
    }
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('WP-SEC-5 desktop safeStorage vault, non-destructive migration & ola-node 0600/LoadCredential', () => {
  it('stores secrets via safeStorage when available and enforces 0600 on disk', () => {
    const dir = makeTempDir('ola-sec5-ss-')
    const vault = new HardenedSecretVault({
      vaultDir: dir,
      safeStorage: makeMockSafeStorage(true)
    })

    expect(vault.getStorageMode()).toBe('safeStorage')
    vault.setSecret('deviceToken', 'tok_super_secret_123')
    expect(vault.getSecret('deviceToken')).toBe('tok_super_secret_123')

    const vaultFile = path.join(dir, 'vault.enc')
    expect(fs.readFileSync(vaultFile, 'utf8')).not.toContain('tok_super_secret_123')
    if (process.platform !== 'win32') {
      expect(fs.statSync(vaultFile).mode & 0o777).toBe(0o600)
    }
  })

  it('falls back to 0600 encrypted file with explicit warning when safeStorage is unavailable', () => {
    const dir = makeTempDir('ola-sec5-fb-')
    const warnings: string[] = []
    const vault = new HardenedSecretVault({
      vaultDir: dir,
      safeStorage: makeMockSafeStorage(false),
      onFallbackWarning: (msg) => warnings.push(msg)
    })

    expect(vault.getStorageMode()).toBe('protected-file-0600')
    vault.setSecret('accountRootKey', 'ark_hex_secret_999')
    expect(vault.getSecret('accountRootKey')).toBe('ark_hex_secret_999')
    expect(warnings.length).toBe(1)
    expect(warnings[0]).toContain('0600')

    const rawBytes = fs.readFileSync(path.join(dir, 'vault.enc'), 'utf8')
    expect(rawBytes).not.toContain('ark_hex_secret_999')
  })

  it('performs one-time non-destructive migration: read -> store -> verify -> scrub plaintext', () => {
    const dir = makeTempDir('ola-sec5-mig-')
    const configPath = path.join(dir, 'legacy-config.json')
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        theme: 'dark',
        apiKey: 'sk-test-plaintext-1',
        deviceToken: 'dt-test-plaintext-2'
      }),
      'utf8'
    )

    const vault = new HardenedSecretVault({
      vaultDir: path.join(dir, 'vault'),
      safeStorage: makeMockSafeStorage(true)
    })

    const result = migratePlaintextSecretsToVault({
      configPath,
      vault,
      secretFieldNames: ['apiKey', 'deviceToken', 'missingField']
    })

    expect(result.verified).toBe(true)
    expect(result.migratedKeys).toEqual(['apiKey', 'deviceToken'])
    expect(result.skippedKeys).toEqual(['missingField'])
    expect(vault.getSecret('apiKey')).toBe('sk-test-plaintext-1')
    expect(vault.getSecret('deviceToken')).toBe('dt-test-plaintext-2')

    const cleaned = JSON.parse(fs.readFileSync(configPath, 'utf8'))
    expect(cleaned.theme).toBe('dark')
    expect(cleaned.apiKey).toBeUndefined()
    expect(cleaned.deviceToken).toBeUndefined()
    expect(typeof cleaned.secretsMigratedAt).toBe('string')
  })

  it('preserves original plaintext config if vault verification fails', () => {
    const dir = makeTempDir('ola-sec5-fail-')
    const configPath = path.join(dir, 'legacy-config.json')
    fs.writeFileSync(configPath, JSON.stringify({ apiKey: 'sk-keep-me' }), 'utf8')

    const brokenVault = {
      getStorageMode: () => 'safeStorage' as const,
      setSecret: () => undefined,
      getSecret: () => 'corrupted-readback'
    } as unknown as HardenedSecretVault

    expect(() =>
      migratePlaintextSecretsToVault({
        configPath,
        vault: brokenVault,
        secretFieldNames: ['apiKey']
      })
    ).toThrow(/verification failed/i)

    const stillIntact = JSON.parse(fs.readFileSync(configPath, 'utf8'))
    expect(stillIntact.apiKey).toBe('sk-keep-me')
  })

  it('refuses ola-node startup when node-identity.json has overly broad permissions (0644)', () => {
    if (process.platform === 'win32') return
    const dir = makeTempDir('ola-sec5-node-')
    const identity = loadOrCreateNodeIdentity(dir)
    const idPath = path.join(dir, 'node-identity.json')
    expect(fs.statSync(idPath).mode & 0o777).toBe(0o600)

    // Broaden permissions to 0644 -> must refuse startup
    fs.chmodSync(idPath, 0o644)
    expect(() => assertStrictKeyFilePermissions(idPath)).toThrow(InsecureKeyFilePermissionsError)
    expect(() => loadOrCreateNodeIdentity(dir)).toThrow(InsecureKeyFilePermissionsError)

    // Restore 0600 -> succeeds and returns same identity
    fs.chmodSync(idPath, 0o600)
    const reloaded = loadOrCreateNodeIdentity(dir)
    expect(reloaded.publicKey).toBe(identity.publicKey)
  })

  it('injects ola-node tokens from systemd LoadCredential ($CREDENTIALS_DIRECTORY)', () => {
    const credDir = makeTempDir('ola-sec5-cred-')
    fs.writeFileSync(path.join(credDir, 'ola-access-token'), 'jwt-from-systemd\n', { mode: 0o600 })
    fs.writeFileSync(path.join(credDir, 'ola-device-token'), 'dev-jwt-from-systemd\n', {
      mode: 0o600
    })

    const resolved = loadNodeCredential(
      { credentialName: 'ola-access-token', envVar: 'OLA_ACCESS_TOKEN', cliValue: 'cli-fallback' },
      { CREDENTIALS_DIRECTORY: credDir }
    )
    expect(resolved).toEqual({ value: 'jwt-from-systemd', source: 'systemd-credential' })

    const opts = parseOlaNodeArgs(['--node-id', 'edge-1'], { CREDENTIALS_DIRECTORY: credDir })
    expect(opts.accessToken).toBe('jwt-from-systemd')
    expect(opts.deviceToken).toBe('dev-jwt-from-systemd')
  })
})
