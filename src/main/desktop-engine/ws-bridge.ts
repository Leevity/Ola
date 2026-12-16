/**
 * Loopback WebSocket bridge (127.0.0.1:0) between Ola Main Process and embedded `ola-desktop-helper`.
 *
 * Security invariants:
 * - Binds strictly to 127.0.0.1 on an ephemeral port (port 0).
 * - Requires bidirectional HMAC-SHA256 proof (`owner_nonce` + `owner_proof`) bound to an ephemeral
 *   32-byte `ownerToken` injected into the helper child environment (never written to disk).
 * - Rejects and closes any unauthenticated or invalid-proof connection immediately.
 * - Enforces Fail-Closed when `client.state.frames_held` is non-empty: blocks returning frames and
 *   blocks dispatching input commands.
 * - Immediately flushes pending commands and emits emergency stop on `computer.input.nack`.
 */

import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import type { AddressInfo } from 'node:net'
import { type RawData, WebSocket, WebSocketServer } from 'ws'
import {
  type AxElement,
  type AxElementsData,
  type ClientStateData,
  type CommandResultItem,
  type ComputerCommandItem,
  type ComputerCommandResultsData,
  type ComputerInputNackData,
  FREEFALL_PROTOCOL_VERSION,
  type InkDrawData,
  MEDIA_KIND_SCREEN_FRAME,
  type MediaFrameMeta,
  OWNER_APP_ROLE,
  OWNER_BRAIN_ROLE,
  type ProtocolEnvelope,
  type RemoteInputEvent,
  type SessionCreateData,
  type SessionCreatedData,
  decodeMediaFrame
} from '../../shared/freefall-protocol'
import { createLogger } from '../../shared/logger'

const log = createLogger('desktop-engine:ws-bridge')

const MAX_FRAME_RING = 4
const DEFAULT_COMMAND_TIMEOUT_MS = 15_000

export interface BufferedScreenFrame {
  seq: number
  ts: number
  jpeg: Buffer
  meta?: MediaFrameMeta
}

interface PendingCommand {
  resolve: (result: CommandResultItem) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export function computeOwnerProof(token: string, role: string, nonce: string): string {
  return crypto
    .createHmac('sha256', Buffer.from(token, 'utf8'))
    .update(Buffer.from(`${role}${nonce}`, 'utf8'))
    .digest('hex')
}

export function verifyOwnerProof(
  token: string,
  role: string,
  nonce: string,
  presented: string
): boolean {
  if (!nonce || nonce.length < 16 || !/^[0-9a-f]{64}$/i.test(presented)) {
    return false
  }
  const expected = computeOwnerProof(token, role, nonce)
  const a = Buffer.from(expected, 'utf8')
  const b = Buffer.from(presented.toLowerCase(), 'utf8')
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

export function generateOwnerToken(): string {
  return crypto.randomBytes(32).toString('hex')
}

export interface BridgeSocketLike {
  readonly readyState: number
  send(data: string | Uint8Array): void
  close(code?: number, reason?: string): void
  on(event: 'message', listener: (data: RawData, isBinary: boolean) => void): unknown
  on(event: 'close', listener: (code: number, reason: Buffer) => void): unknown
  on(event: 'error', listener: (err: Error) => void): unknown
}

export class DesktopWsBridge extends EventEmitter {
  private server: WebSocketServer | null = null
  private socket: BridgeSocketLike | null = null
  private authenticated = false
  private sessionId: string | null = null
  private port = 0
  private ownerToken: string
  private seqOut = 0

  private readonly frameRing: BufferedScreenFrame[] = []
  private readonly frameMetaBySeq = new Map<number, MediaFrameMeta>()
  private latestAx: AxElementsData = { elements: [] }
  private clientState: ClientStateData = {}
  private readonly pendingCommands = new Map<string, PendingCommand>()

  constructor(ownerToken?: string) {
    super()
    this.ownerToken = ownerToken ?? generateOwnerToken()
  }

  get token(): string {
    return this.ownerToken
  }

  get listenPort(): number {
    return this.port
  }

  get brainUrl(): string {
    return `ws://127.0.0.1:${this.port}/v1/session`
  }

  get isConnected(): boolean {
    return this.authenticated && this.socket !== null && this.socket.readyState === WebSocket.OPEN
  }

  get currentClientState(): ClientStateData {
    return this.clientState
  }

  get framesHeld(): string[] {
    return this.clientState.frames_held ?? []
  }

  get isFramesHeld(): boolean {
    return this.framesHeld.length > 0
  }

  rotateToken(): string {
    this.ownerToken = generateOwnerToken()
    return this.ownerToken
  }

  async start(): Promise<number> {
    if (this.server) return this.port
    return await new Promise<number>((resolve, reject) => {
      const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 })
      wss.once('error', (err) => {
        reject(err)
      })
      wss.once('listening', () => {
        const addr = wss.address() as AddressInfo
        this.server = wss
        this.port = addr.port
        log.info('Loopback desktop WS bridge listening', { port: this.port })
        resolve(this.port)
      })
      wss.on('connection', (ws) => this.attachConnection(ws))
    })
  }

