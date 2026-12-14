import {
  CONVERSATION_BOOKMARKS_STORAGE_PREFIX,
  readConversationBookmarksSafe,
  subscribeToConversationBookmarks
} from './conversation-bookmarks'

export const BOOKMARK_INDEX_BATCH_SIZE = 40

export type BookmarkRef = {
  workspaceId: string
  sessionId: string
  messageId: string
  title: string
}

export interface BookmarkSessionSource {
  id: string
  workspaceId?: string | null
  title: string
  updatedAt: number
  messageCount?: number
}

export interface BookmarkEntry {
  ref: BookmarkRef
  order: number
  updatedAt: number
  possiblyStale: boolean
}

export interface BookmarkSessionGroup {
  workspaceId: string
  sessionId: string
  title: string
  updatedAt: number
  entries: BookmarkEntry[]
}

export interface BookmarkIndexLoadResult {
  groups: BookmarkSessionGroup[]
  malformedSessionIds: string[]
  aborted: boolean
}

export interface LoadWorkspaceBookmarkIndexOptions {
  workspaceId: string
  sessions: readonly BookmarkSessionSource[]
  accessibleWorkspaceIds?: readonly string[]
  batchSize?: number
  signal?: AbortSignal
  readBookmarks?: (sessionId: string) => { ids: string[]; malformed: boolean }
  getLoadedCompleteMessageIds?: (session: BookmarkSessionSource) => ReadonlySet<string> | null
  yieldBatch?: () => Promise<void>
}

function defaultYieldBatch(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0)
  })
}

export async function loadWorkspaceBookmarkIndex(
  options: LoadWorkspaceBookmarkIndexOptions
): Promise<BookmarkIndexLoadResult> {
  const {
    workspaceId,
    sessions,
    accessibleWorkspaceIds,
    batchSize = BOOKMARK_INDEX_BATCH_SIZE,
    signal,
    readBookmarks = readConversationBookmarksSafe,
    getLoadedCompleteMessageIds,
    yieldBatch = defaultYieldBatch
  } = options

  if (signal?.aborted) {
    return { groups: [], malformedSessionIds: [], aborted: true }
  }

  if (accessibleWorkspaceIds && !accessibleWorkspaceIds.includes(workspaceId)) {
    return { groups: [], malformedSessionIds: [], aborted: false }
  }

  const workspaceSessions = sessions
    .filter((session) => (session.workspaceId ?? 'local-personal') === workspaceId)
    .slice()
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))

  const groups: BookmarkSessionGroup[] = []
  const malformedSessionIds: string[] = []
  const normalizedBatchSize = Math.max(1, batchSize)

  for (let start = 0; start < workspaceSessions.length; start += normalizedBatchSize) {
    if (signal?.aborted) {
      return { groups: [], malformedSessionIds: [], aborted: true }
    }

    const batch = workspaceSessions.slice(start, start + normalizedBatchSize)
    for (const session of batch) {
      if (signal?.aborted) {
        return { groups: [], malformedSessionIds: [], aborted: true }
      }

      const { ids, malformed } = readBookmarks(session.id)
      if (malformed) {
        malformedSessionIds.push(session.id)
      }
      if (ids.length === 0) continue

      const loadedIds = getLoadedCompleteMessageIds ? getLoadedCompleteMessageIds(session) : null
      const entries: BookmarkEntry[] = ids.map((messageId, index) => ({
        ref: {
          workspaceId,
          sessionId: session.id,
          messageId,
          title: session.title
        },
        order: index + 1,
        updatedAt: session.updatedAt,
        possiblyStale: loadedIds ? !loadedIds.has(messageId) : false
      }))

      groups.push({
        workspaceId,
        sessionId: session.id,
        title: session.title,
        updatedAt: session.updatedAt,
        entries
      })
    }

    if (start + normalizedBatchSize < workspaceSessions.length) {
      await yieldBatch()
    }
  }

  if (signal?.aborted) {
    return { groups: [], malformedSessionIds: [], aborted: true }
  }

  return { groups, malformedSessionIds, aborted: false }
}

export function filterBookmarkGroups(
  groups: readonly BookmarkSessionGroup[],
  query: string
): BookmarkSessionGroup[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return [...groups]

  const filtered: BookmarkSessionGroup[] = []
  for (const group of groups) {
    const titleMatches = group.title.toLowerCase().includes(needle)
    const entries = titleMatches
      ? group.entries
      : group.entries.filter(
          (entry) =>
            entry.ref.messageId.toLowerCase().includes(needle) || `#${entry.order}`.includes(needle)
        )
    if (entries.length > 0) {
      filtered.push({ ...group, entries })
    }
  }
  return filtered
}

export function subscribeWorkspaceBookmarkInvalidation(options: {
  sessionIds: ReadonlySet<string>
  onInvalidate: () => void
}): () => void {
  const { sessionIds, onInvalidate } = options
  const unsubLocal = subscribeToConversationBookmarks((changedSessionId) => {
    if (sessionIds.has(changedSessionId)) {
      onInvalidate()
    }
  })

  if (typeof window === 'undefined') {
    return unsubLocal
  }

  const handleStorage = (event: StorageEvent): void => {
    if (event.key === null) {
      onInvalidate()
      return
    }
    if (!event.key.startsWith(CONVERSATION_BOOKMARKS_STORAGE_PREFIX)) return
    const changedSessionId = event.key.slice(CONVERSATION_BOOKMARKS_STORAGE_PREFIX.length)
    if (sessionIds.has(changedSessionId)) {
      onInvalidate()
    }
  }

  window.addEventListener('storage', handleStorage)
  return () => {
    unsubLocal()
    window.removeEventListener('storage', handleStorage)
  }
}
