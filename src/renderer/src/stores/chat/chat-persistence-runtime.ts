import type { ContentBlock, TextBlock, ThinkingBlock, UnifiedMessage } from '../../lib/api/types'
import { invokeMessagePack, invokeMessagePackBinary } from '../../lib/ipc/messagepack-ipc-client'
import {
  DB_MESSAGES_ADD_BATCH_MSGPACK_CHANNEL,
  DB_MESSAGES_CLEAR_MSGPACK_CHANNEL,
  DB_MESSAGES_DELETE_MSGPACK_CHANNEL,
  DB_MESSAGES_INSERT_ARTIFACTS_MSGPACK_CHANNEL,
  DB_MESSAGES_LIST_MSGPACK_CHANNEL,
  DB_MESSAGES_LIST_PAGE_MSGPACK_CHANNEL,
  DB_MESSAGES_REQUEST_CONTEXT_MSGPACK_CHANNEL,
  DB_MESSAGES_REPLACE_MSGPACK_CHANNEL,
  DB_MESSAGES_TRUNCATE_FROM_MSGPACK_CHANNEL,
  DB_MESSAGES_UPSERT_MSGPACK_CHANNEL,
  DB_MESSAGES_WINDOW_AROUND_MSGPACK_CHANNEL,
  DB_PROJECTS_CREATE_MSGPACK_CHANNEL,
  DB_SESSIONS_CLEAR_ALL_MSGPACK_CHANNEL,
  DB_SESSIONS_CREATE_MSGPACK_CHANNEL,
  DB_SESSIONS_DELETE_MSGPACK_CHANNEL,
  DB_SESSIONS_GET_MSGPACK_CHANNEL,
  DB_SESSIONS_UPDATE_MSGPACK_CHANNEL
} from '../../../../shared/messagepack/binary-ipc'
import { WorkspaceLoadGate } from '@renderer/lib/workbench/workspace-load-gate'
import { usePlanStore } from '../plan-store'
import { useTaskStore } from '../task-store'
import {
  reconcileSessionDeleteResponse,
  SessionCreationGate,
  SessionPersistenceQueue
} from '../chat-persistence-domain'
import { sanitizeMessagesForToolReplay } from '../../lib/tools/tool-input-sanitizer'
import { isSessionForegroundBridge as isSessionForeground } from './session-visibility-bridge'
import {
  bumpMessageRevision,
  getSessionByIdFromState,
  stripThinkTagMarkers
} from './chat-session-index'
import type {
  ChatStore,
  ChatStoreGet,
  ChatStoreSet,
  MessageInsertArtifactsResult,
  MessageRow,
  MessageWindowResult,
  Project,
  Session,
  StreamDelta
} from './chat-types'

let _getChatStore: ChatStoreGet | null = null
let _setChatStore: ChatStoreSet | null = null

export function bindChatStoreRuntime(getState: ChatStoreGet, setState: ChatStoreSet): void {
  _getChatStore = getState
  _setChatStore = setState
}

function getChatState(): ChatStore {
  if (!_getChatStore) {
    throw new Error('[ChatStore] Persistence runtime accessed before store initialization')
  }
  return _getChatStore()
}

function setChatState(updater: (state: ChatStore) => void): void {
  if (!_setChatStore) {
    throw new Error('[ChatStore] Persistence runtime accessed before store initialization')
  }
  _setChatStore(updater)
}

// --- DB persistence state ---

export const _sessionCreationGate = new SessionCreationGate()
export const _pendingSessionDeletes = new Set<string>()
export const _sessionDeleteWriteBarriers = new Set<string>()
export const _sessionMessageWriteQueue = new SessionPersistenceQueue()
const _messageWriteGenerations = new Map<string, number>()
const _pendingMessageWriteCounts = new Map<string, number>()
export const _pendingMessageUpserts = new Map<string, PendingMessageUpsert>()
export const _streamingBackfillBlockedSessionIds = new Set<string>()
export const workspaceSessionLoadGate = new WorkspaceLoadGate()

export type MessageUpsertReason =
  | 'message-upsert'
  | 'message-debounce'
  | 'message-immediate'
  | 'message-update'
  | 'streaming-checkpoint'
  | 'streaming-final'
  | 'strip-reminders'

export interface PendingMessageUpsert {
  timer: ReturnType<typeof setTimeout> | null
  sessionId: string
  messageId: string
  sortOrder: number
  expectedGeneration: number
  reason: MessageUpsertReason
  payload: MessageUpsertPayload
  traceMessage: UnifiedMessage
}

interface MessageUpsertPayload {
  id: string
  sessionId: string
  workspaceId: string
  role: UnifiedMessage['role']
  content: string
  meta: string | null
  createdAt: number
  usage: string | null
  sortOrder: number
  debugReason: MessageUpsertReason
}

const MESSAGE_UPSERT_TRACE_WINDOW_MS = 30_000
const DEFAULT_MESSAGE_UPSERT_COALESCE_MS = 1500
const BACKGROUND_MESSAGE_UPSERT_COALESCE_MS = 5000
const MESSAGE_UPSERT_MIN_CHANGED_CHARS = 1024
let _messageUpsertTraceWindowStartedAt = Date.now()
let _messageUpsertTraceTotal = 0
const _messageUpsertTraceByReason = new Map<MessageUpsertReason, number>()
const _messageUpsertTraceSessionIds = new Set<string>()

function shouldLogMessageUpsertTrace(): boolean {
  try {
    return (
      localStorage.getItem('ola.dbTrace') === '1' ||
      localStorage.getItem('ola.messagePersistenceTrace') === '1'
    )
  } catch {
    return false
  }
}

function logMessageUpsertDebug(message: string, details: Record<string, unknown>): void {
  if (!shouldLogMessageUpsertTrace()) return
  console.debug(message, details)
}

function readPositiveIntegerLocalStorage(key: string, fallback: number): number {
  try {
    const value = Number.parseInt(localStorage.getItem(key) ?? '', 10)
    return Number.isFinite(value) && value > 0 ? value : fallback
  } catch {
    return fallback
  }
}

