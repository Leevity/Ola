import {
  applyRequestRetryState,
  BACKGROUND_STREAM_DELTA_FLUSH_MS,
  BACKGROUND_TOOL_INPUT_FLUSH_MS,
  clearRequestRetryState,
  createLiveToolInputThrottle,
  createStreamDeltaBuffer,
  type LiveToolInputThrottle,
  STREAM_DELTA_FLUSH_MS,
  type StreamDeltaBuffer,
  shouldHandleAgentEventAfterAbort,
  TOOL_INPUT_FLUSH_MS
} from '@renderer/hooks/use-run-stream'
import {
  type buildCacheShapeDebugInfo,
  calculateCacheReadRatio,
  withCacheShapeDebugInfo
} from '@renderer/lib/agent/cache-shape'
import {
  estimateCurrentIterationContextTokens,
  findProviderModel,
  normalizeContinuationErrorMessage,
  resolveHealthyAutoProvider,
  type resolveMainRequestProvider,
  setGeneratingImagePreviewWithSync,
  setGeneratingImageWithSync,
  shouldAutoContinueLongRunningRun,
  shouldSuppressTransientRuntimeError,
  stopActiveRunAfterCurrentRequest
} from '@renderer/lib/agent/chat-turn-control'
import {
  buildStreamingContextUsage,
  estimateContextTokensFromDebugInfo,
  normalizeUsageWithEstimatedContext,
  shouldUseEstimatedContextTokens
} from '@renderer/lib/agent/context-usage'
import { generateFinalOutcome } from '@renderer/lib/agent/final-outcome'
import {
  appendRuntimeContentBlock,
  appendRuntimeTextDelta,
  completeRuntimeThinking,
  flushRuntimeForegroundMutations,
  isSessionForeground,
  setRuntimeThinkingEncryptedContent,
  updateRuntimeMessage
} from '@renderer/lib/agent/session-runtime-router'
import type { AgentEvent, LoopEndReason } from '@renderer/lib/agent/types'
import type {
  ProviderConfig,
  RequestDebugInfo,
  RequestTiming,
  RunOutcomeMeta,
  TokenUsage,
  ToolDefinition
} from '@renderer/lib/api/types'
import { setLastDebugInfo } from '@renderer/lib/debug-store'
import type {
  TsRuntimeInteractionEvent,
  TsRuntimeProjectedEvent
} from '@renderer/lib/ipc/ts-runtime-projection'
import { recordUsageEvent } from '@renderer/lib/usage-analytics'
import i18n from '@renderer/locales'
import { useAgentStore } from '@renderer/stores/agent-store'
import { useBackgroundSessionStore } from '@renderer/stores/background-session-store'
import { useChatStore } from '@renderer/stores/chat-store'
import { useProviderStore } from '@renderer/stores/provider-store'
import { useRuntimeProjectionStore } from '@renderer/stores/runtime-projection-store'
import { useWorkspaceStore } from '@renderer/stores/workspace-store'
import { toast } from 'sonner'
import { mergeTokenUsage } from '../../../../../shared/runtime/turn/turn-helpers'
import {
  applyLoopEndCompressedMessages,
  handleContextCompressed,
  handleContextCompressionFailed,
  handleContextCompressionStart
} from './stream-context-compression'
import {
  createToolStreamState,
  flushPersistedTsToolResults,
  handleToolStreamEvent,
  type ToolStreamContext
} from './stream-tool-events'

type SessionRecord = ReturnType<typeof useChatStore.getState>['sessions'][number]
type CacheShapeDebugInfo = ReturnType<typeof buildCacheShapeDebugInfo>
type AutoModelSelection = Awaited<ReturnType<typeof resolveMainRequestProvider>>['autoSelection']

export interface RunAgentStreamLoopParams {
  sessionId: string
  session: SessionRecord | undefined
  assistantMsgId: string
  mode: SessionRecord['mode']
  goalText: string
  sessionWorkingFolder: string | undefined
  useTsAgent: boolean
  loop: AsyncIterable<AgentEvent> | AsyncIterable<TsRuntimeProjectedEvent>
  abortController: AbortController
  agentProviderConfig: ProviderConfig
  effectiveToolDefs: ToolDefinition[]
  agentRequestCacheShape: CacheShapeDebugInfo
  compressionContextLength: number
  autoSelection: AutoModelSelection
  accumulatedUsage: TokenUsage
  loopStartedAt: number
  preRunTaskSnapshot: string
}

