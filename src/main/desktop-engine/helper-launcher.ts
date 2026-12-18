/**
 * Lifecycle manager for the embedded `ola-desktop-helper` native executable.
 *
 * - Resolves the binary from Ola's packaged app bundle or local dev build directory.
 * - Classifies platform support tier (`darwin-arm64` stable, `win32-x64` / `linux-x64` preview,
 *   `darwin-x64` / others unsupported).
 * - Spawns helper via `child_process.spawn` with argument arrays only (no shell interpolation).
 * - Injects ephemeral `ownerToken` strictly via child environment (`FREEFALL_OWNER_TOKEN`).
 * - Supports crash backoff auto-restart (up to 3 attempts) and clean termination on app quit.
 */

import { type ChildProcess, execFile, spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import type {
  DesktopExecutionMode,
  DesktopNativeBackend,
  DesktopPermissionsStatus,
  DesktopPlatformSupport
} from '../../shared/desktop-automation'
import { type NativeCaptureMode, OWNER_TOKEN_ENV } from '../../shared/freefall-protocol'
import { createLogger } from '../../shared/logger'

const execFileAsync = promisify(execFile)
const log = createLogger('desktop-engine:launcher')

export const MAX_HELPER_RESTARTS = 3
const RESTART_BACKOFF_MS = [500, 1500, 4000] as const

export interface PlatformCapabilityInfo {
  platform: NodeJS.Platform
  arch: string
  backend: DesktopNativeBackend
  supportTier: DesktopPlatformSupport
  reason?: string
}

export function resolvePlatformCapability(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): PlatformCapabilityInfo {
  if (platform === 'darwin' && arch === 'arm64') {
    return {
      platform,
      arch,
      backend: 'macos-swift',
      supportTier: 'stable'
    }
  }
  if (platform === 'darwin' && arch === 'x64') {
    return {
      platform,
      arch,
      backend: 'unsupported',
      supportTier: 'unsupported',
      reason: 'Intel Mac (darwin-x64) is not supported; Apple Silicon (macOS 14+) is required.'
    }
  }
  if (platform === 'win32' && arch === 'x64') {
    return {
      platform,
      arch,
      backend: 'windows-rust',
      supportTier: 'preview',
      reason: 'Windows desktop automation is currently in Preview.'
    }
  }
  if (platform === 'linux' && arch === 'x64') {
    return {
      platform,
      arch,
      backend: 'linux-rust',
      supportTier: 'preview',
      reason:
        'Linux desktop automation is currently in Preview. Wayland sessions require xdg-desktop-portal.'
    }
  }
  return {
    platform,
    arch,
    backend: 'unsupported',
    supportTier: 'unsupported',
    reason: `Unsupported platform/architecture: ${platform}-${arch}`
  }
}

export interface ResolveHelperBinaryOptions {
  platform?: NodeJS.Platform
  arch?: string
  isPackaged?: boolean
  resourcesPath?: string
  execPath?: string
  repoRoot?: string
  binaryPathOverride?: string
  restartBackoffMs?: readonly number[]
}

export function resolveHelperBinaryPath(options: ResolveHelperBinaryOptions = {}): string | null {
  if (options.binaryPathOverride && fs.existsSync(options.binaryPathOverride)) {
    return options.binaryPathOverride
  }
  const platform = options.platform ?? process.platform
  const arch = options.arch ?? process.arch
  const binaryName = platform === 'win32' ? 'ola-desktop-helper.exe' : 'ola-desktop-helper'
  const candidates: string[] = []

  const resourcesPath =
    options.resourcesPath ?? (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  const execPath = options.execPath ?? process.execPath
  if (options.isPackaged ?? Boolean(resourcesPath)) {
    if (platform === 'darwin' && execPath) {
      // Ola.app/Contents/MacOS/Ola -> Ola.app/Contents/Helpers/ola-desktop-helper
      candidates.push(path.resolve(path.dirname(execPath), '..', 'Helpers', binaryName))
    }
    if (resourcesPath) {
      candidates.push(path.join(resourcesPath, 'bin', binaryName))
      candidates.push(path.resolve(resourcesPath, '..', 'Helpers', binaryName))
    }
  }

  const root = options.repoRoot ?? process.cwd()
  candidates.push(path.join(root, 'build', 'desktop-native', `${platform}-${arch}`, binaryName))
  if (platform === 'darwin') {
    candidates.push(
      path.join(root, 'packages', 'desktop-native', 'macos', '.build', 'release', binaryName),
      path.join(root, 'packages', 'desktop-native', 'macos', '.build', 'debug', binaryName)
    )
  } else {
    candidates.push(
      path.join(root, 'packages', 'desktop-native', 'rust', 'target', 'release', binaryName),
      path.join(root, 'packages', 'desktop-native', 'rust', 'target', 'debug', binaryName)
    )
  }

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate
    }
  }
  return null
}