function getMessageUpsertCoalesceMs(sessionId: string, reason: MessageUpsertReason): number {
  if (reason !== 'streaming-checkpoint' && reason !== 'message-debounce') {
    return readPositiveIntegerLocalStorage(
      'ola.messageUpsertCoalesceMs',
      DEFAULT_MESSAGE_UPSERT_COALESCE_MS
    )
  }
  const fallback = isSessionForeground(sessionId)
    ? DEFAULT_MESSAGE_UPSERT_COALESCE_MS
    : BACKGROUND_MESSAGE_UPSERT_COALESCE_MS
  return readPositiveIntegerLocalStorage('ola.messageUpsertCoalesceMs', fallback)
}

function hashString(value: string): string {
  let hash = 2166136261
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36)
}

function buildMessagePayloadFingerprint(payload: MessageUpsertPayload): string {
  return hashString(
    [
      payload.role,
      payload.content,
      payload.meta ?? '',
      payload.usage ?? '',
      String(payload.createdAt),
      String(payload.sortOrder)
    ].join('\u001f')
  )
}

function recordMessageUpsertTrace(
  reason: MessageUpsertReason,
  sessionId: string,
  msg: UnifiedMessage,
  sortOrder: number
): void {
  if (!shouldLogMessageUpsertTrace()) return

  _messageUpsertTraceTotal += 1
  _messageUpsertTraceByReason.set(reason, (_messageUpsertTraceByReason.get(reason) ?? 0) + 1)
  _messageUpsertTraceSessionIds.add(sessionId)

  const now = Date.now()
  if (now - _messageUpsertTraceWindowStartedAt < MESSAGE_UPSERT_TRACE_WINDOW_MS) return

  console.debug('[ChatStore] db:messages:upsert summary', {
    windowMs: now - _messageUpsertTraceWindowStartedAt,
    total: _messageUpsertTraceTotal,
    byReason: Object.fromEntries(_messageUpsertTraceByReason.entries()),
    sessionCount: _messageUpsertTraceSessionIds.size,
    last: {
      reason,
      sessionId,
      messageId: msg.id,
      role: msg.role,
      revision: msg._revision ?? 0,
      sortOrder
    }
  })

  _messageUpsertTraceWindowStartedAt = now
  _messageUpsertTraceTotal = 0
  _messageUpsertTraceByReason.clear()
  _messageUpsertTraceSessionIds.clear()
}

export function getMessageWriteGeneration(sessionId: string): number {
  return _messageWriteGenerations.get(sessionId) ?? 0
}

export function bumpMessageWriteGeneration(sessionId: string): void {
  _messageWriteGenerations.set(sessionId, getMessageWriteGeneration(sessionId) + 1)
}

function trackPendingMessageWrite(messageIds: string[], pending: Promise<void>): void {
  for (const messageId of messageIds) {
    _pendingMessageWriteCounts.set(messageId, (_pendingMessageWriteCounts.get(messageId) ?? 0) + 1)
  }
  void pending.finally(() => {
    for (const messageId of messageIds) {
      const nextCount = (_pendingMessageWriteCounts.get(messageId) ?? 1) - 1
      if (nextCount > 0) {
        _pendingMessageWriteCounts.set(messageId, nextCount)
      } else {
        _pendingMessageWriteCounts.delete(messageId)
      }
    }
  })
}

export function enqueueSessionMessageWrite(
  sessionId: string,
  write: () => Promise<unknown>,
  expectedGeneration?: number
): Promise<void> {
  return _sessionMessageWriteQueue.enqueue(
    sessionId,
    () => _sessionCreationGate.runAfterCreation(sessionId, write),
    () =>
      expectedGeneration === undefined ||
      getMessageWriteGeneration(sessionId) === expectedGeneration
  )
}

export function sanitizeMessageContentForPersistence(
  content: UnifiedMessage['content']
): UnifiedMessage['content'] {
  if (!Array.isArray(content)) return content
  const [sanitized] = sanitizeMessagesForToolReplay([{ role: 'assistant', content }]) as Array<{
    role: string
    content: UnifiedMessage['content']
  }>
  return sanitized.content
}

function workspaceForSession(sessionId: string): string {
  return (
    getChatState().sessions.find((session) => session.id === sessionId)?.workspaceId ??
    'local-personal'
  )
}

export function persistSessionMessageReplacement(
  sessionId: string,
  messages: UnifiedMessage[]
): Promise<unknown> {
  return invokeMessagePack(DB_MESSAGES_REPLACE_MSGPACK_CHANNEL, {
    sessionId,
    workspaceId: workspaceForSession(sessionId),
    messages: messages.map((msg, i) => ({
      id: msg.id,
      role: msg.role,
      content: JSON.stringify(sanitizeMessageContentForPersistence(msg.content)),
      meta: msg.meta ? JSON.stringify(msg.meta) : null,
      createdAt: msg.createdAt,
      usage: msg.usage ? JSON.stringify(msg.usage) : null,
      sortOrder: i
    }))
  })
}

export function dbCreateSession(s: Session): void {
  const pending = _sessionCreationGate.track(
    s.id,
    invokeMessagePack(DB_SESSIONS_CREATE_MSGPACK_CHANNEL, {
      id: s.id,
      title: s.title,
      icon: s.icon,
      mode: s.mode,
      taskProfile: s.taskProfile,
      taskProfileLocked: s.taskProfileLocked,
      scenarioPolicy: s.scenarioPolicy,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      projectId: s.projectId,
      workingFolder: s.workingFolder,
      sshConnectionId: s.sshConnectionId,
      planId: s.planId,
      pinned: s.pinned,
      providerId: s.providerId,
      modelId: s.modelId,
      modelSource: s.modelSource ? JSON.stringify(s.modelSource) : undefined,
      modelSelectionMode:
        s.modelSelectionMode ?? (s.providerId && s.modelId ? 'manual' : 'inherit'),
      workspaceId: s.workspaceId ?? 'local-personal'
    })
  )

  void pending.catch((error) => {
    console.warn('[ChatStore] Session creation failed', error)
  })
}

