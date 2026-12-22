import { app } from 'electron'
import { join } from 'path'
import { mkdirSync } from 'fs'
import { homedir, totalmem } from 'os'
import { spawn } from 'child_process'
import { resolveBrowserSessionStorageMode } from '../browser/browser-emulation'
import { createLogger } from '../../shared/logger'

const log = createLogger('Main:Env')

const MACOS_SHELL_ENV_TIMEOUT_MS = 4000
const DEFAULT_RENDERER_HEAP_FRACTION = 0.2
const MIN_RENDERER_HEAP_MB = 1024
const MAX_DEFAULT_RENDERER_HEAP_MB = 4096
const MAX_RENDERER_HEAP_FRACTION = 0.75
const SHELL_ENV_LINE_RE = /^[A-Za-z_][A-Za-z0-9_]*=/
const SHELL_ENV_SKIP_KEYS = new Set(['PWD', 'OLDPWD', 'SHLVL', '_'])
const SYSTEM_PROXY_ENV_KEYS = [
  'HTTPS_PROXY',
  'https_proxy',
  'HTTP_PROXY',
  'http_proxy',
  'ALL_PROXY',
  'all_proxy'
]

export function getEnvProxyUrl(): string | null {
  for (const key of SYSTEM_PROXY_ENV_KEYS) {
    const value = process.env[key]?.trim()
    if (value) return value
  }
  return null
}

export async function configureSystemProxy(): Promise<void> {
  try {
    const { readSettings, readPersistedSettingsState, applySystemProxy } = await import(
      '../ipc/settings-handlers'
    )
    const persisted = readPersistedSettingsState()
    const persistedUrl =
      typeof persisted.systemProxyUrl === 'string' && persisted.systemProxyUrl.trim()
        ? persisted.systemProxyUrl.trim()
        : null
    const legacyUrl = readSettings().systemProxyUrl
    const fallbackLegacy =
      typeof legacyUrl === 'string' && legacyUrl.trim() ? legacyUrl.trim() : null
    const proxyUrl = persistedUrl ?? fallbackLegacy ?? getEnvProxyUrl() ?? ''
    const bypassRules =
      typeof persisted.systemProxyBypassRules === 'string'
        ? persisted.systemProxyBypassRules
        : undefined

    await applySystemProxy(proxyUrl, bypassRules)
  } catch (err) {
    log.error('Failed to configure system proxy:', err)
  }
}

export function parseShellEnvironmentOutput(output: string): Record<string, string> {
  const nextEnv: Record<string, string> = {}
  const lines = output.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')

  for (const line of lines) {
    if (!SHELL_ENV_LINE_RE.test(line)) continue
    const separatorIndex = line.indexOf('=')
    if (separatorIndex <= 0) continue

    const key = line.slice(0, separatorIndex)
    if (SHELL_ENV_SKIP_KEYS.has(key)) continue

    nextEnv[key] = line.slice(separatorIndex + 1)
  }

  return nextEnv
}

export async function syncMacOSShellEnvironment(): Promise<void> {
  if (process.platform !== 'darwin') return
  if (process.env.OLA_E2E_DATA_ROOT !== undefined) return

  const shellPath = process.env.SHELL?.trim() || '/bin/zsh'

  await new Promise<void>((resolve) => {
    let settled = false
    let stdout = ''
    let stderr = ''
    let timedOut = false

    const finish = (): void => {
      if (settled) return
      settled = true
      resolve()
    }

    const child = spawn(shellPath, ['-l', '-i', '-c', '/usr/bin/env'], {
      cwd: homedir(),
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env
    })

    const timer = setTimeout(() => {
      timedOut = true
      try {
        child.kill('SIGKILL')
      } catch {
        finish()
      }
    }, MACOS_SHELL_ENV_TIMEOUT_MS)

    child.stdout?.on('data', (data: Buffer) => {
      stdout += data.toString('utf8')
    })

    child.stderr?.on('data', (data: Buffer) => {
      stderr += data.toString('utf8')
    })

    child.on('error', (error) => {
      clearTimeout(timer)
      log.warn('Failed to load macOS shell environment:', error)
      finish()
    })

    child.on('close', (code) => {
      clearTimeout(timer)

      if (timedOut) {
        log.warn('Timed out while loading macOS shell environment')
        finish()
        return
      }

      if (code !== 0) {
        log.warn(
          `macOS shell environment exited with code ${code}${stderr.trim() ? `: ${stderr.trim()}` : ''}`
        )
        finish()
        return
      }

      const shellEnv = parseShellEnvironmentOutput(stdout)
      if (Object.keys(shellEnv).length === 0) {
        log.warn('macOS shell environment output was empty')
        finish()
        return
      }

      Object.assign(process.env, shellEnv)
      finish()
    })
  })
}