  async stop(): Promise<void> {
    this.rejectAllPending(new Error('desktop bridge stopped'))
    if (this.socket) {
      try {
        this.socket.close(1000, 'shutdown')
      } catch {
        // ignore
      }
      this.socket = null
    }
    this.authenticated = false
    this.sessionId = null
    if (this.server) {
      const srv = this.server
      this.server = null
      this.port = 0
      await new Promise<void>((resolve) => srv.close(() => resolve()))
    }
  }

  getLatestFrame(): BufferedScreenFrame | null {
    // Fail-Closed: never return a cached/stale frame while frames_held is non-empty.
    if (this.isFramesHeld) {
      return null
    }
    return this.frameRing.length > 0 ? this.frameRing[this.frameRing.length - 1] : null
  }

  getBufferedFrameCount(): number {
    return this.frameRing.length
  }

  getLatestAxElements(): AxElementsData {
    return this.latestAx
  }

  findElementById(elementId: number): AxElement | undefined {
    return this.latestAx.elements.find((e) => e.id === elementId)
  }

  attachConnection(ws: BridgeSocketLike): void {
    // Only one authenticated helper socket at a time; reject new ones before auth fails
    let isAuthed = false

    const authTimeout = setTimeout(() => {
      if (!isAuthed) {
        log.warn('Closing unauthenticated helper connection after handshake timeout')
        ws.close(4401, 'auth timeout')
      }
    }, 5000)

    ws.on('message', (data: RawData, isBinary: boolean) => {
      if (isBinary) {
        if (!isAuthed) {
          ws.close(4401, 'unauthenticated binary frame')
          return
        }
        this.handleBinaryFrame(data)
        return
      }

      const text = typeof data === 'string' ? data : Buffer.from(data as Buffer).toString('utf8')
      let msg: ProtocolEnvelope
      try {
        msg = JSON.parse(text) as ProtocolEnvelope
      } catch {
        ws.close(4400, 'malformed json')
        return
      }

      if (!isAuthed) {
        if (msg.type !== 'session.create') {
          ws.close(4401, 'expected session.create')
          return
        }
        const createData = (msg.data ?? {}) as SessionCreateData
        const nonce = typeof createData.owner_nonce === 'string' ? createData.owner_nonce : ''
        const proof = typeof createData.owner_proof === 'string' ? createData.owner_proof : ''
        if (!verifyOwnerProof(this.ownerToken, OWNER_APP_ROLE, nonce, proof)) {
          log.warn('Rejected desktop WS connection: invalid owner_proof')
          ws.close(4403, 'invalid owner proof')
          this.emit('auth.rejected', { reason: 'invalid_owner_proof' })
          return
        }

        clearTimeout(authTimeout)
        isAuthed = true

        // Close any previous stale helper connection
        if (this.socket && this.socket !== ws) {
          try {
            this.socket.close(1000, 'replaced')
          } catch {
            // ignore
          }
        }

        this.socket = ws
        this.authenticated = true
        this.sessionId = `ola-desktop-${crypto.randomBytes(8).toString('hex')}`
        this.frameRing.length = 0
        this.frameMetaBySeq.clear()
        this.clientState = {
          mode: createData.mode,
          capture_mode: createData.capture,
          target_app: createData.target_app ?? null
        }

        const brainProof = computeOwnerProof(this.ownerToken, OWNER_BRAIN_ROLE, nonce)
        const created: SessionCreatedData = {
          session: this.sessionId,
          brain: 'ola-desktop-engine',
          provider: 'ola',
          decider: 'ts-safety-gate',
          owner_proof: brainProof
        }
        this.sendEnvelope('session.created', created)
        log.info('Authenticated ola-desktop-helper session', {
          sessionId: this.sessionId,
          platform: createData.platform ?? 'unknown'
        })
        this.emit('connected', { sessionId: this.sessionId, createData })
        return
      }

      this.handleControlMessage(msg)
    })

    ws.on('close', (code, reason) => {
      clearTimeout(authTimeout)
      if (this.socket === ws) {
        this.socket = null
        this.authenticated = false
        this.sessionId = null
        this.rejectAllPending(new Error(`helper disconnected (${code})`))
        this.emit('disconnected', { code, reason: reason.toString('utf8') })
      }
    })

    ws.on('error', (err) => {
      log.warn('Desktop helper WS error', { error: err.message })
    })
  }

  private handleBinaryFrame(raw: RawData): void {
    const buf = Buffer.isBuffer(raw)
      ? raw
      : Array.isArray(raw)
        ? Buffer.concat(raw)
        : Buffer.from(raw)
    const decoded = decodeMediaFrame(buf)
    if (!decoded) {
      log.warn('Dropped malformed binary frame (< 13 bytes)')
      return
    }
    if (decoded.kind !== MEDIA_KIND_SCREEN_FRAME) {
      return
    }
    const meta = this.frameMetaBySeq.get(decoded.seq)
    const entry: BufferedScreenFrame = {
      seq: decoded.seq,
      ts: decoded.ts,
      jpeg: Buffer.from(decoded.payload),
      meta
    }
    this.frameRing.push(entry)
    while (this.frameRing.length > MAX_FRAME_RING) {
      const removed = this.frameRing.shift()
      if (removed) this.frameMetaBySeq.delete(removed.seq)
    }
    this.emit('frame', entry)
  }