export interface AgentStreamLoopResult {
  loopEndReason: LoopEndReason | null
  runErrorMessage: string | null
  shouldAutoContinueLongRunning: boolean
}

function mergeUsage(target: TokenUsage, incoming: TokenUsage): void {
  mergeTokenUsage(target, incoming, calculateCacheReadRatio)
}

/**
 * Surfaces an uncaught agent loop exception via toast/background inbox and appends
 * an inline error note to the assistant message unless suppressed or aborted.
 */
export function reportAgentLoopException(params: {
  sessionId: string
  assistantMsgId: string
  abortController: AbortController
  err: unknown
}): { loopEndReason: LoopEndReason; runErrorMessage: string | null } {
  const { sessionId, assistantMsgId, abortController, err } = params
  const loopEndReason: LoopEndReason = abortController.signal.aborted ? 'aborted' : 'error'
  let runErrorMessage: string | null = null
  if (!abortController.signal.aborted) {
    runErrorMessage = err instanceof Error ? err.message : String(err)
    const rawErrMsg = normalizeContinuationErrorMessage(runErrorMessage)
    const errMsg = rawErrMsg.includes('ACP_HOOKS_UNAVAILABLE')
      ? i18n.t('error.acpHooksUnavailable', {
          ns: 'chat',
          defaultValue:
            'ACP Orchestrator mode cannot run while trusted preToolUse/postToolUse hooks are active. Switch to Execute/Code mode or disable tool hooks in Settings.'
        })
      : rawErrMsg.includes('READ_ONLY_HOOKS_UNAVAILABLE')
        ? i18n.t('error.readOnlyHooksUnavailable', {
            ns: 'chat',
            defaultValue:
              'Read-only/Plan mode cannot run while trusted preToolUse/postToolUse hooks are active. Switch to Execute/Code mode or disable tool hooks in Settings.'
          })
        : rawErrMsg
    console.error('[Agent Loop Exception]', err)
    if (!shouldSuppressTransientRuntimeError(errMsg)) {
      if (isSessionForeground(sessionId)) {
        toast.error(i18n.t('error.agentFailed', { ns: 'chat', defaultValue: 'Agent failed' }), {
          description: errMsg
        })
      } else {
        const sessionTitle =
          useChatStore.getState().sessions.find((item) => item.id === sessionId)?.title ??
          'Background session'
        useBackgroundSessionStore.getState().addInboxItem({
          sessionId,
          type: 'error',
          title: 'Runtime error',
          description: `${sessionTitle} · ${errMsg}`
        })
      }
      appendRuntimeTextDelta(sessionId, assistantMsgId, `\n\n> **Error:** ${errMsg}`)
    }
  }
  return { loopEndReason, runErrorMessage }
}

/**
 * Consumes the projected agent event stream, updates live stores/transcript state,
 * and persists the final run outcome when tools were invoked.
 */
