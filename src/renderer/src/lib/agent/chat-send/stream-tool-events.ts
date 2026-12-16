import {
  hasImmediatePendingSessionMessage,
  hasPendingSessionMessages,
  isPendingSessionDispatchPaused
} from '@renderer/hooks/use-pending-session-queue'
import type { LiveToolInputThrottle, StreamDeltaBuffer } from '@renderer/hooks/use-run-stream'
import { resolveRuntimeInteraction } from '@renderer/hooks/use-runtime-approval'
import {
  NATIVE_GOAL_TOOL_NAMES,
  PERSISTED_TASK_TOOL_NAMES,
  reconcileIterationToolResults,
  reconcileSubAgentCompletionFromTaskToolCall,
  refreshTsRuntimePlan
} from '@renderer/lib/agent/chat-turn-control'
import { getSessionAbortController } from '@renderer/lib/agent/session-run-lifecycle'
import {
  addRuntimeMessage,
  appendRuntimeToolUse,
  completeRuntimeThinking,
  isSessionForeground,
  updateRuntimeToolUseInput
} from '@renderer/lib/agent/session-runtime-router'
import type { AgentEvent, ToolCallState } from '@renderer/lib/agent/types'
import type { UnifiedMessage } from '@renderer/lib/api/types'
import type { TsRuntimeInteractionEvent } from '@renderer/lib/ipc/ts-runtime-projection'
import { summarizeToolInputForHistory } from '@renderer/lib/tools/tool-input-sanitizer'
import { useAgentStore } from '@renderer/stores/agent-store'
import { useChatStore } from '@renderer/stores/chat-store'
import { useGoalStore } from '@renderer/stores/goal-store'
import { useRuntimeProjectionStore } from '@renderer/stores/runtime-projection-store'
import { useSettingsStore } from '@renderer/stores/settings-store'
import { useTaskStore } from '@renderer/stores/task-store'
import { useTeamStore } from '@renderer/stores/team-store'
import { nanoid } from 'nanoid'
import { createLogger } from '../../../../../shared/logger'

const log = createLogger('StreamToolEvents')

export interface PersistedTsToolResultEntry {
  toolUseId: string
  content: string
  isError?: boolean
}

export interface ToolStreamState {
  thinkingDone: boolean
  hasThinkingDelta: boolean
  runUsedTools: boolean
  runToolCalls: Map<string, ToolCallState>
  liveToolNames: Map<string, string>
  persistedTsToolResults: Map<string, PersistedTsToolResultEntry>
}

export interface ToolStreamContext {
  sessionId: string
  assistantMsgId: string
  useTsAgent: boolean
  streamDeltaBuffer: StreamDeltaBuffer
  liveToolInput: LiveToolInputThrottle
}

export function createToolStreamState(): ToolStreamState {
  return {
    thinkingDone: false,
    hasThinkingDelta: false,
    runUsedTools: false,
    runToolCalls: new Map<string, ToolCallState>(),
    liveToolNames: new Map<string, string>(),
    persistedTsToolResults: new Map<string, PersistedTsToolResultEntry>()
  }
}