export interface HelperLaunchParams {
  brainUrl: string
  ownerToken: string
  mode: DesktopExecutionMode
  driveConsent: boolean
  captureMode: NativeCaptureMode
  targetApp?: string | null
  fps?: number
  overlay?: boolean
  inkOnly?: boolean
}

export class DesktopHelperLauncher extends EventEmitter {
  private child: ChildProcess | null = null
  private stopping = false
  private restartCount = 0
  private restartTimer: ReturnType<typeof setTimeout> | null = null
  private lastLaunchParams: HelperLaunchParams | null = null
  private readonly binaryOptions: ResolveHelperBinaryOptions

  constructor(binaryOptions: ResolveHelperBinaryOptions = {}) {
    super()
    this.binaryOptions = binaryOptions
  }

  get pid(): number | null {
    return this.child?.pid ?? null
  }

  get isRunning(): boolean {
    return this.child !== null && this.child.exitCode === null && !this.child.killed
  }

  get restarts(): number {
    return this.restartCount
  }

  getBinaryPath(): string | null {
    return resolveHelperBinaryPath(this.binaryOptions)
  }

  async runDoctor(): Promise<DesktopPermissionsStatus> {
    const cap = resolvePlatformCapability(this.binaryOptions.platform, this.binaryOptions.arch)
    if (cap.supportTier === 'unsupported') {
      return {
        screenRecording: false,
        accessibility: false,
        postEvents: false,
        inputMonitoring: false,
        guidance: cap.reason
      }
    }

    const bin = this.getBinaryPath()
    if (!bin) {
      return {
        screenRecording: false,
        accessibility: false,
        postEvents: false,
        inputMonitoring: false,
        guidance: 'ola-desktop-helper binary not found; run npm run build:desktop-native.'
      }
    }

    if (cap.platform === 'linux') {
      const isWayland = Boolean(process.env.WAYLAND_DISPLAY)
      const portalAvailable = Boolean(process.env.DBUS_SESSION_BUS_ADDRESS)
      return {
        screenRecording: !isWayland || portalAvailable,
        accessibility: true,
        postEvents: !isWayland || portalAvailable,
        inputMonitoring: true,
        waylandPortalAvailable: portalAvailable,
        guidance:
          isWayland && !portalAvailable
            ? 'Wayland detected without active xdg-desktop-portal D-Bus session.'
            : cap.reason
      }
    }

    if (cap.platform === 'win32') {
      return {
        screenRecording: true,
        accessibility: true,
        postEvents: true,
        inputMonitoring: true,
        guidance: cap.reason
      }
    }

    try {
      const { stdout } = await execFileAsync(bin, ['doctor', '--json'], { timeout: 5000 })
      const parsed = JSON.parse(stdout.trim()) as {
        screenRecording?: boolean
        accessibility?: boolean
        postEvents?: boolean
        inputMonitoring?: boolean
      }
      return {
        screenRecording: Boolean(parsed.screenRecording),
        accessibility: Boolean(parsed.accessibility),
        postEvents: Boolean(parsed.postEvents),
        inputMonitoring: Boolean(parsed.inputMonitoring)
      }
    } catch (err) {
      log.warn('Failed to run ola-desktop-helper doctor', {
        error: err instanceof Error ? err.message : String(err)
      })
      return {
        screenRecording: false,
        accessibility: false,
        postEvents: false,
        inputMonitoring: false,
        guidance: 'Failed to query macOS permissions from ola-desktop-helper.'
      }
    }
  }

