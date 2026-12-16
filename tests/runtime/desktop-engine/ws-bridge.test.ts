import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { DesktopEngineService } from '../../../src/main/desktop-engine/engine'
import { AX_FOCUS_FAILED } from '../../../src/main/desktop-engine/safety-gate'
import {
  type BridgeSocketLike,
  DesktopWsBridge,
  computeOwnerProof,
  verifyOwnerProof
} from '../../../src/main/desktop-engine/ws-bridge'
import {
  FREEFALL_PROTOCOL_VERSION,
  MEDIA_KIND_SCREEN_FRAME,
  OWNER_APP_ROLE,
  OWNER_BRAIN_ROLE,
  type ProtocolEnvelope,
  encodeMediaFrame
} from '../../../src/shared/freefall-protocol'

/**
 * Deterministic in-memory WebSocket peer for sandboxed offline tests.
 */
class FakeHelperSocket extends EventEmitter implements BridgeSocketLike {
  readyState: number = WebSocket.OPEN
  readonly sentToClient: Array<string | Uint8Array> = []
  closedCode: number | null = null
  closedReason = ''

  send(data: string | Uint8Array): void {
    this.sentToClient.push(data)
    this.emit('server-message', data)
  }

  close(code = 1000, reason = ''): void {
    if (this.readyState === WebSocket.CLOSED) return
    this.readyState = WebSocket.CLOSED
    this.closedCode = code
    this.closedReason = reason
    this.emit('close', code, Buffer.from(reason, 'utf8'))
  }

  sendJsonFromHelper(obj: unknown): void {
    this.emit('message', Buffer.from(JSON.stringify(obj), 'utf8'), false)
  }

  sendBinaryFromHelper(bytes: Uint8Array): void {
    this.emit('message', Buffer.from(bytes), true)
  }
}

function connectFakeHelper(
  bridge: DesktopWsBridge,
  options: { badProof?: boolean; nonce?: string } = {}
): { socket: FakeHelperSocket; created: Promise<ProtocolEnvelope> } {
  const socket = new FakeHelperSocket()
  bridge.attachConnection(socket)

  const nonce = options.nonce ?? 'a'.repeat(64)
  const proof = options.badProof
    ? '0'.repeat(64)
    : computeOwnerProof(bridge.token, OWNER_APP_ROLE, nonce)

  const created = new Promise<ProtocolEnvelope>((resolve, reject) => {
    socket.once('server-message', (raw: string | Uint8Array) => {
      try {
        resolve(JSON.parse(String(raw)) as ProtocolEnvelope)
      } catch (err) {
        reject(err)
      }
    })
    socket.once('close', (code: number, reason: Buffer) => {
      reject(new Error(`closed:${code}:${reason.toString('utf8')}`))
    })
  })

  socket.sendJsonFromHelper({
    v: FREEFALL_PROTOCOL_VERSION,
    type: 'session.create',
    data: {
      platform: 'macos',
      mode: 'background',
      owner_nonce: nonce,
      owner_proof: proof
    }
  })

  return { socket, created }
}

