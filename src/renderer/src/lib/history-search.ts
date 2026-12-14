import { invokeMessagePackBinary } from '@renderer/lib/ipc/messagepack-ipc-client'
import { DB_MESSAGES_SEARCH_CONTENT_MSGPACK_CHANNEL } from '../../../shared/messagepack/binary-ipc'
import type { HistoryHit, HistoryQuery } from '../../../shared/message-search'

export type { HistoryHit, HistoryQuery } from '../../../shared/message-search'

export const HISTORY_SEARCH_DEBOUNCE_MS = 200
export const HISTORY_SEARCH_DEFAULT_LIMIT = 20

export async function searchHistory(q: HistoryQuery): Promise<HistoryHit[]> {
  const payload: HistoryQuery = {
    workspaceId: q.workspaceId,
    query: q.query,
    limit: q.limit ?? HISTORY_SEARCH_DEFAULT_LIMIT
  }
  const hits = await invokeMessagePackBinary<HistoryHit[] | null>(
    DB_MESSAGES_SEARCH_CONTENT_MSGPACK_CHANNEL,
    payload
  )
  return Array.isArray(hits) ? hits : []
}

export interface HistorySearchControllerOptions {
  debounceMs?: number
  searchFn: (query: HistoryQuery) => Promise<HistoryHit[]>
  stillOpenIn: (workspaceId: string) => boolean
  onLoadingChange: (loading: boolean) => void
  onResults: (hits: HistoryHit[]) => void
  onError: (error: unknown) => void
}

export interface HistorySearchController {
  schedule: (workspaceId: string, rawQuery: string) => void
  cancel: () => void
  dispose: () => void
}

/**
 * Coordinates debounced history queries with a monotonic ticket and at most one
 * in-flight request plus one queued latest query, discarding stale responses
 * and stale errors across close, clear, workspace switches, and rapid typing.
 */
export function createHistorySearchController(
  options: HistorySearchControllerOptions
): HistorySearchController {
  const debounceMs = options.debounceMs ?? HISTORY_SEARCH_DEBOUNCE_MS
  let seq = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  let inFlight = false
  let queued: HistoryQuery | null = null

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const dispatch = (q: HistoryQuery, ticket: number): void => {
    if (ticket !== seq || !options.stillOpenIn(q.workspaceId)) {
      options.onLoadingChange(false)
      return
    }
    inFlight = true
    options.onLoadingChange(true)

    void options
      .searchFn(q)
      .then((hits) => {
        if (ticket === seq && options.stillOpenIn(q.workspaceId)) {
          options.onResults(hits)
          options.onLoadingChange(false)
        }
      })
      .catch((error) => {
        if (ticket === seq && options.stillOpenIn(q.workspaceId)) {
          options.onError(error)
          options.onLoadingChange(false)
        }
      })
      .finally(() => {
        inFlight = false
        const next = queued
        queued = null
        if (next && options.stillOpenIn(next.workspaceId)) {
          const nextTicket = seq
          dispatch(next, nextTicket)
        }
      })
  }

  return {
    schedule(workspaceId: string, rawQuery: string) {
      clearTimer()
      const ticket = ++seq
      const trimmed = rawQuery.trim()
      queued = null
      if (!trimmed) {
        options.onResults([])
        options.onLoadingChange(false)
        return
      }

      const nextQuery: HistoryQuery = {
        workspaceId,
        query: trimmed,
        limit: HISTORY_SEARCH_DEFAULT_LIMIT
      }
      options.onLoadingChange(true)

      timer = setTimeout(() => {
        timer = null
        if (ticket !== seq || !options.stillOpenIn(workspaceId)) return
        if (inFlight) {
          queued = nextQuery
          return
        }
        dispatch(nextQuery, ticket)
      }, debounceMs)
    },
    cancel() {
      clearTimer()
      seq += 1
      queued = null
      options.onResults([])
      options.onLoadingChange(false)
    },
    dispose() {
      clearTimer()
      seq += 1
      queued = null
    }
  }
}

export interface PaletteSessionItem {
  id: string
  title: string
  mode: string
  pinned?: boolean
  updatedAt: number
  messageCount: number
}

export interface MergedSessionSearchRow {
  sessionId: string
  title: string
  mode: string
  pinned?: boolean
  messageCount: number
  snippet?: string
  messageId?: string
  sortOrder?: number
}

export function mergeSessionAndHistoryResults(input: {
  sessions: readonly PaletteSessionItem[]
  hits: readonly HistoryHit[]
  query: string
  activeSessionId: string | null
}): MergedSessionSearchRow[] {
  const needle = input.query.trim().toLowerCase()
  const sessionMap = new Map(input.sessions.map((session) => [session.id, session]))

  if (!needle) {
    return input.sessions
      .filter((session) => session.id !== input.activeSessionId)
      .slice()
      .sort((a, b) => {
        if (a.pinned && !b.pinned) return -1
        if (!a.pinned && b.pinned) return 1
        return b.updatedAt - a.updatedAt
      })
      .map((session) => ({
        sessionId: session.id,
        title: session.title,
        mode: session.mode,
        pinned: session.pinned,
        messageCount: session.messageCount
      }))
  }

  const rowsBySession = new Map<string, MergedSessionSearchRow>()

  for (const session of input.sessions) {
    if (!session.title.toLowerCase().includes(needle)) continue
    rowsBySession.set(session.id, {
      sessionId: session.id,
      title: session.title,
      mode: session.mode,
      pinned: session.pinned,
      messageCount: session.messageCount
    })
  }

  for (const hit of input.hits) {
    const existing = rowsBySession.get(hit.session_id)
    const session = sessionMap.get(hit.session_id)
    if (existing) {
      rowsBySession.set(hit.session_id, {
        ...existing,
        snippet: hit.snippet,
        messageId: hit.message_id,
        sortOrder: hit.sort_order
      })
      continue
    }
    if (!session) continue
    rowsBySession.set(hit.session_id, {
      sessionId: session.id,
      title: session.title,
      mode: session.mode,
      pinned: session.pinned,
      messageCount: session.messageCount,
      snippet: hit.snippet,
      messageId: hit.message_id,
      sortOrder: hit.sort_order
    })
  }

  return [...rowsBySession.values()]
}

export interface HighlightSegment {
  text: string
  highlighted: boolean
}

export function splitHighlightSegments(text: string, query: string): HighlightSegment[] {
  const needle = query.trim()
  if (!text || !needle) return text ? [{ text, highlighted: false }] : []

  const lowerText = text.toLowerCase()
  const lowerNeedle = needle.toLowerCase()
  const segments: HighlightSegment[] = []
  let cursor = 0

  while (cursor < text.length) {
    const matchIndex = lowerText.indexOf(lowerNeedle, cursor)
    if (matchIndex < 0) {
      segments.push({ text: text.slice(cursor), highlighted: false })
      break
    }
    if (matchIndex > cursor) {
      segments.push({ text: text.slice(cursor, matchIndex), highlighted: false })
    }
    segments.push({
      text: text.slice(matchIndex, matchIndex + needle.length),
      highlighted: true
    })
    cursor = matchIndex + needle.length
  }

  return segments
}
