import * as React from 'react'
import type { UnifiedMessage } from '@renderer/lib/api/types'
import type { EditableUserMessageDraft } from '@renderer/lib/image-attachments'
import { resolveActiveCompactArtifacts } from '@renderer/lib/agent/context-compression'
import { MessageRow } from './MessageRow'
import {
  getMessageColumnClass,
  mergeHiddenToolUseIds,
  type MessageLocatorIndexRow,
  type MessageLocatorSource,
  parseLocatorContent,
  parseLocatorMeta
} from './message-list-helpers'

type MessageRowProps = React.ComponentProps<typeof MessageRow>

export interface ExportableMessageMeta {
  messageId: string
  isLastUserMessage: boolean
  isLastAssistantMessage: boolean
  showContinue: boolean
}

export interface MessageListExportViewProps {
  containerRef: React.RefObject<HTMLDivElement | null>
  renderableMessages: ExportableMessageMeta[]
  messageLookup: Map<string, UnifiedMessage>
  targetSessionId: string | null
  sessionAssistantMessageIds: string[]
  sessionToolUseIds: string[]
  streamingMessageId: string | null
  toolResultsLookup: Map<string, MessageRowProps['toolResults']>
  inlineCompactSummariesByAssistantId: Map<string, UnifiedMessage[]>
  orchestrationByMessageId: Map<
    string,
    { primaryRun?: MessageRowProps['orchestrationRun']; hiddenToolUseIds?: Set<string> }
  >
  duplicatePlanReviewToolUseIds: Set<string>
  sessionRequestRetryState: MessageRowProps['requestRetryState']
  fullWidth: boolean
  onRetry?: () => void
  onContinue?: () => void
  onEditUserMessage?: (messageId: string, draft: EditableUserMessageDraft) => void
  onDeleteMessage?: (messageId: string) => void
  onRequestContextCompression?: (messageId: string) => void
  onCancelRequestRetry?: () => void
}

export function MessageListExportView({
  containerRef,
  renderableMessages,
  messageLookup,
  targetSessionId,
  sessionAssistantMessageIds,
  sessionToolUseIds,
  streamingMessageId,
  toolResultsLookup,
  inlineCompactSummariesByAssistantId,
  orchestrationByMessageId,
  duplicatePlanReviewToolUseIds,
  sessionRequestRetryState,
  fullWidth,
  onRetry,
  onContinue,
  onEditUserMessage,
  onDeleteMessage,
  onRequestContextCompression,
  onCancelRequestRetry
}: MessageListExportViewProps): React.JSX.Element {
  return (
    <div ref={containerRef} className="relative flex-1" data-message-list>
      <div data-message-content>
        {renderableMessages.map((row) => {
          const message = messageLookup.get(row.messageId)
          if (!message) return null

          return (
            <MessageRow
              key={row.messageId}
              message={message}
              sessionId={targetSessionId}
              sessionAssistantMessageIds={sessionAssistantMessageIds}
              sessionToolUseIds={sessionToolUseIds}
              isStreaming={streamingMessageId === row.messageId}
              isLastUserMessage={row.isLastUserMessage}
              isLastAssistantMessage={row.isLastAssistantMessage}
              showContinue={row.showContinue}
              disableAnimation
              toolResults={toolResultsLookup.get(row.messageId)}
              inlineCompactSummaries={inlineCompactSummariesByAssistantId.get(row.messageId)}
              orchestrationRun={orchestrationByMessageId.get(row.messageId)?.primaryRun ?? null}
              hiddenToolUseIds={mergeHiddenToolUseIds(
                orchestrationByMessageId.get(row.messageId)?.hiddenToolUseIds,
                duplicatePlanReviewToolUseIds
              )}
              anchorMessageId={null}
              highlightMessageId={null}
              requestRetryState={
                row.isLastAssistantMessage ? (sessionRequestRetryState ?? null) : null
              }
              fullWidth={fullWidth}
              onRetry={onRetry}
              onContinue={onContinue}
              onEditUserMessage={onEditUserMessage}
              onDeleteMessage={onDeleteMessage}
              onRequestContextCompression={onRequestContextCompression}
              onCancelRequestRetry={onCancelRequestRetry}
            />
          )
        })}
      </div>
    </div>
  )
}

