import type {
  ContentBlock,
  ThinkingBlock,
  ToolUseBlock,
  UnifiedMessage
} from '../../lib/api/types'
import { mergeUsageSnapshot } from '../../lib/agent/usage-merge'
import { summarizeToolInputForHistory } from '../../lib/tools/tool-input-sanitizer'
import { useAgentStore } from '../agent-store'
import { useBackgroundSessionStore } from '../background-session-store'
import { usePlanStore } from '../plan-store'
import { useTaskStore } from '../task-store'
import {
  bumpMessageRevision,
  getSessionByIdFromState,
  stripThinkTagMarkers,
  syncSessionsById
} from './chat-session-index'
import {
  _activeStreamingMessageIds,
  _deferredMessageAdds,
  _sessionMessageWriteQueue,
  _streamingBackfillBlockedSessionIds,
  _streamingDirtyMessageIds,
  backfillStreamingMessage,
  bumpMessageWriteGeneration,
  clearDeferredMessageAddById,
  clearDeferredMessageAdds,
  clearPendingMessageFlushes,
  dbAddMessage,
  dbAddMessageBatch,
  dbDeleteMessage,
  dbFlushMessage,
  dbFlushMessageImmediate,
  dbTruncateMessagesFrom,
  dbUpdateSession,
  dbUpsertMessage,
  discardPendingStreamDeltasForMessage,
  enqueueSessionMessageWrite,
  enqueueStreamDelta,
  flushDeferredMessageAdds,
  flushPendingStreamDeltasForMessage,
  flushStreamingMessageIfDirty,
  logWidgetTrace,
  persistSessionMessageReplacement,
  resolveMessageSortOrder,
  scheduleDeferredSessionMaintenance,
  startStreamingPeriodicFlush,
  stopStreamingPeriodicFlush
} from './chat-persistence-runtime'
import {
  INITIAL_SESSION_DISPLAY_PAGE_SIZE,
  MESSAGE_WINDOW_MAX_SIZE,
  MESSAGE_WINDOW_TAIL_PRESERVE,
  getMessageWindowPreserveMode,
  releaseDormantSessionMemory,
  stripTrailingAssistantAgentErrors,
  trimSessionMessageWindow
} from './chat-request-context'
import type { ChatStore, ChatStoreGet, ChatStoreSet } from './chat-types'

type ChatStreamingSlice = Pick<
  ChatStore,
  | 'removeLastAssistantMessage'
  | 'removeLastUserMessage'
  | 'truncateMessagesFrom'
  | 'replaceSessionMessages'
  | 'replaceSessionMessagesPersisted'
  | 'sanitizeToolErrorsForResend'
  | 'stripOldSystemReminders'
  | 'addMessage'
  | 'beginUserTurn'
  | 'updateMessage'
  | 'removeMessageById'
  | 'appendTextDelta'
  | 'appendThinkingDelta'
  | 'setThinkingEncryptedContent'
  | 'completeThinking'
  | 'appendToolUse'
  | 'updateToolUseInput'
  | 'appendContentBlock'
  | 'applyBackgroundSnapshot'
  | 'setStreamingMessageId'
  | 'setGeneratingImage'
  | 'setGeneratingImagePreview'
  | 'getActiveSession'
  | 'getLatestSessionByPlanId'
  | 'getSessionMessages'
  | 'recoverFromRendererOom'
  | 'releaseDormantSessions'
  | 'trimResidentMessageWindows'
  | 'scheduleSessionMaintenance'
>

