import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { Loader2 } from 'lucide-react'
import {
  selectSessionPendingApproval,
  selectSessionScopedAgentState
} from '@renderer/lib/agent/session-scoped-agent-state'
import { useMotionProfile } from '@renderer/hooks/use-motion-level'
import { cn } from '@renderer/lib/utils'
import { useAgentStore } from '@renderer/stores/agent-store'
import { useChatStore } from '@renderer/stores/chat-store'
import { useRuntimeProjectionStore } from '@renderer/stores/runtime-projection-store'

/**
 * A phase that has produced nothing for this long says so — once, not on a clock.
 * Progress is measured from real events and tool state, never from the watchdog itself.
 */
export const RUN_STATUS_STALL_MS = 20_000
/**
 * Coarse watchdog. The stall line is a threshold, not a stopwatch, so a 1s tick would only
 * make the sentence appear a few seconds earlier at the cost of a permanent timer on the
 * chat hot path. It exists only while this session is running and visible.
 */
const STALL_WATCHDOG_MS = 5_000

export type RunStatusPhase = 'waiting_user' | 'retrying' | 'executing' | 'generating' | 'preparing'

export interface RunStatusLineProps {
  sessionId: string | null
  /** Only a visible, active pane keeps the watchdog alive. */
  active?: boolean
  className?: string
}

/**
 * Tail run feedback for the current turn, in strict priority:
 * waiting for the user > retrying > executing > generating/thinking > preparing > nothing.
 *
 * It reuses the existing run projection and retry state instead of a second status source,
 * and renders nothing when the session is idle, so an idle conversation keeps its tail clean.
 */
export function RunStatusLine({
  sessionId,
  active = true,
  className
}: RunStatusLineProps): React.JSX.Element | null {
  const { t } = useTranslation('chat')
  const motionProfile = useMotionProfile()

  const projection = useRuntimeProjectionStore((state) =>
    sessionId ? state.projections[sessionId] : undefined
  )
  const retryState = useAgentStore((state) =>
    sessionId ? (state.sessionRequestRetryState[sessionId] ?? null) : null
  )
  const pendingApprovalCount = useAgentStore(
    useShallow((state) => selectSessionPendingApproval(state, sessionId).pendingApprovalCount)
  )
  const { hasActiveToolCallOutput, isSessionRunning } = useAgentStore(
    useShallow((state) => {
      const scoped = selectSessionScopedAgentState(state, sessionId, { mode: 'coarse' })
      return {
        hasActiveToolCallOutput: scoped.hasActiveToolCallOutput,
        isSessionRunning: scoped.isSessionRunning
      }
    })
  )
  const hasStreamingMessage = useChatStore((state) =>
    sessionId ? Boolean(state.streamingMessages[sessionId]) : false
  )

  const phase = useMemo<RunStatusPhase | null>(() => {
    if (pendingApprovalCount > 0 || projection?.status === 'waiting_user') return 'waiting_user'
    if (retryState) return 'retrying'
    const isTerminalProjection =
      projection?.status === 'completed' ||
      projection?.status === 'partial' ||
      projection?.status === 'failed' ||
      projection?.status === 'canceled'
    if (isTerminalProjection && !isSessionRunning && !hasStreamingMessage) return null
    if (projection?.status === 'executing' || hasActiveToolCallOutput) return 'executing'
    if (
      projection?.status === 'thinking' ||
      projection?.status === 'summarizing' ||
      hasStreamingMessage
    ) {
      return 'generating'
    }
    if (projection?.status === 'preparing' || isSessionRunning) return 'preparing'
    return null
  }, [
    hasActiveToolCallOutput,
    hasStreamingMessage,
    isSessionRunning,
    pendingApprovalCount,
    projection?.status,
    retryState
  ])

  /**
   * Anything that proves the run moved: a projected event, a new tool call, a retry attempt,
   * a streaming message. The watchdog tick deliberately does not take part in this signature.
   */
  const progressSignature = [
    phase ?? 'idle',
    String(projection?.lastEventAt ?? 0),
    String(projection?.toolUseCount ?? 0),
    String(retryState?.attempt ?? ''),
    hasStreamingMessage ? '1' : '0',
    hasActiveToolCallOutput ? '1' : '0'
  ].join('|')
  const lastProgressRef = useRef({ signature: progressSignature, at: Date.now() })
  useEffect(() => {
    lastProgressRef.current = { signature: progressSignature, at: Date.now() }
  }, [progressSignature])

  const [, setWatchdogTick] = useState(0)
  useEffect(() => {
    if (!phase || !active) return
    const timer = window.setInterval(() => setWatchdogTick((value) => value + 1), STALL_WATCHDOG_MS)
    return () => window.clearInterval(timer)
  }, [active, phase])

  // Read during render on purpose: the watchdog tick only forces a re-render so this threshold
  // can flip; progress itself is measured from the signature above, never from the tick.
  // Waiting on the user and retrying are not stalls — they are the user's turn and a backoff.
  const stalled =
    (phase === 'executing' || phase === 'generating') &&
    Date.now() - lastProgressRef.current.at >= RUN_STATUS_STALL_MS

  if (!phase) return null

  const label =
    phase === 'waiting_user'
      ? t('runStatus.waitingApproval', {
          count: pendingApprovalCount,
          defaultValue: 'Waiting for your approval'
        })
      : phase === 'retrying'
        ? t('runStatus.retrying', {
            attempt: retryState?.attempt ?? 1,
            maxAttempts: retryState?.maxAttempts ?? 1,
            defaultValue: 'Retrying · attempt {{attempt}}/{{maxAttempts}}'
          })
        : phase === 'executing'
          ? t('runOutcome.phase.executing', { defaultValue: 'Executing tools' })
          : phase === 'generating'
            ? t('runStatus.generating', { defaultValue: 'Generating' })
            : t('runOutcome.phase.preparing', { defaultValue: 'Preparing context' })

  return (
    <div
      data-testid="run-status-line"
      data-phase={phase}
      data-stalled={stalled ? 'true' : 'false'}
      className={cn('flex min-h-[26px] items-center gap-1.5 px-4 py-1 text-[11.5px]', className)}
    >
      {/* The live region only ever changes on a phase change or when the stall line appears:
          nothing here ticks per second, so a screen reader is not interrupted by a clock. */}
      <span
        role="status"
        aria-live="polite"
        className={cn(
          'inline-flex items-center gap-1.5',
          phase === 'waiting_user' ? 'text-foreground' : 'text-muted-foreground'
        )}
      >
        {motionProfile.transform ? (
          <Loader2 className="size-3 shrink-0 animate-spin" aria-hidden="true" />
        ) : (
          <span
            aria-hidden="true"
            className="size-1.5 shrink-0 rounded-full bg-current opacity-60"
          />
        )}
        <span>{label}</span>
        {stalled ? (
          <span className="text-muted-foreground/70">
            · {t('runStatus.stalled', { defaultValue: 'Still running…' })}
          </span>
        ) : null}
      </span>
    </div>
  )
}
