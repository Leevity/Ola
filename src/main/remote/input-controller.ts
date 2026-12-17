import { screen, systemPreferences } from 'electron'
import type { RemoteInputEvent as NativeRemoteInputEvent } from '../../shared/freefall-protocol'
import type { RemoteInputEnvelope, RemoteInputEvent } from '../../shared/remote-control'
import { getDesktopEngineService } from '../desktop-engine/engine'
import {
  isInputSessionAuthorized,
  setAuthorizedInputSession,
  subscribeRemoteControlRevoked
} from './authorization-state'
import { recordRemoteAudit } from './remote-audit'

const MAX_TEXT_LENGTH = 4096
const MAX_EVENTS_PER_SECOND = 300

export interface ClickArgs {
  x: number
  y: number
  button?: 'left' | 'right' | 'middle'
  action?: 'click' | 'double_click' | 'down' | 'up'
}

export interface TypeArgs {
  text?: string | null
  key?: string | null
  hotkey?: string[] | null
  action?: 'down' | 'up' | null
  modifiers?: string[] | null
}

export interface ScrollArgs {
  x?: number | null
  y?: number | null
  scrollX?: number | null
  scrollY?: number | null
}

/**
 * Authoritative DOM key -> Freefall native helper key name table.
 * Kept in sync with `REMOTE_NAMED_KEYS` in `use-remote-controller-input.ts`.
 */
export const KEY_MAP: Record<string, string> = {
  Enter: 'return',
  Tab: 'tab',
  Escape: 'escape',
  Backspace: 'backspace',
  Delete: 'delete',
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  Home: 'home',
  End: 'end',
  PageUp: 'pageup',
  PageDown: 'pagedown',
  Space: 'space',
  Control: 'control',
  Shift: 'shift',
  Alt: 'alt',
  Meta: 'cmd'
}

export function resolveNativeKey(name: string): string | null {
  if (KEY_MAP[name]) return KEY_MAP[name]
  if (/^[a-zA-Z0-9]$/.test(name)) return name.toLowerCase()
  const fMatch = name.match(/^F([1-9]|1[0-2])$/)
  if (fMatch) return `f${fMatch[1]}`
  return null
}

let enabledDisplayId: string | null = null
let enabledOwnerWebContentsId: number | null = null
let rateWindowStartedAt = 0
let rateWindowCount = 0
let backendUnavailableAudited = false
const heldKeys = new Map<string, { key: string; modifiers: string[] }>()
const heldPointerButtons = new Map<'left' | 'middle' | 'right', { x: number; y: number }>()

function inputPermissionError(): string | null {
  if (process.platform !== 'darwin') return null
  try {
    if (systemPreferences.isTrustedAccessibilityClient(false)) return null
  } catch {
    // Treat an unavailable permission API as denied.
  }
  return 'Accessibility permission is required. Enable Ola in System Settings > Privacy & Security > Accessibility, then restart Ola.'
}

