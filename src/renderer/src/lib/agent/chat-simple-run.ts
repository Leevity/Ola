import { nanoid } from 'nanoid'
import { toast } from 'sonner'
import i18n from '@renderer/locales'
import { useWorkspaceStore } from '@renderer/stores/workspace-store'
import { useChatStore } from '@renderer/stores/chat-store'
import { modelSupportsVision } from '@renderer/stores/provider-store'
import { ensureTokenEncoder } from '@renderer/lib/token-encoder'
import { useAgentStore } from '@renderer/stores/agent-store'
import { useBackgroundSessionStore } from '@renderer/stores/background-session-store'
import { useUIStore } from '@renderer/stores/ui-store'
import { useExtensionStore } from '@renderer/stores/extension-store'
import { buildCacheShapeDebugInfo, withCacheShapeDebugInfo } from '@renderer/lib/agent/cache-shape'
import { prependTurnContextToLastUserMessage } from '@renderer/lib/agent/turn-context'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import type {
  ProviderConfig,
  RequestDebugInfo,
  StreamEvent,
  ToolDefinition,
  UnifiedMessage
} from '@renderer/lib/api/types'
import { setLastDebugInfo, setRequestTraceInfo } from '@renderer/lib/debug-store'
import type { AgentEvent } from '@renderer/lib/agent/types'
import { recordUsageEvent } from '@renderer/lib/usage-analytics'
import { resolveCompressionContextLength } from '@renderer/lib/agent/context-compression'
import { applyRecentVisualContext } from '@renderer/lib/agent/visual-context'
import {
  addRuntimeMessage,
  appendRuntimeContentBlock,
  appendRuntimeTextDelta,
  appendRuntimeToolUse,
  completeRuntimeThinking,
  isSessionForeground,
  setRuntimeThinkingEncryptedContent,
  updateRuntimeMessage
} from '@renderer/lib/agent/session-runtime-router'
import { isTsRuntimeAvailable, streamTsRuntimeTextTurn } from '@renderer/lib/ipc/ts-runtime-bridge'
import type { TsRuntimeProjectedEvent } from '@renderer/lib/ipc/ts-runtime-projection'
import {
  assessTsRuntimeTextEligibility,
  diagnoseTsRuntimeProviderOptions,
  explicitTsRuntimeModelSource,
  supportsTsRuntimeReadOnlyTools
} from '@renderer/lib/ipc/ts-runtime-text-eligibility'
import { resolveRuntimeInteraction } from '@renderer/hooks/use-runtime-approval'
import type { ConversationMode } from '@renderer/lib/conversation-mode'
import {
  ensureRequestContainsExpectedUserMessage,
  findProviderModel,
  refreshTsRuntimePlan,
  RUNTIME_CONTEXT_SOURCE_MAX_MESSAGES,
  setGeneratingImagePreviewWithSync,
  setGeneratingImageWithSync,
  setStreamingMessageIdWithSync,
  shouldSuppressTransientRuntimeError
} from '@renderer/lib/agent/chat-turn-control'
import {
  buildStreamingContextUsage,
  estimateContextTokensForRequest,
  estimateContextTokensFromDebugInfo,
  normalizeUsageWithEstimatedContext,
  shouldUseEstimatedContextTokens
} from '@renderer/lib/agent/context-usage'
import {
  applyRequestRetryState,
  clearRequestRetryState,
  createStreamDeltaBuffer
} from '@renderer/hooks/use-run-stream'
import { createLogger } from '../../../../shared/logger'

const log = createLogger('ChatSimpleRun')

/**
 * Simple chat path: native provider turn with streaming text and no tool loop.
 */
