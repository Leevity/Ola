import { BrowserWindow, type IpcMainEvent } from 'electron'
import {
  forgetSessionWindow,
  getSessionWindowIds,
  setSessionWindowVisibility
} from '../ipc/session-visibility'
import { safeSendMessagePackToWindow } from '../window-ipc'

export interface RuntimeSyncWindowRegistry {
  getMainWindow: () => BrowserWindow | null
  getAttachedDetachedSessionWindow: (sessionId: string) => BrowserWindow | null
  getAllDetachedSessionWindows: () => Iterable<BrowserWindow>
}

function normalizeIpcRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

function readNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed : null
}

function readRuntimePayloadSessionId(payload: unknown): string | null {
  const record = normalizeIpcRecord(payload)
  const directSessionId = readNonEmptyString(record.sessionId)
  if (directSessionId) return directSessionId

  const nestedCandidates = [
    normalizeIpcRecord(record.event),
    normalizeIpcRecord(record.toolCall),
    normalizeIpcRecord(record.task),
    normalizeIpcRecord(record.snapshot),
    normalizeIpcRecord(record.patch)
  ]

  for (const candidate of nestedCandidates) {
    const sessionId = readNonEmptyString(candidate.sessionId)
    if (sessionId) return sessionId
  }

  return null
}

function isUsableSyncWindow(window: BrowserWindow | null | undefined): window is BrowserWindow {
  return (
    !!window &&
    !window.isDestroyed() &&
    !window.webContents.isDestroyed() &&
    !window.webContents.isCrashed()
  )
}

function addRuntimeSyncTarget(
  targets: Map<number, BrowserWindow>,
  window: BrowserWindow | null | undefined
): void {
  if (isUsableSyncWindow(window)) {
    targets.set(window.id, window)
  }
}

function getSessionRuntimeSyncTargets(
  sessionId: string,
  registry: RuntimeSyncWindowRegistry
): BrowserWindow[] {
  const targets = new Map<number, BrowserWindow>()
  const visibleWindowIds = getSessionWindowIds(sessionId)

  if (visibleWindowIds) {
    for (const windowId of Array.from(visibleWindowIds)) {
      const window = BrowserWindow.fromId(windowId)
      if (isUsableSyncWindow(window)) {
        targets.set(window.id, window)
      } else {
        visibleWindowIds.delete(windowId)
      }
    }
  }

  addRuntimeSyncTarget(targets, registry.getAttachedDetachedSessionWindow(sessionId))
  return Array.from(targets.values())
}

function getGlobalRuntimeSyncTargets(registry: RuntimeSyncWindowRegistry): BrowserWindow[] {
  const targets = new Map<number, BrowserWindow>()
  addRuntimeSyncTarget(targets, registry.getMainWindow())
  for (const window of registry.getAllDetachedSessionWindows()) {
    addRuntimeSyncTarget(targets, window)
  }
  return Array.from(targets.values())
}

export function forgetVisibleSessionWindow(windowId: number): void {
  forgetSessionWindow(windowId)
}

export function rememberVisibleSessionWindow(
  event: IpcMainEvent,
  payload: { sessionId?: string; visible?: boolean } | undefined
): void {
  const sessionId = readNonEmptyString(payload?.sessionId)
  if (!sessionId) return
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!isUsableSyncWindow(window)) return

  if (payload?.visible === true) {
    setSessionWindowVisibility(sessionId, window.id, true)
    return
  }
  setSessionWindowVisibility(sessionId, window.id, false)
}

export function routeRuntimeSync(
  event: IpcMainEvent,
  channel: string,
  payload: unknown,
  registry: RuntimeSyncWindowRegistry
): void {
  const sessionId = readRuntimePayloadSessionId(payload)
  const targets = sessionId
    ? getSessionRuntimeSyncTargets(sessionId, registry)
    : getGlobalRuntimeSyncTargets(registry)

  for (const window of targets) {
    if (window.webContents.id === event.sender.id) continue
    safeSendMessagePackToWindow(window, channel, payload)
  }
}
