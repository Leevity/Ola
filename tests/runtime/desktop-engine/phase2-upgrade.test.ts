import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { DesktopEngineService } from '../../../src/main/desktop-engine/engine'
import {
  type BridgeSocketLike,
  type DesktopWsBridge,
  computeOwnerProof
} from '../../../src/main/desktop-engine/ws-bridge'
import {
  createDesktopActTool,
  createDesktopObserveTool
} from '../../../src/main/runtime/desktop-engine-tools'
import type { ToolContext } from '../../../src/runtime/tools/tool-executor'
import {
  FREEFALL_PROTOCOL_VERSION,
  MEDIA_KIND_SCREEN_FRAME,
  OWNER_APP_ROLE,
  type ProtocolEnvelope,
  encodeMediaFrame
} from '../../../src/shared/freefall-protocol'
import type { RunSpec } from '../../../src/shared/runtime/contracts'

class FakeHelperSocket extends EventEmitter implements BridgeSocketLike {
  readyState: number = WebSocket.OPEN
  readonly sentToClient: Array<string | Uint8Array> = []

  send(data: string | Uint8Array): void {
    this.sentToClient.push(data)
    this.emit('server-message', data)
  }

  close(code = 1000, reason = ''): void {
    if (this.readyState === WebSocket.CLOSED) return
    this.readyState = WebSocket.CLOSED
    this.emit('close', code, Buffer.from(reason, 'utf8'))
  }

  sendJsonFromHelper(obj: unknown): void {
    this.emit('message', Buffer.from(JSON.stringify(obj), 'utf8'), false)
  }

  sendBinaryFromHelper(bytes: Uint8Array): void {
    this.emit('message', Buffer.from(bytes), true)
  }
}

