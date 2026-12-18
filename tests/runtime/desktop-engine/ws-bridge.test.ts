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

  it('matches Swift FreefallCore wire contract for Envelope, ax.query/ax.result, cmds, ink.draw, and string frames_held', async () => {
    const bridge = new DesktopWsBridge()
    bridges.push(bridge)

    const { socket, created } = connectFakeHelper(bridge)
    const createdEnv = await created
    // 1. Swift Envelope requires non-optional `id` and `data`
    expect(typeof createdEnv.id).toBe('string')
    expect(createdEnv.id?.startsWith('evt_')).toBe(true)
    expect(createdEnv.data).toBeTruthy()

    // 2. Swift ax.query requires `query_id`; Swift replies with `ax.result` using flat x/y/w/h
    const axPromise = new Promise<void>((resolve) => {
      bridge.once('ax.elements', () => resolve())
    })
    const sentQueryId = bridge.sendAxQuery('Notes')
    expect(sentQueryId).toMatch(/^axq_/)
    const axQueryMsg = JSON.parse(
      String(socket.sentToClient[socket.sentToClient.length - 1])
    ) as ProtocolEnvelope<{ query_id?: string; app?: string }>
    expect(axQueryMsg.type).toBe('ax.query')
    expect(typeof axQueryMsg.id).toBe('string')
    expect(axQueryMsg.data?.query_id).toBe(sentQueryId)
    expect(axQueryMsg.data?.app).toBe('Notes')

    socket.sendJsonFromHelper({
      v: 1,
      id: 'evt_axres_1',
      type: 'ax.result',
      ts: Date.now() / 1000,
      data: {
        query_id: axQueryMsg.data?.query_id,
        app: 'Notes',
        elements: [
          {
            role: 'AXTextArea',
            title: 'Note Body',
            id: 'note-editor',
            x: 520,
            y: 120,
            w: 400,
            h: 500,
            n: 7
          }
        ]
      }
    })
    await axPromise
    const latestAx = bridge.getLatestAxElements()
    expect(latestAx.app).toBe('Notes')
    expect(latestAx.elements).toHaveLength(1)
    expect(latestAx.elements[0]).toMatchObject({
      id: 7,
      role: 'AXTextArea',
      title: 'Note Body',
      identifier: 'note-editor',
      frame: { x: 520, y: 120, w: 400, h: 500 }
    })

    // 3. Swift `ax.elements` table + `computer.commands` sends `cmds` with `{ table, n }`
    socket.sendJsonFromHelper({
      v: 1,
      id: 'evt_axel_1',
      type: 'ax.elements',
      ts: Date.now() / 1000,
      data: {
        table: 'tbl_notes_1',
        frame_seq: 42,
        frame: [1280, 800],
        elements: [{ role: 'AXTextArea', title: 'Note Body', x: 520, y: 120, w: 400, h: 500, n: 7 }]
      }
    })
    socket.sendBinaryFromHelper(
      encodeMediaFrame({
        kind: MEDIA_KIND_SCREEN_FRAME,
        ts: 100,
        seq: 42,
        payload: new Uint8Array([0xff, 0xd8, 0x01])
      })
    )

    const cmdPromise = bridge.sendCommand({
      cmd_id: 'cmd-swift-1',
      line: 'type #7 "hi"',
      element: bridge.findElementById(7),
      ax_only: true
    })
    const cmdEnv = JSON.parse(
      String(socket.sentToClient[socket.sentToClient.length - 1])
    ) as ProtocolEnvelope<{
      cmds?: Array<{
        cmd_id: string
        line: string
        frame_seq?: number
        element?: { table: string; n: number }
      }>
      frame_seq?: number
    }>
    expect(cmdEnv.type).toBe('computer.commands')
    expect(cmdEnv.data?.frame_seq).toBe(42)
    expect(cmdEnv.data?.cmds?.[0]).toMatchObject({
      cmd_id: 'cmd-swift-1',
      line: 'type #7 "hi"',
      frame_seq: 42,
      element: { table: 'tbl_notes_1', n: 7 }
    })
    socket.sendJsonFromHelper({
      v: 1,
      id: 'evt_res_1',
      type: 'computer.command.results',
      ts: Date.now() / 1000,
      data: { results: [{ cmd_id: 'cmd-swift-1', ok: true, at: 101 }] }
    })
    await expect(cmdPromise).resolves.toMatchObject({ cmd_id: 'cmd-swift-1', ok: true })

    // 4. Swift `ink.draw` expects one envelope per shape: { shape: 'rect', params: { x, y, w, h }, ttl_ms }
    const beforeInkCount = socket.sentToClient.length
    expect(
      bridge.sendInkDraw({
        clear: true,
        shapes: [
          {
            shape: 'box',
            x: 100,
            y: 200,
            w: 300,
            h: 150,
            text: '编辑区',
            color: '#22c55e',
            duration_ms: 5000
          }
        ]
      })
    ).toBe(true)
    const inkEnvs = socket.sentToClient
      .slice(beforeInkCount)
      .map((raw) => JSON.parse(String(raw)) as ProtocolEnvelope<Record<string, unknown>>)
    expect(inkEnvs.map((e) => e.type)).toEqual(['ink.draw', 'ink.draw', 'ink.draw'])
    expect(inkEnvs[0].data).toEqual({ shape: 'clear', params: {} })
    expect(inkEnvs[1].data).toEqual({
      shape: 'rect',
      params: { x: 100, y: 200, w: 300, h: 150 },
      color: '#22c55e',
      ttl_ms: 5000
    })
    expect(inkEnvs[2].data).toEqual({
      shape: 'text',
      params: { x: 100, y: 176, text: '编辑区' },
      color: '#22c55e',
      ttl_ms: 5000
    })

    // 5. Swift `client.state.frames_held` is String? and omitted when cleared
    socket.sendJsonFromHelper({
      v: 1,
      id: 'evt_cs_1',
      type: 'client.state',
      ts: Date.now() / 1000,
      data: {
        held: [],
        frontmost_app: 'Safari',
        pointer: { x: 10, y: 20 },
        frames_held: 'password_field'
      }
    })
    expect(bridge.isFramesHeld).toBe(true)
    expect(bridge.framesHeld).toEqual(['password_field'])

    socket.sendJsonFromHelper({
      v: 1,
      id: 'evt_cs_2',
      type: 'client.state',
      ts: Date.now() / 1000,
      data: { held: [], frontmost_app: 'Notes', pointer: { x: 10, y: 20 } }
    })
    expect(bridge.isFramesHeld).toBe(false)
    expect(bridge.framesHeld).toEqual([])

    socket.close()
  })

  it('covers P0/P1 fixes: ax.result table, 4-arg scroll, release all mode, ink arrow/circle/color/clear, pendingSleep, and escape recovery', async () => {
    const engine = new DesktopEngineService({
      binaryOptions: { platform: 'darwin', arch: 'arm64' },
      idleSleepMs: 0,
      initialConfig: { executionMode: 'background', confirmHighRisk: true }
    })
    engines.push(engine)

    const bridge = engine.getBridgeForTesting()
    const { socket, created } = connectFakeHelper(bridge)
    await created

    // 1. P0-2: ax.result with `table` registers latestAxTable for immediate #N element commands
    socket.sendJsonFromHelper({
      v: 1,
      id: 'evt_axres_tbl',
      type: 'ax.result',
      ts: Date.now() / 1000,
      data: {
        query_id: 'axq_1',
        app: 'Notes',
        table: 'tbl_ax_query_9',
        elements: [{ role: 'AXTextArea', title: 'Body', x: 100, y: 100, w: 300, h: 200, n: 3 }]
      }
    })
    expect(bridge.getLatestAxTable()).toBe('tbl_ax_query_9')

    const seenWireCmds: Array<{
      cmd_id: string
      line: string
      mode?: string
      element?: { table: string; n: number }
    }> = []
    const seenTypes: string[] = []
    socket.on('server-message', (raw: string | Uint8Array) => {
      const msg = JSON.parse(String(raw)) as ProtocolEnvelope<Record<string, unknown>>
      seenTypes.push(msg.type)
      if (msg.type === 'computer.commands') {
        const cmds = (msg.data?.cmds ?? []) as Array<{
          cmd_id: string
          line: string
          mode?: string
          element?: { table: string; n: number }
        }>
        for (const c of cmds) {
          seenWireCmds.push(c)
          socket.sendJsonFromHelper({
            v: 1,
            type: 'computer.command.results',
            data: {
              results: [{ cmd_id: c.cmd_id, ok: true, via: 'ax', at: Date.now() / 1000 }]
            }
          })
        }
      }
    })

    // type_element + scroll (P0-3: 4-arg scroll X Y DX DY)
    const actRes = await engine.act([
      { kind: 'type_element', elementId: 3, text: 'hello' },
      { kind: 'scroll', x: 200, y: 300, deltaX: -5, deltaY: 120 }
    ])
    expect(actRes.ok).toBe(true)
    expect(actRes.outcomes[0].via).toBe('ax')
    expect(seenWireCmds[0]).toMatchObject({
      line: 'type #3 "hello"',
      element: { table: 'tbl_ax_query_9', n: 3 }
    })
    expect(seenWireCmds[1].line).toBe('scroll 200 300 -5 120')

    // 2. P0-5: sendReleaseAll includes mode
    const beforeRelease = seenWireCmds.length
    expect(bridge.sendReleaseAll()).toBe(true)
    expect(seenWireCmds[beforeRelease]).toMatchObject({
      line: 'release all',
      mode: 'background'
    })

    // 3. P0-1: ink.draw covers arrow, circle, color, and clear
    const beforeInk = socket.sentToClient.length
    expect(
      bridge.sendInkDraw({
        shapes: [
          { shape: 'arrow', x: 10, y: 20, x2: 110, y2: 120, color: '#ff0000', duration_ms: 2000 },
          { shape: 'circle', x: 50, y: 60, radius: 30, color: 'blue', duration_ms: 2000 },
          { shape: 'clear' }
        ]
      })
    ).toBe(true)
    const inkMsgs = socket.sentToClient
      .slice(beforeInk)
      .map((raw) => JSON.parse(String(raw)) as ProtocolEnvelope<Record<string, unknown>>)
    expect(inkMsgs[0].data).toEqual({
      shape: 'arrow',
      params: { x: 10, y: 20, x2: 110, y2: 120 },
      color: '#ff0000',
      ttl_ms: 2000
    })
    expect(inkMsgs[1].data).toEqual({
      shape: 'circle',
      params: { x: 50, y: 60, r: 30 },
      color: 'blue',
      ttl_ms: 2000
    })
    expect(inkMsgs[2].data).toEqual({ shape: 'clear', params: {} })

    // 4. P0-4: double-Esc input.nack -> next act() sends session.resume and recovers
    socket.sendJsonFromHelper({
      v: 1,
      type: 'computer.input.nack',
      data: { scope: 'escape', reason: 'double-escape' }
    })
    const resumeAct = await engine.act([{ kind: 'press_element', elementId: 3 }])
    expect(resumeAct.ok).toBe(true)
    expect(seenTypes).toContain('session.resume')

    // 5. P1-1: sleep() deduplicates concurrent calls via pendingSleep
    const p1 = engine.sleep()
    const p2 = engine.sleep()
    expect(p1).toBe(p2)
    await p1

    socket.close()
  })
})
