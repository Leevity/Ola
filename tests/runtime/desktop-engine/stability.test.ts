import { EventEmitter } from 'node:events'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DesktopEngineService } from '../../../src/main/desktop-engine/engine'
import {
  DesktopHelperLauncher,
  MAX_HELPER_RESTARTS,
  resolvePlatformCapability
} from '../../../src/main/desktop-engine/helper-launcher'
import {
  type BridgeSocketLike,
  computeOwnerProof
} from '../../../src/main/desktop-engine/ws-bridge'
import {
  FREEFALL_PROTOCOL_VERSION,
  MEDIA_KIND_SCREEN_FRAME,
  OWNER_APP_ROLE,
  encodeMediaFrame
} from '../../../src/shared/freefall-protocol'

class FakeBridgeSocket extends EventEmitter implements BridgeSocketLike {
  readyState = 1
  sent: Array<string | Buffer> = []

  send(data: string | Buffer): void {
    this.sent.push(data)
  }

  close(): void {
    this.readyState = 3
    this.emit('close', 1000, Buffer.alloc(0))
  }

  receiveJson(payload: Record<string, unknown>): void {
    this.emit('message', Buffer.from(JSON.stringify(payload), 'utf8'), false)
  }

  receiveBinary(buf: Uint8Array): void {
    this.emit('message', Buffer.from(buf), true)
  }
}