export function createChatStreamingSlice(
  set: ChatStoreSet,
  get: ChatStoreGet
): ChatStreamingSlice {
  return {
    removeLastAssistantMessage: (sessionId) => {
      const session = get().sessions.find((s) => s.id === sessionId)
      if (!session || session.messages.length === 0) return false
      // Find the last assistant message, skipping trailing tool_result-only user messages
      let assistantIdx = -1
      for (let i = session.messages.length - 1; i >= 0; i--) {
        const m = session.messages[i]
        if (m.role === 'assistant') {
          assistantIdx = i
          break
        }
        // Skip tool_result-only user messages (they are API-level, not real user input)
        if (
          m.role === 'user' &&
          Array.isArray(m.content) &&
          m.content.every((b) => b.type === 'tool_result')
        )
          continue
        break // hit a real user message or something else — stop
      }
      if (assistantIdx < 0) return false
      const deletedMessageIds = session.messages.slice(assistantIdx).map((message) => message.id)
      // Truncate from the assistant message onward (removes it + trailing tool_result messages)
      set((state) => {
        const s = state.sessions.find((s) => s.id === sessionId)
        if (s) {
          s.messages.splice(assistantIdx)
          s.messageCount = s.messages.length
          s.loadedRangeStart = 0
          s.loadedRangeEnd = s.messages.length
          s.lastKnownMessageCount = s.messages.length
        }
      })
      const newLen = get().sessions.find((s) => s.id === sessionId)?.messages.length ?? 0
      clearPendingMessageFlushes(deletedMessageIds)
      clearDeferredMessageAdds(sessionId, newLen)
      for (const messageId of deletedMessageIds) {
        _streamingDirtyMessageIds.delete(messageId)
      }
      dbTruncateMessagesFrom(sessionId, newLen)
      return true
    },

    removeLastUserMessage: (sessionId) => {
      const session = get().sessions.find((s) => s.id === sessionId)
      if (!session || session.messages.length === 0) return
      const lastMsg = session.messages[session.messages.length - 1]
      if (lastMsg.role !== 'user') return
      const deletedMessageIds = [lastMsg.id]
      set((state) => {
        const s = state.sessions.find((s) => s.id === sessionId)
        if (s && s.messages.length > 0 && s.messages[s.messages.length - 1].role === 'user') {
          s.messages.pop()
          s.messageCount = s.messages.length
          s.loadedRangeStart = 0
          s.loadedRangeEnd = s.messages.length
          s.lastKnownMessageCount = s.messages.length
        }
      })
      const newLen = get().sessions.find((s) => s.id === sessionId)?.messages.length ?? 0
      clearPendingMessageFlushes(deletedMessageIds)
      clearDeferredMessageAdds(sessionId, newLen)
      for (const messageId of deletedMessageIds) {
        _streamingDirtyMessageIds.delete(messageId)
      }
      dbTruncateMessagesFrom(sessionId, newLen)
    },

    truncateMessagesFrom: (sessionId, fromIndex) => {
      const deletedMessageIds =
        get()
          .sessions.find((s) => s.id === sessionId)
          ?.messages.slice(Math.max(0, fromIndex))
          .map((message) => message.id) ?? []
      set((state) => {
        const session = state.sessions.find((s) => s.id === sessionId)
        if (session && fromIndex >= 0 && fromIndex < session.messages.length) {
          session.messages.splice(fromIndex)
          session.messageCount = session.messages.length
          session.loadedRangeStart = 0
          session.loadedRangeEnd = session.messages.length
          session.lastKnownMessageCount = session.messages.length
          session.updatedAt = Date.now()
        }
      })
      clearPendingMessageFlushes(deletedMessageIds)
      clearDeferredMessageAdds(sessionId, fromIndex)
      for (const messageId of deletedMessageIds) {
        _streamingDirtyMessageIds.delete(messageId)
      }
      dbTruncateMessagesFrom(sessionId, fromIndex)
      dbUpdateSession(sessionId, { updatedAt: Date.now() })
    },

    replaceSessionMessages: (sessionId, messages, alreadyPersisted = false) => {
      const now = Date.now()
      const previousMessageIds =
        get()
          .sessions.find((s) => s.id === sessionId)
          ?.messages.map((message) => message.id) ?? []
      const revisedMessages = messages.map((message) => ({
        ...message,
        _revision: (message._revision ?? 0) + 1
      }))
      set((state) => {
        const session = state.sessions.find((s) => s.id === sessionId)
        if (session) {
          session.messages = revisedMessages
          session.messageCount = revisedMessages.length
          session.messagesLoaded = true
          session.loadedRangeStart = 0
          session.loadedRangeEnd = revisedMessages.length
          session.lastKnownMessageCount = revisedMessages.length
          session.updatedAt = now
        }
      })
      // Clear deferred writes for this session — the full replacement covers everything.
      bumpMessageWriteGeneration(sessionId)
      clearDeferredMessageAdds(sessionId)
      const replacedMessageIds = [
        ...new Set([...previousMessageIds, ...revisedMessages.map((message) => message.id)])
      ]
      clearPendingMessageFlushes(replacedMessageIds)
      for (const messageId of replacedMessageIds) {
        _streamingDirtyMessageIds.delete(messageId)
      }
      const streamingMsgId = get().streamingMessages[sessionId]
      if (streamingMsgId) {
        _streamingDirtyMessageIds.delete(streamingMsgId)
      }
      if (!alreadyPersisted) {
        enqueueSessionMessageWrite(sessionId, () =>
          persistSessionMessageReplacement(sessionId, revisedMessages)
        )
      }
      dbUpdateSession(sessionId, { updatedAt: now })
    },

    replaceSessionMessagesPersisted: async (sessionId, messages) => {
      const initialSession = get().sessions.find((session) => session.id === sessionId)
      if (!initialSession) return false
      const initialMessages = initialSession.messages
      let persisted = false

      await _sessionMessageWriteQueue.enqueueStrict(sessionId, async () => {
        const beforeWrite = get().sessions.find((session) => session.id === sessionId)
        if (!beforeWrite || beforeWrite.messages !== initialMessages) {
          return
        }
        await persistSessionMessageReplacement(sessionId, messages)
        const afterWrite = get().sessions.find((session) => session.id === sessionId)
        if (!afterWrite || afterWrite.messages !== initialMessages) {
          if (afterWrite) {
            await persistSessionMessageReplacement(sessionId, afterWrite.messages)
          }
          return
        }
        get().replaceSessionMessages(sessionId, messages, true)
        persisted = true
      })

      return persisted
    },

    sanitizeToolErrorsForResend: (sessionId) => {
      const session = get().sessions.find((s) => s.id === sessionId)
      if (!session || session.messages.length === 0) return
      const trimmed = stripTrailingAssistantAgentErrors(session.messages)
      if (!trimmed.changed) return
      get().replaceSessionMessages(sessionId, trimmed.messages)
    },

    stripOldSystemReminders: (sessionId) => {
      const changedMsgIds = new Set<string>()
      set((state) => {
        const session = state.sessions.find((s) => s.id === sessionId)
        if (!session || session.messages.length === 0) return

        let changed = false
        for (const msg of session.messages) {
          if (msg.role !== 'user') continue
          if (typeof msg.content === 'string') continue
          if (!Array.isArray(msg.content)) continue

          // Filter out system-reminder blocks from user messages
          const filtered = msg.content.filter((block) => {
            if (block.type === 'text' && typeof block.text === 'string') {
              return !/^<system-remind(?:er)?>/i.test(block.text.trim())
            }
            return true
          })

          if (filtered.length !== msg.content.length) {
            msg.content = filtered
            changed = true
            changedMsgIds.add(msg.id)
          }
        }

        if (changed) {
          session.updatedAt = Date.now()
        }
      })

      // Persist changes to DB
      const session = get().sessions.find((s) => s.id === sessionId)
      if (session && session.messages.length > 0) {
        const changedMsgs = session.messages.filter((m) => changedMsgIds.has(m.id))
        for (const msg of changedMsgs) {
          dbUpsertMessage(
            sessionId,
            msg,
            resolveMessageSortOrder(session, msg.id),
            undefined,
            'strip-reminders'
          )
        }
        if (changedMsgs.length > 0) {
          dbUpdateSession(sessionId, { updatedAt: session.updatedAt })
        }
      }
    },

    addMessage: (sessionId, msg) => {
      let sortOrder = 0
      let shouldPersist = false
      set((state) => {
        const session = getSessionByIdFromState(state, sessionId)
        if (!session) return
        shouldPersist = true
        sortOrder = session.messageCount
        if (!session.messagesLoaded) {
          session.messagesLoaded = true
          session.messages = []
          session.loadedRangeStart = session.messageCount
          session.loadedRangeEnd = session.messageCount
        }
        msg._revision = (msg._revision ?? 0) + 1
        session.messages.push(msg)
        session.messageCount += 1
        session.loadedRangeEnd = session.messageCount
        session.lastKnownMessageCount = session.messageCount
        trimSessionMessageWindow(session)
        session.updatedAt = Date.now()
        releaseDormantSessionMemory(state)
      })
      if (!shouldPersist) return
      if (get().streamingMessages[sessionId]) {
        // Streaming turns can create many tool-result messages in quick bursts.
        // Batch them with the other deferred adds and flush at periodic checkpoints
        // or at stream finalization, instead of upserting on every tool result.
        _deferredMessageAdds.push({ sessionId, msg, sortOrder })
        return
      }
      dbAddMessage(sessionId, msg, sortOrder)
      dbUpdateSession(sessionId, { updatedAt: Date.now() })
    },

    beginUserTurn: (sessionId, userMsg, assistantMsg, streamingMessageId) => {
      let userSortOrder = 0
      let assistantSortOrder = 0
      let shouldPersistUser = false
      let shouldPersistAssistant = false
      set((state) => {
        const session = getSessionByIdFromState(state, sessionId)
        if (!session) return
        if (!session.messagesLoaded) {
          session.messagesLoaded = true
          session.messages = []
          session.loadedRangeStart = session.messageCount
          session.loadedRangeEnd = session.messageCount
        }
        if (userMsg) {
          shouldPersistUser = true
          userSortOrder = session.messageCount
          userMsg._revision = (userMsg._revision ?? 0) + 1
          session.messages.push(userMsg)
          session.messageCount += 1
        }
        if (assistantMsg) {
          shouldPersistAssistant = true
          assistantSortOrder = session.messageCount
          assistantMsg._revision = (assistantMsg._revision ?? 0) + 1
          session.messages.push(assistantMsg)
          session.messageCount += 1
        }
        session.loadedRangeEnd = session.messageCount
        session.lastKnownMessageCount = session.messageCount
        trimSessionMessageWindow(session)
        session.updatedAt = Date.now()

        if (streamingMessageId !== null) {
          _streamingBackfillBlockedSessionIds.delete(sessionId)
          state.streamingMessages[sessionId] = streamingMessageId
          if (sessionId === state.activeSessionId) {
            state.streamingMessageId = streamingMessageId
          }
        }

        releaseDormantSessionMemory(state)
      })
      if (streamingMessageId !== null) {
        _activeStreamingMessageIds.add(streamingMessageId)
        startStreamingPeriodicFlush(sessionId, streamingMessageId, get)
      }
      const now = Date.now()
      const batch: Array<{ msg: UnifiedMessage; sortOrder: number }> = []
      if (shouldPersistUser && userMsg) batch.push({ msg: userMsg, sortOrder: userSortOrder })
      if (shouldPersistAssistant && assistantMsg)
        batch.push({ msg: assistantMsg, sortOrder: assistantSortOrder })
      if (batch.length > 0) {
        dbAddMessageBatch(sessionId, batch)
        dbUpdateSession(sessionId, { updatedAt: now })
      }
    },

    updateMessage: (sessionId, msgId, patch) => {
      set((state) => {
        const session = getSessionByIdFromState(state, sessionId)
        if (!session) return
        const msg = session.messages.find((m) => m.id === msgId)
        if (msg) {
          const { usage, ...messagePatch } = patch
          Object.assign(msg, messagePatch)
          if (usage) {
            msg.usage = mergeUsageSnapshot(msg.usage, usage)
          }
          bumpMessageRevision(msg)
        }
      })
      if (_activeStreamingMessageIds.has(msgId)) {
        _streamingDirtyMessageIds.add(msgId)
        return
      }
      const session = getSessionByIdFromState(get(), sessionId)
      const msg = session?.messages.find((m) => m.id === msgId)
      if (msg)
        dbUpsertMessage(
          sessionId,
          msg,
          resolveMessageSortOrder(session, msgId),
          undefined,
          'message-update'
        )
    },

    removeMessageById: (sessionId, msgId) => {
      let removed = false
      let wasStreamingMessage = false
      const now = Date.now()
      set((state) => {
        const session = getSessionByIdFromState(state, sessionId)
        if (!session) return
        const index = session.messages.findIndex((message) => message.id === msgId)
        if (index < 0) return

        removed = true
        wasStreamingMessage = state.streamingMessages[sessionId] === msgId
        session.messages.splice(index, 1)
        session.messageCount = Math.max(0, session.messageCount - 1)
        if (session.messageCount === 0) {
          session.messagesLoaded = true
          session.loadedRangeStart = 0
          session.loadedRangeEnd = 0
          session.lastKnownMessageCount = 0
        } else {
          session.loadedRangeEnd = Math.max(session.loadedRangeStart, session.loadedRangeEnd - 1)
          session.lastKnownMessageCount = session.messageCount
        }
        session.updatedAt = now

        if (wasStreamingMessage) {
          _streamingBackfillBlockedSessionIds.add(sessionId)
          delete state.streamingMessages[sessionId]
          if (sessionId === state.activeSessionId) {
            state.streamingMessageId = null
          }
        }
        releaseDormantSessionMemory(state)
      })

      if (!removed) return false

      clearPendingMessageFlushes([msgId])
      clearDeferredMessageAddById(sessionId, msgId)
      discardPendingStreamDeltasForMessage(sessionId, msgId)
      _streamingDirtyMessageIds.delete(msgId)
      _activeStreamingMessageIds.delete(msgId)
      if (wasStreamingMessage) stopStreamingPeriodicFlush(sessionId)
      dbDeleteMessage(sessionId, msgId)
      dbUpdateSession(sessionId, { updatedAt: now })
      return true
    },

    appendTextDelta: (sessionId, msgId, text) => {
      enqueueStreamDelta({ kind: 'text', sessionId, msgId, text })
    },

    appendThinkingDelta: (sessionId, msgId, thinking) => {
      const cleanedThinking = stripThinkTagMarkers(thinking)
      if (!cleanedThinking) return
      enqueueStreamDelta({ kind: 'thinking', sessionId, msgId, thinking: cleanedThinking })
    },

    setThinkingEncryptedContent: (sessionId, msgId, encryptedContent, provider) => {
      if (!encryptedContent) return

      set((state) => {
        const session = getSessionByIdFromState(state, sessionId)
        if (!session) return
        const msg = session.messages.find((m) => m.id === msgId)
        if (!msg) return
        backfillStreamingMessage(state, sessionId, msgId)
        bumpMessageRevision(msg)

        const now = Date.now()
        if (typeof msg.content === 'string') {
          const existingText = msg.content
          msg.content = [
            {
              type: 'thinking',
              thinking: '',
              encryptedContent,
              encryptedContentProvider: provider,
              startedAt: now
            },
            ...(existingText ? [{ type: 'text' as const, text: existingText }] : [])
          ]
          return
        }

        const blocks = msg.content as ContentBlock[]
        let targetThinkingBlock: ThinkingBlock | null = null
        let providerMatchedThinkingBlock: ThinkingBlock | null = null

        for (let i = blocks.length - 1; i >= 0; i--) {
          const block = blocks[i]
          if (block.type !== 'thinking') continue

          const thinkingBlock = block as ThinkingBlock
          if (!thinkingBlock.encryptedContent) {
            targetThinkingBlock = thinkingBlock
            break
          }

          if (
            !providerMatchedThinkingBlock &&
            thinkingBlock.encryptedContentProvider === provider
          ) {
            providerMatchedThinkingBlock = thinkingBlock
          }
        }

        if (!targetThinkingBlock && providerMatchedThinkingBlock) {
          targetThinkingBlock = providerMatchedThinkingBlock
        }

        if (targetThinkingBlock) {
          targetThinkingBlock.encryptedContent = encryptedContent
          targetThinkingBlock.encryptedContentProvider = provider
        } else {
          blocks.push({
            type: 'thinking',
            thinking: '',
            encryptedContent,
            encryptedContentProvider: provider,
            startedAt: now
          })
        }
      })

      const session = getSessionByIdFromState(get(), sessionId)
      const msg = session?.messages.find((m) => m.id === msgId)
      if (msg) dbFlushMessage(sessionId, msg)
    },

    completeThinking: (sessionId, msgId) => {
      flushPendingStreamDeltasForMessage(sessionId, msgId)
      set((state) => {
        const session = getSessionByIdFromState(state, sessionId)
        if (!session) return
        const msg = session.messages.find((m) => m.id === msgId)
        if (!msg || typeof msg.content === 'string') return

        const blocks = msg.content as ContentBlock[]
        for (const block of blocks) {
          if (block.type === 'thinking' && !block.completedAt) {
            block.completedAt = Date.now()
          }
        }
        bumpMessageRevision(msg)
      })
      // Immediate persist after thinking completes
      const session = getSessionByIdFromState(get(), sessionId)
      const msg = session?.messages.find((m) => m.id === msgId)
      if (msg) dbFlushMessageImmediate(sessionId, msg)
    },

    appendToolUse: (sessionId, msgId, toolUse) => {
      flushPendingStreamDeltasForMessage(sessionId, msgId)
      set((state) => {
        const session = getSessionByIdFromState(state, sessionId)
        if (!session) return
        const msg = session.messages.find((m) => m.id === msgId)
        if (!msg) return
        backfillStreamingMessage(state, sessionId, msgId)

        const normalizedToolUse: ToolUseBlock = {
          ...toolUse,
          input: summarizeToolInputForHistory(toolUse.name, toolUse.input)
        }
        if (typeof msg.content === 'string') {
          msg.content = msg.content
            ? [{ type: 'text', text: msg.content }, normalizedToolUse]
            : [normalizedToolUse]
        } else {
          const blocks = msg.content as ContentBlock[]
          const existingIndex = normalizedToolUse.id
            ? blocks.findIndex(
                (block): block is ToolUseBlock =>
                  block.type === 'tool_use' && block.id === normalizedToolUse.id
              )
            : -1

          if (existingIndex === -1) {
            blocks.push(normalizedToolUse)
          } else {
            blocks[existingIndex] = {
              ...(blocks[existingIndex] as ToolUseBlock),
              ...normalizedToolUse,
              input: normalizedToolUse.input
            }
          }
        }
        bumpMessageRevision(msg)
      })
      // Persist immediately for tool use blocks
      const session = getSessionByIdFromState(get(), sessionId)
      const msg = session?.messages.find((m) => m.id === msgId)
      if (msg) dbFlushMessageImmediate(sessionId, msg)
    },

    updateToolUseInput: (sessionId, msgId, toolUseId, input) => {
      if (input && typeof input === 'object' && 'widget_code' in input) {
        logWidgetTrace('log', '[WidgetTrace] updateToolUseInput', {
          msgId,
          toolUseId,
          inputKeys: Object.keys(input),
          widget_code_len:
            typeof (input as Record<string, unknown>).widget_code === 'string'
              ? ((input as Record<string, unknown>).widget_code as string).length
              : null
        })
      }
      set((state) => {
        const session = getSessionByIdFromState(state, sessionId)
        if (!session) return
        const msg = session.messages.find((m) => m.id === msgId)
        if (!msg || typeof msg.content === 'string') return

        const block = (msg.content as ContentBlock[]).find(
          (b) => b.type === 'tool_use' && (b as ToolUseBlock).id === toolUseId
        ) as ToolUseBlock | undefined
        if (block) {
          block.input = summarizeToolInputForHistory(block.name, input)
          if (block.name === 'visualize_show_widget') {
            logWidgetTrace('log', '[WidgetTrace] block.input written', {
              msgId,
              toolUseId,
              blockInputKeys: Object.keys(block.input ?? {}),
              widget_code_len:
                typeof (block.input as Record<string, unknown>)?.widget_code === 'string'
                  ? ((block.input as Record<string, unknown>).widget_code as string).length
                  : null
            })
          }
          bumpMessageRevision(msg)
        }
      })
      const session = getSessionByIdFromState(get(), sessionId)
      const msg = session?.messages.find((m) => m.id === msgId)
      if (msg) dbFlushMessage(sessionId, msg)
    },

    appendContentBlock: (sessionId, msgId, block) => {
      flushPendingStreamDeltasForMessage(sessionId, msgId)
      set((state) => {
        const session = getSessionByIdFromState(state, sessionId)
        if (!session) return
        const msg = session.messages.find((m) => m.id === msgId)
        if (!msg) return
        backfillStreamingMessage(state, sessionId, msgId)

        if (typeof msg.content === 'string') {
          msg.content = msg.content ? [{ type: 'text', text: msg.content }, block] : [block]
        } else {
          ;(msg.content as ContentBlock[]).push(block)
        }
        bumpMessageRevision(msg)
      })
      const session = getSessionByIdFromState(get(), sessionId)
      const msg = session?.messages.find((m) => m.id === msgId)
      if (msg) dbFlushMessageImmediate(sessionId, msg)
    },

    applyBackgroundSnapshot: (sessionId, snapshot) => {
      let mergedAny = false
      set((state) => {
        const session = getSessionByIdFromState(state, sessionId)
        if (!session) return

        // 1. Apply patched messages: existing -> override fields, missing -> insert as new.
        //    This eliminates the "silent updateMessage failure when id isn't in the loaded window" bug.
        for (const [msgId, bufferedMsg] of Object.entries(snapshot.patchedMessagesById)) {
          const existing = session.messages.find((m) => m.id === msgId)
          if (existing) {
            existing.content = bufferedMsg.content
            if (bufferedMsg.usage) {
              existing.usage = mergeUsageSnapshot(existing.usage, bufferedMsg.usage)
            }
            if (bufferedMsg.providerResponseId) {
              existing.providerResponseId = bufferedMsg.providerResponseId
            }
            bumpMessageRevision(existing)
            mergedAny = true
          } else {
            const cloned: UnifiedMessage = { ...bufferedMsg, _revision: 1 }
            session.messages.push(cloned)
            session.messageCount = Math.max(session.messageCount, session.messages.length)
            session.loadedRangeEnd = session.messageCount
            session.lastKnownMessageCount = session.messageCount
            mergedAny = true
          }
        }

        // 2. Apply added messages in insertion order; skip duplicates.
        for (const msgId of snapshot.addedMessageIds) {
          if (session.messages.some((m) => m.id === msgId)) continue
          const msg = snapshot.addedMessagesById[msgId]
          if (!msg) continue
          const cloned: UnifiedMessage = { ...msg, _revision: 1 }
          session.messages.push(cloned)
          session.messageCount = Math.max(session.messageCount, session.messages.length)
          session.loadedRangeEnd = session.messageCount
          session.lastKnownMessageCount = session.messageCount
          mergedAny = true
        }

        if (mergedAny) {
          session.updatedAt = Date.now()
        }
      })

      if (!mergedAny) return

      // Persist merged messages to DB (fire-and-forget, debounced per message).
      const session = getSessionByIdFromState(get(), sessionId)
      if (!session) return
      const mergedIds = new Set<string>([
        ...Object.keys(snapshot.patchedMessagesById),
        ...snapshot.addedMessageIds
      ])
      for (const msg of session.messages) {
        if (!mergedIds.has(msg.id)) continue
        dbFlushMessageImmediate(sessionId, msg)
      }
      dbUpdateSession(sessionId, { updatedAt: session.updatedAt })
    },

    setStreamingMessageId: (sessionId, id) => {
      const prevStreamingMsgId = get().streamingMessages[sessionId]
      const stateBefore = get()
      const needsStateUpdate =
        (id ? prevStreamingMsgId !== id : Boolean(prevStreamingMsgId)) ||
        (sessionId === stateBefore.activeSessionId && stateBefore.streamingMessageId !== id)

      if (needsStateUpdate) {
        set((state) => {
          if (id) {
            _streamingBackfillBlockedSessionIds.delete(sessionId)
            state.streamingMessages[sessionId] = id
          } else {
            _streamingBackfillBlockedSessionIds.add(sessionId)
            delete state.streamingMessages[sessionId]
          }
          releaseDormantSessionMemory(state)
          // Sync convenience field when updating the active session
          if (sessionId === state.activeSessionId) {
            state.streamingMessageId = id
          }
        })
      } else if (id) {
        _streamingBackfillBlockedSessionIds.delete(sessionId)
      } else {
        _streamingBackfillBlockedSessionIds.add(sessionId)
      }

      if (id) {
        _activeStreamingMessageIds.add(id)
        startStreamingPeriodicFlush(sessionId, id, get)
        if (prevStreamingMsgId && prevStreamingMsgId !== id) {
          flushPendingStreamDeltasForMessage(sessionId, prevStreamingMsgId)
          _activeStreamingMessageIds.delete(prevStreamingMsgId)
          flushDeferredMessageAdds(sessionId)
          flushStreamingMessageIfDirty(sessionId, prevStreamingMsgId, get, true)
        }
        return
      }

      if (!id && prevStreamingMsgId) {
        flushPendingStreamDeltasForMessage(sessionId, prevStreamingMsgId)
        stopStreamingPeriodicFlush(sessionId)
        _activeStreamingMessageIds.delete(prevStreamingMsgId)
        flushDeferredMessageAdds(sessionId)
        flushStreamingMessageIfDirty(sessionId, prevStreamingMsgId, get, true)
        dbUpdateSession(sessionId, { updatedAt: Date.now() })
      }
    },

    setGeneratingImage: (msgId, generating, occurredAt = Date.now()) =>
      set((state) => {
        const timing = state.imageGenerationTimings[msgId]
        if (generating) {
          state.generatingImageMessages[msgId] = true
          if (!timing || timing.completedAt) {
            state.imageGenerationTimings[msgId] = { startedAt: occurredAt }
          }
        } else {
          delete state.generatingImageMessages[msgId]
          if (timing?.startedAt && !timing.completedAt) {
            timing.completedAt = occurredAt
          }
        }
      }),

    setGeneratingImagePreview: (msgId, preview) =>
      set((state) => {
        if (preview) {
          state.generatingImagePreviews[msgId] = preview
        } else {
          delete state.generatingImagePreviews[msgId]
        }
      }),

    getActiveSession: () => {
      const state = get()
      if (!state.activeSessionId) return undefined
      return getSessionByIdFromState(state, state.activeSessionId)
    },

    getLatestSessionByPlanId: (planId) => {
      if (!planId) return undefined
      return [...get().sessions]
        .filter((session) => session.planId === planId)
        .sort((left, right) => right.updatedAt - left.updatedAt)[0]
    },

    getSessionMessages: (sessionId) => {
      const session = getSessionByIdFromState(get(), sessionId)
      return session?.messages ?? []
    },

    recoverFromRendererOom: async (sessionId) => {
      const targetSessionId = sessionId ?? get().activeSessionId

      set((state) => {
        state.sessions = state.sessions.map((session) => {
          if (session.id === targetSessionId) {
            return {
              ...session,
              messages: [],
              messagesLoaded: session.messageCount === 0,
              loadedRangeStart: session.messageCount,
              loadedRangeEnd: session.messageCount,
              lastKnownMessageCount: session.messageCount,
              promptSnapshot: undefined
            }
          }

          return {
            ...session,
            messages: [],
            messagesLoaded: session.messageCount === 0,
            loadedRangeStart: session.messageCount,
            loadedRangeEnd: session.messageCount,
            lastKnownMessageCount: session.messageCount,
            promptSnapshot: undefined
          }
        })
        syncSessionsById(state)
        state.streamingMessages = targetSessionId
          ? Object.fromEntries(
              Object.entries(state.streamingMessages).filter(([key]) => key === targetSessionId)
            )
          : {}
        state.streamingMessageId = targetSessionId
          ? (state.streamingMessages[targetSessionId] ?? null)
          : null
      })

      useAgentStore.getState().releaseDormantSessionData(targetSessionId ? [targetSessionId] : [])
      if (targetSessionId) {
        useBackgroundSessionStore.getState().clearSession(targetSessionId)
      }
      useTaskStore.getState().releaseDormantSessionTasks(targetSessionId ? [targetSessionId] : [])
      usePlanStore.getState().releaseDormantPlans(targetSessionId ?? null)

      if (targetSessionId) {
        await get().loadRecentSessionMessages(
          targetSessionId,
          true,
          INITIAL_SESSION_DISPLAY_PAGE_SIZE
        )
        await useTaskStore.getState().loadTasksForSession(targetSessionId)
        const planStore = usePlanStore.getState()
        const activePlan = await planStore.loadPlanForSession(targetSessionId)
        planStore.setActivePlan(activePlan?.id ?? null)
      } else {
        useTaskStore.getState().clearTasks()
        usePlanStore.getState().setActivePlan(null)
      }

      scheduleDeferredSessionMaintenance(get)
    },

    releaseDormantSessions: () => {
      set((state) => {
        releaseDormantSessionMemory(state)
        state.streamingMessageId = state.activeSessionId
          ? (state.streamingMessages[state.activeSessionId] ?? null)
          : null
      })
    },

    trimResidentMessageWindows: () => {
      set((state) => {
        for (const session of state.sessions) {
          if (session.messages.length <= MESSAGE_WINDOW_MAX_SIZE) continue
          trimSessionMessageWindow(
            session,
            getMessageWindowPreserveMode(
              session,
              session.loadedRangeEnd >= session.messageCount - MESSAGE_WINDOW_TAIL_PRESERVE
                ? 'tail'
                : 'head'
            )
          )
        }
      })
    },

    scheduleSessionMaintenance: () => {
      scheduleDeferredSessionMaintenance(get)
    }
  }
}
