/**
 * Headless Turn Orchestrator & shared turn-pipeline helpers.
 *
 * Strictly runtime-isolated: zero Electron, Main, Renderer, or DOM imports.
 * Provides:
 *  1. `TurnOrchestrator` — full headless turn coordinator usable from Main / Remote
 *     runners (Stage 4 T18) or unit tests via `TurnOrchestratorHost`.
 *  2. Shared pure helpers (`mergeTokenUsage`, `sliceContextWindowMessages`,
 *     `buildPlanRevisionPrompt`, `buildPlanExecutionPrompt`) reused by the
 *     desktop renderer adapter (`chat-send-message.ts`).
 */

import {
  evaluateLongRunningAutoContinue,
  latestUserMessageContainsImage,
  normalizeContinuationErrorMessage,
  RUNTIME_CONTEXT_SOURCE_MAX_MESSAGES,
  shouldSuppressTransientRuntimeError
} from './turn-policy'
import {
  buildPlanExecutionPrompt,
  buildPlanRevisionPrompt,
  calculateTokenCacheReadRatio,
  mergeTokenUsage,
  sliceContextWindowMessages
} from '../../shared/runtime/turn/turn-helpers'
import type {
  HeadlessTurnRequest,
  HeadlessTurnResult,
  TurnLoopEndReason,
  TurnOrchestratorHost,
  TurnTokenUsage
} from './turn-orchestrator-ports'
import { getGlobalRunTraceStore } from '../core/run-trace'

export {
  buildPlanExecutionPrompt,
  buildPlanRevisionPrompt,
  calculateTokenCacheReadRatio,
  mergeTokenUsage,
  sliceContextWindowMessages
}

export class TurnOrchestrator {
  constructor(private readonly host: TurnOrchestratorHost) {}

