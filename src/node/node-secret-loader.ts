/**
 * WP-SEC-5: Headless `ola-node` Keyfile Permission Enforcement & systemd LoadCredential Loader.
 * Zero Electron imports.
 */
import fs from 'node:fs'
import path from 'node:path'

export class InsecureKeyFilePermissionsError extends Error {
  readonly code = 'INSECURE_KEY_FILE_PERMISSIONS'

  constructor(filePath: string, modeOctal: string) {
    super(
      `Refusing to start: secret/key file "${path.basename(filePath)}" has overly broad permissions (${modeOctal}); expected 0600 or stricter.`
    )
    this.name = 'InsecureKeyFilePermissionsError'
  }
}

/**
 * Enforces strict owner-only file permissions (mode & 0o077 === 0) on POSIX platforms.
 * Refuses startup if group or other users have any read/write/execute bits.
 */
export function assertStrictKeyFilePermissions(filePath: string): void {
  if (process.platform === 'win32') return
  const st = fs.statSync(filePath)
  const perms = st.mode & 0o777
  if ((perms & 0o077) !== 0) {
    throw new InsecureKeyFilePermissionsError(filePath, `0${perms.toString(8)}`)
  }
}

export interface NodeCredentialSpec {
  /** systemd LoadCredential name under $CREDENTIALS_DIRECTORY (e.g. "ola-access-token") */
  credentialName: string
  /** Environment variable name (e.g. "OLA_ACCESS_TOKEN") */
  envVar: string
  /** Optional explicit secret file path */
  filePath?: string
  /** Optional CLI argument value (lowest priority) */
  cliValue?: string
}

export interface ResolvedNodeCredential {
  value?: string
  source: 'systemd-credential' | 'secret-file' | 'env' | 'cli' | 'none'
}

/**
 * Resolves a headless `ola-node` secret in secure priority order:
 *   1. systemd `LoadCredential` (`$CREDENTIALS_DIRECTORY/<credentialName>`)
 *   2. Explicit secret file (`filePath`, enforcing 0600)
 *   3. Environment variable (`envVar`)
 *   4. CLI flag fallback (`cliValue`)
 */
export function loadNodeCredential(
  spec: NodeCredentialSpec,
  env: NodeJS.ProcessEnv = process.env
): ResolvedNodeCredential {
  const credDir = env.CREDENTIALS_DIRECTORY?.trim()
  if (credDir) {
    const credPath = path.join(credDir, spec.credentialName)
    if (fs.existsSync(credPath)) {
      const value = fs.readFileSync(credPath, 'utf8').trim()
      if (value) {
        return { value, source: 'systemd-credential' }
      }
    }
  }

  if (spec.filePath) {
    assertStrictKeyFilePermissions(spec.filePath)
    const value = fs.readFileSync(spec.filePath, 'utf8').trim()
    if (value) {
      return { value, source: 'secret-file' }
    }
  }

  const envVal = env[spec.envVar]?.trim()
  if (envVal) {
    return { value: envVal, source: 'env' }
  }

  const cliVal = spec.cliValue?.trim()
  if (cliVal) {
    return { value: cliVal, source: 'cli' }
  }

  return { value: undefined, source: 'none' }
}