export function LoadOlderMessagesButton({
  fullWidth,
  isLoadingOlderMessages,
  label,
  onClick
}: {
  fullWidth: boolean
  isLoadingOlderMessages: boolean
  label: string
  onClick: () => void
}): React.JSX.Element {
  return (
    <div className={`${getMessageColumnClass(fullWidth)} flex justify-center pb-3 pt-3`}>
      <button
        type="button"
        className="rounded-full border border-border/70 bg-background/92 px-3 py-1.5 text-xs text-muted-foreground shadow-sm backdrop-blur-sm transition-colors hover:text-foreground disabled:cursor-wait disabled:opacity-70"
        onClick={onClick}
        disabled={isLoadingOlderMessages}
      >
        {label}
      </button>
    </div>
  )
}

export function buildInlineCompactSummaryState(messages: UnifiedMessage[]): {
  byAssistantId: Map<string, UnifiedMessage[]>
  summaryIds: Set<string>
} {
  const byAssistantId = new Map<string, UnifiedMessage[]>()
  const summaryIds = new Set<string>()
  const activeCompact = resolveActiveCompactArtifacts(messages)
  const activeSummaryId = activeCompact?.summaryId ?? null
  if (!activeSummaryId) return { byAssistantId, summaryIds }

  const summary = messages.find((message) => message.id === activeSummaryId)
  const anchor = summary?.meta?.compactSummary?.displayAnchor
  if (!summary || !anchor?.assistantMessageId) return { byAssistantId, summaryIds }

  const assistantExists = messages.some(
    (message) => message.id === anchor.assistantMessageId && message.role === 'assistant'
  )
  if (!assistantExists) return { byAssistantId, summaryIds }

  byAssistantId.set(anchor.assistantMessageId, [summary])
  summaryIds.add(summary.id)
  return { byAssistantId, summaryIds }
}

export function buildMessageLocatorSources(
  messageLocatorRows: MessageLocatorIndexRow[],
  messages: UnifiedMessage[],
  loadedRangeStart: number
): MessageLocatorSource[] {
  const sourcesById = new Map<string, MessageLocatorSource>()
  for (const row of messageLocatorRows) {
    sourcesById.set(row.id, {
      id: row.id,
      role: row.role as UnifiedMessage['role'],
      content: parseLocatorContent(row.content),
      meta: parseLocatorMeta(row.meta),
      createdAt: row.created_at,
      sortOrder: row.sort_order
    })
  }

  messages.forEach((message, messageIndex) => {
    const existing = sourcesById.get(message.id)
    sourcesById.set(message.id, {
      id: message.id,
      role: message.role,
      content: message.content,
      meta: message.meta,
      createdAt: message.createdAt,
      sortOrder: existing?.sortOrder ?? loadedRangeStart + messageIndex,
      source: message.source
    })
  })

  return [...sourcesById.values()].sort(
    (left, right) => left.sortOrder - right.sortOrder || left.createdAt - right.createdAt
  )
}

export function buildHiddenAssistantRailSummaryIds(
  summaryIds: Set<string>,
  messageLocatorSources: MessageLocatorSource[]
): Set<string> {
  const ids = new Set(summaryIds)
  const sourceIds = new Set(messageLocatorSources.map((source) => source.id))
  for (const source of messageLocatorSources) {
    const anchorId = source.meta?.compactSummary?.displayAnchor?.assistantMessageId
    if (anchorId && sourceIds.has(anchorId)) ids.add(source.id)
  }
  return ids
}