/** TS desktop runs require the Native-owned session row to exist before submission. */
export async function awaitPendingSessionCreate(sessionId: string): Promise<void> {
  await _sessionCreationGate.ensureCreated(
    sessionId,
    async () => {
      const session = getChatState().sessions.find((entry) => entry.id === sessionId)
      if (!session) return false
      const row = await invokeMessagePackBinary<{ session?: { id?: string } } | null>(
        DB_SESSIONS_GET_MSGPACK_CHANNEL,
        { id: sessionId, workspaceId: session.workspaceId ?? 'local-personal' }
      )
      return row?.session?.id === sessionId
    },
    async () => {
      const session = getChatState().sessions.find((entry) => entry.id === sessionId)
      if (!session) throw new Error('SESSION_NOT_FOUND')
      dbCreateSession(session)
      await _sessionCreationGate.wait(sessionId)
    }
  )
}

export function hasPendingSessionCreateFailure(sessionId: string): boolean {
  return _sessionCreationGate.hasFailure(sessionId)
}

export function dbUpdateSession(id: string, patch: Record<string, unknown>): void {
  const session = getChatState().sessions.find((entry) => entry.id === id)
  void _sessionCreationGate
    .runAfterCreation(id, () =>
      invokeMessagePack(DB_SESSIONS_UPDATE_MSGPACK_CHANNEL, {
        id,
        workspaceId: session?.workspaceId ?? 'local-personal',
        patch
      })
    )
    .catch(() => {})
}

export async function dbDeleteSession(id: string, workspaceId?: string): Promise<void> {
  const scopedWorkspaceId =
    workspaceId ??
    getChatState().sessions.find((entry) => entry.id === id)?.workspaceId ??
    'local-personal'
  for (const pendingUpsert of _pendingMessageUpserts.values()) {
    if (pendingUpsert.sessionId === id) flushPendingMessageUpsert(id, pendingUpsert.messageId)
  }
  await _sessionMessageWriteQueue.enqueueStrict(id, async () => {
    await _sessionCreationGate.wait(id).catch(() => {})
    try {
      await invokeMessagePack(DB_SESSIONS_DELETE_MSGPACK_CHANNEL, {
        id,
        workspaceId: scopedWorkspaceId
      })
    } catch (error) {
      const missingCreateRow =
        _sessionCreationGate.hasFailure(id) && String(error).includes('BUSINESS_SESSION_NOT_FOUND')
      if (!missingCreateRow) {
        // The delete may have committed before its IPC response was lost.
        // Only an authoritative read-back can turn this failure into success.
        await reconcileSessionDeleteResponse(error, async () => {
          const persisted = await invokeMessagePackBinary<{ session?: { id?: string } } | null>(
            DB_SESSIONS_GET_MSGPACK_CHANNEL,
            { id, workspaceId: scopedWorkspaceId }
          )
          return persisted?.session?.id === id
        })
      }
    }
    _sessionCreationGate.clearFailure(id)
    bumpMessageWriteGeneration(id)
    clearPendingMessageUpsertsForSession(id)
  })
}

export function dbClearAllSessions(workspaceId: string, sessionIds: string[] = []): void {
  const pendingWrites = sessionIds.map((sessionId) => {
    bumpMessageWriteGeneration(sessionId)
    return _sessionMessageWriteQueue.pending(sessionId)
  })
  void Promise.all(pendingWrites)
    .then(async () => {
      await invokeMessagePack(DB_SESSIONS_CLEAR_ALL_MSGPACK_CHANNEL, { workspaceId })
      for (const sessionId of sessionIds) _sessionCreationGate.clearFailure(sessionId)
    })
    .catch(() => {})
}

export function dbCreateProject(project: Project): void {
  invokeMessagePack(DB_PROJECTS_CREATE_MSGPACK_CHANNEL, {
    id: project.id,
    name: project.name,
    workingFolder: project.workingFolder,
    sshConnectionId: project.sshConnectionId,
    pluginId: project.pluginId,
    pinned: project.pinned,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    workspaceId: project.workspaceId ?? 'local-personal'
  }).catch(() => {})
}

export function dbAddMessage(sessionId: string, msg: UnifiedMessage, sortOrder: number): void {
  const generation = getMessageWriteGeneration(sessionId)
  const pending = enqueueSessionMessageWrite(
    sessionId,
    () =>
      invokeMessagePack(DB_MESSAGES_ADD_BATCH_MSGPACK_CHANNEL, [
        {
          id: msg.id,
          sessionId,
          workspaceId: workspaceForSession(sessionId),
          role: msg.role,
          content: JSON.stringify(sanitizeMessageContentForPersistence(msg.content)),
          meta: msg.meta ? JSON.stringify(msg.meta) : null,
          createdAt: msg.createdAt,
          usage: msg.usage ? JSON.stringify(msg.usage) : null,
          sortOrder
        }
      ]),
    generation
  )
  trackPendingMessageWrite([msg.id], pending)
}

export function dbAddMessageBatch(
  sessionId: string,
  items: Array<{ msg: UnifiedMessage; sortOrder: number }>
): void {
  if (items.length === 0) return
  const generation = getMessageWriteGeneration(sessionId)
  const pending = enqueueSessionMessageWrite(
    sessionId,
    () =>
      invokeMessagePack(
        DB_MESSAGES_ADD_BATCH_MSGPACK_CHANNEL,
        items.map(({ msg, sortOrder }) => ({
          id: msg.id,
          sessionId,
          workspaceId: workspaceForSession(sessionId),
          role: msg.role,
          content: JSON.stringify(sanitizeMessageContentForPersistence(msg.content)),
          meta: msg.meta ? JSON.stringify(msg.meta) : null,
          createdAt: msg.createdAt,
          usage: msg.usage ? JSON.stringify(msg.usage) : null,
          sortOrder
        }))
      ),
    generation
  )
  trackPendingMessageWrite(
    items.map(({ msg }) => msg.id),
    pending
  )
}