  async executeTurn(request: HeadlessTurnRequest): Promise<HeadlessTurnResult> {
    const source = request.source ?? 'user'
    const isContinue = source === 'continue'
    const maxContextMessages = request.maxContextMessages ?? RUNTIME_CONTEXT_SOURCE_MAX_MESSAGES
    const maxAutoContinuePasses = Math.max(0, request.maxAutoContinuePasses ?? 3)
    const totalUsage: TurnTokenUsage = { inputTokens: 0, outputTokens: 0 }

    let session = request.sessionId ? await this.host.getSession(request.sessionId) : null
    if (!session && !request.sessionId && this.host.createSession) {
      session = await this.host.createSession({ conversationMode: request.conversationMode })
    }
    if (!session) {
      return {
        status: 'missing_session',
        sessionId: request.sessionId ?? null,
        assistantMessageId: null,
        passesExecuted: 0,
        loopEndReason: null,
        usage: totalUsage,
        errorMessage: 'Session not found'
      }
    }

    const sessionId = session.id
    const controller = new AbortController()
    this.host.registerAbortController(sessionId, controller)
    this.host.setSessionRunStatus(sessionId, 'running')

    const traceStore = getGlobalRunTraceStore()
    const traceRunId = `turn-${sessionId}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    traceStore.startRun({ runId: traceRunId, sessionId })
    const turnSpan = traceStore.startSpan({
      runId: traceRunId,
      kind: 'turn',
      name: `turn:${source}`,
      metadata: { conversationMode: request.conversationMode ?? 'default' }
    })

    let assistantMessageId: string | null = null
    let passesExecuted = 0
    let lastLoopEndReason: TurnLoopEndReason = null

    try {
      const requiresVision =
        Boolean(request.hasImages) || latestUserMessageContainsImage(session.messages)

      const provider = await this.host.resolveProvider({
        session,
        latestUserInput: request.text,
        requiresVision,
        isContinue,
        signal: controller.signal
      })

      if (!provider) {
        this.host.setSessionRunStatus(sessionId, 'failed')
        traceStore.endSpan(traceRunId, turnSpan.spanId, 'error', { reason: 'missing_provider' })
        traceStore.endRun(traceRunId, 'error')
        return {
          status: 'missing_provider',
          sessionId,
          assistantMessageId: null,
          passesExecuted: 0,
          loopEndReason: 'error',
          usage: totalUsage,
          errorMessage: 'No active model provider configured'
        }
      }

      if (requiresVision && provider.explicitlyRejectsVision) {
        this.host.setSessionRunStatus(sessionId, 'failed')
        traceStore.endSpan(traceRunId, turnSpan.spanId, 'error', { reason: 'rejected_vision' })
        traceStore.endRun(traceRunId, 'error')
        return {
          status: 'rejected_vision',
          sessionId,
          assistantMessageId: null,
          passesExecuted: 0,
          loopEndReason: 'error',
          usage: totalUsage,
          errorMessage: 'Selected model does not support image input'
        }
      }

      const preMessages = [...session.messages]
      if (!isContinue) {
        const userMessage = await this.host.appendUserMessage({
          sessionId,
          text: request.text,
          source
        })
        preMessages.push(userMessage)
      }

      const placeholder = await this.host.createAssistantPlaceholder({ sessionId })
      assistantMessageId = placeholder.id

      const preSnapshot = await this.host.getContinuationSnapshot(sessionId, assistantMessageId)
      const preRunTaskSnapshot = preSnapshot.taskProgressSnapshot

      let verificationPassIndex = 0
      let currentMessages = preMessages

      while (true) {
        const windowMessages = sliceContextWindowMessages(currentMessages, maxContextMessages)
        const llmSpan = traceStore.startSpan({
          runId: traceRunId,
          parentSpanId: turnSpan.spanId,
          kind: 'llm',
          name: `dispatch:pass-${verificationPassIndex}`
        })
        const dispatchResult = await this.host.dispatchRun({
          sessionId,
          assistantMessageId,
          userText: request.text,
          source,
          conversationMode: request.conversationMode,
          provider,
          messages: windowMessages,
          signal: controller.signal,
          isContinue: isContinue || verificationPassIndex > 0,
          verificationPassIndex
        })

        passesExecuted += 1
        lastLoopEndReason = dispatchResult.loopEndReason
        if (dispatchResult.usage) {
          mergeTokenUsage(totalUsage, dispatchResult.usage)
        }
        traceStore.endSpan(
          traceRunId,
          llmSpan.spanId,
          dispatchResult.loopEndReason === 'aborted'
            ? 'cancelled'
            : dispatchResult.loopEndReason === 'error' || dispatchResult.errorMessage
              ? 'error'
              : 'ok',
          {
            runUsedTools: Boolean(dispatchResult.runUsedTools),
            inputTokens: dispatchResult.usage?.inputTokens ?? 0,
            outputTokens: dispatchResult.usage?.outputTokens ?? 0
          }
        )

        if (controller.signal.aborted || dispatchResult.loopEndReason === 'aborted') {
          this.host.setSessionRunStatus(sessionId, 'canceled')
          traceStore.endSpan(traceRunId, turnSpan.spanId, 'cancelled', { passesExecuted })
          traceStore.endRun(traceRunId, 'cancelled')
          const result: HeadlessTurnResult = {
            status: 'canceled',
            sessionId,
            assistantMessageId,
            passesExecuted,
            loopEndReason: 'aborted',
            usage: totalUsage
          }
          await this.host.onTurnCompleted?.(result)
          return result
        }

        if (dispatchResult.loopEndReason === 'error' || dispatchResult.errorMessage) {
          const rawMessage = dispatchResult.errorMessage ?? 'Turn execution failed'
          const suppressed = shouldSuppressTransientRuntimeError(
            rawMessage,
            request.cancelledMessage
          )
          const normalizedError = normalizeContinuationErrorMessage(rawMessage)
          this.host.onTurnError?.({
            sessionId,
            message: normalizedError,
            suppressed
          })
          const finalStatus = suppressed ? 'canceled' : 'failed'
          this.host.setSessionRunStatus(sessionId, finalStatus)
          const traceFinal = suppressed ? 'cancelled' : 'error'
          traceStore.endSpan(traceRunId, turnSpan.spanId, traceFinal, { passesExecuted })
          traceStore.endRun(traceRunId, traceFinal)
          const result: HeadlessTurnResult = {
            status: finalStatus,
            sessionId,
            assistantMessageId,
            passesExecuted,
            loopEndReason: suppressed ? 'aborted' : 'error',
            usage: totalUsage,
            ...(suppressed ? {} : { errorMessage: normalizedError })
          }
          await this.host.onTurnCompleted?.(result)
          return result
        }

        if (verificationPassIndex >= maxAutoContinuePasses) {
          break
        }

        const postSnapshot = await this.host.getContinuationSnapshot(sessionId, assistantMessageId)
        const shouldContinue = evaluateLongRunningAutoContinue({
          loopEndReason: dispatchResult.loopEndReason,
          hasPendingSessionMessages: postSnapshot.hasPendingSessionMessages,
          isPendingSessionDispatchPaused: postSnapshot.isPendingSessionDispatchPaused,
          activeRunStatus: postSnapshot.activeRunStatus,
          assistantMessage: postSnapshot.assistantMessage,
          taskSnapshotChanged: postSnapshot.taskProgressSnapshot !== preRunTaskSnapshot,
          hasUnfinishedTasks: postSnapshot.hasUnfinishedTasks,
          hasPendingToolExecution: postSnapshot.hasPendingToolExecution,
          hasLiveToolOrBackgroundWork: postSnapshot.hasLiveToolOrBackgroundWork,
          runUsedTools: dispatchResult.runUsedTools,
          verificationPassIndex
        })

        if (!shouldContinue) {
          break
        }

        verificationPassIndex += 1
        const refreshed = await this.host.getSession(sessionId)
        if (refreshed) {
          currentMessages = [...refreshed.messages]
        }
      }

      this.host.setSessionRunStatus(sessionId, 'completed')
      traceStore.endSpan(traceRunId, turnSpan.spanId, 'ok', { passesExecuted })
      traceStore.endRun(traceRunId, 'ok')
      const result: HeadlessTurnResult = {
        status: 'completed',
        sessionId,
        assistantMessageId,
        passesExecuted,
        loopEndReason: lastLoopEndReason,
        usage: totalUsage
      }
      await this.host.onTurnCompleted?.(result)
      return result
    } catch (error) {
      const rawMessage = error instanceof Error ? error.message : String(error)
      const suppressed = shouldSuppressTransientRuntimeError(rawMessage, request.cancelledMessage)
      const normalizedError = normalizeContinuationErrorMessage(rawMessage)
      this.host.onTurnError?.({
        sessionId,
        message: normalizedError,
        suppressed
      })
      const finalStatus = controller.signal.aborted || suppressed ? 'canceled' : 'failed'
      this.host.setSessionRunStatus(sessionId, finalStatus)
      const traceFinal = finalStatus === 'canceled' ? 'cancelled' : 'error'
      traceStore.endSpan(traceRunId, turnSpan.spanId, traceFinal, { passesExecuted })
      traceStore.endRun(traceRunId, traceFinal)
      const result: HeadlessTurnResult = {
        status: finalStatus,
        sessionId,
        assistantMessageId,
        passesExecuted,
        loopEndReason: finalStatus === 'canceled' ? 'aborted' : 'error',
        usage: totalUsage,
        ...(finalStatus === 'canceled' ? {} : { errorMessage: normalizedError })
      }
      await this.host.onTurnCompleted?.(result)
      return result
    } finally {
      this.host.clearAbortController(sessionId, controller)
    }
  }
}