export function configureChromiumCachePaths(
  recordCrash: (event: string, details: unknown) => void
): void {
  const browserStorageMode = resolveBrowserSessionStorageMode(app.getPath('userData'))
  const sessionDataPath = browserStorageMode.sessionDataPath
  const diskCachePath = join(sessionDataPath, 'Cache')

  try {
    mkdirSync(sessionDataPath, { recursive: true })
    mkdirSync(diskCachePath, { recursive: true })
    app.setPath('sessionData', sessionDataPath)
    app.commandLine.appendSwitch('disk-cache-dir', diskCachePath)
    if (browserStorageMode.usingDetectedBrowserProfile) {
      log.info(
        `Using isolated browser storage while emulating ${browserStorageMode.browserName} profile: ${browserStorageMode.browserProfilePath}`
      )
    }
    // No supported host browser profile is a normal fallback (isolated storage is used).
    // Do not log it on every startup — it made fresh installs look broken.
  } catch (error) {
    log.error('Failed to configure Chromium cache paths:', error)
    recordCrash('configure_chromium_cache_failed', { error })
  }
}

export function parsePositiveInteger(value: string | undefined): number | null {
  if (!value) return null
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

export function resolveRendererHeapLimitMb(systemMemMb: number): number {
  const maxAllowed = Math.max(
    MIN_RENDERER_HEAP_MB,
    Math.floor(systemMemMb * MAX_RENDERER_HEAP_FRACTION)
  )
  const envOverride = parsePositiveInteger(process.env.OLA_RENDERER_HEAP_MB)
  if (envOverride) {
    return Math.min(Math.max(envOverride, MIN_RENDERER_HEAP_MB), maxAllowed)
  }

  const defaultLimit = Math.floor(systemMemMb * DEFAULT_RENDERER_HEAP_FRACTION)
  return Math.min(Math.max(defaultLimit, MIN_RENDERER_HEAP_MB), MAX_DEFAULT_RENDERER_HEAP_MB)
}

/**
 * Central place for Chromium feature switches. `appendSwitch` replaces any
 * earlier value of the same switch, so every feature must be decided here.
 *
 * `WebRtcHideLocalIpsWithMdns` is disabled because Chromium hides local ICE
 * candidates behind mDNS hostnames that a peer on the same machine or LAN
 * cannot resolve; without host candidates, remote control falls back to
 * public-reflexive candidates only and dies without a TURN relay. An
 * authorized controller already sees the screen, so a real host candidate
 * discloses nothing new.
 */
export function configureChromiumFeatures(): void {
  if (process.platform === 'darwin' && process.env.OLA_USE_MACOS_KEYCHAIN !== '1') {
    // Prevent Chromium's OSCrypt from accessing macOS Login Keychain ("Ola Safe Storage")
    // at startup, which triggers an alarming system password prompt on launch.
    // Application secrets are encrypted via app-secret-crypto (local AES-256-GCM).
    app.commandLine.appendSwitch('use-mock-keychain')
  }
  const features = new Set<string>(['WebRtcHideLocalIpsWithMdns'])
  if (process.env.OLA_DISABLE_MEMORY_PRESSURE === '1') {
    features.add('MemoryPressureBasedSourceBufferGC')
    app.commandLine.appendSwitch('memory-pressure-off')
  }
  app.commandLine.appendSwitch('disable-features', [...features].join(','))
}

/** Keep renderer V8 headroom bounded while allowing explicit overrides for large local runs. */
export function configureRendererHeapLimit(): void {
  try {
    const systemMemMb = Math.floor(totalmem() / (1024 * 1024))
    const rendererHeapMb = resolveRendererHeapLimitMb(systemMemMb)
    app.commandLine.appendSwitch('js-flags', `--max-old-space-size=${rendererHeapMb}`)
  } catch (error) {
    log.warn('Failed to set renderer heap limit:', error)
  }
}
