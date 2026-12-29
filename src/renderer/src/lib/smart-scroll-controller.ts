export interface SessionScrollSnapshot {
  scrollTop: number
  wasAtBottom: boolean
  updatedAt: number
}

export type SessionScrollRestoreAction =
  | { type: 'scroll-to-bottom' }
  | { type: 'restore-offset'; scrollTop: number }

export const DEFAULT_SMART_SCROLL_BOTTOM_THRESHOLD = 48
export const MAX_CACHED_SESSION_SCROLL_ENTRIES = 50

export function isPinnedToBottom(
  distanceToBottom: number,
  threshold: number = DEFAULT_SMART_SCROLL_BOTTOM_THRESHOLD
): boolean {
  if (!Number.isFinite(distanceToBottom)) return true
  return Math.max(0, distanceToBottom) <= Math.max(0, threshold)
}

export function resolveSessionScrollRestoreAction(
  snapshot: SessionScrollSnapshot | null | undefined
): SessionScrollRestoreAction {
  if (!snapshot || snapshot.wasAtBottom) {
    return { type: 'scroll-to-bottom' }
  }
  return {
    type: 'restore-offset',
    scrollTop: Math.max(0, Math.round(snapshot.scrollTop))
  }
}

export function shouldMarkUnseenNewContent(input: {
  isAtBottom: boolean
  isOutputting: boolean
  previousMessageCount: number
  nextMessageCount: number
  previousTailSignature: string | null
  nextTailSignature: string | null
}): boolean {
  if (input.isAtBottom) return false
  if (input.nextMessageCount > input.previousMessageCount) return true
  if (
    input.isOutputting &&
    input.nextTailSignature !== null &&
    input.nextTailSignature !== input.previousTailSignature
  ) {
    return true
  }
  return false
}

export class SessionScrollCache {
  private readonly entries = new Map<string, SessionScrollSnapshot>()
  private readonly maxEntries: number

  constructor(maxEntries: number = MAX_CACHED_SESSION_SCROLL_ENTRIES) {
    this.maxEntries = Math.max(1, maxEntries)
  }

  save(
    sessionId: string,
    snapshot: Omit<SessionScrollSnapshot, 'updatedAt'> & { updatedAt?: number }
  ): void {
    const key = sessionId.trim()
    if (!key) return
    if (this.entries.has(key)) {
      this.entries.delete(key)
    }
    this.entries.set(key, {
      scrollTop: Math.max(0, snapshot.scrollTop),
      wasAtBottom: Boolean(snapshot.wasAtBottom),
      updatedAt: snapshot.updatedAt ?? Date.now()
    })
    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value
      if (oldestKey === undefined) break
      this.entries.delete(oldestKey)
    }
  }

  get(sessionId: string | null | undefined): SessionScrollSnapshot | null {
    if (!sessionId) return null
    return this.entries.get(sessionId.trim()) ?? null
  }

  clear(sessionId: string): void {
    this.entries.delete(sessionId.trim())
  }

  size(): number {
    return this.entries.size
  }
}

export const sharedSessionScrollCache = new SessionScrollCache()
