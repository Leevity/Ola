import type { StreamDeltaBuffer } from '@renderer/hooks/use-run-stream'
import {
  attachLiveCompactSummaryDisplayAnchor,
  extractCompactArtifactMessages,
  shouldInsertCompressedMessagesBeforeAssistant
} from '@renderer/lib/agent/compaction-runtime'
import { mergeLoopEndMessagesKeepHistory } from '@renderer/lib/agent/context-compression'
import { flushRuntimeForegroundMutations } from '@renderer/lib/agent/session-runtime-router'
import type { AgentEvent } from '@renderer/lib/agent/types'
import { useChatStore } from '@renderer/stores/chat-store'
import { useLiveCompressionStore } from '@renderer/stores/live-compression-store'

export function handleContextCompressionStart(sessionId: string): void {
  useLiveCompressionStore.getState().start(sessionId)
}

export function handleContextCompressionFailed(sessionId: string): void {
  useLiveCompressionStore.getState().fail(sessionId)
}

/**
 * Applies live context compression completion: updates compression UI status
 * and inserts compact artifact messages anchored at the active assistant message.
 */
export async function handleContextCompressed(params: {
  sessionId: string
  assistantMsgId: string
  event: Extract<AgentEvent, { type: 'context_compressed' }>
  streamDeltaBuffer: StreamDeltaBuffer
}): Promise<void> {
  const { sessionId, assistantMsgId, event, streamDeltaBuffer } = params

  useLiveCompressionStore.getState().complete(sessionId, {
    keptMessageCount: event.keptMessageCount
  })
  const compressedMessages = extractCompactArtifactMessages(
    event.compactArtifacts ?? event.messages
  )

  streamDeltaBuffer.flushNow()
  flushRuntimeForegroundMutations()
  if (compressedMessages.length === 0 || !sessionId) {
    return
  }

  const currentChatStore = useChatStore.getState()
  const currentMessages = currentChatStore.getSessionMessages(sessionId)
  const currentSession = currentChatStore.sessions.find((item) => item.id === sessionId)
  const assistantMessage = currentMessages.find((message) => message.id === assistantMsgId)
  const anchored = attachLiveCompactSummaryDisplayAnchor(
    compressedMessages,
    assistantMessage,
    assistantMsgId
  )
  const insertBeforeAssistant = shouldInsertCompressedMessagesBeforeAssistant(
    currentMessages,
    assistantMsgId
  )

  // Display compression where it happened in wall-clock time.
  // During multi-iteration runs, the renderer appends every
  // iteration to one live assistant message while the loop-local
  // transcript has separate assistant turns. Insert the compact
  // artifacts before the live assistant so request reconstruction
  // keeps the continuing output after the summary, and store a
  // display anchor so MessageList can render the card inline at
  // the content boundary instead of as a sticky tail row.
  const shouldInsertBeforeAssistant = insertBeforeAssistant || anchored.anchored
  const assistantIndex = currentMessages.findIndex((message) => message.id === assistantMsgId)
  const insertSortOrder =
    shouldInsertBeforeAssistant && assistantIndex >= 0 && currentSession
      ? currentSession.loadedRangeStart + assistantIndex
      : (currentSession?.messageCount ?? currentMessages.length)
  const inserted = await useChatStore
    .getState()
    .insertCompactArtifacts(sessionId, anchored.messages, {
      ...(shouldInsertBeforeAssistant
        ? { insertBeforeMessageId: assistantMsgId }
        : { insertAtEnd: true }),
      insertSortOrder
    })
  if (!inserted) {
    console.warn('[Context Compression] Failed to insert compact artifacts', {
      sessionId,
      compressedCount: compressedMessages.length
    })
  }
}

/**
 * Splices the agent loop's reduced post-compression message tail onto the
 * renderer's full transcript when `loop_end` carries compressed messages.
 */
export function applyLoopEndCompressedMessages(params: {
  sessionId: string
  event: Extract<AgentEvent, { type: 'loop_end' }>
}): void {
  const { sessionId, event } = params
  if (
    !event.messages ||
    event.messages.length === 0 ||
    (event.reason !== 'completed' && event.reason !== 'max_iterations')
  ) {
    return
  }

  flushRuntimeForegroundMutations()
  const chatStore = useChatStore.getState()
  const currentMessages = chatStore.sessions.find((item) => item.id === sessionId)?.messages ?? []
  // The agent loop only emits messages on loop_end when compression
  // ran during this run. The agent carries the reduced view
  // ([boundary, summary, ...newTurns]) but the
  // renderer holds the full transcript with old messages intact —
  // splice the agent's tail over the renderer's tail instead of
  // overwriting the prefix.
  const merged = mergeLoopEndMessagesKeepHistory(currentMessages, event.messages)
  if (merged) {
    chatStore.replaceSessionMessages(sessionId, merged)
  } else if (currentMessages.length === 0) {
    // Fresh session that never displayed the older history (e.g.
    // resumed after a crash) — adopt the agent's reduced view.
    chatStore.replaceSessionMessages(sessionId, event.messages)
  }
  // Otherwise: merge couldn't anchor (boundary id missing from the
  // renderer view). Skip the replace rather than wipe the older
  // messages from the UI and DB.
}