export interface VirtualMessageRowProps {
  rowIndex: number
  lastMessageRowIndex: number
  messageId: string
  isLastUserMessage: boolean
  isLastAssistantMessage: boolean
  showContinue: boolean
  message: UnifiedMessage
  targetSessionId: string | null
  sessionAssistantMessageIds: string[]
  sessionToolUseIds: string[]
  streamingMessageId: string | null
  isAgentExecutionActive: boolean
  hasEmptyContent: boolean
  liveTailCount: number
  staticTailCount: number
  toolResults: MessageRowProps['toolResults']
  inlineCompactSummaries?: UnifiedMessage[]
  orchestrationEntry?: {
    primaryRun?: MessageRowProps['orchestrationRun']
    hiddenToolUseIds?: Set<string>
  }
  duplicatePlanReviewToolUseIds: Set<string>
  highlightedMessageId: string | null
  sessionRequestRetryState: MessageRowProps['requestRetryState']
  fullWidth: boolean
  onRetry?: () => void
  onContinue?: () => void
  onEditUserMessage?: (messageId: string, draft: EditableUserMessageDraft) => void
  onDeleteMessage?: (messageId: string) => void
  onRequestContextCompression?: (messageId: string) => void
}

export function VirtualMessageRow({
  rowIndex,
  lastMessageRowIndex,
  messageId,
  isLastUserMessage,
  isLastAssistantMessage,
  showContinue,
  message,
  targetSessionId,
  sessionAssistantMessageIds,
  sessionToolUseIds,
  streamingMessageId,
  isAgentExecutionActive,
  hasEmptyContent,
  liveTailCount,
  staticTailCount,
  toolResults,
  inlineCompactSummaries,
  orchestrationEntry,
  duplicatePlanReviewToolUseIds,
  highlightedMessageId,
  sessionRequestRetryState,
  fullWidth,
  onRetry,
  onContinue,
  onEditUserMessage,
  onDeleteMessage,
  onRequestContextCompression
}: VirtualMessageRowProps): React.JSX.Element {
  const liveCutoffIndex = Math.max(0, lastMessageRowIndex - liveTailCount)
  const disableAnimation =
    lastMessageRowIndex >= 0
      ? rowIndex >= Math.max(0, lastMessageRowIndex - (staticTailCount - 1))
      : false
  const isEmptyAssistantLoading =
    isLastAssistantMessage && isAgentExecutionActive && hasEmptyContent
  const isStreaming = streamingMessageId === messageId || isEmptyAssistantLoading
  const rowRenderMode = !isStreaming && rowIndex < liveCutoffIndex ? 'static' : undefined

  return (
    <MessageRow
      message={message}
      sessionId={targetSessionId}
      sessionAssistantMessageIds={sessionAssistantMessageIds}
      sessionToolUseIds={sessionToolUseIds}
      isStreaming={isStreaming}
      isLastUserMessage={isLastUserMessage}
      isLastAssistantMessage={isLastAssistantMessage}
      showContinue={showContinue}
      disableAnimation={disableAnimation}
      toolResults={toolResults}
      inlineCompactSummaries={inlineCompactSummaries}
      orchestrationRun={orchestrationEntry?.primaryRun ?? null}
      hiddenToolUseIds={mergeHiddenToolUseIds(
        orchestrationEntry?.hiddenToolUseIds,
        duplicatePlanReviewToolUseIds
      )}
      anchorMessageId={null}
      highlightMessageId={highlightedMessageId}
      renderMode={rowRenderMode}
      requestRetryState={isLastAssistantMessage ? (sessionRequestRetryState ?? null) : null}
      fullWidth={fullWidth}
      onRetry={onRetry}
      onContinue={onContinue}
      onEditUserMessage={onEditUserMessage}
      onDeleteMessage={onDeleteMessage}
      onRequestContextCompression={onRequestContextCompression}
    />
  )
}
