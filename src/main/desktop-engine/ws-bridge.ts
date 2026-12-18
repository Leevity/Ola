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
  private latestAxTable: string | null = null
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
    this.latestAxTable = null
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

  getLatestAxTable(): string | null {
    return this.latestAxTable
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
        this.latestAx = { elements: [] }
        this.latestAxTable = null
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
        const raw = msg.data as unknown as Record<string, unknown> | undefined
        if (!raw || typeof raw !== 'object') break
        if (typeof raw.table === 'string') {
          this.latestAxTable = raw.table
        }
        if (raw.unchanged === true && !Array.isArray(raw.elements)) {
          this.latestAx = {
            ...this.latestAx,
            ...(typeof raw.table === 'string' ? { table: raw.table } : {})
          }
          this.emit('ax.elements', this.latestAx)
          break
        }
        if (Array.isArray(raw.elements)) {
          const elements = raw.elements
            .filter((item): item is Record<string, unknown> =>
              Boolean(item && typeof item === 'object')
            )
            .map((item, idx) => this.normalizeAxElement(item, idx + 1))
          const ax: AxElementsData = {
            app:
              typeof raw.app === 'string'
                ? raw.app
                : (this.clientState.target_app ?? this.clientState.frontmost_app),
            ...(typeof raw.pid === 'number' ? { pid: raw.pid } : {}),
            ...(typeof raw.table === 'string' ? { table: raw.table } : {}),
            elements,
            ...(typeof raw.truncated === 'boolean' ? { truncated: raw.truncated } : {}),
            ts: typeof raw.ts === 'number' ? raw.ts : Date.now() / 1000
          }
          this.latestAx = ax
          this.emit('ax.elements', ax)
        }
        break
      }
      case 'ax.result': {
        const raw = msg.data as unknown as Record<string, unknown> | undefined
        if (!raw || typeof raw !== 'object' || !Array.isArray(raw.elements)) break
        if (typeof raw.table === 'string') {
          this.latestAxTable = raw.table
        }
        const elements = raw.elements
          .filter((item): item is Record<string, unknown> =>
            Boolean(item && typeof item === 'object')
          )
          .map((item, idx) => this.normalizeAxElement(item, idx + 1))
        const ax: AxElementsData = {
          app:
            typeof raw.app === 'string'
              ? raw.app
              : (this.clientState.target_app ?? this.clientState.frontmost_app),
          ...(this.latestAxTable ? { table: this.latestAxTable } : {}),
          elements,
          ts: Date.now() / 1000,
          ...(typeof raw.debug === 'string' && raw.debug ? { debug: raw.debug } : {})
        }
        this.latestAx = ax
        this.emit('ax.result', {
          queryId: typeof raw.query_id === 'string' ? raw.query_id : undefined,
          data: ax
        })
        this.emit('ax.elements', ax)
        break
      }
      case 'client.state': {
        const raw = msg.data as unknown as Record<string, unknown> | undefined
        if (raw && typeof raw === 'object') {
          const nextState: ClientStateData = { ...this.clientState, ...(raw as ClientStateData) }
          if ('frames_held' in raw) {
            nextState.frames_held = this.normalizeFramesHeld(raw.frames_held)
          } else if ('held' in raw || 'pointer' in raw) {
            // Swift omits nil `frames_held` on full ClientState snapshots once cleared.
            nextState.frames_held = []
          }
          this.clientState = nextState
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

  private normalizeFramesHeld(raw: unknown): string[] {
    if (typeof raw === 'string') {
      const trimmed = raw.trim()
      return trimmed ? [trimmed] : []
    }
    if (Array.isArray(raw)) {
      return raw.filter(
        (item): item is string => typeof item === 'string' && item.trim().length > 0
      )
    }
    return []
  }

  private normalizeAxElement(raw: Record<string, unknown>, fallbackId: number): AxElement {
    const numericId =
      typeof raw.n === 'number' ? raw.n : typeof raw.id === 'number' ? raw.id : fallbackId
    const identifier =
      typeof raw.identifier === 'string'
        ? raw.identifier
        : typeof raw.id === 'string'
          ? raw.id
          : undefined
    const rawFrame = raw.frame as Record<string, unknown> | undefined
    const frame =
      rawFrame &&
      typeof rawFrame.x === 'number' &&
      typeof rawFrame.y === 'number' &&
      typeof rawFrame.w === 'number' &&
      typeof rawFrame.h === 'number'
        ? { x: rawFrame.x, y: rawFrame.y, w: rawFrame.w, h: rawFrame.h }
        : typeof raw.x === 'number' &&
            typeof raw.y === 'number' &&
            typeof raw.w === 'number' &&
            typeof raw.h === 'number'
          ? { x: raw.x, y: raw.y, w: raw.w, h: raw.h }
          : undefined
    return {
      id: numericId,
      role: typeof raw.role === 'string' ? raw.role : 'AXUnknown',
      ...(typeof raw.subrole === 'string' ? { subrole: raw.subrole } : {}),
      ...(typeof raw.title === 'string' ? { title: raw.title } : {}),
      ...(typeof raw.label === 'string' ? { label: raw.label } : {}),
      ...(typeof raw.description === 'string' ? { description: raw.description } : {}),
      ...(typeof raw.placeholder === 'string' ? { placeholder: raw.placeholder } : {}),
      ...(typeof raw.help === 'string' ? { help: raw.help } : {}),
      ...(typeof raw.value === 'string' ? { value: raw.value } : {}),
      ...(identifier ? { identifier } : {}),
      ...(typeof raw.dialog === 'string' ? { dialog: raw.dialog } : {}),
      ...(typeof raw.dialog_text === 'string' ? { dialog_text: raw.dialog_text } : {}),
      ...(typeof raw.enabled === 'boolean' ? { enabled: raw.enabled } : {}),
      ...(typeof raw.focused === 'boolean' ? { focused: raw.focused } : {}),
      ...(typeof raw.secure === 'boolean' ? { secure: raw.secure } : {}),
      ...(frame ? { frame } : {}),
      ...(Array.isArray(raw.actions)
        ? { actions: raw.actions.filter((a): a is string => typeof a === 'string') }
        : {})
    }
  }

  sendEnvelope<T>(type: string, data?: T): boolean {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return false
    }
    const env: ProtocolEnvelope<T> = {
      v: FREEFALL_PROTOCOL_VERSION,
      id: `evt_${crypto.randomBytes(10).toString('hex')}`,
      type,
      session: this.sessionId ?? undefined,
      seq: ++this.seqOut,
      ts: Date.now() / 1000,
      data: (data ?? {}) as T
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

      const latestFrame = this.getLatestFrame()
      const frameSeq = cmd.frame_seq ?? latestFrame?.seq
      const wireCmd: Record<string, unknown> = {
        cmd_id: cmd.cmd_id,
        line: cmd.line,
        ...(cmd.mode ? { mode: cmd.mode } : {}),
        ...(frameSeq !== undefined ? { frame_seq: frameSeq } : {}),
        ...(cmd.ax_only !== undefined ? { ax_only: cmd.ax_only } : {}),
        ...(cmd.element && this.latestAxTable
          ? { element: { table: this.latestAxTable, n: cmd.element.id } }
          : {})
      }

      this.pendingCommands.set(cmd.cmd_id, { resolve, reject, timer })
      const sent = this.sendEnvelope('computer.commands', {
        cmds: [wireCmd],
        commands: [cmd],
        ...(frameSeq !== undefined ? { frame_seq: frameSeq } : {})
      })
      if (!sent) {
        clearTimeout(timer)
        this.pendingCommands.delete(cmd.cmd_id)
        reject(new Error('failed to send computer.commands'))
      }
    })
  }

  sendAxQuery(app?: string): string | null {
    if (!this.isConnected) return null
    const queryId = `axq_${crypto.randomBytes(6).toString('hex')}`
    const sent = this.sendEnvelope('ax.query', {
      query_id: queryId,
      ...(app ? { app } : {})
    })
    return sent ? queryId : null
  }

  sendInkDraw(draw: InkDrawData): boolean {
    if (!this.isConnected) return false
    let allSent = true
    const hasExplicitClear = draw.shapes.some((s) => s.shape === 'clear')
    if (draw.clear && !hasExplicitClear) {
      allSent = this.sendEnvelope('ink.draw', { shape: 'clear', params: {} }) && allSent
    }
    for (const s of draw.shapes) {
      const ttlMs = s.duration_ms ?? 4000
      if (s.shape === 'clear') {
        allSent = this.sendEnvelope('ink.draw', { shape: 'clear', params: {} }) && allSent
        continue
      }
      if (s.shape === 'box' || s.shape === 'highlight') {
        allSent =
          this.sendEnvelope('ink.draw', {
            shape: 'rect',
            params: { x: s.x ?? 0, y: s.y ?? 0, w: s.w ?? 0, h: s.h ?? 0 },
            ...(s.color ? { color: s.color } : {}),
            ttl_ms: ttlMs
          }) && allSent
      } else if (s.shape === 'circle' || s.shape === 'point') {
        allSent =
          this.sendEnvelope('ink.draw', {
            shape: 'circle',
            params: { x: s.x ?? 0, y: s.y ?? 0, r: s.radius ?? (s.shape === 'point' ? 14 : 24) },
            ...(s.color ? { color: s.color } : {}),
            ttl_ms: ttlMs
          }) && allSent
      } else if (s.shape === 'arrow') {
        allSent =
          this.sendEnvelope('ink.draw', {
            shape: 'arrow',
            params: {
              x: s.x ?? 0,
              y: s.y ?? 0,
              x2: s.x2 ?? s.x ?? 0,
              y2: s.y2 ?? s.y ?? 0
            },
            ...(s.color ? { color: s.color } : {}),
            ttl_ms: ttlMs
          }) && allSent
      } else if (s.shape === 'label') {
        allSent =
          this.sendEnvelope('ink.draw', {
            shape: 'text',
            params: { x: s.x ?? 0, y: s.y ?? 0, text: s.text ?? '' },
            ...(s.color ? { color: s.color } : {}),
            ttl_ms: ttlMs
          }) && allSent
        continue
      }
      if (s.text) {
        allSent =
          this.sendEnvelope('ink.draw', {
            shape: 'text',
            params: {
              x: s.x ?? 0,
              y: Math.max(0, (s.y ?? 0) - 24),
              text: s.text
            },
            ...(s.color ? { color: s.color } : {}),
            ttl_ms: ttlMs
          }) && allSent
      }
    }
    return allSent
  }

  sendSafetyStatus(phase: 'started' | 'finished', cmdId: string, outcome?: string): boolean {
    if (!this.isConnected) return false
    return this.sendEnvelope(`computer.safety.${phase}`, {
      cmd_id: cmdId,
      ...(outcome ? { outcome } : {})
    })
  }

  sendSessionResume(): boolean {
    if (!this.isConnected) return false
    return this.sendEnvelope('session.resume', {})
  }

  sendReleaseAll(): boolean {
    if (!this.isConnected) return false
    const cmdId = `release-${Date.now()}`
    const mode = this.clientState.mode ?? 'background'
    const releaseCmd = { cmd_id: cmdId, line: 'release all', mode }
    return this.sendEnvelope('computer.commands', {
      cmds: [releaseCmd],
      commands: [releaseCmd]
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