function isPointInsideDesktop(x: number, y: number): boolean {
  const bounds = screen.getAllDisplays().reduce(
    (acc, display) => ({
      minX: Math.min(acc.minX, display.bounds.x),
      minY: Math.min(acc.minY, display.bounds.y),
      maxX: Math.max(acc.maxX, display.bounds.x + display.bounds.width),
      maxY: Math.max(acc.maxY, display.bounds.y + display.bounds.height)
    }),
    { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
  )
  return x >= bounds.minX && x < bounds.maxX && y >= bounds.minY && y < bounds.maxY
}

function checkNativeBackendAvailable(): { available: true } | { available: false; error: string } {
  const availability = getDesktopEngineService().isRemoteInputAvailable()
  if (availability.available) {
    return { available: true }
  }
  const error = availability.error ?? 'Desktop native input helper is unavailable.'
  if (!backendUnavailableAudited) {
    backendUnavailableAudited = true
    recordRemoteAudit({
      action: 'input_backend_unavailable',
      success: false,
      error
    })
  }
  return { available: false, error }
}

function sendNativeEvent(
  event: NativeRemoteInputEvent
): { success: true } | { success: false; error: string } {
  return getDesktopEngineService().sendRemoteInputSync(event)
}

export function isDesktopInputAvailable(): { available: boolean; error?: string } {
  const backend = checkNativeBackendAvailable()
  if (!backend.available) {
    return { available: false, error: backend.error }
  }
  const permissionError = inputPermissionError()
  if (permissionError) {
    return { available: false, error: permissionError }
  }
  return { available: true }
}

export function desktopInputMove(
  x: number,
  y: number
): { success: true } | { success: false; error: string } {
  const backend = checkNativeBackendAvailable()
  if (!backend.available) return { success: false, error: backend.error }
  const permissionError = inputPermissionError()
  if (permissionError) return { success: false, error: permissionError }
  if (!Number.isFinite(x) || !Number.isFinite(y) || !isPointInsideDesktop(x, y)) {
    return { success: false, error: 'Invalid pointer coordinates.' }
  }
  return sendNativeEvent({ kind: 'pointerMove', x: Math.round(x), y: Math.round(y) })
}

export function desktopInputClick(
  args: ClickArgs,
  _ownerId?: number
):
  | { success: true; x: number; y: number; button: string; action: string }
  | { success: false; error: string } {
  const backend = checkNativeBackendAvailable()
  if (!backend.available) return { success: false, error: backend.error }
  const permissionError = inputPermissionError()
  if (permissionError) return { success: false, error: permissionError }

  const x = Number(args.x)
  const y = Number(args.y)
  const button = args.button ?? 'left'
  const action = args.action ?? 'click'

  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return { success: false, error: 'Invalid click coordinates.' }
  }
  if (!['left', 'right', 'middle'].includes(button)) {
    return { success: false, error: 'Invalid mouse button.' }
  }
  if (!['click', 'double_click', 'down', 'up'].includes(action)) {
    return { success: false, error: 'Invalid mouse action.' }
  }
  if (!isPointInsideDesktop(x, y)) {
    return {
      success: false,
      error: `Coordinate (${x}, ${y}) is outside the desktop bounds.`
    }
  }

  const rx = Math.round(x)
  const ry = Math.round(y)
  if (action === 'down' || action === 'up') {
    const res = sendNativeEvent({
      kind: 'pointerButton',
      x: rx,
      y: ry,
      button,
      pressed: action === 'down'
    })
    return res.success ? { success: true, x, y, button, action } : res
  }

  const clicks = action === 'double_click' ? 2 : 1
  for (let i = 0; i < clicks; i++) {
    const down = sendNativeEvent({ kind: 'pointerButton', x: rx, y: ry, button, pressed: true })
    if (!down.success) return down
    const up = sendNativeEvent({ kind: 'pointerButton', x: rx, y: ry, button, pressed: false })
    if (!up.success) return up
  }
  return { success: true, x, y, button, action }
}

export function desktopInputType(
  args: TypeArgs,
  _ownerId?: number
):
  | { success: true; mode: 'text'; textLength: number }
  | { success: true; mode: 'key'; key: string; action?: 'down' | 'up' }
  | { success: true; mode: 'hotkey'; hotkey: string[] | null }
  | { success: false; error: string } {
  const backend = checkNativeBackendAvailable()
  if (!backend.available) return { success: false, error: backend.error }
  const permissionError = inputPermissionError()
  if (permissionError) return { success: false, error: permissionError }

  if (typeof args.text === 'string') {
    const res = sendNativeEvent({ kind: 'text', text: args.text })
    return res.success ? { success: true, mode: 'text', textLength: args.text.length } : res
  }

  if (typeof args.key === 'string') {
    const resolved = resolveNativeKey(args.key)
    if (!resolved) {
      return { success: false, error: `Unsupported key: ${args.key}.` }
    }
    if (args.action) {
      const modifiers = (args.modifiers ?? []).map(resolveNativeKey)
      if (modifiers.some((item) => item === null)) {
        return { success: false, error: 'Key event contains an unsupported modifier.' }
      }
      const res = sendNativeEvent({
        kind: 'key',
        key: resolved,
        pressed: args.action === 'down',
        modifiers: modifiers.length > 0 ? (modifiers as string[]) : undefined
      })
      return res.success ? { success: true, mode: 'key', key: args.key, action: args.action } : res
    }
    const down = sendNativeEvent({ kind: 'key', key: resolved, pressed: true })
    if (!down.success) return down
    const up = sendNativeEvent({ kind: 'key', key: resolved, pressed: false })
    if (!up.success) return up
    return { success: true, mode: 'key', key: args.key }
  }

  if (Array.isArray(args.hotkey) && args.hotkey.length > 1) {
    const resolvedKeys = args.hotkey.map(resolveNativeKey)
    const unsupported = args.hotkey.filter((_, i) => resolvedKeys[i] === null)
    if (unsupported.length > 0) {
      return {
        success: false,
        error: `Hotkey contains unsupported key name(s): ${unsupported.join(', ')}.`
      }
    }
    const keys = resolvedKeys as string[]
    const modifiers = keys.slice(0, -1)
    const mainKey = keys[keys.length - 1]
    for (const mod of modifiers) {
      const r = sendNativeEvent({ kind: 'key', key: mod, pressed: true })
      if (!r.success) return r
    }
    const down = sendNativeEvent({ kind: 'key', key: mainKey, pressed: true, modifiers })
    if (!down.success) return down
    const up = sendNativeEvent({ kind: 'key', key: mainKey, pressed: false, modifiers })
    if (!up.success) return up
    for (const mod of [...modifiers].reverse()) {
      const r = sendNativeEvent({ kind: 'key', key: mod, pressed: false })
      if (!r.success) return r
    }
    return { success: true, mode: 'hotkey', hotkey: args.hotkey }
  }

  return { success: false, error: 'Desktop input requires text, key, or hotkey.' }
}