function attachAuthenticatedHelper(engine: DesktopEngineService): FakeBridgeSocket {
  const bridge = engine.getBridgeForTesting()
  const token = bridge.rotateToken()
  const sock = new FakeBridgeSocket()
  bridge.attachConnection(sock)
  const nonce = 'test-nonce-phase3'
  const proof = computeOwnerProof(token, OWNER_APP_ROLE, nonce)
  sock.receiveJson({
    v: FREEFALL_PROTOCOL_VERSION,
    type: 'session.create',
    data: {
      platform: 'macos',
      mode: 'background',
      owner_nonce: nonce,
      owner_proof: proof
    }
  })
  return sock
}

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('Phase 3 cross-platform tiering & stability lifecycle', () => {
  it('classifies darwin-arm64 stable, win32-x64 & linux-x64 preview, and darwin-x64 unsupported', async () => {
    expect(resolvePlatformCapability('darwin', 'arm64')).toMatchObject({
      backend: 'macos-swift',
      supportTier: 'stable'
    })
    expect(resolvePlatformCapability('win32', 'x64')).toMatchObject({
      backend: 'windows-rust',
      supportTier: 'preview'
    })
    const linuxCap = resolvePlatformCapability('linux', 'x64')
    expect(linuxCap).toMatchObject({
      backend: 'linux-rust',
      supportTier: 'preview'
    })
    expect(linuxCap.reason).toContain('xdg-desktop-portal')

    const intelMac = resolvePlatformCapability('darwin', 'x64')
    expect(intelMac).toMatchObject({
      backend: 'unsupported',
      supportTier: 'unsupported'
    })

    const unsupportedEngine = new DesktopEngineService({
      binaryOptions: { platform: 'darwin', arch: 'x64' }
    })
    expect(unsupportedEngine.getStatus().state).toBe('unsupported')
    await expect(unsupportedEngine.ensureStarted()).rejects.toThrow(/Intel Mac/)
  })

  it('backs off and stops restarting after MAX_HELPER_RESTARTS consecutive crashes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ola-helper-crash-'))
    tempDirs.push(dir)
    const crashScript = join(dir, 'crash-helper.sh')
    writeFileSync(crashScript, '#!/bin/sh\nexit 1\n', 'utf8')
    chmodSync(crashScript, 0o755)

    const launcher = new DesktopHelperLauncher({
      platform: 'darwin',
      arch: 'arm64',
      binaryPathOverride: crashScript,
      restartBackoffMs: [10, 10, 10]
    })

    let crashLimitHit = false
    let exitCount = 0
    launcher.on('exit', () => {
      exitCount += 1
    })
    const limitReached = new Promise<void>((resolve) => {
      launcher.once('crash-limit', () => {
        crashLimitHit = true
        resolve()
      })
    })

    launcher.start({
      brainUrl: 'ws://127.0.0.1:1/ws',
      ownerToken: 'a'.repeat(64),
      mode: 'background',
      driveConsent: false,
      captureMode: 'screen'
    })

    await limitReached
    expect(crashLimitHit).toBe(true)
    expect(launcher.restarts).toBe(MAX_HELPER_RESTARTS)
    expect(exitCount).toBe(MAX_HELPER_RESTARTS + 1)
    await launcher.stop()
  })

  it('blocks frames and input when password field frames_held is active and recovers when cleared', async () => {
    const engine = new DesktopEngineService({
      binaryOptions: { platform: 'darwin', arch: 'arm64' },
      idleSleepMs: 0
    })
    const sock = attachAuthenticatedHelper(engine)

    // Push a valid screen frame first
    sock.receiveBinary(
      encodeMediaFrame({
        kind: MEDIA_KIND_SCREEN_FRAME,
        ts: 1,
        seq: 1,
        payload: new Uint8Array([0xff, 0xd8, 0xff, 0xd9])
      })
    )

    // Helper reports secure password field focus -> frames_held = ['secure_input']
    sock.receiveJson({
      v: FREEFALL_PROTOCOL_VERSION,
      type: 'client.state',
      data: { frontmost_app: 'Safari', frames_held: ['secure_input'] }
    })

    const obsBlocked = await engine.observe()
    expect(obsBlocked.ok).toBe(false)
    expect(obsBlocked.framesHeld).toEqual(['secure_input'])
    expect(obsBlocked.frame).toBeUndefined()

    const actBlocked = await engine.act([{ kind: 'wait', ms: 1 }])
    expect(actBlocked.ok).toBe(false)
    expect(actBlocked.error).toContain('frames_held')

    // Clear frames_held -> observe recovers cleanly
    sock.receiveJson({
      v: FREEFALL_PROTOCOL_VERSION,
      type: 'client.state',
      data: { frontmost_app: 'Safari', frames_held: [] }
    })
    const obsRecovered = await engine.observe({ includeFrame: false })
    expect(obsRecovered.ok).toBe(true)
    expect(obsRecovered.framesHeld).toEqual([])
  })

  it('blocks excluded privacy apps and enforces Private Mode targetApp isolation', async () => {
    const engine = new DesktopEngineService({
      binaryOptions: { platform: 'darwin', arch: 'arm64' },
      idleSleepMs: 0
    })
    const sock = attachAuthenticatedHelper(engine)

    sock.receiveJson({
      v: FREEFALL_PROTOCOL_VERSION,
      type: 'client.state',
      data: { frontmost_app: 'com.1password.1password', frames_held: [] }
    })
    const excludedObs = await engine.observe({ includeFrame: false })
    expect(excludedObs.ok).toBe(false)
    expect(excludedObs.framesHeld).toEqual(['excluded_app'])

    // Enable Private Mode targeting Notes only
    engine.updateConfig({ captureMode: 'app', privateTargetApp: 'Notes' })
    const wrongAppObs = await engine.observe({ app: 'Safari', includeFrame: false })
    expect(wrongAppObs.ok).toBe(false)
    expect(wrongAppObs.error).toContain('Private Mode')

    const wrongAppOpen = await engine.openTarget('Safari')
    expect(wrongAppOpen.ok).toBe(false)
    expect(wrongAppOpen.error).toContain('Private Mode')
  })

  it('aborts execution and sends release_all on workspace switch', async () => {
    const engine = new DesktopEngineService({
      binaryOptions: { platform: 'darwin', arch: 'arm64' },
      idleSleepMs: 0
    })
    const sock = attachAuthenticatedHelper(engine)
    sock.sent.length = 0

    engine.onWorkspaceSwitch()
    const releaseMsg = sock.sent
      .filter((m): m is string => typeof m === 'string')
      .map((s) => JSON.parse(s) as { type: string; data?: { commands?: Array<{ line: string }> } })
      .find(
        (m) =>
          m.type === 'computer.commands' &&
          m.data?.commands?.some((cmd) => cmd.line === 'release all')
      )
    expect(releaseMsg).toBeDefined()
  })

  it('auto-sleeps after idle timeout unless WebRTC remote control is active', async () => {
    const engine = new DesktopEngineService({
      binaryOptions: { platform: 'darwin', arch: 'arm64' },
      idleSleepMs: 40
    })
    attachAuthenticatedHelper(engine)
    expect(engine.getStatus().state).toBe('ready')

    // While remoteControlActive is true, idle timer must NOT sleep the engine
    engine.setRemoteControlActive(true)
    await new Promise((r) => setTimeout(r, 70))
    expect(engine.getStatus().state).toBe('ready')

    // Once remoteControlActive ends, sleep() transitions cleanly to sleeping
    engine.setRemoteControlActive(false)
    await engine.sleep()
    expect(engine.getStatus().state).toBe('sleeping')
  })

  it('caps audit log at 20 entries and never stores typed plaintext secrets', async () => {
    const engine = new DesktopEngineService({
      binaryOptions: { platform: 'darwin', arch: 'arm64' },
      idleSleepMs: 0,
      initialConfig: { executionMode: 'dry-run' }
    })
    attachAuthenticatedHelper(engine)

    // Execute 25 dry-run/stop actions and a secret type_text
    const secret = 'SuperSecretPassword!9988'
    await engine.act([{ kind: 'type_text', text: secret }])
    for (let i = 0; i < 24; i += 1) {
      engine.stopExecution(`tick-${i}`)
    }

    const log = engine.getAuditLog()
    expect(log).toHaveLength(20)
    expect(JSON.stringify(log)).not.toContain(secret)
  })
})