export function resolveMessageSortOrder(
  session: Pick<Session, 'messages' | 'loadedRangeStart' | 'messageCount'> | undefined,
  msgId: string,
  fallback = 0
): number {
  if (!session) return Math.max(0, fallback)
  const index = session.messages.findIndex((message) => message.id === msgId)
  if (index >= 0) return Math.max(0, session.loadedRangeStart + index)
  return Math.max(0, session.messageCount - 1, fallback)
}

function buildPendingMessageUpsertKey(sessionId: string, messageId: string): string {
  return `${sessionId}:${messageId}`
}

function shouldCoalesceMessageUpsert(reason: MessageUpsertReason): boolean {
  return reason !== 'streaming-final'
}

function dispatchMessageUpsert(pendingUpsert: PendingMessageUpsert): void {
  const key = buildPendingMessageUpsertKey(pendingUpsert.sessionId, pendingUpsert.messageId)
  const current = _pendingMessageUpserts.get(key)
  if (current === pendingUpsert) {
    _pendingMessageUpserts.delete(key)
  }

  const pending = enqueueSessionMessageWrite(
    pendingUpsert.sessionId,
    () => invokeMessagePack(DB_MESSAGES_UPSERT_MSGPACK_CHANNEL, pendingUpsert.payload),
    pendingUpsert.expectedGeneration
  )
  trackPendingMessageWrite([pendingUpsert.messageId], pending)
  recordMessageUpsertTrace(
    pendingUpsert.reason,
    pendingUpsert.sessionId,
    pendingUpsert.traceMessage,
    pendingUpsert.sortOrder
  )
}

export function flushPendingMessageUpsert(sessionId: string, messageId: string): void {
  const key = buildPendingMessageUpsertKey(sessionId, messageId)
  const pendingUpsert = _pendingMessageUpserts.get(key)
  if (!pendingUpsert) return
  if (pendingUpsert.timer) clearTimeout(pendingUpsert.timer)
  dispatchMessageUpsert(pendingUpsert)
}

export function clearPendingMessageUpsert(sessionId: string, messageId: string): void {
  const key = buildPendingMessageUpsertKey(sessionId, messageId)
  const pendingUpsert = _pendingMessageUpserts.get(key)
  if (!pendingUpsert) return
  if (pendingUpsert.timer) clearTimeout(pendingUpsert.timer)
  _pendingMessageUpserts.delete(key)
}

function clearPendingMessageUpsertsForSession(sessionId: string, fromSortOrder = 0): void {
  for (const [key, pendingUpsert] of _pendingMessageUpserts.entries()) {
    if (pendingUpsert.sessionId !== sessionId || pendingUpsert.sortOrder < fromSortOrder) {
      continue
    }
    if (pendingUpsert.timer) clearTimeout(pendingUpsert.timer)
    _pendingMessageUpserts.delete(key)
  }
}

export function dbUpsertMessage(
  sessionId: string,
  msg: UnifiedMessage,
  sortOrder: number,
  expectedGeneration = getMessageWriteGeneration(sessionId),
  reason: MessageUpsertReason = 'message-upsert'
): void {
  if (_sessionDeleteWriteBarriers.has(sessionId)) return
  const normalizedContent =
    typeof msg.content === 'string' || Array.isArray(msg.content)
      ? sanitizeMessageContentForPersistence(msg.content)
      : msg.content
  if (Array.isArray(normalizedContent)) {
    for (const b of normalizedContent) {
      if (
        b &&
        typeof b === 'object' &&
        (b as { type?: unknown }).type === 'tool_use' &&
        (b as { name?: unknown }).name === 'visualize_show_widget'
      ) {
        const input = (b as { input?: Record<string, unknown> }).input ?? {}
        logWidgetTrace('log', '[WidgetTrace] dbUpdateMessage persist', {
          msgId: msg.id,
          toolUseId: (b as { id?: string }).id,
          inputKeys: Object.keys(input),
          widget_code_len: typeof input.widget_code === 'string' ? input.widget_code.length : null
        })
      }
    }
  }
  const payload: MessageUpsertPayload = {
    id: msg.id,
    sessionId,
    workspaceId: workspaceForSession(sessionId),
    role: msg.role,
    content: JSON.stringify(normalizedContent),
    meta: msg.meta ? JSON.stringify(msg.meta) : null,
    createdAt: msg.createdAt,
    usage: msg.usage ? JSON.stringify(msg.usage) : null,
    sortOrder,
    debugReason: reason
  }
  const persistKey = buildMessagePersistKey(payload, sortOrder, expectedGeneration)
  const pendingKey = buildPendingMessageUpsertKey(sessionId, msg.id)
  const existingPending = _pendingMessageUpserts.get(pendingKey)
  if (_lastScheduledMessagePersistKeys.get(msg.id) === persistKey) {
    if (existingPending && !shouldCoalesceMessageUpsert(reason)) {
      flushPendingMessageUpsert(sessionId, msg.id)
    }
    logMessageUpsertDebug('[ChatStore] db:messages:upsert skipped duplicate payload', {
      sessionId,
      messageId: msg.id,
      reason,
      revision: getMessageRevision(msg),
      sortOrder,
      expectedGeneration,
      fingerprint: buildMessagePayloadFingerprint(payload)
    })
    return
  }
  rememberScheduledMessagePersist(msg.id, persistKey)
  if (!shouldCoalesceMessageUpsert(reason)) {
    if (existingPending) {
      if (existingPending.timer) clearTimeout(existingPending.timer)
      _pendingMessageUpserts.delete(pendingKey)
    }
    dispatchMessageUpsert({
      timer: null,
      sessionId,
      messageId: msg.id,
      sortOrder,
      expectedGeneration,
      reason,
      payload,
      traceMessage: msg
    })
    return
  }

  if (existingPending) {
    if (existingPending.timer) clearTimeout(existingPending.timer)
  }
  const pendingUpsert: PendingMessageUpsert = {
    timer: setTimeout(
      () => {
        dispatchMessageUpsert(pendingUpsert)
      },
      getMessageUpsertCoalesceMs(sessionId, reason)
    ),
    sessionId,
    messageId: msg.id,
    sortOrder,
    expectedGeneration,
    reason,
    payload,
    traceMessage: msg
  }
  _pendingMessageUpserts.set(pendingKey, pendingUpsert)
}