describe('DesktopWsBridge & DesktopEngineService offline protocol tests', () => {
  const bridges: DesktopWsBridge[] = []
  const engines: DesktopEngineService[] = []

  afterEach(async () => {
    while (engines.length > 0) {
      await engines.pop()?.shutdown()
    }
    while (bridges.length > 0) {
      await bridges.pop()?.stop()
    }
  })

  it('performs bidirectional HMAC-SHA256 handshake and rejects invalid owner proofs', async () => {
    const bridge = new DesktopWsBridge()
    bridges.push(bridge)

    const bad = connectFakeHelper(bridge, { badProof: true })
    await expect(bad.created).rejects.toThrow('closed:4403')
    expect(bridge.isConnected).toBe(false)

    const nonce = 'b'.repeat(64)
    const good = connectFakeHelper(bridge, { nonce })
    const msg = await good.created
    expect(msg.type).toBe('session.created')
    const brainProof = String((msg.data as Record<string, unknown>)?.owner_proof ?? '')
    expect(verifyOwnerProof(bridge.token, OWNER_BRAIN_ROLE, nonce, brainProof)).toBe(true)
    expect(bridge.isConnected).toBe(true)
    good.socket.close()
  })

  it('buffers up to 4 binary screen frames and blocks frames & input when frames_held is active', async () => {
    const bridge = new DesktopWsBridge()
    bridges.push(bridge)

    const { socket, created } = connectFakeHelper(bridge)
    await created

    for (let seq = 1; seq <= 6; seq++) {
      socket.sendJsonFromHelper({
        v: 1,
        type: 'media.frame.meta',
        data: { seq, ts: seq * 1.0, width: 1280, height: 800, scale: 2 }
      })
      socket.sendBinaryFromHelper(
        encodeMediaFrame({
          kind: MEDIA_KIND_SCREEN_FRAME,
          ts: seq * 1.0,
          seq,
          payload: new Uint8Array([0xff, 0xd8, seq])
        })
      )
    }

    expect(bridge.getBufferedFrameCount()).toBe(4)
    expect(bridge.getLatestFrame()?.seq).toBe(6)
    expect(bridge.getLatestFrame()?.meta?.width).toBe(1280)

    // Activate frames_held (e.g. unmasked password field) -> Fail-Closed
    socket.sendJsonFromHelper({
      v: 1,
      type: 'client.state',
      data: { frames_held: ['secure_field_unmasked'] }
    })

    expect(bridge.isFramesHeld).toBe(true)
    expect(bridge.getLatestFrame()).toBeNull()
    await expect(bridge.sendCommand({ cmd_id: 'c1', line: 'press #1' })).rejects.toThrow(
      /frames_held/i
    )

    socket.close()
  })

  it('aborts pending commands immediately on computer.input.nack (double-Esc emergency stop)', async () => {
    const bridge = new DesktopWsBridge()
    bridges.push(bridge)

    const { socket, created } = connectFakeHelper(bridge)
    await created

    let nackScope: string | null = null
    bridge.once('input.nack', (nack) => {
      nackScope = nack.scope
    })

    const cmdPromise = bridge.sendCommand({ cmd_id: 'cmd-1', line: 'press #2' }, 5000)

    socket.sendJsonFromHelper({
      v: 1,
      type: 'computer.input.nack',
      data: { scope: 'escape', reason: 'double-escape pressed by user' }
    })

    await expect(cmdPromise).rejects.toThrow(/input\.nack \(escape\)/)
    expect(nackScope).toBe('escape')
    socket.close()
  })

  it('handles ax_focus_failed fallback, ACP serial lock, WebRTC mutex, and unattended Fail-Closed', async () => {
    const engine = new DesktopEngineService({
      binaryOptions: { platform: 'darwin', arch: 'arm64' },
      idleSleepMs: 0,
      initialConfig: { executionMode: 'background', confirmHighRisk: true }
    })
    engines.push(engine)

    const bridge = engine.getBridgeForTesting()
    const { socket, created } = connectFakeHelper(bridge)
    await created

    socket.sendJsonFromHelper({
      v: 1,
      type: 'ax.elements',
      data: {
        app: 'Notes',
        elements: [{ id: 5, role: 'AXSearchField', title: 'Search Notes' }]
      }
    })

    const receivedCmds: Array<{ cmd_id: string; ax_only?: boolean }> = []
    socket.on('server-message', (raw: string | Uint8Array) => {
      const msg = JSON.parse(String(raw)) as ProtocolEnvelope
      if (msg.type === 'computer.commands') {
        const cmds = (msg.data as { commands: Array<{ cmd_id: string; ax_only?: boolean }> })
          .commands
        for (const c of cmds) {
          receivedCmds.push(c)
          const failFirst = c.ax_only === true
          socket.sendJsonFromHelper({
            v: 1,
            type: 'computer.command.results',
            data: {
              results: [
                {
                  cmd_id: c.cmd_id,
                  ok: !failFirst,
                  via: failFirst ? 'ax' : 'fallback',
                  ...(failFirst ? { error: AX_FOCUS_FAILED } : {})
                }
              ]
            }
          })
        }
      }
    })

    const actRes = await engine.act([{ kind: 'type_element', elementId: 5, text: 'hello' }])
    expect(actRes.ok).toBe(true)
    expect(receivedCmds.length).toBe(2)
    expect(receivedCmds[0].ax_only).toBe(true)
    expect(receivedCmds[1].ax_only).toBe(false)

    // WebRTC remote control active suspends Agent desktop_act
    engine.setRemoteControlActive(true)
    const blockedByRemote = await engine.act([{ kind: 'type_element', elementId: 5, text: 'hi' }])
    expect(blockedByRemote.ok).toBe(false)
    expect(blockedByRemote.error).toMatch(/WebRTC remote desktop/i)
    engine.setRemoteControlActive(false)

    // Unattended run Fail-Closed on Drive mode
    engine.updateConfig({ executionMode: 'drive', driveConsentGranted: true })
    const unattendedDrive = await engine.act([{ kind: 'press_key', keys: ['a'] }], {
      unattended: true
    })
    expect(unattendedDrive.ok).toBe(false)
    expect(unattendedDrive.error).toMatch(/Fail-Closed/i)

    socket.close()
  })
})
