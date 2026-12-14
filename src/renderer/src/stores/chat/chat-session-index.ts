import type { UnifiedMessage } from '../../lib/api/types'
import type { Session } from './chat-types'

// --- Session index helpers ---
// sessionsById maps session id -> index into the sessions array, so all per-session
// lookups are O(1). It must be rebuilt by syncSessionsById whenever the shape of the
// sessions array changes (push, splice, filter, wholesale replacement).
export function syncSessionsById(state: {
  sessions: Session[]
  sessionsById: Record<string, number>
}): void {
  const next: Record<string, number> = {}
  for (let i = 0; i < state.sessions.length; i++) {
    next[state.sessions[i].id] = i
  }
  state.sessionsById = next
}

export function getSessionByIdFromState(
  state: { sessions: Session[]; sessionsById: Record<string, number> },
  sessionId: string
): Session | undefined {
  const idx = state.sessionsById[sessionId]
  if (idx !== undefined) {
    const candidate = state.sessions[idx]
    if (candidate && candidate.id === sessionId) return candidate
  }
  // Defensive: if the index is stale or missing (e.g. external mutation slipped through),
  // fall back to a linear scan instead of treating an existing session as absent.
  return state.sessions.find((s) => s.id === sessionId)
}

export function getResidentSessionScore(session: Session): number {
  return (
    (session.messagesLoaded ? 1_000_000 : 0) +
    session.messages.length * 1_000 +
    Math.max(0, session.loadedRangeEnd - session.loadedRangeStart)
  )
}

export function chooseResidentSession(left: Session, right: Session): Session {
  const leftScore = getResidentSessionScore(left)
  const rightScore = getResidentSessionScore(right)
  if (rightScore > leftScore) return right
  if (leftScore > rightScore) return left
  return right.updatedAt > left.updatedAt ? right : left
}

export function copyResidentSessionState(target: Session, source: Session): void {
  target.messages = source.messages
  target.messageCount = source.messageCount
  target.messagesLoaded = source.messagesLoaded
  target.loadedRangeStart = source.loadedRangeStart
  target.loadedRangeEnd = source.loadedRangeEnd
  target.lastKnownMessageCount = source.lastKnownMessageCount
  target.promptSnapshot = source.promptSnapshot
  target.pluginChatType = source.pluginChatType
  target.pluginSenderId = source.pluginSenderId
  target.pluginSenderName = source.pluginSenderName
}

export function dedupeSessionsById(
  state: { sessions: Session[]; sessionsById: Record<string, number> },
  sessionId: string
): Session | undefined {
  const matches = state.sessions.filter((session) => session.id === sessionId)
  if (matches.length === 0) return undefined

  const keeper = matches.reduce(chooseResidentSession)
  for (const duplicate of matches) {
    if (duplicate === keeper) continue
    if (chooseResidentSession(keeper, duplicate) === duplicate) {
      copyResidentSessionState(keeper, duplicate)
    }
    keeper.updatedAt = Math.max(keeper.updatedAt, duplicate.updatedAt)
    keeper.createdAt = Math.min(keeper.createdAt, duplicate.createdAt)
    keeper.pluginChatType = keeper.pluginChatType ?? duplicate.pluginChatType
    keeper.pluginSenderId = keeper.pluginSenderId ?? duplicate.pluginSenderId
    keeper.pluginSenderName = keeper.pluginSenderName ?? duplicate.pluginSenderName
    keeper.promptSnapshot = keeper.promptSnapshot ?? duplicate.promptSnapshot
  }

  if (matches.length > 1) {
    state.sessions = state.sessions.filter(
      (session) => session.id !== sessionId || session === keeper
    )
  }
  syncSessionsById(state)
  return keeper
}

export const MESSAGE_LOAD_SNAPSHOT_TAIL_SIZE = 8

export function matchesMessageLoadSnapshot(
  session: Pick<Session, 'messageCount' | 'messages'> | undefined,
  expectedMessageCount: number,
  expectedTailMessageIds: string[]
): boolean {
  if (!session) return false
  const currentKnownCount = session.messageCount ?? session.messages.length
  if (currentKnownCount !== expectedMessageCount) return false
  if (expectedTailMessageIds.length === 0) return true
  if (session.messages.length === 0) return true

  const currentTailMessageIds = session.messages
    .slice(-expectedTailMessageIds.length)
    .map((message) => message.id)

  return (
    currentTailMessageIds.length === expectedTailMessageIds.length &&
    currentTailMessageIds.every((messageId, index) => messageId === expectedTailMessageIds[index])
  )
}

/** Bump the monotonic revision counter used by React.memo equality checks. */
export function bumpMessageRevision(msg: UnifiedMessage): void {
  msg._revision = (msg._revision ?? 0) + 1
}

export function stripThinkTagMarkers(text: string): string {
  return text.replace(/<\s*\/?\s*think\s*>/gi, '')
}