export function dbClearMessages(sessionId: string, updatedAt: number): Promise<void> {
  const workspaceId = workspaceForSession(sessionId)
  return _sessionMessageWriteQueue.enqueueStrict(sessionId, () =>
    _sessionCreationGate.runAfterCreation(sessionId, async () => {
      await invokeMessagePack(DB_MESSAGES_CLEAR_MSGPACK_CHANNEL, {
        sessionId,
        workspaceId,
        clearTasks: true,
        updatedAt
      })
      bumpMessageWriteGeneration(sessionId)
      clearPendingMessageUpsertsForSession(sessionId)
    })
  )
}

export function dbDeleteMessage(sessionId: string, messageId: string): void {
  clearPendingMessageUpsert(sessionId, messageId)
  const generation = getMessageWriteGeneration(sessionId)
  const pending = enqueueSessionMessageWrite(
    sessionId,
    () =>
      invokeMessagePack(DB_MESSAGES_DELETE_MSGPACK_CHANNEL, {
        sessionId,
        messageId,
        workspaceId: workspaceForSession(sessionId)
      }),
    generation
  )
  trackPendingMessageWrite([messageId], pending)
}

export function dbTruncateMessagesFrom(sessionId: string, fromSortOrder: number): void {
  bumpMessageWriteGeneration(sessionId)
  clearPendingMessageUpsertsForSession(sessionId, fromSortOrder)
  enqueueSessionMessageWrite(sessionId, () =>
    invokeMessagePack(DB_MESSAGES_TRUNCATE_FROM_MSGPACK_CHANNEL, {
      sessionId,
      fromSortOrder,
      workspaceId: workspaceForSession(sessionId)
    })
  )
}

export function dbListMessages(
  session: Pick<Session, 'id' | 'workspaceId'>
): Promise<MessageRow[]> {
  return invokeMessagePackBinary<MessageRow[]>(DB_MESSAGES_LIST_MSGPACK_CHANNEL, {
    sessionId: session.id,
    workspaceId: session.workspaceId ?? 'local-personal'
  })
}

export function dbListMessagesPage(args: {
  sessionId: string
  workspaceId?: string
  limit: number
  offset: number
}): Promise<MessageRow[]> {
  return invokeMessagePackBinary<MessageRow[]>(DB_MESSAGES_LIST_PAGE_MSGPACK_CHANNEL, args)
}

export function dbListMessagesRequestContext(args: {
  sessionId: string
  workspaceId?: string
  maxMessages: number
  headLimit?: number
}): Promise<MessageRow[]> {
  return invokeMessagePackBinary<MessageRow[]>(DB_MESSAGES_REQUEST_CONTEXT_MSGPACK_CHANNEL, args)
}

export function dbListMessagesWindowAround(args: {
  sessionId: string
  workspaceId?: string
  messageId?: string | null
  sortOrder?: number | null
  limit: number
}): Promise<MessageWindowResult> {
  return invokeMessagePackBinary<MessageWindowResult>(
    DB_MESSAGES_WINDOW_AROUND_MSGPACK_CHANNEL,
    args
  )
}

export async function dbInsertCompactArtifacts(
  sessionId: string,
  artifacts: UnifiedMessage[],
  options: {
    insertBeforeMessageId?: string | null
    insertSortOrder: number
  }
): Promise<MessageInsertArtifactsResult> {
  const generation = getMessageWriteGeneration(sessionId)
  let result: MessageInsertArtifactsResult | null = null
  const artifactIds = artifacts.map((artifact) => artifact.id)

  if (options.insertBeforeMessageId) {
    flushPendingMessageUpsert(sessionId, options.insertBeforeMessageId)
  }
  for (const artifactId of artifactIds) {
    clearPendingMessageUpsert(sessionId, artifactId)
  }

  const pending = enqueueSessionMessageWrite(
    sessionId,
    async () => {
      result = await invokeMessagePack<MessageInsertArtifactsResult>(
        DB_MESSAGES_INSERT_ARTIFACTS_MSGPACK_CHANNEL,
        {
          sessionId,
          workspaceId: workspaceForSession(sessionId),
          insertBeforeMessageId: options.insertBeforeMessageId ?? null,
          insertSortOrder: Math.max(0, Math.floor(options.insertSortOrder)),
          messages: artifacts.map((msg, index) => ({
            id: msg.id,
            role: msg.role,
            content: JSON.stringify(sanitizeMessageContentForPersistence(msg.content)),
            meta: msg.meta ? JSON.stringify(msg.meta) : null,
            createdAt: msg.createdAt,
            usage: msg.usage ? JSON.stringify(msg.usage) : null,
            sortOrder: Math.max(0, Math.floor(options.insertSortOrder)) + index
          }))
        }
      )
    },
    generation
  )
  trackPendingMessageWrite(artifactIds, pending)
  await pending

  const resolvedResult = result as MessageInsertArtifactsResult | null
  if (!resolvedResult) {
    throw new Error('Compact artifact insert was skipped by a newer message rewrite')
  }
  if (!resolvedResult.success) {
    throw new Error(resolvedResult.error || 'Compact artifact insert failed')
  }
  return resolvedResult
}

// --- Debounced message persistence for streaming ---

const _pendingFlush = new Map<string, ReturnType<typeof setTimeout>>()
export const _streamingDirtyMessageIds = new Set<string>()
export const _activeStreamingMessageIds = new Set<string>()
const _lastPersistedMessageRevisions = new Map<string, number>()
const _lastPersistedMessageContentSizes = new Map<string, number>()
const _lastScheduledMessagePersistKeys = new Map<string, string>()