export function desktopInputScroll(
  args: ScrollArgs,
  _ownerId?: number
):
  | { success: true; x?: number; y?: number; scrollX: number; scrollY: number }
  | { success: false; error: string } {
  const backend = checkNativeBackendAvailable()
  if (!backend.available) return { success: false, error: backend.error }
  const permissionError = inputPermissionError()
  if (permissionError) return { success: false, error: permissionError }

  const x = args.x == null ? null : Number(args.x)
  const y = args.y == null ? null : Number(args.y)
  const scrollX = Number(args.scrollX ?? 0)
  const scrollY = Number(args.scrollY ?? 0)

  if (!Number.isFinite(scrollX) || !Number.isFinite(scrollY)) {
    return { success: false, error: 'Invalid scroll delta.' }
  }

  if (x !== null || y !== null) {
    if (x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y)) {
      return { success: false, error: 'Invalid scroll anchor coordinates.' }
    }
    if (!isPointInsideDesktop(x, y)) {
      return {
        success: false,
        error: `Coordinate (${x}, ${y}) is outside the desktop bounds.`
      }
    }
  }

  const res = sendNativeEvent({
    kind: 'wheel',
    x: x !== null ? Math.round(x) : 0,
    y: y !== null ? Math.round(y) : 0,
    deltaX: Math.round(scrollX),
    deltaY: Math.round(scrollY)
  })
  if (!res.success) return res

  return {
    success: true,
    x: x ?? undefined,
    y: y ?? undefined,
    scrollX,
    scrollY
  }
}

function releaseHeldRemoteInputs(): void {
  const hadHeld = heldKeys.size > 0 || heldPointerButtons.size > 0
  for (const { key, modifiers } of heldKeys.values()) {
    desktopInputType({ key, action: 'up', modifiers })
  }
  for (const [button, point] of heldPointerButtons) {
    desktopInputClick({ ...point, button, action: 'up' })
  }
  heldKeys.clear()
  heldPointerButtons.clear()
  if (hadHeld) {
    sendNativeEvent({ kind: 'releaseAll' })
  }
}

subscribeRemoteControlRevoked(releaseHeldRemoteInputs)

function hasOnlyKeys(value: object, allowed: string[]): boolean {
  const allowedSet = new Set(allowed)
  return Object.keys(value).every((key) => allowedSet.has(key))
}

function normalizedPoint(x: number, y: number): { x: number; y: number } | null {
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) return null
  const display =
    screen.getAllDisplays().find((item) => String(item.id) === enabledDisplayId) ??
    screen.getPrimaryDisplay()
  const bounds = display.bounds
  return {
    x: bounds.x + Math.min(bounds.width - 1, Math.round(x * bounds.width)),
    y: bounds.y + Math.min(bounds.height - 1, Math.round(y * bounds.height))
  }
}

function consumeRateLimit(): boolean {
  const now = Date.now()
  if (now - rateWindowStartedAt >= 1000) {
    rateWindowStartedAt = now
    rateWindowCount = 0
  }
  rateWindowCount += 1
  return rateWindowCount <= MAX_EVENTS_PER_SECOND
}

export function setRemoteInputSession(
  sessionId: string | null,
  displayId: string | null = null,
  ownerWebContentsId?: number
): void {
  if (sessionId !== null && (typeof sessionId !== 'string' || sessionId.length > 128)) {
    throw new Error('Invalid remote input session ID')
  }
  const normalizedSessionId = sessionId?.trim() || null
  if (normalizedSessionId && (!Number.isInteger(ownerWebContentsId) || ownerWebContentsId! <= 0)) {
    throw new Error('Remote input owner is required')
  }
  releaseHeldRemoteInputs()
  setAuthorizedInputSession(normalizedSessionId)
  getDesktopEngineService().setRemoteControlActive(Boolean(normalizedSessionId))
  enabledDisplayId = normalizedSessionId ? displayId : null
  enabledOwnerWebContentsId = normalizedSessionId ? ownerWebContentsId! : null
  rateWindowStartedAt = Date.now()
  rateWindowCount = 0
}

export function isRemoteInputSessionOwnedBy(
  sessionId: string,
  ownerWebContentsId: number
): boolean {
  return enabledOwnerWebContentsId === ownerWebContentsId && isInputSessionAuthorized(sessionId)
}