async function connectFakeHelper(bridge: DesktopWsBridge): Promise<FakeHelperSocket> {
  const socket = new FakeHelperSocket()
  bridge.attachConnection(socket)
  const nonce = 'c'.repeat(64)
  const proof = computeOwnerProof(bridge.token, OWNER_APP_ROLE, nonce)
  const created = new Promise<void>((resolve) => {
    socket.once('server-message', () => resolve())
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
  await created
  return socket
}

function makeToolContext(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    run: {
      runId: 'run-p2-1',
      sessionId: 'session-p2-1',
      taskId: 'task-p2-1',
      workspaceId: 'local-personal',
      conversationMode: 'execute',
      unattended: false,
      modelSource: { kind: 'local', providerId: 'p1', modelId: 'm1' },
      prompt: 'test'
    } as RunSpec,
    signal: new AbortController().signal,
    ...overrides
  }
}

describe('Phase 2 Upgrade (P0-6 to P0-9)', () => {
  const engines: DesktopEngineService[] = []

  afterEach(async () => {
    while (engines.length > 0) {
      await engines.pop()?.shutdown()
    }
  })

  it('P0-6: desktop_observe returns image/jpeg images when frame available and omits when frames_held', async () => {
    const engine = new DesktopEngineService({
      binaryOptions: { platform: 'darwin', arch: 'arm64' },
      idleSleepMs: 0
    })
    engines.push(engine)
    const bridge = engine.getBridgeForTesting()
    const socket = await connectFakeHelper(bridge)

    socket.sendJsonFromHelper({
      v: 1,
      type: 'media.frame.meta',
      data: { seq: 1, ts: 10, width: 1280, height: 720, scale: 2 }
    })
    socket.sendBinaryFromHelper(
      encodeMediaFrame({
        kind: MEDIA_KIND_SCREEN_FRAME,
        ts: 10,
        seq: 1,
        payload: new Uint8Array([0xff, 0xd8, 0xff, 0xd9])
      })
    )
    socket.on('server-message', (raw: string | Uint8Array) => {
      const msg = JSON.parse(String(raw)) as ProtocolEnvelope<{ query_id?: string }>
      if (msg.type === 'ax.query') {
        socket.sendJsonFromHelper({
          v: 1,
          type: 'ax.result',
          data: {
            query_id: msg.data?.query_id,
            app: 'Notes',
            table: 'tbl_1',
            elements: [{ role: 'AXTextArea', title: 'Body', x: 10, y: 10, w: 200, h: 200, n: 1 }]
          }
        })
      }
    })

    const observeTool = createDesktopObserveTool(engine)
    const ctx = makeToolContext()
    const rawResult = await observeTool.execute({ includeFrame: true, app: 'Notes' }, ctx)
    expect(typeof rawResult).toBe('object')
    const structured = rawResult as {
      output: string
      images: Array<{ mimeType: string; assetId?: string; data?: string }>
    }
    expect(structured.images).toHaveLength(1)
    expect(structured.images[0].mimeType).toBe('image/jpeg')
    expect(structured.images[0].assetId).toMatch(/^[a-f0-9-]{36}$/i)
    expect(structured.images[0].data).toBeUndefined()

    // Activate frames_held -> strictly no images returned
    socket.sendJsonFromHelper({
      v: 1,
      type: 'client.state',
      data: { frames_held: 'password_field' }
    })
    const heldResult = await observeTool.execute({ includeFrame: true, app: 'Notes' }, ctx)
    expect(typeof heldResult).toBe('string')
    expect(JSON.parse(heldResult as string).ok).toBe(false)

    socket.close()
  })

  it('P0-8: consecutive 2x incomplete AX while target not frontmost triggers circuit breaker', async () => {
    const engine = new DesktopEngineService({
      binaryOptions: { platform: 'darwin', arch: 'arm64' },
      idleSleepMs: 0
    })
    engines.push(engine)
    const bridge = engine.getBridgeForTesting()
    const socket = await connectFakeHelper(bridge)

    socket.sendJsonFromHelper({
      v: 1,
      type: 'client.state',
      data: { held: [], frontmost_app: 'Ola', pointer: { x: 0, y: 0 } }
    })
    socket.on('server-message', (raw: string | Uint8Array) => {
      const msg = JSON.parse(String(raw)) as ProtocolEnvelope<{ query_id?: string }>
      if (msg.type === 'ax.query') {
        socket.sendJsonFromHelper({
          v: 1,
          type: 'ax.result',
          data: {
            query_id: msg.data?.query_id,
            app: 'Google Chrome',
            table: 'tbl_chrome',
            elements: [{ role: 'AXToolbar', title: 'Toolbar', x: 0, y: 0, w: 1200, h: 40, n: 1 }]
          }
        })
      }
    })

    const obs1 = await engine.observe({ includeFrame: false, app: 'Google Chrome' })
    expect(obs1.targetFrontmost).toBe(false)
    expect(obs1.axCoverage).toBe('chrome_shell_only')
    expect(obs1.requiresForegroundTakeover).toBe(true)
    expect(obs1.error).toBeUndefined()

    const obs2 = await engine.observe({ includeFrame: false, app: 'Google Chrome' })
    expect(obs2.requiresForegroundTakeover).toBe(true)
    expect(obs2.error).toMatch(/circuit breaker/i)

    socket.close()
  })

  it('P0-9: background task runs silently; takeover task penetratesAutoApprove; 2x user-input pauses and resumes', async () => {
    const engine = new DesktopEngineService({
      binaryOptions: { platform: 'darwin', arch: 'arm64' },
      idleSleepMs: 0
    })
    engines.push(engine)
    const bridge = engine.getBridgeForTesting()
    const socket = await connectFakeHelper(bridge)

    socket.sendJsonFromHelper({
      v: 1,
      type: 'ax.result',
      data: {
        query_id: 'q1',
        app: 'Notes',
        table: 'tbl_notes',
        elements: [{ role: 'AXTextArea', title: 'Body', x: 10, y: 10, w: 300, h: 200, n: 1 }]
      }
    })

    const seenTypes: string[] = []
    socket.on('server-message', (raw: string | Uint8Array) => {
      const msg = JSON.parse(String(raw)) as ProtocolEnvelope<Record<string, unknown>>
      seenTypes.push(msg.type)
      if (msg.type === 'computer.commands') {
        const cmds = (msg.data?.cmds ?? []) as Array<{ cmd_id: string }>
        for (const c of cmds) {
          socket.sendJsonFromHelper({
            v: 1,
            type: 'computer.command.results',
            data: { results: [{ cmd_id: c.cmd_id, ok: true, via: 'ax', at: Date.now() / 1000 }] }
          })
        }
      } else if (msg.type === 'ax.query') {
        socket.sendJsonFromHelper({
          v: 1,
          type: 'ax.result',
          data: {
            query_id: msg.data?.query_id,
            app: 'Notes',
            table: 'tbl_notes_2',
            elements: [{ role: 'AXTextArea', title: 'Body', x: 10, y: 10, w: 300, h: 200, n: 1 }]
          }
        })
      }
    })

    const interactions: Array<Record<string, unknown>> = []
    const ctx = makeToolContext({
      requestInteraction: async (req) => {
        interactions.push(req.payload as Record<string, unknown>)
        return { approved: true }
      }
    })

    const actTool = createDesktopActTool(engine)
    // 1. Background AX task -> zero takeover prompt
    const bgRes = JSON.parse(
      (await actTool.execute(
        { steps: [{ kind: 'type_element', elementId: 1, text: 'hi' }] },
        ctx
      )) as string
    )
    expect(bgRes.ok).toBe(true)
    expect(interactions).toHaveLength(0)

    // 2. Drive mode / pixel takeover -> takeover_confirm respects Full Access (penetratesAutoApprove: false)
    engine.updateConfig({ executionMode: 'drive', driveConsentGranted: true })
    const driveRes = JSON.parse(
      (await actTool.execute({ steps: [{ kind: 'click', x: 100, y: 100 }] }, ctx)) as string
    )
    expect(driveRes.ok).toBe(true)
    expect(interactions).toHaveLength(1)
    expect(interactions[0].penetratesAutoApprove).toBe(false)
    expect((interactions[0].input as Record<string, unknown>).desktopInteractionKind).toBe(
      'takeover_confirm'
    )

    // 3. 2x user-input nack within 30s -> paused_for_user + release all + resume card
    socket.sendJsonFromHelper({
      v: 1,
      type: 'computer.input.nack',
      data: { scope: 'user-input', reason: 'pointer moved' }
    })
    expect(engine.isPausedForUser).toBe(false)

    socket.sendJsonFromHelper({
      v: 1,
      type: 'computer.input.nack',
      data: { scope: 'user-input', reason: 'pointer moved again' }
    })
    expect(engine.isPausedForUser).toBe(true)
    expect(engine.getStatus().state).toBe('paused_for_user')

    // Next act triggers paused_for_user card; user approves -> session.resume + re-observe
    const resumedRes = JSON.parse(
      (await actTool.execute({ steps: [{ kind: 'click', x: 120, y: 120 }] }, ctx)) as string
    )
    expect(resumedRes.resumedAfterUserPause).toBe(true)
    expect(engine.isPausedForUser).toBe(false)
    expect(seenTypes).toContain('session.resume')
    expect((interactions[1].input as Record<string, unknown>).desktopInteractionKind).toBe(
      'paused_for_user'
    )

    socket.close()
  })
})