const MAX_PERSISTED_MESSAGE_REVISION_CACHE = 2_000
// Streaming deltas update the renderer every frame, but DB persistence only needs
// a crash-recovery checkpoint. Keep this deliberately coarse and force one final
// write when streaming ends.
const STREAMING_PERIODIC_FLUSH_MS = 30_000
const _streamingFlushIntervals = new Map<
  string,
  { msgId: string; intervalId: ReturnType<typeof setInterval> }
>()

function shouldLogWidgetTrace(): boolean {
  try {
    return localStorage.getItem('ola.widgetTrace') === '1'
  } catch {
    return false
  }
}

export function logWidgetTrace(
  level: 'log' | 'trace',
  message: string,
  details: Record<string, unknown>
): void {
  if (!shouldLogWidgetTrace()) return
  if (level === 'trace') {
    console.debug(message, details)
  } else {
    console.info(message, details)
  }
}

function getMessageRevision(msg: UnifiedMessage): number {
  return msg._revision ?? 0
}

function rememberPersistedMessageRevision(msg: UnifiedMessage): void {
  _lastPersistedMessageRevisions.set(msg.id, getMessageRevision(msg))
  while (_lastPersistedMessageRevisions.size > MAX_PERSISTED_MESSAGE_REVISION_CACHE) {
    const oldest = _lastPersistedMessageRevisions.keys().next().value
    if (!oldest) break
    _lastPersistedMessageRevisions.delete(oldest)
  }
}

function hasPersistedCurrentRevision(msg: UnifiedMessage): boolean {
  return _lastPersistedMessageRevisions.get(msg.id) === getMessageRevision(msg)
}

function estimateMessagePersistenceSize(msg: UnifiedMessage): number {
  if (typeof msg.content === 'string') return msg.content.length
  try {
    return JSON.stringify(msg.content).length
  } catch {
    return 0
  }
}

function buildMessagePersistKey(
  payload: MessageUpsertPayload,
  sortOrder: number,
  expectedGeneration: number
): string {
  return `${expectedGeneration}:${sortOrder}:${buildMessagePayloadFingerprint(payload)}`
}

function rememberScheduledMessagePersist(messageId: string, persistKey: string): void {
  _lastScheduledMessagePersistKeys.set(messageId, persistKey)
  while (_lastScheduledMessagePersistKeys.size > MAX_PERSISTED_MESSAGE_REVISION_CACHE) {
    const oldest = _lastScheduledMessagePersistKeys.keys().next().value
    if (!oldest) break
    _lastScheduledMessagePersistKeys.delete(oldest)
  }
}

export function hasPendingLocalMessageWrite(messageId: string): boolean {
  return (
    _activeStreamingMessageIds.has(messageId) ||
    _streamingDirtyMessageIds.has(messageId) ||
    _pendingFlush.has(messageId) ||
    _pendingMessageWriteCounts.has(messageId)
  )
}

export function flushStreamingMessageIfDirty(
  sessionId: string,
  msgId: string,
  getState: () => ChatStore,
  force = false
): void {
  if (!force) {
    flushDeferredMessageAdds(sessionId)
  }

  const isDirty = _streamingDirtyMessageIds.has(msgId)
  if (!force && !isDirty) return

  const session = getSessionByIdFromState(getState(), sessionId)
  const msg = session?.messages.find((m) => m.id === msgId)
  if (!msg) {
    _streamingDirtyMessageIds.delete(msgId)
    return
  }

  if (hasPersistedCurrentRevision(msg)) {
    _streamingDirtyMessageIds.delete(msgId)
    logMessageUpsertDebug('[ChatStore] streaming flush skipped current revision', {
      sessionId,
      msgId,
      force,
      revision: getMessageRevision(msg)
    })
    return
  }

  const contentSize = estimateMessagePersistenceSize(msg)
  const previousContentSize = _lastPersistedMessageContentSizes.get(msg.id)
  if (
    !force &&
    previousContentSize !== undefined &&
    Math.abs(contentSize - previousContentSize) < MESSAGE_UPSERT_MIN_CHANGED_CHARS
  ) {
    logMessageUpsertDebug('[ChatStore] streaming checkpoint skipped small content delta', {
      sessionId,
      msgId,
      revision: getMessageRevision(msg),
      changedChars: Math.abs(contentSize - previousContentSize),
      minChangedChars: MESSAGE_UPSERT_MIN_CHANGED_CHARS
    })
    return
  }

  _streamingDirtyMessageIds.delete(msgId)
  dbUpsertMessage(
    sessionId,
    msg,
    resolveMessageSortOrder(session, msgId),
    undefined,
    force ? 'streaming-final' : 'streaming-checkpoint'
  )
  rememberPersistedMessageRevision(msg)
  _lastPersistedMessageContentSizes.set(msg.id, contentSize)
  logMessageUpsertDebug('[ChatStore] streaming flush persisted', {
    sessionId,
    msgId,
    force,
    revision: getMessageRevision(msg),
    intervalMs: STREAMING_PERIODIC_FLUSH_MS
  })
}

export function startStreamingPeriodicFlush(
  sessionId: string,
  msgId: string,
  getState: () => ChatStore
): void {
  const existing = _streamingFlushIntervals.get(sessionId)
  if (existing?.msgId === msgId) return

  stopStreamingPeriodicFlush(sessionId)
  const intervalId = setInterval(() => {
    flushStreamingMessageIfDirty(sessionId, msgId, getState)
  }, STREAMING_PERIODIC_FLUSH_MS)
  _streamingFlushIntervals.set(sessionId, { msgId, intervalId })
}

export function stopStreamingPeriodicFlush(sessionId: string): void {
  const entry = _streamingFlushIntervals.get(sessionId)
  if (entry) {
    clearInterval(entry.intervalId)
    _streamingFlushIntervals.delete(sessionId)
  }
}

export const _deferredMessageAdds: Array<{
  sessionId: string
  msg: UnifiedMessage
  sortOrder: number
}> = []

