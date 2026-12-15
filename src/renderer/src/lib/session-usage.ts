import { useCallback, useEffect, useRef, useState } from 'react'
import { getSessionUsageSummary, subscribeSessionUsageRecorded } from './usage-analytics'
import {
  createSessionUsageRequestTracker,
  mapSessionUsageRow,
  sessionUsageKey,
  shouldApplySessionUsageResult,
  type SessionUsageSummary
} from './session-usage-summary'

export interface SessionUsageState {
  summary: SessionUsageSummary | null
  loading: boolean
  error: string | null
}

const IDLE_STATE: SessionUsageState = { summary: null, loading: false, error: null }

/**
 * Session-scoped usage totals for the composer status row.
 *
 * The state key is `(workspaceId, sessionId)` and every response is checked against the
 * key and request version that are still active, so a slow answer for another session can
 * never be painted onto this one. Refreshes happen on session entry, on window restore
 * and after a usage event was persisted; concurrent refreshes for the same key are merged
 * into a single follow-up request instead of a burst.
 */
export function useSessionUsageSummary(input: {
  workspaceId: string | null | undefined
  sessionId: string | null | undefined
  enabled?: boolean
}): SessionUsageState {
  const { workspaceId, sessionId, enabled = true } = input
  const activeKey =
    enabled && workspaceId && sessionId ? sessionUsageKey(workspaceId, sessionId) : null
  const [state, setState] = useState<(SessionUsageState & { key: string }) | null>(null)
  const trackerRef = useRef(createSessionUsageRequestTracker())
  const inFlightRef = useRef<{ key: string; version: number } | null>(null)
  const pendingRef = useRef(false)
  const activeKeyRef = useRef(activeKey)
  activeKeyRef.current = activeKey
  const refreshRef = useRef<() => Promise<void>>(async () => {})

  const refresh = useCallback(async (): Promise<void> => {
    if (!activeKey || activeKeyRef.current !== activeKey || !workspaceId || !sessionId) return
    if (inFlightRef.current?.key === activeKey) {
      // One in-flight request per key; the newest write still gets a follow-up read.
      pendingRef.current = true
      return
    }
    const version = trackerRef.current.next(activeKey)
    pendingRef.current = false
    inFlightRef.current = { key: activeKey, version }
    setState((previous) => ({
      key: activeKey,
      summary: previous?.key === activeKey ? previous.summary : null,
      loading: true,
      error: null
    }))
    const apply = (): boolean =>
      shouldApplySessionUsageResult({
        activeKey: activeKeyRef.current ?? '',
        resultKey: activeKey,
        activeVersion: trackerRef.current.current(activeKey),
        resultVersion: version
      })
    try {
      const row = await getSessionUsageSummary({ workspaceId, sessionId })
      if (apply()) {
        setState({ key: activeKey, summary: mapSessionUsageRow(row), loading: false, error: null })
      }
    } catch (error) {
      if (apply()) {
        const message = error instanceof Error ? error.message : String(error)
        setState({ key: activeKey, summary: null, loading: false, error: message })
      }
    } finally {
      if (inFlightRef.current?.key === activeKey && inFlightRef.current.version === version) {
        inFlightRef.current = null
        if (pendingRef.current) {
          pendingRef.current = false
          if (activeKeyRef.current === activeKey) void refreshRef.current()
        }
      }
    }
  }, [activeKey, sessionId, workspaceId])

  refreshRef.current = refresh

  useEffect(() => {
    if (!activeKey) return
    void refresh()
  }, [activeKey, refresh])

  useEffect(() => {
    if (!enabled || !activeKey) return
    return subscribeSessionUsageRecorded((payload) => {
      if (sessionUsageKey(payload.workspaceId, payload.sessionId) !== activeKey) return
      void refresh()
    })
  }, [activeKey, enabled, refresh])

  useEffect(() => {
    if (!enabled || !activeKey) return
    const onRestore = (): void => {
      if (document.visibilityState === 'hidden') return
      void refresh()
    }
    window.addEventListener('focus', onRestore)
    document.addEventListener('visibilitychange', onRestore)
    return () => {
      window.removeEventListener('focus', onRestore)
      document.removeEventListener('visibilitychange', onRestore)
    }
  }, [activeKey, enabled, refresh])

  // Hide the previous session already during render, before the refresh effect runs.
  return state?.key === activeKey ? state : IDLE_STATE
}