export function clearRemoteInputSession(ownerWebContentsId: number): boolean {
  if (enabledOwnerWebContentsId !== null && enabledOwnerWebContentsId !== ownerWebContentsId) {
    return false
  }
  setRemoteInputSession(null)
  return true
}

export function clearRemoteInputSessionIfOwned(
  sessionId: string,
  ownerWebContentsId: number
): boolean {
  if (enabledOwnerWebContentsId !== ownerWebContentsId || !isInputSessionAuthorized(sessionId)) {
    return false
  }
  setRemoteInputSession(null)
  return true
}

export function dispatchRemoteInput(
  envelope: RemoteInputEnvelope
): { success: true } | { success: false; error: string } {
  if (
    !envelope ||
    typeof envelope !== 'object' ||
    !hasOnlyKeys(envelope, ['sessionId', 'event']) ||
    typeof envelope.sessionId !== 'string' ||
    envelope.sessionId.length > 128
  ) {
    return { success: false, error: 'Invalid remote input envelope.' }
  }
  if (!isInputSessionAuthorized(envelope.sessionId)) {
    return { success: false, error: 'Remote input is not enabled for this session.' }
  }
  if (!consumeRateLimit()) return { success: false, error: 'Remote input rate limit exceeded.' }
  const event = envelope.event as RemoteInputEvent
  if (!event || typeof event !== 'object') return { success: false, error: 'Invalid input event.' }

  if (event.type === 'pointerMove') {
    if (!hasOnlyKeys(event, ['type', 'x', 'y']))
      return { success: false, error: 'Invalid pointer event.' }
    const point = normalizedPoint(event.x, event.y)
    return point
      ? desktopInputMove(point.x, point.y)
      : { success: false, error: 'Invalid pointer.' }
  }
  if (event.type === 'pointerButton') {
    if (
      !hasOnlyKeys(event, ['type', 'x', 'y', 'button', 'action']) ||
      !['left', 'middle', 'right'].includes(event.button) ||
      !['down', 'up'].includes(event.action)
    ) {
      return { success: false, error: 'Invalid pointer button event.' }
    }
    const point = normalizedPoint(event.x, event.y)
    if (!point) return { success: false, error: 'Invalid pointer.' }
    const result = desktopInputClick({ ...point, button: event.button, action: event.action })
    if (result.success) {
      if (event.action === 'down') heldPointerButtons.set(event.button, point)
      else heldPointerButtons.delete(event.button)
      return { success: true }
    }
    return result
  }
  if (event.type === 'wheel') {
    if (!hasOnlyKeys(event, ['type', 'x', 'y', 'deltaX', 'deltaY'])) {
      return { success: false, error: 'Invalid wheel event.' }
    }
    const point = normalizedPoint(event.x, event.y)
    if (!point || !Number.isFinite(event.deltaX) || !Number.isFinite(event.deltaY)) {
      return { success: false, error: 'Invalid wheel event.' }
    }
    const result = desktopInputScroll({
      ...point,
      scrollX: Math.max(-100, Math.min(100, event.deltaX)),
      scrollY: Math.max(-100, Math.min(100, event.deltaY))
    })
    return result.success ? { success: true } : result
  }
  if (event.type === 'key') {
    const modifiers = event.modifiers ?? []
    if (
      !hasOnlyKeys(event, ['type', 'key', 'action', 'modifiers']) ||
      typeof event.key !== 'string' ||
      event.key.length > 32 ||
      !['down', 'up'].includes(event.action) ||
      !Array.isArray(modifiers) ||
      modifiers.length > 4 ||
      new Set(modifiers).size !== modifiers.length ||
      modifiers.some((modifier) => !['Control', 'Alt', 'Shift', 'Meta'].includes(modifier))
    ) {
      return { success: false, error: 'Invalid key event.' }
    }
    const result = desktopInputType({ key: event.key, action: event.action, modifiers })
    if (result.success) {
      const heldKey = `${event.key}\u0000${modifiers.join('\u0000')}`
      if (event.action === 'down') heldKeys.set(heldKey, { key: event.key, modifiers })
      else heldKeys.delete(heldKey)
      return { success: true }
    }
    return result
  }
  if (event.type === 'text') {
    if (
      !hasOnlyKeys(event, ['type', 'text']) ||
      typeof event.text !== 'string' ||
      event.text.length > MAX_TEXT_LENGTH
    ) {
      return { success: false, error: 'Invalid text event.' }
    }
    const result = desktopInputType({ text: event.text })
    return result.success ? { success: true } : result
  }
  return { success: false, error: 'Unsupported remote input event.' }
}
