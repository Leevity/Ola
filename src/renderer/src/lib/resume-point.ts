export const RESUME_POINT_KEY_PREFIX = 'ola.resume.v1:'
const EVENT_NAME = 'ola:resume-point-changed'

export type ResumePoint = {
  v: 1
  workspaceId: string
  sessionId: string
  messageId: string
  updatedAt: number
}

export function getResumePointStorageKey(workspaceId: string, sessionId: string): string {
  return `${RESUME_POINT_KEY_PREFIX}${JSON.stringify([workspaceId, sessionId])}`
}

function parseResumePoint(
  raw: string | null,
  expectedWorkspaceId: string,
  expectedSessionId: string
): ResumePoint | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const record = parsed as Record<string, unknown>
    if (record.v !== 1) return null
    if (record.workspaceId !== expectedWorkspaceId || record.sessionId !== expectedSessionId) {
      return null
    }
    if (typeof record.messageId !== 'string' || !record.messageId) return null
    if (typeof record.updatedAt !== 'number' || !Number.isFinite(record.updatedAt)) return null
    return {
      v: 1,
      workspaceId: expectedWorkspaceId,
      sessionId: expectedSessionId,
      messageId: record.messageId,
      updatedAt: record.updatedAt
    }
  } catch {
    return null
  }
}

function emitResumePointChanged(
  workspaceId: string,
  sessionId: string,
  point: ResumePoint | null
): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: { workspaceId, sessionId, point } }))
}

export function getResumePoint(
  workspaceId: string | null | undefined,
  sessionId: string | null | undefined
): ResumePoint | null {
  if (!workspaceId || !sessionId || typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(getResumePointStorageKey(workspaceId, sessionId))
    return parseResumePoint(raw, workspaceId, sessionId)
  } catch {
    return null
  }
}

export type SetResumePointResult =
  | { ok: true; point: ResumePoint; previous: ResumePoint | null }
  | { ok: false; error: string }

export function setResumePoint(
  workspaceId: string,
  sessionId: string,
  messageId: string,
  now = Date.now()
): SetResumePointResult {
  if (!workspaceId || !sessionId || !messageId || typeof window === 'undefined') {
    return { ok: false, error: 'Unavailable storage context' }
  }

  const key = getResumePointStorageKey(workspaceId, sessionId)
  const previous = getResumePoint(workspaceId, sessionId)
  const updatedAt = previous && now <= previous.updatedAt ? previous.updatedAt + 1 : now
  const point: ResumePoint = {
    v: 1,
    workspaceId,
    sessionId,
    messageId,
    updatedAt
  }

  try {
    window.localStorage.setItem(key, JSON.stringify(point))
    emitResumePointChanged(workspaceId, sessionId, point)
    return { ok: true, point, previous }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export type UndoResumePointResult =
  | { ok: true; restored: ResumePoint | null }
  | { ok: false; reason: 'stale_version' | 'storage_error' }

export function undoResumePointOverwrite(params: {
  workspaceId: string
  sessionId: string
  expectedUpdatedAt: number
  expectedMessageId: string
  previous: ResumePoint | null
}): UndoResumePointResult {
  if (typeof window === 'undefined') {
    return { ok: false, reason: 'storage_error' }
  }

  const current = getResumePoint(params.workspaceId, params.sessionId)
  if (
    !current ||
    current.updatedAt !== params.expectedUpdatedAt ||
    current.messageId !== params.expectedMessageId
  ) {
    return { ok: false, reason: 'stale_version' }
  }

  const key = getResumePointStorageKey(params.workspaceId, params.sessionId)
  try {
    if (params.previous) {
      window.localStorage.setItem(key, JSON.stringify(params.previous))
    } else {
      window.localStorage.removeItem(key)
    }
    emitResumePointChanged(params.workspaceId, params.sessionId, params.previous)
    return { ok: true, restored: params.previous }
  } catch {
    return { ok: false, reason: 'storage_error' }
  }
}

export function clearResumePoint(
  workspaceId: string,
  sessionId: string
): { ok: boolean; error?: string } {
  if (!workspaceId || !sessionId || typeof window === 'undefined') {
    return { ok: false, error: 'Unavailable storage context' }
  }

  try {
    window.localStorage.removeItem(getResumePointStorageKey(workspaceId, sessionId))
    emitResumePointChanged(workspaceId, sessionId, null)
    return { ok: true }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export function subscribeResumePoint(
  workspaceId: string,
  sessionId: string,
  listener: (point: ResumePoint | null) => void
): () => void {
  if (typeof window === 'undefined' || !workspaceId || !sessionId) return () => {}

  const targetKey = getResumePointStorageKey(workspaceId, sessionId)

  const handleLocal = (event: Event): void => {
    const detail = (
      event as CustomEvent<{
        workspaceId?: unknown
        sessionId?: unknown
        point?: ResumePoint | null
      }>
    ).detail
    if (detail?.workspaceId === workspaceId && detail?.sessionId === sessionId) {
      listener(detail.point ?? getResumePoint(workspaceId, sessionId))
    }
  }

  const handleStorage = (event: StorageEvent): void => {
    if (event.key !== null && event.key !== targetKey) return
    listener(getResumePoint(workspaceId, sessionId))
  }

  window.addEventListener(EVENT_NAME, handleLocal)
  window.addEventListener('storage', handleStorage)
  return () => {
    window.removeEventListener(EVENT_NAME, handleLocal)
    window.removeEventListener('storage', handleStorage)
  }
}

export function isResumePointDefinitivelyDeleted(params: {
  messageId: string
  sessionLoaded: boolean
  loadedRangeStart: number
  loadedMessageIds: ReadonlySet<string>
  totalMessageCount: number
}): boolean {
  if (!params.sessionLoaded || params.loadedRangeStart > 0) return false
  if (params.loadedMessageIds.size < params.totalMessageCount) return false
  return !params.loadedMessageIds.has(params.messageId)
}