export function clearDeferredMessageAdds(sessionId: string, fromSortOrder = 0): void {
  for (let i = _deferredMessageAdds.length - 1; i >= 0; i--) {
    const entry = _deferredMessageAdds[i]
    if (entry.sessionId === sessionId && entry.sortOrder >= fromSortOrder) {
      _deferredMessageAdds.splice(i, 1)
    }
  }
}

export function clearDeferredMessageAddById(sessionId: string, messageId: string): void {
  for (let i = _deferredMessageAdds.length - 1; i >= 0; i--) {
    const entry = _deferredMessageAdds[i]
    if (entry.sessionId === sessionId && entry.msg.id === messageId) {
      _deferredMessageAdds.splice(i, 1)
    }
  }
}

export function flushDeferredMessageAdds(sessionId: string): number {
  const toFlush: typeof _deferredMessageAdds = []
  for (let i = _deferredMessageAdds.length - 1; i >= 0; i--) {
    if (_deferredMessageAdds[i].sessionId === sessionId) {
      toFlush.push(_deferredMessageAdds[i])
      _deferredMessageAdds.splice(i, 1)
    }
  }
  if (toFlush.length === 0) return 0
  toFlush.reverse()
  dbAddMessageBatch(
    sessionId,
    toFlush.map(({ msg, sortOrder }) => ({ msg, sortOrder }))
  )
  return toFlush.length
}

export function dbFlushMessage(sessionId: string, msg: UnifiedMessage): void {
  if (_activeStreamingMessageIds.has(msg.id)) {
    _streamingDirtyMessageIds.add(msg.id)
    return
  }
  if (Array.isArray(msg.content)) {
    for (const b of msg.content) {
      if (
        b &&
        typeof b === 'object' &&
        (b as { type?: unknown }).type === 'tool_use' &&
        (b as { name?: unknown }).name === 'visualize_show_widget'
      ) {
        const input = (b as { input?: Record<string, unknown> }).input ?? {}
        if (Object.keys(input).length === 0) {
          logWidgetTrace('trace', '[WidgetTrace] dbFlushMessage sees EMPTY input', {
            msgId: msg.id,
            toolUseId: (b as { id?: string }).id
          })
        }
      }
    }
  }
  const key = msg.id
  const generation = getMessageWriteGeneration(sessionId)
  const existing = _pendingFlush.get(key)
  if (existing) clearTimeout(existing)
  _pendingFlush.set(
    key,
    setTimeout(() => {
      _pendingFlush.delete(key)
      const session = getSessionByIdFromState(getChatState(), sessionId)
      dbUpsertMessage(
        sessionId,
        msg,
        resolveMessageSortOrder(session, msg.id),
        generation,
        'message-debounce'
      )
    }, 2000)
  )
}

export function dbFlushMessageImmediate(sessionId: string, msg: UnifiedMessage): void {
  if (_activeStreamingMessageIds.has(msg.id)) {
    _streamingDirtyMessageIds.add(msg.id)
    return
  }
  const existing = _pendingFlush.get(msg.id)
  if (existing) {
    clearTimeout(existing)
    _pendingFlush.delete(msg.id)
  }
  const session = getSessionByIdFromState(getChatState(), sessionId)
  dbUpsertMessage(
    sessionId,
    msg,
    resolveMessageSortOrder(session, msg.id),
    undefined,
    'message-immediate'
  )
}

export function clearPendingMessageFlushes(messageIds: string[]): void {
  const messageIdSet = new Set(messageIds)
  for (const [key, pendingUpsert] of _pendingMessageUpserts.entries()) {
    if (!messageIdSet.has(pendingUpsert.messageId)) continue
    if (pendingUpsert.timer) clearTimeout(pendingUpsert.timer)
    _pendingMessageUpserts.delete(key)
  }
  for (const messageId of messageIds) {
    _lastPersistedMessageRevisions.delete(messageId)
    _lastPersistedMessageContentSizes.delete(messageId)
    _lastScheduledMessagePersistKeys.delete(messageId)
    const pending = _pendingFlush.get(messageId)
    if (!pending) continue
    clearTimeout(pending)
    _pendingFlush.delete(messageId)
  }
}

export function scheduleAfterNextPaint(callback: () => void): void {
  if (typeof window === 'undefined') {
    setTimeout(callback, 0)
    return
  }
  window.requestAnimationFrame(() => {
    window.setTimeout(callback, 0)
  })
}

export function cleanupDeletedSessionMessages(messageIds: string[]): void {
  if (messageIds.length === 0) return
  clearPendingMessageFlushes(messageIds)
  for (const messageId of messageIds) {
    _streamingDirtyMessageIds.delete(messageId)
  }
}

let _deferredSessionMaintenanceToken = 0
let _deferredSessionMaintenanceTimer: ReturnType<typeof setTimeout> | null = null
let _activeSessionHydrationToken = 0

export function scheduleDeferredSessionMaintenance(getState: () => ChatStore, delayMs = 160): void {
  const token = ++_deferredSessionMaintenanceToken
  if (_deferredSessionMaintenanceTimer) {
    clearTimeout(_deferredSessionMaintenanceTimer)
    _deferredSessionMaintenanceTimer = null
  }

  scheduleAfterNextPaint(() => {
    if (token !== _deferredSessionMaintenanceToken) return
    _deferredSessionMaintenanceTimer = setTimeout(() => {
      if (token !== _deferredSessionMaintenanceToken) return
      _deferredSessionMaintenanceTimer = null
      getState().releaseDormantSessions()
    }, delayMs)
  })
}

export function scheduleActiveSessionHydration(
  getState: () => ChatStore,
  sessionId: string,
  options: { fallbackPlanId?: string | null } = {}
): void {
  const token = ++_activeSessionHydrationToken
  scheduleAfterNextPaint(() => {
    if (token !== _activeSessionHydrationToken) return
    if (getState().activeSessionId !== sessionId) return

    void useTaskStore.getState().loadTasksForSession(sessionId)
    void getState()
      .loadRecentSessionMessages(sessionId)
      .finally(() => scheduleDeferredSessionMaintenance(getState))

    void usePlanStore
      .getState()
      .loadPlanForSession(sessionId)
      .then((loadedPlan) => {
        if (token !== _activeSessionHydrationToken) return
        if (getState().activeSessionId !== sessionId) return
        usePlanStore.getState().setActivePlan(loadedPlan?.id ?? options.fallbackPlanId ?? null)
      })
  })
}

