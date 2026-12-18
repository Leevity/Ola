/**
 * Freefall Protocol v1 wire types and 13-byte big-endian binary media codec.
 * Shared across main process desktop-engine and tests (zero Electron/DOM imports).
 */

export const FREEFALL_PROTOCOL_VERSION = 1 as const
export const OWNER_TOKEN_ENV = 'FREEFALL_OWNER_TOKEN' as const
export const OWNER_APP_ROLE = 'freefall owner app\n' as const
export const OWNER_BRAIN_ROLE = 'freefall owner brain\n' as const

export const MEDIA_HEADER_BYTES = 13 as const
export const MEDIA_KIND_SCREEN_FRAME = 1 as const
export const MEDIA_KIND_AUDIO_PCM = 2 as const

export type NativePlatform = 'macos' | 'windows' | 'linux'

export type NativeInputMode = 'dry-run' | 'background' | 'drive' | 'guide'

export type NativeCaptureMode = 'screen' | 'app'

export interface ProtocolEnvelope<T = Record<string, unknown>> {
  v: number
  id?: string
  type: string
  session?: string
  seq?: number
  ts?: number
  data?: T
}

export interface SessionCreateData {
  platform?: NativePlatform
  mode?: NativeInputMode
  capture?: NativeCaptureMode
  target_app?: string
  capabilities?: string[]
  owner_nonce?: string
  owner_proof?: string
  [key: string]: unknown
}

export interface SessionCreatedData {
  session: string
  brain?: string
  provider?: string
  decider?: string
  owner_proof?: string
}

export interface MediaFrameMeta {
  seq: number
  ts: number
  width: number
  height: number
  scale?: number
  display_id?: number
  target_app?: string
  crop?: { x: number; y: number; w: number; h: number }
  masked_regions?: number
}

export interface DecodedMediaFrame {
  kind: number
  ts: number
  seq: number
  payload: Uint8Array
}

export interface AxElement {
  id: number
  role: string
  subrole?: string
  title?: string
  label?: string
  description?: string
  placeholder?: string
  help?: string
  value?: string
  identifier?: string
  dialog?: string
  dialog_text?: string
  enabled?: boolean
  focused?: boolean
  secure?: boolean
  frame?: { x: number; y: number; w: number; h: number }
  actions?: string[]
}

export interface AxElementsData {
  app?: string
  pid?: number
  table?: string
  elements: AxElement[]
  truncated?: boolean
  ts?: number
  debug?: string
}

export interface ClientStateData {
  mode?: NativeInputMode
  held?: string[]
  pointer?: { x: number; y: number }
  frontmost_app?: string
  ax_focus?: AxElement | string | null
  frames_held?: string[]
  capture_mode?: NativeCaptureMode
  target_app?: string | null
  permissions?: {
    screen_recording?: boolean
    accessibility?: boolean
    post_events?: boolean
    input_monitoring?: boolean
  }
}

export interface ComputerCommandItem {
  cmd_id: string
  line: string
  mode?: NativeInputMode
  frame_seq?: number
  element?: AxElement
  ax_only?: boolean
}

export interface ComputerCommandsData {
  commands: ComputerCommandItem[]
}

export interface CommandResultItem {
  cmd_id: string
  ok: boolean
  via?: string
  error?: string
  observed?: Record<string, string | number | boolean>
  duration_ms?: number
}

export interface ComputerCommandResultsData {
  results: CommandResultItem[]
}

export type InputNackScope = 'escape' | 'user-input' | 'permission'

export interface ComputerInputNackData {
  scope: InputNackScope
  reason?: string
  cmd_id?: string
}

export interface InkDrawShape {
  shape: 'point' | 'box' | 'arrow' | 'circle' | 'label' | 'highlight' | 'clear'
  x?: number
  y?: number
  w?: number
  h?: number
  x2?: number
  y2?: number
  radius?: number
  text?: string
  color?: string
  duration_ms?: number
}

export interface InkDrawData {
  shapes: InkDrawShape[]
  clear?: boolean
}

/**
 * Phase 4 high-frequency WebRTC remote input event (300 events/s, fire-and-forget).
 */
export type RemoteInputEvent =
  | { kind: 'pointerMove'; x: number; y: number }
  | {
      kind: 'pointerButton'
      x: number
      y: number
      button: 'left' | 'right' | 'middle'
      pressed: boolean
    }
  | { kind: 'wheel'; x: number; y: number; deltaX: number; deltaY: number }
  | { kind: 'key'; key: string; pressed: boolean; modifiers?: string[] }
  | { kind: 'text'; text: string }
  | { kind: 'releaseAll' }

/**
 * Encode a 13-byte big-endian binary media frame (`>BdI` + payload):
 *   offset 0: uint8 kind
 *   offset 1: float64 BE timestamp (seconds)
 *   offset 9: uint32 BE sequence number
 *   offset 13..: raw payload (JPEG bytes for screen_frame)
 */
export function encodeMediaFrame(frame: DecodedMediaFrame): Uint8Array {
  const out = new Uint8Array(MEDIA_HEADER_BYTES + frame.payload.byteLength)
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength)
  view.setUint8(0, frame.kind & 0xff)
  view.setFloat64(1, frame.ts, false)
  view.setUint32(9, frame.seq >>> 0, false)
  out.set(frame.payload, MEDIA_HEADER_BYTES)
  return out
}

/**
 * Decode a 13-byte big-endian binary media frame (`>BdI` + payload).
 * Returns null if the buffer is shorter than 13 bytes.
 */
export function decodeMediaFrame(raw: Uint8Array | ArrayBuffer): DecodedMediaFrame | null {
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw)
  if (bytes.byteLength < MEDIA_HEADER_BYTES) {
    return null
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const kind = view.getUint8(0)
  const ts = view.getFloat64(1, false)
  const seq = view.getUint32(9, false)
  const payload = bytes.subarray(MEDIA_HEADER_BYTES)
  return { kind, ts, seq, payload }
}