export async function runSimpleChat(
  sessionId: string,
  assistantMsgId: string,
  config: ProviderConfig,
  signal: AbortSignal,
  options?: {
    conversationMode?: ConversationMode
    businessTaskId?: string
    includeTrailingAssistantPlaceholder?: boolean
    expectedUserMessage?: UnifiedMessage | null
    /** A compatibility-proven, read-only Chat tool snapshot. */
    toolDefinitions?: ToolDefinition[]
  }
): Promise<'completed' | 'failed' | 'canceled'> {
  await ensureTokenEncoder()

  const chatStore = useChatStore.getState()
  const chatModelConfig = findProviderModel(config.providerId, config.model).modelConfig
  let requestMessages = ensureRequestContainsExpectedUserMessage(
    await chatStore.getSessionMessagesForRequest(sessionId, {
      includeTrailingAssistantPlaceholder: options?.includeTrailingAssistantPlaceholder ?? false,
      requestContextMaxMessages: RUNTIME_CONTEXT_SOURCE_MAX_MESSAGES
    }),
    options?.expectedUserMessage
  )
  requestMessages = await applyRecentVisualContext(requestMessages, {
    ipc: ipcClient,
    supportsVision: modelSupportsVision(chatModelConfig, config.type)
  })
  const isPlanMode = useUIStore.getState().isPlanModeEnabled(sessionId)
  requestMessages = prependTurnContextToLastUserMessage(requestMessages, {
    planMode: isPlanMode
  })
  const toolDefinitions = options?.toolDefinitions ?? []
  const toolNames = toolDefinitions.map((tool) => tool.name)
  const simpleRequestCacheShape = buildCacheShapeDebugInfo({
    systemPrompt: config.systemPrompt ?? '',
    tools: toolDefinitions,
    messages: requestMessages
  })
  const streamDeltaBuffer = createStreamDeltaBuffer(sessionId, assistantMsgId)
  const session = chatStore.sessions.find((item) => item.id === sessionId)
  const workspaceId = session?.workspaceId ?? useWorkspaceStore.getState().activeWorkspaceId
  // Capture project activation at submission time. The Main runtime receives a
  // stable allowlist for this run rather than consulting Renderer state later.
  const activeExtensionIds = useExtensionStore
    .getState()
    .getActiveExtensionIds(session?.projectId ?? null)
  const tsRuntimeModelSource = explicitTsRuntimeModelSource({
    sessionModelSource: session?.modelSource,
    providerId: config.providerId,
    modelId: config.model
  })
  const tsRuntimeEligibility =
    tsRuntimeModelSource &&
    (tsRuntimeModelSource.kind === 'local' || tsRuntimeModelSource.workspaceId === workspaceId)
      ? assessTsRuntimeTextEligibility({
          messages: requestMessages,
          provider: config,
          modelSource: tsRuntimeModelSource
        })
      : null
  const useTsRuntime =
    !!tsRuntimeEligibility?.eligible &&
    supportsTsRuntimeReadOnlyTools({
      toolNames,
      workingDirectory: session?.workingFolder
    }) &&
    (await isTsRuntimeAvailable().catch(() => false))
  const simpleEligibilityReason = tsRuntimeEligibility?.eligible
    ? null
    : (tsRuntimeEligibility?.reason ?? 'MODEL_SOURCE_NOT_MIGRATED')
  const simpleProviderOptionIssues =
    simpleEligibilityReason === 'PROVIDER_OPTIONS_NOT_MIGRATED'
      ? diagnoseTsRuntimeProviderOptions(config)
      : []
  log.info('[ChatActions] Simple chat TS runtime decision', {
    sessionId,
    assistantMsgId,
    providerId: config.providerId,
    providerBuiltinId: config.providerBuiltinId,
    model: config.model,
    providerType: config.type,
    useTsRuntime,
    toolNames,
    tsRuntimeEligibility: tsRuntimeEligibility?.eligible ? 'eligible' : simpleEligibilityReason,
    ...(simpleProviderOptionIssues.length
      ? { providerOptionIssues: simpleProviderOptionIssues }
      : {})
  })

  if (!useTsRuntime || !tsRuntimeEligibility?.eligible || !tsRuntimeModelSource) {
    if (
      simpleEligibilityReason === 'PROVIDER_OPTIONS_NOT_MIGRATED' &&
      simpleProviderOptionIssues.length > 0
    ) {
      throw new Error(
        `TS_RUNTIME_TEXT_REQUIRED: ${simpleEligibilityReason} (${simpleProviderOptionIssues.join(', ')})`
      )
    }
    throw new Error(
      simpleEligibilityReason
        ? `TS_RUNTIME_TEXT_REQUIRED: ${simpleEligibilityReason}`
        : 'TS_RUNTIME_TEXT_REQUIRED'
    )
  }

  setRequestTraceInfo(assistantMsgId, {
    executionPath: 'ts-runtime'
  })

  let runFailed = false
  try {
    let stream: AsyncIterable<AgentEvent | StreamEvent | TsRuntimeProjectedEvent>
    if (useTsRuntime && tsRuntimeEligibility?.eligible && tsRuntimeModelSource) {
      stream = streamTsRuntimeTextTurn({
        workspaceId,
        sessionId,
        ...(options?.conversationMode ? { conversationMode: options.conversationMode } : {}),
        ...(options?.businessTaskId ? { businessTaskId: options.businessTaskId } : {}),
        assistantMessageId: assistantMsgId,
        modelSource: tsRuntimeModelSource,
        prompt: tsRuntimeEligibility.prompt,
        ...(tsRuntimeEligibility.history.length ? { history: tsRuntimeEligibility.history } : {}),
        modelOptions: tsRuntimeEligibility.modelOptions,
        ...(session?.workingFolder?.trim()
          ? { workingDirectory: session.workingFolder.trim() }
          : {}),
        ...(session?.sshConnectionId ? { sshConnectionId: session.sshConnectionId } : {}),
        ...(activeExtensionIds.length ? { extensionIds: activeExtensionIds } : {}),
        ...(toolNames.length ? { toolNames } : {}),
        signal
      })
    } else {
      throw new Error('TS_RUNTIME_TEXT_REQUIRED')
    }

    let thinkingDone = false
    let hasThinkingDelta = false
    let lastRequestDebugInfo: RequestDebugInfo | undefined
    const persistedTsToolResults = new Map<
      string,
      { toolUseId: string; content: string; isError?: boolean }
    >()
    const flushPersistedChatToolResults = (): void => {
      if (persistedTsToolResults.size === 0) return
      const entries = [...persistedTsToolResults.values()]
      persistedTsToolResults.clear()
      addRuntimeMessage(sessionId, {
        id: nanoid(),
        role: 'user',
        content: entries.map((tr) => ({
          type: 'tool_result' as const,
          toolUseId: tr.toolUseId,
          content: tr.content,
          ...(tr.isError ? { isError: true } : {})
        })),
        createdAt: Date.now()
      })
    }
    for await (const event of stream) {
      if (signal.aborted) break

      if (event.type !== 'request_retry' && event.type !== 'request_debug') {
        clearRequestRetryState(sessionId)
      }

      switch (event.type) {
        case 'request_retry':
          applyRequestRetryState(sessionId, event)
          break
        case 'thinking_delta':
          hasThinkingDelta = true
          streamDeltaBuffer.pushThinking(event.thinking!)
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
          if (!thinkingDone) {
            const chunk = event.text ?? ''
            const closeThinkTagMatch = hasThinkingDelta ? chunk.match(/<\s*\/\s*think\s*>/i) : null
            const keepThinkingOpen = hasThinkingDelta && !closeThinkTagMatch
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
                thinkingDone = true
                completeRuntimeThinking(sessionId, assistantMsgId)
                if (afterClose) {
                  streamDeltaBuffer.pushText(afterClose)
                }
                break
              }
              thinkingDone = true
              streamDeltaBuffer.flushNow()
              completeRuntimeThinking(sessionId, assistantMsgId)
            }
          }
          streamDeltaBuffer.pushText(event.text!)
          break
        case 'image_generation_started':
          setGeneratingImageWithSync(assistantMsgId, true)
          break
        case 'image_generation_partial':
          if (event.imageBlock) {
            setGeneratingImageWithSync(assistantMsgId, true)
            setGeneratingImagePreviewWithSync(assistantMsgId, event.imageBlock)
          }
          break
        case 'image_generated':
          streamDeltaBuffer.flushNow()
          if (!thinkingDone) {
            thinkingDone = true
            completeRuntimeThinking(sessionId, assistantMsgId)
          }
          if (event.imageBlock) {
            appendRuntimeContentBlock(sessionId, assistantMsgId, event.imageBlock)
          }
          setGeneratingImagePreviewWithSync(assistantMsgId, null)
          setGeneratingImageWithSync(assistantMsgId, false)
          break
        case 'image_error':
          streamDeltaBuffer.flushNow()
          if (!thinkingDone) {
            thinkingDone = true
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
          setGeneratingImageWithSync(assistantMsgId, false)
          break
        case 'tool_use_generated':
          streamDeltaBuffer.flushNow()
          if (!thinkingDone) {
            thinkingDone = true
            completeRuntimeThinking(sessionId, assistantMsgId)
          }
          appendRuntimeToolUse(sessionId, assistantMsgId, {
            type: 'tool_use',
            id: event.toolUseBlock.id,
            name: event.toolUseBlock.name,
            input: event.toolUseBlock.input
          })
          if (isSessionForeground(sessionId)) {
            useAgentStore.getState().addToolCall(
              {
                id: event.toolUseBlock.id,
                name: event.toolUseBlock.name,
                input: event.toolUseBlock.input,
                status: 'running',
                requiresApproval: false,
                startedAt: Date.now()
              },
              sessionId
            )
          }
          break
        case 'tool_call_result': {
          refreshTsRuntimePlan(sessionId, event.toolCall.name, event.toolCall.status)
          if (isSessionForeground(sessionId)) {
            useAgentStore.getState().updateToolCall(
              event.toolCall.id,
              {
                status: event.toolCall.status,
                output: event.toolCall.output,
                error: event.toolCall.error,
                completedAt: event.toolCall.completedAt
              },
              sessionId
            )
          }
          if (event.toolCall.status === 'completed' || event.toolCall.status === 'error') {
            const serializedOutput =
              typeof event.toolCall.output === 'string'
                ? event.toolCall.output
                : event.toolCall.output !== undefined
                  ? JSON.stringify(event.toolCall.output)
                  : (event.toolCall.error ?? '')
            persistedTsToolResults.set(event.toolCall.id, {
              toolUseId: event.toolCall.id,
              content: serializedOutput,
              ...(event.toolCall.status === 'error' ? { isError: true } : {})
            })
            thinkingDone = false
            hasThinkingDelta = false
          }
          break
        }
        case 'runtime_interaction_requested':
          await resolveRuntimeInteraction(event, { sessionId })
          break
        case 'message_end': {
          streamDeltaBuffer.flushNow()
          flushPersistedChatToolResults()
          if (!thinkingDone) {
            thinkingDone = true
            completeRuntimeThinking(sessionId, assistantMsgId)
          }
          setGeneratingImageWithSync(assistantMsgId, false)
          if (event.usage) {
            const debugContextEstimate = shouldUseEstimatedContextTokens(lastRequestDebugInfo)
              ? estimateContextTokensFromDebugInfo(lastRequestDebugInfo)
              : null
            const contextTokensOverride = debugContextEstimate
              ? debugContextEstimate.tokenCount ||
                estimateContextTokensForRequest({
                  messages: requestMessages,
                  tools: toolDefinitions,
                  providerConfig: config
                })
              : 0
            const normalizedUsage = normalizeUsageWithEstimatedContext({
              usage: event.usage,
              contextLength: chatModelConfig?.contextLength
                ? resolveCompressionContextLength(chatModelConfig)
                : undefined,
              debugInfo: lastRequestDebugInfo,
              estimatedContextTokens: contextTokensOverride,
              preferEstimatedContextTokens: debugContextEstimate?.hadBase64Payload ?? false
            })
            if (lastRequestDebugInfo) {
              lastRequestDebugInfo = withCacheShapeDebugInfo(
                lastRequestDebugInfo,
                simpleRequestCacheShape,
                normalizedUsage
              )
              setLastDebugInfo(assistantMsgId, lastRequestDebugInfo)
              updateRuntimeMessage(sessionId, assistantMsgId, {
                debugInfo: lastRequestDebugInfo
              })
            }
            const messageUsage = event.timing
              ? {
                  ...normalizedUsage,
                  totalDurationMs: event.timing.totalMs,
                  requestTimings: [event.timing]
                }
              : normalizedUsage
            updateRuntimeMessage(sessionId, assistantMsgId, {
              usage: messageUsage,
              ...(event.providerResponseId ? { providerResponseId: event.providerResponseId } : {})
            })
            void recordUsageEvent({
              sessionId,
              messageId: assistantMsgId,
              sourceKind: 'chat',
              providerId: config.providerId,
              modelId: config.model,
              usage: normalizedUsage,
              timing: event.timing,
              debugInfo: lastRequestDebugInfo,
              providerResponseId: event.providerResponseId
            })
          }
          break
        }
        case 'request_debug': {
          streamDeltaBuffer.flushNow()
          if (event.debugInfo) {
            lastRequestDebugInfo = withCacheShapeDebugInfo(
              {
                ...event.debugInfo,
                providerId: config.providerId,
                providerBuiltinId: config.providerBuiltinId,
                model: config.model
              },
              simpleRequestCacheShape
            )
            setLastDebugInfo(assistantMsgId, {
              ...lastRequestDebugInfo
            })
            updateRuntimeMessage(sessionId, assistantMsgId, {
              debugInfo: lastRequestDebugInfo
            })
            if (shouldUseEstimatedContextTokens(lastRequestDebugInfo)) {
              const debugContextEstimate = estimateContextTokensFromDebugInfo(lastRequestDebugInfo)
              const provisionalUsage = buildStreamingContextUsage(
                debugContextEstimate.tokenCount ||
                  estimateContextTokensForRequest({
                    messages: requestMessages,
                    tools: [],
                    providerConfig: config
                  }),
                chatModelConfig?.contextLength
                  ? resolveCompressionContextLength(chatModelConfig)
                  : undefined
              )
              if (provisionalUsage) {
                updateRuntimeMessage(sessionId, assistantMsgId, { usage: provisionalUsage })
              }
            }
          }
          break
        }
        case 'error': {
          runFailed = true
          streamDeltaBuffer.flushNow()
          const errorMessage = event.error?.message ?? 'Unknown error'
          console.error('[Chat Error]', event.error)
          if (shouldSuppressTransientRuntimeError(errorMessage)) {
            break
          }
          toast.error(i18n.t('error.chatError', { ns: 'chat', defaultValue: 'Chat Error' }), {
            description: errorMessage
          })
          if (!isSessionForeground(sessionId)) {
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
          break
        }
      }
    }
  } catch (err) {
    runFailed = true
    streamDeltaBuffer.flushNow()
    if (!signal.aborted) {
      const errMsg = err instanceof Error ? err.message : String(err)
      console.error('[Chat Exception]', err)
      if (!shouldSuppressTransientRuntimeError(errMsg)) {
        toast.error('Chat failed', { description: errMsg })
        if (!isSessionForeground(sessionId)) {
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
  } finally {
    streamDeltaBuffer.flushNow()
    streamDeltaBuffer.dispose()
    setGeneratingImageWithSync(assistantMsgId, false)
    setStreamingMessageIdWithSync(sessionId, null)
  }
  return signal.aborted ? 'canceled' : runFailed ? 'failed' : 'completed'
}