export function cancelActiveSessionHydration(): void {
  _activeSessionHydrationToken += 1
}

// --- RAF-batched streaming delta buffer ---
// Multiple tokens arrive per animation frame; batching them into a single
// set() call reduces Zustand/React re-renders from ~100/s to ≤60/s.
const _pendingStreamDeltas: StreamDelta[] = []
let _streamDeltaRafId: number | null = null

export function backfillStreamingMessage(
  state: Pick<ChatStore, 'activeSessionId' | 'streamingMessageId' | 'streamingMessages'>,
  sessionId: string,
  msgId: string
): void {
  if (_streamingBackfillBlockedSessionIds.has(sessionId)) return
  if (state.streamingMessages[sessionId] !== msgId) {
    state.streamingMessages[sessionId] = msgId
  }
  if (sessionId === state.activeSessionId && state.streamingMessageId !== msgId) {
    state.streamingMessageId = msgId
  }
}

function groupStreamDeltasBySession(deltas: StreamDelta[]): Map<string, StreamDelta[]> {
  const bySession = new Map<string, StreamDelta[]>()
  for (const delta of deltas) {
    let arr = bySession.get(delta.sessionId)
    if (!arr) {
      arr = []
      bySession.set(delta.sessionId, arr)
    }
    arr.push(delta)
  }
  return bySession
}

function applyStreamDeltas(
  bySession: Map<string, StreamDelta[]>,
  affectedMessages: Array<{ sessionId: string; msgId: string }>
): void {
  setChatState((state) => {
    const now = Date.now()
    for (const [sessionId, sessionDeltas] of bySession) {
      const session = getSessionByIdFromState(state, sessionId)
      if (!session) continue

      const msgMap = new Map<string, UnifiedMessage>()
      for (const msg of session.messages) msgMap.set(msg.id, msg)

      for (const delta of sessionDeltas) {
        const msg = msgMap.get(delta.msgId)
        if (!msg) continue
        backfillStreamingMessage(state, sessionId, delta.msgId)

        if (delta.kind === 'text') {
          if (typeof msg.content === 'string') {
            msg.content += delta.text
          } else {
            const blocks = msg.content as ContentBlock[]
            const lastBlock = blocks[blocks.length - 1]
            if (lastBlock?.type === 'text') {
              ;(lastBlock as TextBlock).text += delta.text
            } else {
              blocks.push({ type: 'text', text: delta.text })
            }
          }
        } else {
          if (typeof msg.content === 'string') {
            msg.content = [{ type: 'thinking', thinking: delta.thinking, startedAt: now }]
          } else {
            const blocks = msg.content as ContentBlock[]
            let target: ThinkingBlock | null = null
            for (let i = blocks.length - 1; i >= 0; i--) {
              const b = blocks[i]
              if (b.type === 'thinking' && !(b as ThinkingBlock).completedAt) {
                target = b as ThinkingBlock
                break
              }
            }
            if (target) {
              target.thinking = stripThinkTagMarkers(`${target.thinking}${delta.thinking}`)
            } else {
              blocks.push({ type: 'thinking', thinking: delta.thinking, startedAt: now })
            }
          }
        }

        bumpMessageRevision(msg)
        affectedMessages.push({ sessionId, msgId: delta.msgId })
      }
    }
  })
}

function persistAffectedMessages(
  affectedMessages: Array<{ sessionId: string; msgId: string }>
): void {
  if (affectedMessages.length === 0) return

  const state = getChatState()
  const seen = new Set<string>()
  for (const { sessionId, msgId } of affectedMessages) {
    const key = `${sessionId}\u0000${msgId}`
    if (seen.has(key)) continue
    seen.add(key)
    const session = getSessionByIdFromState(state, sessionId)
    if (!session) continue
    const msg = session.messages.find((m) => m.id === msgId)
    if (msg) dbFlushMessage(sessionId, msg)
  }
}

export function enqueueStreamDelta(delta: StreamDelta): void {
  _pendingStreamDeltas.push(delta)
  if (_streamDeltaRafId !== null) return
  _streamDeltaRafId = requestAnimationFrame(flushStreamDeltas)
}

export function flushPendingStreamDeltasForMessage(sessionId: string, msgId: string): void {
  if (_pendingStreamDeltas.length === 0) return

  const matching: StreamDelta[] = []
  for (let index = _pendingStreamDeltas.length - 1; index >= 0; index -= 1) {
    const delta = _pendingStreamDeltas[index]
    if (delta.sessionId !== sessionId || delta.msgId !== msgId) continue
    matching.push(delta)
    _pendingStreamDeltas.splice(index, 1)
  }

  if (matching.length === 0) return

  matching.reverse()
  const affectedMessages: Array<{ sessionId: string; msgId: string }> = []
  applyStreamDeltas(groupStreamDeltasBySession(matching), affectedMessages)
  persistAffectedMessages(affectedMessages)
}

export function discardPendingStreamDeltasForMessage(sessionId: string, msgId: string): void {
  for (let index = _pendingStreamDeltas.length - 1; index >= 0; index -= 1) {
    const delta = _pendingStreamDeltas[index]
    if (delta.sessionId === sessionId && delta.msgId === msgId) {
      _pendingStreamDeltas.splice(index, 1)
    }
  }
}

function flushStreamDeltas(): void {
  _streamDeltaRafId = null
  if (_pendingStreamDeltas.length === 0) return

  const deltas = _pendingStreamDeltas.splice(0)
  const affectedMessages: Array<{ sessionId: string; msgId: string }> = []
  applyStreamDeltas(groupStreamDeltasBySession(deltas), affectedMessages)
  persistAffectedMessages(affectedMessages)
}