export async function runAgentStreamLoop(
  params: RunAgentStreamLoopParams
): Promise<AgentStreamLoopResult> {
  const {
    sessionId,
    session,
    assistantMsgId,
    mode,
    goalText,
    sessionWorkingFolder,
    useTsAgent,
    loop,
    abortController,
    agentProviderConfig,
    effectiveToolDefs,
    agentRequestCacheShape,
    compressionContextLength,
    autoSelection,
    accumulatedUsage,
    loopStartedAt,
    preRunTaskSnapshot
  } = params

  const agentStore = useAgentStore.getState()

  const requestTimings: RequestTiming[] = []
  let currentUsageProviderId = agentProviderConfig.providerId ?? null
  let currentUsageModelId = agentProviderConfig.model ?? null
  let lastRequestDebugInfo: RequestDebugInfo | undefined

  let shouldAutoContinueLongRunning = false
  let loopEndReason: LoopEndReason | null = null
  let runErrorMessage: string | null = null
  const toolState = createToolStreamState()

  let streamDeltaBuffer: StreamDeltaBuffer | null = null
  let liveToolInput: LiveToolInputThrottle | null = null

  try {
    streamDeltaBuffer = createStreamDeltaBuffer(
      sessionId,
      assistantMsgId,
      isSessionForeground(sessionId) ? STREAM_DELTA_FLUSH_MS : BACKGROUND_STREAM_DELTA_FLUSH_MS,
      isSessionForeground(sessionId) ? TOOL_INPUT_FLUSH_MS : BACKGROUND_TOOL_INPUT_FLUSH_MS
    )

    liveToolInput = createLiveToolInputThrottle({
      sessionId,
      assistantMsgId,
      ...(sessionWorkingFolder ? { workingFolder: sessionWorkingFolder } : {}),
      isForeground: () => isSessionForeground(sessionId)
    })

    const toolCtx: ToolStreamContext = {
      sessionId,
      assistantMsgId,
      useTsAgent,
      streamDeltaBuffer,
      liveToolInput
    }

    for await (const rawEvent of loop) {
      // TS Runtime events are projected into the established chat event
      // vocabulary. Only its persisted interaction request has no
      // legacy counterpart; all other projected events follow AgentEvent.
      const event = rawEvent as AgentEvent | TsRuntimeInteractionEvent
      if (abortController.signal.aborted && !shouldHandleAgentEventAfterAbort(event)) {
        continue
      }

      if (event.type !== 'request_retry' && event.type !== 'request_debug') {
        clearRequestRetryState(sessionId)
      }

      if (await handleToolStreamEvent(event, toolCtx, toolState)) {
        continue
      }

      switch (event.type) {
        case 'request_retry':
          applyRequestRetryState(sessionId, event)
          break

        case 'thinking_delta':
          useRuntimeProjectionStore.getState().setPhase(sessionId, 'thinking')
          toolState.hasThinkingDelta = true
          streamDeltaBuffer.pushThinking(event.thinking)
          break

        case 'thinking_encrypted':
          if (event.thinkingEncryptedContent && event.thinkingEncryptedProvider) {
            setRuntimeThinkingEncryptedContent(
              sessionId,
              assistantMsgId,
              event.thinkingEncryptedContent,
              event.thinkingEncryptedProvider
            )
          }
          break

        case 'text_delta':
          if (!toolState.thinkingDone) {
            const chunk = event.text ?? ''
            const closeThinkTagMatch = toolState.hasThinkingDelta
              ? chunk.match(/<\s*\/\s*think\s*>/i)
              : null
            const keepThinkingOpen = toolState.hasThinkingDelta && !closeThinkTagMatch
            if (!keepThinkingOpen) {
              if (closeThinkTagMatch && closeThinkTagMatch.index !== undefined) {
                const beforeClose = chunk.slice(0, closeThinkTagMatch.index)
                const afterClose = chunk.slice(
                  closeThinkTagMatch.index + closeThinkTagMatch[0].length
                )
                if (beforeClose) {
                  streamDeltaBuffer.pushThinking(beforeClose)
                }
                streamDeltaBuffer.flushNow()
                toolState.thinkingDone = true
                completeRuntimeThinking(sessionId, assistantMsgId)
                if (afterClose) {
                  streamDeltaBuffer.pushText(afterClose)
                }
                break
              }
              toolState.thinkingDone = true
              streamDeltaBuffer.flushNow()
              completeRuntimeThinking(sessionId, assistantMsgId)
            }
          }
          streamDeltaBuffer.pushText(event.text)
          break

        case 'image_generation_started':
          if (isSessionForeground(sessionId)) {
            setGeneratingImageWithSync(assistantMsgId, true)
          }
          break

        case 'image_generation_partial':
          if (event.imageBlock && isSessionForeground(sessionId)) {
            setGeneratingImageWithSync(assistantMsgId, true)
            setGeneratingImagePreviewWithSync(assistantMsgId, event.imageBlock)
          }
          break

        case 'image_generated':
          // Flush any pending text before adding image
          streamDeltaBuffer.flushNow()
          if (!toolState.thinkingDone) {
            toolState.thinkingDone = true
            completeRuntimeThinking(sessionId, assistantMsgId)
          }
          // Add image block to assistant message
          if (event.imageBlock) {
            appendRuntimeContentBlock(sessionId, assistantMsgId, event.imageBlock)
          }
          setGeneratingImagePreviewWithSync(assistantMsgId, null)
          // Clear generating state after first image
          if (isSessionForeground(sessionId)) {
            setGeneratingImageWithSync(assistantMsgId, false)
          }
          break

        case 'image_error':
          streamDeltaBuffer.flushNow()
          if (!toolState.thinkingDone) {
            toolState.thinkingDone = true
            completeRuntimeThinking(sessionId, assistantMsgId)
          }
          if (event.imageError) {
            appendRuntimeContentBlock(sessionId, assistantMsgId, {
              type: 'image_error',
              code: event.imageError.code,
              message: event.imageError.message
            })
          }
          setGeneratingImagePreviewWithSync(assistantMsgId, null)
          if (isSessionForeground(sessionId)) {
            setGeneratingImageWithSync(assistantMsgId, false)
          }
          break

        case 'message_end': {
          streamDeltaBuffer.flushNow()
          if (!toolState.thinkingDone) {
            toolState.thinkingDone = true
            completeRuntimeThinking(sessionId, assistantMsgId)
          }
          if (isSessionForeground(sessionId)) {
            setGeneratingImageWithSync(assistantMsgId, false)
          }
          const debugContextEstimate = shouldUseEstimatedContextTokens(lastRequestDebugInfo)
            ? estimateContextTokensFromDebugInfo(lastRequestDebugInfo)
            : null
          const estimatedContextTokens = debugContextEstimate
            ? debugContextEstimate.tokenCount ||
              estimateCurrentIterationContextTokens({
                sessionId,
                assistantMessageId: assistantMsgId,
                tools: effectiveToolDefs,
                providerConfig: agentProviderConfig
              })
            : 0
          const normalizedUsage = event.usage
            ? normalizeUsageWithEstimatedContext({
                usage: event.usage,
                contextLength: compressionContextLength,
                debugInfo: lastRequestDebugInfo,
                estimatedContextTokens,
                preferEstimatedContextTokens: debugContextEstimate?.hadBase64Payload ?? false
              })
            : null
          if (event.usage) {
            mergeUsage(accumulatedUsage, normalizedUsage!)
            // contextTokens = last API call's input tokens (overwrite, not accumulate)
            accumulatedUsage.contextTokens =
              normalizedUsage!.contextTokens ?? normalizedUsage!.inputTokens
            if (normalizedUsage!.contextLength) {
              accumulatedUsage.contextLength = normalizedUsage!.contextLength
            }
            if (lastRequestDebugInfo) {
              lastRequestDebugInfo = withCacheShapeDebugInfo(
                lastRequestDebugInfo,
                agentRequestCacheShape,
                normalizedUsage
              )
              setLastDebugInfo(assistantMsgId, lastRequestDebugInfo)
              updateRuntimeMessage(sessionId, assistantMsgId, {
                debugInfo: lastRequestDebugInfo
              })
            }
          }
          if (event.timing) {
            requestTimings.push(event.timing)
            accumulatedUsage.requestTimings = [...requestTimings]
          }
          if (event.usage || event.timing) {
            updateRuntimeMessage(sessionId, assistantMsgId, {
              usage: { ...accumulatedUsage },
              ...(event.providerResponseId ? { providerResponseId: event.providerResponseId } : {})
            })
          }
          if (event.usage) {
            void recordUsageEvent({
              sessionId,
              messageId: assistantMsgId,
              sourceKind: 'agent',
              providerId: currentUsageProviderId,
              modelId: currentUsageModelId,
              usage: normalizedUsage!,
              timing: event.timing,
              debugInfo: lastRequestDebugInfo,
              providerResponseId: event.providerResponseId,
              meta: autoSelection
                ? {
                    autoRouting: {
                      mode: autoSelection.mode ?? mode,
                      taskType: autoSelection.taskType ?? null,
                      route: autoSelection.target,
                      confidence: autoSelection.confidence ?? null,
                      decisionSource: autoSelection.decisionSource ?? null,
                      fallbackReason: autoSelection.fallbackReason ?? null
                    }
                  }
                : undefined
            })
          }
          stopActiveRunAfterCurrentRequest(sessionId)
          break
        }

        case 'loop_end': {
          loopEndReason = event.reason
          streamDeltaBuffer.flushNow()
          accumulatedUsage.totalDurationMs = Date.now() - loopStartedAt
          if (requestTimings.length > 0) {
            accumulatedUsage.requestTimings = [...requestTimings]
          }
          updateRuntimeMessage(sessionId, assistantMsgId, {
            usage: { ...accumulatedUsage }
          })
          shouldAutoContinueLongRunning = shouldAutoContinueLongRunningRun({
            sessionId,
            assistantMessageId: assistantMsgId,
            loopEndReason: event.reason,
            runUsedTools: toolState.runUsedTools,
            preRunTaskSnapshot,
            verificationPassIndex: 0
          })
          applyLoopEndCompressedMessages({ sessionId, event })
          break
        }

        case 'request_debug': {
          streamDeltaBuffer.flushNow()
          if (event.debugInfo) {
            lastRequestDebugInfo = withCacheShapeDebugInfo(
              {
                ...event.debugInfo,
                providerId: event.debugInfo.providerId ?? agentProviderConfig.providerId,
                providerBuiltinId:
                  event.debugInfo.providerBuiltinId ?? agentProviderConfig.providerBuiltinId,
                model: event.debugInfo.model ?? agentProviderConfig.model,
                executionPath: event.debugInfo.executionPath ?? 'unavailable'
              },
              agentRequestCacheShape
            )
            currentUsageProviderId = lastRequestDebugInfo.providerId ?? currentUsageProviderId
            currentUsageModelId = lastRequestDebugInfo.model ?? currentUsageModelId
            setLastDebugInfo(assistantMsgId, lastRequestDebugInfo)
            updateRuntimeMessage(sessionId, assistantMsgId, {
              debugInfo: lastRequestDebugInfo
            })
            if (shouldUseEstimatedContextTokens(lastRequestDebugInfo)) {
              const debugContextEstimate = estimateContextTokensFromDebugInfo(lastRequestDebugInfo)
              const provisionalContextTokens =
                debugContextEstimate.tokenCount ||
                estimateCurrentIterationContextTokens({
                  sessionId,
                  assistantMessageId: assistantMsgId,
                  tools: effectiveToolDefs,
                  providerConfig: agentProviderConfig
                })
              const provisionalUsage = buildStreamingContextUsage(
                provisionalContextTokens,
                compressionContextLength
              )
              if (provisionalUsage) {
                updateRuntimeMessage(sessionId, assistantMsgId, {
                  usage: provisionalUsage
                })
              }
            }
          }
          break
        }

        case 'context_compression_start': {
          handleContextCompressionStart(sessionId)
          break
        }

        case 'context_compressed': {
          await handleContextCompressed({
            sessionId,
            assistantMsgId,
            event,
            streamDeltaBuffer
          })
          break
        }

        case 'error': {
          loopEndReason = 'error'
          runErrorMessage = normalizeContinuationErrorMessage(event.error.message)
          handleContextCompressionFailed(sessionId)
          streamDeltaBuffer.flushNow()
          const errorMessage = normalizeContinuationErrorMessage(event.error.message)
          const streamedError = rawEvent.type === 'error' ? rawEvent.error : undefined
          const errorType =
            event.errorType ??
            (streamedError && 'type' in streamedError ? streamedError.type : undefined)
          const upstreamStatus =
            streamedError && 'upstreamStatus' in streamedError
              ? streamedError.upstreamStatus
              : undefined
          console.error('[Agent Loop Error]', errorType ?? '', upstreamStatus ?? '')
          if (shouldSuppressTransientRuntimeError(errorMessage)) {
            break
          }
          if (isSessionForeground(sessionId)) {
            toast.error(i18n.t('error.agentError', { ns: 'chat', defaultValue: 'Agent Error' }), {
              description: errorMessage
            })
          } else {
            const sessionTitle =
              useChatStore.getState().sessions.find((item) => item.id === sessionId)?.title ??
              'Background session'
            useBackgroundSessionStore.getState().addInboxItem({
              sessionId,
              type: 'error',
              title: 'Runtime error',
              description: `${sessionTitle} · ${errorMessage}`
            })
          }
          appendRuntimeContentBlock(sessionId, assistantMsgId, {
            type: 'agent_error',
            code: 'runtime_error',
            message: errorMessage,
            ...(typeof errorType === 'string' && errorType ? { errorType } : {}),
            ...(event.details || typeof upstreamStatus === 'number'
              ? { details: event.details ?? `HTTP ${upstreamStatus}` }
              : {}),
            ...(event.stackTrace ? { stackTrace: event.stackTrace } : {})
          })
          break
        }
      }
    }

    streamDeltaBuffer.flushNow()
    flushPersistedTsToolResults(toolCtx, toolState)

    // Settle any tool calls that were denied or canceled before execution (e.g. policy/permission
    // denial or user cancellation where runtime intentionally does not emit tool.started/tool.result)
    // so live tool cards and RunStatusLine never remain stuck in "executing".
    const settledAt = Date.now()
    const agentSnapshot = useAgentStore.getState()
    const executedBucket = [
      ...agentSnapshot.executedToolCalls,
      ...(agentSnapshot.sessionToolCallsCache[sessionId]?.executed ?? [])
    ]
    for (const [id, tc] of toolState.runToolCalls) {
      if (tc.status === 'running' || tc.status === 'streaming') {
        const existing = executedBucket.find((item) => item.id === id)
        if (existing?.status === 'canceled') {
          const settled = {
            ...tc,
            status: 'canceled' as const,
            error: existing.error ?? 'User canceled operation',
            completedAt: existing.completedAt ?? settledAt
          }
          toolState.runToolCalls.set(id, settled)
          continue
        }
        const settled = {
          ...tc,
          status: 'error' as const,
          error: tc.error ?? 'PERMISSION_DENIED',
          completedAt: settledAt
        }
        toolState.runToolCalls.set(id, settled)
        useAgentStore
          .getState()
          .updateToolCall(
            id,
            { status: 'error', error: settled.error, completedAt: settledAt },
            sessionId
          )
      }
    }

    if (toolState.runUsedTools) {
      const resolvedLoopEndReason: LoopEndReason =
        loopEndReason ?? (abortController.signal.aborted ? 'aborted' : 'error')
      const durationMs = Date.now() - loopStartedAt
      useRuntimeProjectionStore.getState().setPhase(sessionId, 'summarizing')
      agentStore.setSessionStatus(sessionId, 'summarizing')

      const profileFastProviderId = session?.profileConfigSnapshot?.fastProviderId
      const profileFastModelId = session?.profileConfigSnapshot?.fastModelId
      const fastProvider =
        profileFastProviderId && profileFastModelId
          ? useProviderStore
              .getState()
              .getProviderConfigById(profileFastProviderId, profileFastModelId)
          : useProviderStore.getState().getFastProviderConfig()
      const healthyFallback = await resolveHealthyAutoProvider({
        providerConfig: fastProvider ?? agentProviderConfig,
        modelConfig: findProviderModel(
          (fastProvider ?? agentProviderConfig).providerId,
          (fastProvider ?? agentProviderConfig).model
        ).modelConfig,
        requiresVision: false
      }).catch(() => ({ providerConfig: null, modelConfig: null }))
      const toolCalls = [...toolState.runToolCalls.values()]
      const outcome = await generateFinalOutcome({
        sessionId,
        workspaceId: session?.workspaceId ?? useWorkspaceStore.getState().activeWorkspaceId,
        goal: goalText,
        taskProfile: session?.taskProfile,
        loopEndReason: resolvedLoopEndReason,
        toolCalls,
        durationMs,
        error: runErrorMessage,
        providers: [
          agentProviderConfig,
          ...(fastProvider ? [fastProvider] : []),
          ...(healthyFallback.providerConfig ? [healthyFallback.providerConfig] : [])
        ],
        signal: abortController.signal
      })
      flushRuntimeForegroundMutations()
      const currentMessage = useChatStore
        .getState()
        .getSessionMessages(sessionId)
        .find((message) => message.id === assistantMsgId)
      const runOutcome: RunOutcomeMeta = {
        runId: assistantMsgId,
        lifecycle: outcome.status,
        loopEndReason: resolvedLoopEndReason,
        startedAt: loopStartedAt,
        completedAt: Date.now(),
        durationMs,
        toolCallCount: toolCalls.length,
        failedToolCallCount: toolCalls.filter((toolCall) => toolCall.status === 'error').length,
        outcome
      }
      updateRuntimeMessage(sessionId, assistantMsgId, {
        meta: { ...currentMessage?.meta, runOutcome }
      })
      flushRuntimeForegroundMutations()
    }
  } catch (err) {
    streamDeltaBuffer?.flushNow()
    const reported = reportAgentLoopException({
      sessionId,
      assistantMsgId,
      abortController,
      err
    })
    loopEndReason = reported.loopEndReason
    runErrorMessage = reported.runErrorMessage
  } finally {
    streamDeltaBuffer?.flushNow()
    streamDeltaBuffer?.dispose()
    liveToolInput?.dispose()
    toolState.liveToolNames.clear()
  }

  return {
    loopEndReason,
    runErrorMessage,
    shouldAutoContinueLongRunning
  }
}
