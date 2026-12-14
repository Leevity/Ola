const STORAGE_PREFIX = 'ola:conversation-bookmarks:'
const EVENT_NAME = 'ola:conversation-bookmarks-changed'

export const CONVERSATION_BOOKMARKS_STORAGE_PREFIX = STORAGE_PREFIX

export function getConversationBookmarkStorageKey(sessionId: string): string {
  return `${STORAGE_PREFIX}${sessionId}`
}

function readRawBookmarkList(sessionId?: string | null): { ids: string[]; malformed: boolean } {
  if (!sessionId || typeof window === 'undefined') {
    return { ids: [], malformed: false }
  }
  try {
    const raw = window.localStorage.getItem(getConversationBookmarkStorageKey(sessionId))
    if (raw === null) return { ids: [], malformed: false }
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return { ids: [], malformed: true }
    }
    return {
      ids: parsed.filter((value): value is string => typeof value === 'string' && value.length > 0),
      malformed: false
    }
  } catch {
    return { ids: [], malformed: true }
  }
}

export function readConversationBookmarksSafe(sessionId?: string | null): {
  ids: string[]
  malformed: boolean
} {
  return readRawBookmarkList(sessionId)
}

export function getConversationBookmarks(sessionId?: string | null): string[] {
  return readRawBookmarkList(sessionId).ids
}

export function isConversationBookmarked(
  sessionId: string | null | undefined,
  messageId: string
): boolean {
  return getConversationBookmarks(sessionId).includes(messageId)
}

function writeBookmarkIds(
  sessionId: string,
  next: string[],
  detail: { sessionId: string; messageId: string; bookmarked: boolean }
): boolean {
  if (typeof window === 'undefined') return false
  try {
    window.localStorage.setItem(getConversationBookmarkStorageKey(sessionId), JSON.stringify(next))
    window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail }))
    return true
  } catch {
    return false
  }
}

export function toggleConversationBookmark(
  sessionId: string | null | undefined,
  messageId: string
): boolean {
  if (!sessionId) return false
  const current = getConversationBookmarks(sessionId)
  const bookmarked = !current.includes(messageId)
  const next = bookmarked ? [...current, messageId] : current.filter((id) => id !== messageId)
  const saved = writeBookmarkIds(sessionId, next, { sessionId, messageId, bookmarked })
  return saved ? bookmarked : !bookmarked
}

export function removeConversationBookmark(
  sessionId: string | null | undefined,
  messageId: string
): boolean {
  if (!sessionId) return false
  const current = getConversationBookmarks(sessionId)
  if (!current.includes(messageId)) return false
  const next = current.filter((id) => id !== messageId)
  return writeBookmarkIds(sessionId, next, { sessionId, messageId, bookmarked: false })
}

export function subscribeToConversationBookmarks(
  listener: (sessionId: string) => void
): () => void {
  if (typeof window === 'undefined') return () => {}
  const handle = (event: Event): void => {
    const sessionId = (event as CustomEvent<{ sessionId?: unknown }>).detail?.sessionId
    if (typeof sessionId === 'string') listener(sessionId)
  }
  window.addEventListener(EVENT_NAME, handle)
  return () => window.removeEventListener(EVENT_NAME, handle)
}
