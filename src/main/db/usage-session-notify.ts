/**
 * Main → renderer notification that a usage event for one session finished persisting.
 *
 * The renderer status row refreshes on this signal, so the contract is strict: the caller
 * may only emit after the write resolved, and the payload carries the workspace and session
 * scope and nothing else — never a token count, a cost or a request body.
 */

export const USAGE_SESSION_RECORDED_CHANNEL = 'usage:session-recorded'

export interface UsageSessionRecordedPayload {
  workspaceId: string
  sessionId: string
}

export type UsageSessionRecordedSender = (
  workspaceId: string,
  channel: string,
  payload: UsageSessionRecordedPayload
) => void

/**
 * Emits the notification for a persisted usage event. Returns false when either scope is
 * missing, because an unscoped notification could make a pane refresh another session's row.
 */
export function emitUsageSessionRecorded(
  input: { workspaceId?: string | null; sessionId?: string | null },
  send: UsageSessionRecordedSender
): boolean {
  const workspaceId = input.workspaceId?.trim()
  const sessionId = input.sessionId?.trim()
  if (!workspaceId || !sessionId) return false
  send(workspaceId, USAGE_SESSION_RECORDED_CHANNEL, { workspaceId, sessionId })
  return true
}