  private handleControlMessage(msg: ProtocolEnvelope): void {
    switch (msg.type) {
      case 'media.frame.meta': {
        const meta = msg.data as unknown as MediaFrameMeta
        if (meta && typeof meta.seq === 'number') {
          this.frameMetaBySeq.set(meta.seq, meta)
          const existing = this.frameRing.find((f) => f.seq === meta.seq)
          if (existing) existing.meta = meta
        }
        break
      }
      case 'ax.elements': {
        const ax = msg.data as unknown as AxElementsData
        if (ax && Array.isArray(ax.elements)) {
          this.latestAx = ax
          this.emit('ax.elements', ax)
        }
        break
      }
      case 'client.state': {
        const state = msg.data as unknown as ClientStateData
        if (state && typeof state === 'object') {
          this.clientState = { ...this.clientState, ...state }
          if (this.isFramesHeld) {
            // Fail-Closed: purge buffered frames immediately when frames_held becomes active.
            this.frameRing.length = 0
          }
          this.emit('client.state', this.clientState)
        }
        break
      }
      case 'computer.command.results': {
        const payload = msg.data as unknown as ComputerCommandResultsData
        if (payload && Array.isArray(payload.results)) {
          for (const item of payload.results) {
            const pending = this.pendingCommands.get(item.cmd_id)
            if (pending) {
              clearTimeout(pending.timer)
              this.pendingCommands.delete(item.cmd_id)
              pending.resolve(item)
            }
          }
        }
        break
      }
      case 'computer.input.nack': {
        const nack = msg.data as unknown as ComputerInputNackData
        log.warn('Received computer.input.nack from helper', {
          scope: nack?.scope,
          reason: nack?.reason
        })
        this.rejectAllPending(
          new Error(`input.nack (${nack?.scope ?? 'unknown'}): ${nack?.reason ?? 'aborted'}`)
        )
        this.emit('input.nack', nack)
        break
      }
      default:
        break
    }
  }

  sendEnvelope<T>(type: string, data?: T): boolean {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return false
    }
    const env: ProtocolEnvelope<T> = {
      v: FREEFALL_PROTOCOL_VERSION,
      type,
      session: this.sessionId ?? undefined,
      seq: ++this.seqOut,
      ts: Date.now() / 1000,
      ...(data !== undefined ? { data } : {})
    }
    this.socket.send(JSON.stringify(env))
    return true
  }

  async sendCommand(
    cmd: ComputerCommandItem,
    timeoutMs = DEFAULT_COMMAND_TIMEOUT_MS
  ): Promise<CommandResultItem> {
    if (!this.isConnected) {
      throw new Error('desktop helper is not connected')
    }
    if (this.isFramesHeld) {
      throw new Error(
        `frames_held active (${this.framesHeld.join(', ')}): input blocked fail-closed`
      )
    }
    return await new Promise<CommandResultItem>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingCommands.delete(cmd.cmd_id)
        reject(new Error(`command ${cmd.cmd_id} timed out after ${timeoutMs}ms`))
      }, timeoutMs)

      this.pendingCommands.set(cmd.cmd_id, { resolve, reject, timer })
      const sent = this.sendEnvelope('computer.commands', { commands: [cmd] })
      if (!sent) {
        clearTimeout(timer)
        this.pendingCommands.delete(cmd.cmd_id)
        reject(new Error('failed to send computer.commands'))
      }
    })
  }

  sendAxQuery(app?: string): boolean {
    if (!this.isConnected) return false
    return this.sendEnvelope('ax.query', app ? { app } : {})
  }

  sendInkDraw(draw: InkDrawData): boolean {
    if (!this.isConnected) return false
    return this.sendEnvelope('ink.draw', draw)
  }

  sendSafetyStatus(phase: 'started' | 'finished', cmdId: string, outcome?: string): boolean {
    if (!this.isConnected) return false
    return this.sendEnvelope(`computer.safety.${phase}`, {
      cmd_id: cmdId,
      ...(outcome ? { outcome } : {})
    })
  }

  sendReleaseAll(): boolean {
    if (!this.isConnected) return false
    const cmdId = `release-${Date.now()}`
    return this.sendEnvelope('computer.commands', {
      commands: [{ cmd_id: cmdId, line: 'release all' }]
    })
  }

  /**
   * Phase 4 high-frequency fire-and-forget channel for WebRTC remote desktop input.
   */
  sendRemoteInput(event: RemoteInputEvent): boolean {
    if (!this.isConnected) return false
    return this.sendEnvelope('remote.input', event)
  }

  private rejectAllPending(err: Error): void {
    for (const [id, pending] of this.pendingCommands) {
      clearTimeout(pending.timer)
      pending.reject(err)
      this.pendingCommands.delete(id)
    }
  }
}