  start(params: HelperLaunchParams): void {
    const cap = resolvePlatformCapability(this.binaryOptions.platform, this.binaryOptions.arch)
    if (cap.supportTier === 'unsupported') {
      throw new Error(cap.reason ?? 'Desktop automation is not supported on this platform.')
    }
    const bin = this.getBinaryPath()
    if (!bin) {
      throw new Error('ola-desktop-helper binary not found.')
    }

    this.stopping = false
    this.lastLaunchParams = params
    this.clearRestartTimer()
    this.spawnHelper(bin, params)
  }

  private spawnHelper(bin: string, params: HelperLaunchParams): void {
    if (this.child) {
      this.killProcess(this.child)
      this.child = null
    }

    const args: string[] = [
      'connect',
      '--brain',
      params.brainUrl,
      '--mode',
      params.mode,
      '--capture',
      params.captureMode,
      '--fps',
      String(params.fps ?? 4)
    ]

    if (params.mode === 'drive' && params.driveConsent) {
      args.push('--drive-consent')
    }
    if (params.captureMode === 'app' && params.targetApp) {
      args.push('--target-app', params.targetApp)
    }
    if (params.inkOnly) {
      args.push('--ink-only')
    } else if (params.overlay) {
      args.push('--overlay')
    }

    // Pass ephemeral owner token strictly via child environment (strip any stale inherited copy).
    const env: NodeJS.ProcessEnv = { ...process.env }
    delete env[OWNER_TOKEN_ENV]
    delete env.OLA_DESKTOP_OWNER_TOKEN
    env[OWNER_TOKEN_ENV] = params.ownerToken

    log.info('Spawning embedded ola-desktop-helper', {
      mode: params.mode,
      captureMode: params.captureMode
    })

    const proc = spawn(bin, args, {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    })

    this.child = proc

    proc.stdout?.on('data', (chunk: Buffer) => {
      const line = chunk.toString('utf8').trim()
      if (line) log.debug('helper stdout', { line })
    })

    proc.stderr?.on('data', (chunk: Buffer) => {
      const line = chunk.toString('utf8').trim()
      if (line) log.warn('helper stderr', { line })
    })

    proc.once('exit', (code, signal) => {
      if (this.child === proc) {
        this.child = null
      }
      log.info('ola-desktop-helper exited', { code, signal, stopping: this.stopping })
      this.emit('exit', { code, signal, stopping: this.stopping })

      if (!this.stopping && code !== 0 && this.lastLaunchParams) {
        this.scheduleRestart(bin, this.lastLaunchParams)
      }
    })
  }

  private scheduleRestart(bin: string, params: HelperLaunchParams): void {
    if (this.restartCount >= MAX_HELPER_RESTARTS) {
      log.error('ola-desktop-helper exceeded max crash restarts', {
        maxRestarts: MAX_HELPER_RESTARTS
      })
      this.emit('crash-limit', { restarts: this.restartCount })
      return
    }
    const backoffTable = this.binaryOptions.restartBackoffMs ?? RESTART_BACKOFF_MS
    const delayMs = backoffTable[this.restartCount] ?? backoffTable[backoffTable.length - 1] ?? 4000
    this.restartCount += 1
    log.warn('Scheduling ola-desktop-helper backoff restart', {
      attempt: this.restartCount,
      delayMs
    })
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      if (!this.stopping) {
        this.spawnHelper(bin, params)
      }
    }, delayMs)
  }

  resetRestartCounter(): void {
    this.restartCount = 0
  }

  async stop(): Promise<void> {
    this.stopping = true
    this.clearRestartTimer()
    const proc = this.child
    this.child = null
    if (!proc) return

    await new Promise<void>((resolve) => {
      if (proc.exitCode !== null || proc.killed) {
        resolve()
        return
      }
      const killTimer = setTimeout(() => {
        try {
          proc.kill('SIGKILL')
        } catch {
          // ignore
        }
        resolve()
      }, 2000)

      proc.once('exit', () => {
        clearTimeout(killTimer)
        resolve()
      })

      try {
        proc.kill('SIGTERM')
      } catch {
        clearTimeout(killTimer)
        resolve()
      }
    })
  }

  private killProcess(proc: ChildProcess): void {
    try {
      proc.kill('SIGTERM')
    } catch {
      // ignore
    }
  }

  private clearRestartTimer(): void {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
  }
}