export function flushPersistedTsToolResults(
  ctx: Pick<ToolStreamContext, 'sessionId' | 'useTsAgent'>,
  state: ToolStreamState
): void {
  if (!ctx.useTsAgent || state.persistedTsToolResults.size === 0) return
  const entries = [...state.persistedTsToolResults.values()]
  state.persistedTsToolResults.clear()
  reconcileIterationToolResults(ctx.sessionId, entries)
  addRuntimeMessage(ctx.sessionId, {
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

/**
 * Handles tool streaming, tool execution lifecycle, runtime interactions, and
 * iteration boundary events. Returns `true` if the event was handled.
 */
export async function handleToolStreamEvent(
  event: AgentEvent | TsRuntimeInteractionEvent,
  ctx: ToolStreamContext,
  state: ToolStreamState
): Promise<boolean> {
  const { sessionId, assistantMsgId, useTsAgent, streamDeltaBuffer, liveToolInput } = ctx
  const { summarizeImmediate: summarizeImmediateLiveToolInput } = liveToolInput

  switch (event.type) {
    case 'tool_use_streaming_start':
      useRuntimeProjectionStore.getState().setPhase(sessionId, 'executing')
      state.liveToolNames.set(event.toolCallId, event.toolName)
      // Preserve stream order: flush any pending thinking/text before inserting tool block.
      streamDeltaBuffer.flushNow()
      if (!state.thinkingDone) {
        state.thinkingDone = true
        completeRuntimeThinking(sessionId, assistantMsgId)
      }
      // Immediately show tool card with name while args are still streaming
      appendRuntimeToolUse(sessionId, assistantMsgId, {
        type: 'tool_use',
        id: event.toolCallId,
        name: event.toolName,
        input: {},
        ...(event.toolCallExtraContent ? { extraContent: event.toolCallExtraContent } : {})
      })
      if (isSessionForeground(sessionId)) {
        useAgentStore.getState().addToolCall(
          {
            id: event.toolCallId,
            name: event.toolName,
            input: {},
            status: 'streaming',
            requiresApproval: false,
            ...(event.toolCallExtraContent ? { extraContent: event.toolCallExtraContent } : {})
          },
          sessionId
        )
      }
      return true

    case 'tool_use_args_delta': {
      // Real-time partial args update via partial-json parsing
      const toolName = state.liveToolNames.get(event.toolCallId) ?? ''
      liveToolInput.scheduleUpdate(event.toolCallId, event.partialInput, toolName)
      return true
    }

    case 'tool_use_generated': {
      useRuntimeProjectionStore.getState().setPhase(sessionId, 'executing')
      state.runUsedTools = true
      state.runToolCalls.set(event.toolUseBlock.id, {
        id: event.toolUseBlock.id,
        name: event.toolUseBlock.name,
        input: event.toolUseBlock.input,
        status: 'running',
        requiresApproval: false,
        startedAt: Date.now()
      })
      state.liveToolNames.set(event.toolUseBlock.id, event.toolUseBlock.name)
      if (event.toolUseBlock.name === 'Write') {
        log.info('[WriteTrace] tool_use_generated', {
          sessionId,
          assistantMsgId,
          toolUseId: event.toolUseBlock.id,
          inputKeys: Object.keys(event.toolUseBlock.input ?? {}),
          hasContent: typeof event.toolUseBlock.input?.content === 'string',
          hasPreview: typeof event.toolUseBlock.input?.content_preview === 'string'
        })
      }
      // Some providers emit only tool_use_generated without a prior tool_use_streaming_start.
      // Ensure the assistant message has a visible tool block so later results can attach to it.
      const isFg = isSessionForeground(sessionId)
      const alreadyTracked =
        isFg &&
        [
          ...useAgentStore.getState().executedToolCalls,
          ...useAgentStore.getState().pendingToolCalls,
          ...(useAgentStore.getState().sessionToolCallsCache[sessionId]?.executed ?? []),
          ...(useAgentStore.getState().sessionToolCallsCache[sessionId]?.pending ?? [])
        ].some((tc) => tc.id === event.toolUseBlock.id)
      if (!alreadyTracked) {
        streamDeltaBuffer.flushNow()
        if (!state.thinkingDone) {
          state.thinkingDone = true
          completeRuntimeThinking(sessionId, assistantMsgId)
        }
        appendRuntimeToolUse(sessionId, assistantMsgId, {
          type: 'tool_use',
          id: event.toolUseBlock.id,
          name: event.toolUseBlock.name,
          input: summarizeImmediateLiveToolInput(
            event.toolUseBlock.id,
            event.toolUseBlock.name,
            event.toolUseBlock.input
          ),
          ...(event.toolUseBlock.extraContent
            ? { extraContent: event.toolUseBlock.extraContent }
            : {})
        })
        if (isFg) {
          useAgentStore.getState().addToolCall(
            {
              id: event.toolUseBlock.id,
              name: event.toolUseBlock.name,
              input: summarizeImmediateLiveToolInput(
                event.toolUseBlock.id,
                event.toolUseBlock.name,
                event.toolUseBlock.input
              ),
              status: 'running',
              requiresApproval: false,
              ...(event.toolUseBlock.extraContent
                ? { extraContent: event.toolUseBlock.extraContent }
                : {}),
              startedAt: Date.now()
            },
            sessionId
          )
        }
      }
      // Args fully streamed — keep live cards compact until execution finishes.
      liveToolInput.clearPending(event.toolUseBlock.id)
      const liveCardInput = liveToolInput.summarizeImmediate(
        event.toolUseBlock.id,
        event.toolUseBlock.name,
        event.toolUseBlock.input
      )
      streamDeltaBuffer.setToolInput(event.toolUseBlock.id, liveCardInput)
      streamDeltaBuffer.flushNow()
      if (isSessionForeground(sessionId)) {
        useAgentStore.getState().updateToolCall(
          event.toolUseBlock.id,
          {
            input: liveCardInput,
            ...(event.toolUseBlock.extraContent
              ? { extraContent: event.toolUseBlock.extraContent }
              : {})
          },
          sessionId
        )
      }
      return true
    }

    case 'tool_call_start':
      useRuntimeProjectionStore.getState().setPhase(sessionId, 'executing')
      state.runUsedTools = true
      state.runToolCalls.set(event.toolCall.id, event.toolCall)
      state.liveToolNames.set(event.toolCall.id, event.toolCall.name)
      if (isSessionForeground(sessionId)) {
        useAgentStore.getState().addToolCall(
          {
            ...event.toolCall,
            input: summarizeImmediateLiveToolInput(
              event.toolCall.id,
              event.toolCall.name,
              event.toolCall.input
            )
          },
          sessionId
        )
      }
      return true

    case 'tool_call_update':
      useRuntimeProjectionStore.getState().setPhase(sessionId, 'executing')
      state.runUsedTools = true
      state.runToolCalls.set(event.toolCall.id, event.toolCall)
      state.liveToolNames.set(event.toolCall.id, event.toolCall.name)
      if (isSessionForeground(sessionId)) {
        useAgentStore.getState().updateToolCall(
          event.toolCall.id,
          {
            input: summarizeImmediateLiveToolInput(
              event.toolCall.id,
              event.toolCall.name,
              event.toolCall.input
            ),
            status: event.toolCall.status,
            output: event.toolCall.output,
            error: event.toolCall.error,
            startedAt: event.toolCall.startedAt
          },
          sessionId
        )
      }
      return true

    case 'tool_call_approval_needed': {
      useRuntimeProjectionStore.getState().setPhase(sessionId, 'waiting_user')
      state.runUsedTools = true
      state.runToolCalls.set(event.toolCall.id, event.toolCall)
      state.liveToolNames.set(event.toolCall.id, event.toolCall.name)
      // Skip adding to pendingToolCalls when auto-approve is active —
      // the callback will return true immediately, so no dialog needed.
      const willAutoApprove =
        useSettingsStore.getState().autoApprove ||
        useAgentStore.getState().approvedToolNames.includes(event.toolCall.name)
      if (!willAutoApprove) {
        useAgentStore.getState().addToolCall(
          {
            ...event.toolCall,
            input: summarizeImmediateLiveToolInput(
              event.toolCall.id,
              event.toolCall.name,
              event.toolCall.input
            )
          },
          sessionId
        )
      }
      return true
    }

    case 'runtime_interaction_requested':
      // Every interaction kind must be answered, otherwise the run
      // stays blocked in `waiting_interaction` forever.
      await resolveRuntimeInteraction(event, {
        sessionId,
        onApprovalPending: () => {
          useRuntimeProjectionStore.getState().setPhase(sessionId, 'waiting_user')
          state.runUsedTools = true
        }
      })
      return true

    case 'tool_call_result': {
      useRuntimeProjectionStore.getState().setPhase(sessionId, 'executing')
      state.runUsedTools = true
      state.runToolCalls.set(event.toolCall.id, event.toolCall)
      state.liveToolNames.set(event.toolCall.id, event.toolCall.name)
      refreshTsRuntimePlan(sessionId, event.toolCall.name, event.toolCall.status)
      liveToolInput.clearPending(event.toolCall.id)
      if (event.toolCall.name === 'Write') {
        log.info('[WriteTrace] tool_call_result', {
          sessionId,
          assistantMsgId,
          toolUseId: event.toolCall.id,
          status: event.toolCall.status,
          inputKeys: Object.keys(event.toolCall.input ?? {}),
          hasOutput: event.toolCall.output !== undefined,
          error: event.toolCall.error
        })
      }
      const settledInput =
        event.toolCall.status === 'completed' || event.toolCall.status === 'error'
          ? summarizeToolInputForHistory(event.toolCall.name, event.toolCall.input)
          : undefined
      if (settledInput) {
        updateRuntimeToolUseInput(sessionId, assistantMsgId, event.toolCall.id, settledInput)
      }
      if (isSessionForeground(sessionId)) {
        useAgentStore.getState().updateToolCall(
          event.toolCall.id,
          {
            ...(settledInput ? { input: settledInput } : {}),
            status: event.toolCall.status,
            output: event.toolCall.output,
            error: event.toolCall.error,
            completedAt: event.toolCall.completedAt
          },
          sessionId
        )
        if (event.toolCall.status === 'completed' || event.toolCall.status === 'error') {
          reconcileSubAgentCompletionFromTaskToolCall(sessionId, event.toolCall)
        }
        if (
          event.toolCall.status === 'completed' &&
          (event.toolCall.name === 'Write' || event.toolCall.name === 'Edit')
        ) {
          void useAgentStore.getState().refreshRunChanges(assistantMsgId, {
            sessionId
          })
        }
      }
      if (
        event.toolCall.status === 'completed' &&
        PERSISTED_TASK_TOOL_NAMES.has(event.toolCall.name) &&
        !useTeamStore.getState().activeTeam &&
        isSessionForeground(sessionId)
      ) {
        void useTaskStore.getState().loadTasksForSession(sessionId)
        useChatStore.getState().clearSessionPromptSnapshot(sessionId)
      }
      if (
        event.toolCall.status === 'completed' &&
        NATIVE_GOAL_TOOL_NAMES.has(event.toolCall.name)
      ) {
        void useGoalStore.getState().loadGoalForSession(sessionId, true)
        void useGoalStore.getState().loadGoalEventsForSession(sessionId, {
          force: true
        })
      }
      if (event.toolCall.status === 'completed' || event.toolCall.status === 'error') {
        state.liveToolNames.delete(event.toolCall.id)
        if (useTsAgent) {
          state.thinkingDone = false
          state.hasThinkingDelta = false
          const serializedOutput =
            typeof event.toolCall.output === 'string'
              ? event.toolCall.output
              : event.toolCall.output !== undefined
                ? JSON.stringify(event.toolCall.output)
                : (event.toolCall.error ?? '')
          state.persistedTsToolResults.set(event.toolCall.id, {
            toolUseId: event.toolCall.id,
            content: serializedOutput,
            ...(event.toolCall.status === 'error' ? { isError: true } : {})
          })
        }
      }
      return true
    }

    case 'iteration_end': {
      if (
        event.toolResults?.some((tr) => {
          const toolCall = useAgentStore
            .getState()
            .executedToolCalls.find((tc) => tc.id === tr.toolUseId)
          return toolCall?.name === 'Write'
        })
      ) {
        log.info('[WriteTrace] iteration_end_tool_results', {
          sessionId,
          assistantMsgId,
          toolResults: event.toolResults.map((tr) => ({
            toolUseId: tr.toolUseId,
            isError: tr.isError,
            contentType:
              typeof tr.content === 'string'
                ? 'string'
                : Array.isArray(tr.content)
                  ? 'blocks'
                  : typeof tr.content
          }))
        })
      }
      streamDeltaBuffer.flushNow()
      // Reset so the next iteration's thinking block gets properly completed
      state.thinkingDone = false
      // When an iteration ends with tool results, append tool_result user message.
      // The next iteration's text/tool_use will continue appending to the same assistant message.
      if (event.toolResults && event.toolResults.length > 0) {
        reconcileIterationToolResults(sessionId, event.toolResults)
        const toolResultMsg: UnifiedMessage = {
          id: nanoid(),
          role: 'user',
          content: event.toolResults.map((tr) => ({
            type: 'tool_result' as const,
            toolUseId: tr.toolUseId,
            content: tr.content,
            isError: tr.isError
          })),
          createdAt: Date.now()
        }
        addRuntimeMessage(sessionId, toolResultMsg)
      }
      if (hasPendingSessionMessages(sessionId)) {
        if (isPendingSessionDispatchPaused(sessionId)) {
          log.info(
            `[ChatActions] Queued message detected at iteration_end, but dispatch is paused for session ${sessionId}`
          )
        } else if (hasImmediatePendingSessionMessage(sessionId)) {
          log.info(
            `[ChatActions] Promoted queued message detected at iteration_end, interrupting current run at the turn boundary for session ${sessionId}`
          )
          queueMicrotask(() => {
            const activeAbortController = getSessionAbortController(sessionId)
            if (activeAbortController && !activeAbortController.signal.aborted) {
              activeAbortController.abort()
            }
          })
        } else {
          log.info(
            `[ChatActions] Queued message detected at iteration_end; waiting for current run to finish for session ${sessionId}`
          )
        }
      }
      return true
    }

    default:
      return false
  }
}
