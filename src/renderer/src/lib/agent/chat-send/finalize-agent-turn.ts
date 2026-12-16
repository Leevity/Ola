import type { MessageSource } from '@renderer/hooks/send-message-options'
import {
  clearRequestRetryState,
  type createSubAgentEventBuffer
} from '@renderer/hooks/use-run-stream'
import {
  dispatchNextQueuedMessage,
  ensureTeamLeadListener,
  scheduleDrain,
  setGeneratingImageWithSync,
  setStreamingMessageIdWithSync,
  stopAfterCurrentRequestSessions,
  tryDispatchPendingGoalContinuation
} from '@renderer/lib/agent/chat-turn-control'
import { runMemoryAutomationForSession } from '@renderer/lib/agent/memory-automation'
import type { LayeredMemorySnapshot, SessionMemoryScope } from '@renderer/lib/agent/memory-files'
import { clearSessionAbortController } from '@renderer/lib/agent/session-run-lifecycle'
import {
  flushRuntimeForegroundMutations,
  isSessionForeground
} from '@renderer/lib/agent/session-runtime-router'
import type { LoopEndReason } from '@renderer/lib/agent/types'
import { useAgentStore } from '@renderer/stores/agent-store'
import { useChatStore } from '@renderer/stores/chat-store'
import { useRuntimeProjectionStore } from '@renderer/stores/runtime-projection-store'
import { useTeamStore } from '@renderer/stores/team-store'
import { toast } from 'sonner'

type SessionRecord = ReturnType<typeof useChatStore.getState>['sessions'][number]
type SubAgentEventBuffer = ReturnType<typeof createSubAgentEventBuffer>

export interface FinalizeAgentTurnParams {
  sessionId: string
  session: SessionRecord | undefined
  assistantMsgId: string
  abortController: AbortController
  unsubSubAgent: () => void
  subAgentEventBuffer: SubAgentEventBuffer
  loopEndReason: LoopEndReason | null
  runErrorMessage: string | null
  shouldAutoContinueLongRunning: boolean
  sessionScope: SessionMemoryScope
  memorySnapshot: LayeredMemorySnapshot
  source?: MessageSource
  onAutoContinue: () => void
}

/**
 * Performs terminal bookkeeping after an agent turn finishes, fails, or aborts:
 * defensive tool-card recovery, status derivation, queue/continue/goal dispatch,
 * memory automation, notifications, and active team drain.
 */
export function finalizeAgentTurn(params: FinalizeAgentTurnParams): void {
  const {
    sessionId,
    session,
    assistantMsgId,
    abortController,
    unsubSubAgent,
    subAgentEventBuffer,
    loopEndReason,
    runErrorMessage,
    shouldAutoContinueLongRunning,
    sessionScope,
    memorySnapshot,
    source,
    onAutoContinue
  } = params

  const agentStore = useAgentStore.getState()

  if (isSessionForeground(sessionId)) {
    // Clear image generating state
    setGeneratingImageWithSync(assistantMsgId, false)
    // Defensive cleanup: if provider stream ended without completing a tool call,
    // avoid leaving tool cards stuck at "receiving args".
    const { executedToolCalls, pendingToolCalls, sessionToolCallsCache, updateToolCall } =
      useAgentStore.getState()
    const sessionToolCalls = sessionToolCallsCache[sessionId]
    for (const tc of [
      ...executedToolCalls,
      ...pendingToolCalls,
      ...(sessionToolCalls?.executed ?? []),
      ...(sessionToolCalls?.pending ?? [])
    ]) {
      if (
        tc.status === 'streaming' ||
        (abortController.signal.aborted && tc.status === 'running' && !tc.completedAt)
      ) {
        updateToolCall(
          tc.id,
          {
            status: 'error',
            error:
              tc.status === 'streaming'
                ? 'Tool call stream ended before execution'
                : 'Tool call stopped before execution',
            completedAt: Date.now()
          },
          sessionId
        )
      }
    }
  }

  unsubSubAgent()
  subAgentEventBuffer.dispose()
  clearRequestRetryState(sessionId)
  flushRuntimeForegroundMutations()

  const persistedOutcome = useChatStore
    .getState()
    .getSessionMessages(sessionId)
    .find((message) => message.id === assistantMsgId)?.meta?.runOutcome?.lifecycle
  const terminalStatus =
    persistedOutcome ??
    (abortController.signal.aborted || loopEndReason === 'aborted'
      ? 'canceled'
      : loopEndReason === 'max_iterations'
        ? 'partial'
        : loopEndReason === 'error' || runErrorMessage
          ? 'failed'
          : 'completed')

  agentStore.setSessionStatus(sessionId, terminalStatus)
  useRuntimeProjectionStore.getState().finish(sessionId, terminalStatus)
  setStreamingMessageIdWithSync(sessionId, null)
  clearSessionAbortController(sessionId, abortController)
  stopAfterCurrentRequestSessions.delete(sessionId)

  // Derive global isRunning from remaining running sessions
  const hasOtherRunning = Object.values(useAgentStore.getState().runningSessions).some(
    (s) => s === 'running' || s === 'retrying'
  )
  agentStore.setRunning(hasOtherRunning)
  const dispatchedQueuedMessage = dispatchNextQueuedMessage(sessionId)

  if (shouldAutoContinueLongRunning && !dispatchedQueuedMessage) {
    queueMicrotask(onAutoContinue)
  } else {
    if (!dispatchedQueuedMessage) {
      tryDispatchPendingGoalContinuation(sessionId)
    }
    if (sessionScope === 'main' && !session?.scenarioPolicy && !abortController.signal.aborted) {
      void runMemoryAutomationForSession({
        sessionId,
        assistantMessageId: assistantMsgId,
        memorySnapshot,
        source,
        aborted: abortController.signal.aborted
      }).catch((error) => {
        console.warn('[MemoryAutomation] Session run failed:', error)
      })
    }

    if (!isSessionForeground(sessionId) && terminalStatus === 'completed') {
      const sessionTitle =
        useChatStore.getState().sessions.find((item) => item.id === sessionId)?.title ??
        'Background session'
      toast.success('Background session completed', { description: sessionTitle })
    }

    // Notify when agent finishes and window is not focused
    if (!document.hasFocus() && Notification.permission === 'granted') {
      new Notification('Ola', { body: 'Agent finished working', silent: true })
    }

    // If there's an active team, set up the lead message listener
    // and drain any messages that arrived while the loop was running.
    if (useTeamStore.getState().activeTeam) {
      ensureTeamLeadListener()
      // Schedule a debounced drain to batch reports that arrive close together
      scheduleDrain()
    }
  }
}
