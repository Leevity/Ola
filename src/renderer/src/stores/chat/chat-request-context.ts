import { nanoid } from 'nanoid'
import {
  legacyModelSource,
  parseModelSource,
  type ModelSource
} from '../../../../shared/runtime/model-source'
import type { ContentBlock, ToolUseBlock, UnifiedMessage } from '../../lib/api/types'
import { useAgentStore } from '../agent-store'
import { usePlanStore } from '../plan-store'
import { useSettingsStore } from '../settings-store'
import { useTaskStore } from '../task-store'
import { useTeamStore } from '../team-store'
import { useUIStore } from '../ui-store'
import { useWorkspaceStore } from '../workspace-store'
import { inferTaskProfile, normalizeTaskProfile, profileConfigFor } from '../../lib/task-profile'
import { mergeUsageSnapshot } from '../../lib/agent/usage-merge'
import {
  isCompactArtifactMessage,
  isCompactBoundaryMessage,
  resolveActiveCompactArtifacts,
  type ActiveCompactArtifacts
} from '../../lib/agent/context-compression'
import {
  dbListMessagesPage,
  dbListMessagesRequestContext,
  hasPendingLocalMessageWrite,
  sanitizeMessageContentForPersistence
} from './chat-persistence-runtime'
import {
  normalizeSessionMode,
  type ChatStore,
  type MessageRow,
  type Project,
  type ProjectRow,
  type Session,
  type SessionModelSelectionMode,
  type SessionRow
} from './chat-types'

// Initial tail shown the instant the user switches into a session. Small on
// purpose so the switch renders in ~1 frame. Older history streams in via
// the scroll-to-top load-more row.
export const INITIAL_SESSION_DISPLAY_PAGE_SIZE = 30
// Page size used when the user scrolls up past the top of the resident window.
export const RECENT_SESSION_MESSAGE_PAGE_SIZE = 30
export const MIN_INITIAL_SESSION_MESSAGE_PAGE_SIZE = 5
export const MESSAGE_WINDOW_MAX_SIZE = 120
export const MESSAGE_WINDOW_TAIL_PRESERVE = 60
export const REQUEST_CONTEXT_MAX_MESSAGES = 160
export const REQUEST_CONTEXT_HEAD_MESSAGES = 12
export const REQUEST_CONTEXT_SAFE_BOUNDARY_SCAN = 12

export function normalizeSessionModelSelectionMode(
  value?: string | null,
  providerId?: string | null,
  modelId?: string | null
): SessionModelSelectionMode {
  if (providerId && modelId && value !== 'auto') return 'manual'
  if (value === 'inherit' || value === 'auto' || value === 'manual') return value
  return 'inherit'
}

export function parseSessionModelSource(value?: string | null): ModelSource | undefined {
  if (!value) return undefined
  try {
    return parseModelSource(JSON.parse(value))
  } catch {
    return undefined
  }
}

export function sourceForSessionSelection(
  workspaceId: string,
  providerId?: string,
  modelId?: string
): ModelSource | undefined {
  if (!providerId || !modelId) return undefined
  const workspace = useWorkspaceStore
    .getState()
    .getWorkspaces()
    .find((item) => item.id === workspaceId)
  try {
    return legacyModelSource(providerId, modelId, workspace?.kind)
  } catch {
    return undefined
  }
}

export function rowToProject(row: ProjectRow): Project {
  return {
    id: row.id,
    name: row.name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    workingFolder: row.working_folder ?? undefined,
    sshConnectionId: row.ssh_connection_id ?? undefined,
    pluginId: row.plugin_id ?? undefined,
    pinned: row.pinned === 1,
    modelSource: parseSessionModelSource(row.model_source),
    workspaceId: row.workspace_id ?? 'local-personal'
  }
}

export function rowToSession(row: SessionRow, messages: UnifiedMessage[] = []): Session {
  const messageCount = row.message_count ?? messages.length
  const loadedRangeEnd = messages.length > 0 ? messageCount : 0
  const loadedRangeStart = Math.max(0, loadedRangeEnd - messages.length)
  return {
    id: row.id,
    title: row.title,
    icon: row.icon ?? undefined,
    mode: normalizeSessionMode(row.mode),
    taskProfile: normalizeTaskProfile(
      row.task_profile ?? inferTaskProfile(row.mode, row.project_id, row.working_folder)
    ),
    taskProfileLocked: row.task_profile_locked === 1,
    scenarioPolicy: row.scenario_policy ?? null,
    profileConfigSnapshot: profileConfigFor(
      normalizeTaskProfile(
        row.task_profile ?? inferTaskProfile(row.mode, row.project_id, row.working_folder)
      ),
      useSettingsStore.getState().workProfileConfig,
      useSettingsStore.getState().codeProfileConfig
    ),
    messages,
    messageCount,
    messagesLoaded: messages.length > 0 || messageCount === 0,
    loadedRangeStart,
    loadedRangeEnd,
    lastKnownMessageCount: messageCount,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    projectId: row.project_id ?? undefined,
    workingFolder: row.working_folder ?? undefined,
    sshConnectionId: row.ssh_connection_id ?? undefined,
    planId: row.plan_id ?? undefined,
    pinned: row.pinned === 1,
    pluginId: row.plugin_id ?? undefined,
    externalChatId: row.external_chat_id ?? undefined,
    modelSelectionMode: normalizeSessionModelSelectionMode(
      row.model_selection_mode,
      row.provider_id,
      row.model_id
    ),
    providerId: row.provider_id ?? undefined,
    modelId: row.model_id ?? undefined,
    modelSource: parseSessionModelSource(row.model_source),
    workspaceId: row.workspace_id ?? 'local-personal'
  }
}

export function mergeSessionSummary(
  session: Session,
  next: Session,
  options?: { preserveLoadedMessages?: boolean }
): void {
  const preserveLoadedMessages = options?.preserveLoadedMessages === true
  const messageCountChanged = session.messageCount !== next.messageCount

  session.title = next.title
  session.icon = next.icon
  session.mode = next.mode
  session.taskProfile = next.taskProfile
  session.taskProfileLocked = next.taskProfileLocked
  session.scenarioPolicy = next.scenarioPolicy
  session.profileConfigSnapshot = next.profileConfigSnapshot
  session.createdAt = next.createdAt
  session.updatedAt = next.updatedAt
  session.projectId = next.projectId
  session.workingFolder = next.workingFolder
  session.sshConnectionId = next.sshConnectionId
  session.planId = next.planId
  session.pinned = next.pinned
  session.pluginId = next.pluginId
  session.externalChatId = next.externalChatId
  session.modelSelectionMode = next.modelSelectionMode
  session.providerId = next.providerId
  session.modelId = next.modelId
  session.modelSource = next.modelSource
  session.workspaceId = next.workspaceId
  // When preserveLoadedMessages is true the in-memory state may already be
  // ahead of the DB snapshot (e.g. beginUserTurn appended messages that the
  // fire-and-forget persist hasn't landed yet). Accepting a stale lower count
  // would wipe those resident messages and leave MessageList empty.
  if (preserveLoadedMessages && next.messageCount < session.messageCount) {
    return
  }

  session.messageCount = next.messageCount

  if (next.messageCount === 0) {
    session.messages = []
    session.messagesLoaded = true
    session.loadedRangeStart = 0
    session.loadedRangeEnd = 0
    session.lastKnownMessageCount = 0
    return
  }

  session.lastKnownMessageCount = next.messageCount

  if (messageCountChanged && !preserveLoadedMessages) {
    session.messages = []
    session.messagesLoaded = false
    session.loadedRangeStart = next.messageCount
    session.loadedRangeEnd = next.messageCount
    return
  }

  if (session.loadedRangeEnd > next.messageCount) {
    session.loadedRangeEnd = next.messageCount
  }
  if (session.loadedRangeStart > session.loadedRangeEnd) {
    session.loadedRangeStart = session.loadedRangeEnd
  }
}

export function rowToMessage(row: MessageRow): UnifiedMessage {
  let content: string | ContentBlock[]
  let meta: UnifiedMessage['meta']
  try {
    const parsed = JSON.parse(row.content)
    if (typeof parsed === 'string' || Array.isArray(parsed)) {
      content = parsed
    } else if (parsed == null) {
      content = ''
    } else {
      content = row.content
    }
  } catch {
    content = row.content
  }
  // Defensive: older DB rows may contain un-elided Write/Edit payloads written
  // before we lowered the inline limits. Strip them on load so the renderer
  // never has to hold a multi-MB tool_use.input in resident state.
  if (Array.isArray(content)) {
    content = sanitizeMessageContentForPersistence(content)
  }
  try {
    meta = row.meta ? (JSON.parse(row.meta) as UnifiedMessage['meta']) : undefined
  } catch {
    meta = undefined
  }
  return {
    id: row.id,
    role: row.role as UnifiedMessage['role'],
    content,
    ...(meta ? { meta } : {}),
    createdAt: row.created_at,
    usage: row.usage ? JSON.parse(row.usage) : undefined
  }
}

export function cloneImportedMessages(messages: UnifiedMessage[] | undefined): UnifiedMessage[] {
  const source = Array.isArray(messages) ? messages : []
  return cloneMessagesForNewSession(source)
}

export function cloneMessagesForNewSession(messages: UnifiedMessage[]): UnifiedMessage[] {
  const cloned = JSON.parse(JSON.stringify(messages)) as UnifiedMessage[]
  return cloned.map((message) => {
    const next = {
      ...message,
      id: nanoid()
    }
    delete next._revision
    return next
  })
}

export function trimSessionMessageWindow(
  session: Session,
  preserve: 'head' | 'tail' = 'tail'
): void {
  if (session.messages.length <= MESSAGE_WINDOW_MAX_SIZE) return
  const removableCount = session.messages.length - MESSAGE_WINDOW_MAX_SIZE

  if (preserve === 'head') {
    const trimCount = Math.min(removableCount, session.messages.length)
    if (trimCount <= 0) return
    session.messages.splice(session.messages.length - trimCount, trimCount)
    session.loadedRangeEnd = Math.max(session.loadedRangeStart, session.loadedRangeEnd - trimCount)
    return
  }

  const maxRemovable = Math.max(0, session.messages.length - MESSAGE_WINDOW_TAIL_PRESERVE)
  const trimCount = Math.min(removableCount, maxRemovable)
  if (trimCount <= 0) return
  session.messages.splice(0, trimCount)
  session.loadedRangeStart = Math.min(session.messageCount, session.loadedRangeStart + trimCount)
}

export function getMessageWindowPreserveMode(
  session: Session,
  fallback: 'head' | 'tail'
): 'head' | 'tail' {
  const status = useAgentStore.getState().runningSessions[session.id]
  if (status === 'running' || status === 'retrying') return 'tail'
  if (session.messages.some((message) => hasPendingLocalMessageWrite(message.id))) return 'tail'
  return fallback
}

function getResidentSessionIds(
  state: Pick<ChatStore, 'activeSessionId' | 'streamingMessages'>
): Set<string> {
  const residentSessionIds = new Set<string>()
  if (state.activeSessionId) {
    residentSessionIds.add(state.activeSessionId)
  }

  for (const sessionId of Object.keys(state.streamingMessages)) {
    residentSessionIds.add(sessionId)
  }

  // Any session that is currently executing (agent loop, sub-agents, background
  // processes, or team runtime) must stay resident. Otherwise a brief window
  // between execution phases (when streamingMessages is temporarily empty) can
  // cause its messages to be wiped and force MessageList into its skeleton
  // branch, producing a visible flash.
  const agentState = useAgentStore.getState()
  for (const [sessionId, status] of Object.entries(agentState.runningSessions)) {
    if (status) residentSessionIds.add(sessionId)
  }
  if (agentState.runningSubAgentSessionIdsSig) {
    for (const sessionId of agentState.runningSubAgentSessionIdsSig.split('\u0000')) {
      if (sessionId) residentSessionIds.add(sessionId)
    }
  }
  for (const process of Object.values(agentState.backgroundProcesses)) {
    if (process.sessionId && process.status === 'running') {
      residentSessionIds.add(process.sessionId)
    }
  }
  const activeTeamSessionId = useTeamStore.getState().activeTeam?.sessionId
  if (activeTeamSessionId) {
    residentSessionIds.add(activeTeamSessionId)
  }

  return residentSessionIds
}

export function releaseDormantSessionMemory(
  state: Pick<
    ChatStore,
    | 'sessions'
    | 'activeSessionId'
    | 'streamingMessages'
    | 'generatingImageMessages'
    | 'imageGenerationTimings'
  >
): void {
  const residentSessionIds = getResidentSessionIds(state)
  const releasedMessageIds = new Set<string>()
  useAgentStore.getState().releaseDormantSessionData([...residentSessionIds])
  usePlanStore.getState().releaseDormantPlans(state.activeSessionId)
  useTaskStore.getState().releaseDormantSessionTasks([...residentSessionIds])
  useUIStore.getState().releaseDormantSessionUiState(state.activeSessionId)

  for (const session of state.sessions) {
    if (residentSessionIds.has(session.id)) continue

    delete session.promptSnapshot

    if (state.streamingMessages[session.id]) continue
    if (!session.messagesLoaded && session.messages.length === 0) continue

    for (const message of session.messages) {
      releasedMessageIds.add(message.id)
    }

    session.lastKnownMessageCount = session.messageCount
    session.messagesLoaded = false
    session.messages = []
    session.loadedRangeStart = session.messageCount
    session.loadedRangeEnd = session.messageCount
  }

  if (releasedMessageIds.size === 0) return

  for (const messageId of Object.keys(state.generatingImageMessages)) {
    if (releasedMessageIds.has(messageId)) {
      delete state.generatingImageMessages[messageId]
    }
  }
  for (const messageId of Object.keys(state.imageGenerationTimings)) {
    if (releasedMessageIds.has(messageId)) {
      delete state.imageGenerationTimings[messageId]
    }
  }
}

export function isToolResultOnlyUserMessage(message: UnifiedMessage): boolean {
  return (
    message.role === 'user' &&
    Array.isArray(message.content) &&
    message.content.every((block) => block.type === 'tool_result')
  )
}

function estimateMessageWeight(message: UnifiedMessage): number {
  if (typeof message.content === 'string') return message.content.length
  if (!Array.isArray(message.content)) return 0

  let total = 0
  for (const block of message.content) {
    switch (block.type) {
      case 'text':
        total += block.text.length
        break
      case 'thinking':
        total += block.thinking.length
        break
      case 'tool_use':
        total += JSON.stringify(block.input ?? {}).length + String(block.name ?? '').length
        break
      case 'tool_result':
        total += JSON.stringify(block.content ?? '').length
        break
      default:
        total += JSON.stringify(block).length
        break
    }
  }

  return total
}

function hasToolReferenceSplit(messages: UnifiedMessage[], boundary: number): boolean {
  const compressedToolUseIds = new Set<string>()
  for (let index = 0; index < boundary; index += 1) {
    const message = messages[index]
    if (!Array.isArray(message.content)) continue
    for (const block of message.content) {
      if (block.type === 'tool_use' && block.id) {
        compressedToolUseIds.add(block.id)
      }
    }
  }

  if (compressedToolUseIds.size === 0) return false

  for (let index = boundary; index < messages.length; index += 1) {
    const message = messages[index]
    if (!Array.isArray(message.content)) continue
    for (const block of message.content) {
      if (
        block.type === 'tool_result' &&
        block.toolUseId &&
        compressedToolUseIds.has(block.toolUseId)
      ) {
        return true
      }
    }
  }

  return false
}

function normalizeRequestContextMaxMessages(value?: number | null): number | null {
  if (value === null) return null
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return REQUEST_CONTEXT_MAX_MESSAGES
  }
  return Math.max(MIN_INITIAL_SESSION_MESSAGE_PAGE_SIZE, Math.floor(value))
}

function clampRequestContext(
  messages: UnifiedMessage[],
  maxMessagesArg?: number | null
): UnifiedMessage[] {
  const maxMessages = normalizeRequestContextMaxMessages(maxMessagesArg)
  if (maxMessages === null || messages.length <= maxMessages) return messages

  let boundary = Math.max(1, messages.length - maxMessages)
  for (let attempt = 0; attempt < REQUEST_CONTEXT_SAFE_BOUNDARY_SCAN; attempt += 1) {
    if (!hasToolReferenceSplit(messages, boundary)) break
    boundary = Math.max(1, boundary - 1)
  }

  return messages.slice(boundary)
}

function clampWindowedRequestContext(
  messages: UnifiedMessage[],
  maxMessagesArg?: number | null
): UnifiedMessage[] {
  const maxMessages = normalizeRequestContextMaxMessages(maxMessagesArg)
  if (maxMessages === null || messages.length <= maxMessages) return messages

  const headCount = Math.min(
    REQUEST_CONTEXT_HEAD_MESSAGES,
    Math.max(0, Math.floor(maxMessages / 4))
  )
  const selectedIds = new Set<string>()
  for (const message of messages.slice(0, headCount)) {
    selectedIds.add(message.id)
  }
  for (const message of messages) {
    if (isCompactArtifactMessage(message)) {
      selectedIds.add(message.id)
    }
  }

  const tailBudget = Math.max(1, maxMessages - selectedIds.size)
  for (const message of messages.slice(-tailBudget)) {
    selectedIds.add(message.id)
  }

  return messages.filter((message) => selectedIds.has(message.id))
}

function isUiOnlyRequestMessage(message: UnifiedMessage): boolean {
  if (message.role !== 'system') return false
  if (message.meta?.compressionStatus) return true
  if (message.meta?.compactBoundary) return false
  if (typeof message.content === 'string') return message.content.trim().length === 0
  return Array.isArray(message.content) && message.content.length === 0
}

function stripThinkingBlocksForCompactRequest(message: UnifiedMessage): UnifiedMessage {
  if (!Array.isArray(message.content)) return message

  const content = message.content.filter((block) => block.type !== 'thinking')
  if (content.length === message.content.length) return message

  return { ...message, content }
}

function appendCompactRequestMessage(
  result: UnifiedMessage[],
  seenIds: Set<string>,
  message: UnifiedMessage | undefined,
  activeCompact: ActiveCompactArtifacts
): void {
  if (!message || seenIds.has(message.id) || isUiOnlyRequestMessage(message)) return
  if (isCompactArtifactMessage(message)) {
    if (isCompactBoundaryMessage(message)) {
      if (message.id !== activeCompact.boundaryId) return
    } else if (message.id !== activeCompact.summaryId) {
      return
    }
  }

  result.push(stripThinkingBlocksForCompactRequest(message))
  seenIds.add(message.id)
}

function collectCompactPreservedMessages(
  messages: UnifiedMessage[],
  boundaryMessage: UnifiedMessage | undefined,
  activeCompact: ActiveCompactArtifacts
): UnifiedMessage[] {
  const preservedSegment = boundaryMessage?.meta?.compactBoundary?.preservedSegment
  const preservedHeadId = preservedSegment?.headId?.trim() ?? ''
  const preservedTailId = preservedSegment?.tailId?.trim() ?? ''
  if (!preservedHeadId || !preservedTailId) return []

  const headIndex = messages.findIndex((message) => message.id === preservedHeadId)
  if (headIndex < 0) return []

  let tailIndex = -1
  for (let index = headIndex; index < messages.length; index += 1) {
    if (messages[index]?.id === preservedTailId) {
      tailIndex = index
      break
    }
  }
  if (tailIndex < headIndex) return []

  const preservedMessages: UnifiedMessage[] = []
  const seenIds = new Set<string>()
  for (const message of messages.slice(headIndex, tailIndex + 1)) {
    appendCompactRequestMessage(preservedMessages, seenIds, message, activeCompact)
  }
  return preservedMessages
}

export function applyLatestCompactRequestView(messages: UnifiedMessage[]): UnifiedMessage[] {
  const activeCompact = resolveActiveCompactArtifacts(messages)
  if (!activeCompact || activeCompact.boundaryIndex < 0) {
    return messages.filter((message) => {
      if (isUiOnlyRequestMessage(message)) return false
      if (!isCompactArtifactMessage(message)) return true
      return false
    })
  }

  const compactMessages: UnifiedMessage[] = []
  const seenIds = new Set<string>()
  const boundaryMessage = activeCompact.boundaryId
    ? messages.find((message) => message.id === activeCompact.boundaryId)
    : undefined
  const summaryMessage = activeCompact.summaryId
    ? messages.find((message) => message.id === activeCompact.summaryId)
    : undefined

  appendCompactRequestMessage(compactMessages, seenIds, boundaryMessage, activeCompact)
  appendCompactRequestMessage(compactMessages, seenIds, summaryMessage, activeCompact)

  const preservedMessages = collectCompactPreservedMessages(
    messages,
    boundaryMessage,
    activeCompact
  )
  for (const message of preservedMessages) {
    appendCompactRequestMessage(compactMessages, seenIds, message, activeCompact)
  }

  const trailingStartIndex =
    activeCompact.summaryIndex >= 0
      ? activeCompact.summaryIndex + 1
      : activeCompact.boundaryIndex + 1

  for (const message of messages.slice(Math.max(0, trailingStartIndex))) {
    if (seenIds.has(message.id)) continue
    appendCompactRequestMessage(compactMessages, seenIds, message, activeCompact)
  }

  return compactMessages
}

function mergeResidentTailWithFetchedPrefix(
  residentMessages: UnifiedMessage[],
  fetchedMessages: UnifiedMessage[],
  maxMessagesArg?: number | null
): UnifiedMessage[] {
  if (residentMessages.length === 0) return clampRequestContext(fetchedMessages, maxMessagesArg)
  if (fetchedMessages.length === 0) return clampRequestContext(residentMessages, maxMessagesArg)

  const merged = [...fetchedMessages]
  const seenIds = new Set(fetchedMessages.map((message) => message.id))
  for (const message of residentMessages) {
    if (seenIds.has(message.id)) continue
    merged.push(message)
    seenIds.add(message.id)
  }

  return clampRequestContext(merged, maxMessagesArg)
}

function mergeRequestContextRowsWithResident(
  session: Session,
  fetchedRows: MessageRow[],
  knownCount: number,
  maxMessagesArg?: number | null
): UnifiedMessage[] {
  const maxMessages = normalizeRequestContextMaxMessages(maxMessagesArg)
  const residentMessages = session.messages
  const residentStart =
    session.messagesLoaded && residentMessages.length > 0
      ? Math.max(
          0,
          Math.min(session.loadedRangeStart, session.loadedRangeEnd - residentMessages.length)
        )
      : knownCount
  const requestTailFloor = maxMessages === null ? 0 : Math.max(0, knownCount - maxMessages)
  const entriesById = new Map<
    string,
    { index: number; sequence: number; message: UnifiedMessage }
  >()

  fetchedRows.forEach((row, sequence) => {
    entriesById.set(row.id, {
      index: row.sort_order,
      sequence,
      message: rowToMessage(row)
    })
  })

  residentMessages.forEach((resident, index) => {
    const logicalIndex = Math.max(0, residentStart + index)
    const existing = entriesById.get(resident.id)
    if (existing) {
      const fetched = existing.message
      const message =
        shouldPreferResidentMessage(resident, fetched) || hasPendingLocalMessageWrite(resident.id)
          ? resident
          : resident.usage || fetched.usage
            ? {
                ...fetched,
                usage: mergeUsageSnapshot(resident.usage, fetched.usage)
              }
            : fetched
      entriesById.set(resident.id, {
        index: existing.index,
        sequence: existing.sequence,
        message
      })
      return
    }

    const shouldIncludeResident =
      maxMessages === null ||
      hasPendingLocalMessageWrite(resident.id) ||
      isCompactArtifactMessage(resident) ||
      logicalIndex >= requestTailFloor
    if (!shouldIncludeResident) return

    entriesById.set(resident.id, {
      index: logicalIndex,
      sequence: fetchedRows.length + index,
      message: resident
    })
  })

  const messages = [...entriesById.values()]
    .sort((left, right) => left.index - right.index || left.sequence - right.sequence)
    .map((entry) => entry.message)

  return clampWindowedRequestContext(messages, maxMessages)
}

export async function loadRequestContextMessages(
  session: Session,
  maxMessagesArg?: number | null
): Promise<UnifiedMessage[]> {
  const knownCount = session.messageCount ?? session.messages.length
  if (knownCount <= 0) return []
  const maxMessages = normalizeRequestContextMaxMessages(maxMessagesArg)

  const residentMessages = session.messages
  if (maxMessages === null) {
    const msgRows = await dbListMessagesPage({
      sessionId: session.id,
      workspaceId: session.workspaceId ?? 'local-personal',
      limit: knownCount,
      offset: 0
    })
    const fetchedMessages = msgRows.map(rowToMessage)
    return mergeResidentTailWithFetchedPrefix(residentMessages, fetchedMessages, maxMessages)
  }

  try {
    const requestRows = await dbListMessagesRequestContext({
      sessionId: session.id,
      workspaceId: session.workspaceId ?? 'local-personal',
      maxMessages,
      headLimit: REQUEST_CONTEXT_HEAD_MESSAGES
    })
    if (requestRows.length > 0) {
      return mergeRequestContextRowsWithResident(session, requestRows, knownCount, maxMessages)
    }
  } catch (error) {
    console.warn('[ChatStore] Failed to load request context window:', error)
  }

  if (
    session.messagesLoaded &&
    residentMessages.length > 0 &&
    session.loadedRangeStart === 0 &&
    session.loadedRangeEnd >= knownCount
  ) {
    return clampWindowedRequestContext(residentMessages, maxMessages)
  }

  const residentTailStart =
    session.messagesLoaded && residentMessages.length > 0
      ? Math.max(
          0,
          Math.min(session.loadedRangeStart, session.loadedRangeEnd - residentMessages.length)
        )
      : knownCount
  const residentWeight = residentMessages.reduce(
    (total, message) => total + estimateMessageWeight(message),
    0
  )
  const weightAdjustedLimit =
    maxMessages === null
      ? knownCount
      : residentWeight > 200_000
        ? Math.min(96, maxMessages)
        : maxMessages
  const targetLimit =
    maxMessages === null
      ? knownCount
      : Math.max(MIN_INITIAL_SESSION_MESSAGE_PAGE_SIZE, weightAdjustedLimit)
  const tailCount = Math.min(targetLimit, knownCount)
  const tailOffset = Math.max(0, knownCount - tailCount)

  if (session.messagesLoaded && residentMessages.length > 0 && residentTailStart <= tailOffset) {
    return clampRequestContext(residentMessages, maxMessages)
  }

  const fetchLimit = Math.max(0, residentTailStart - tailOffset)
  if (fetchLimit <= 0) {
    return clampRequestContext(residentMessages, maxMessages)
  }

  const msgRows = await dbListMessagesPage({
    sessionId: session.id,
    workspaceId: session.workspaceId ?? 'local-personal',
    limit: fetchLimit,
    offset: tailOffset
  })
  const fetchedMessages = msgRows.map(rowToMessage)
  return mergeResidentTailWithFetchedPrefix(residentMessages, fetchedMessages, maxMessages)
}

export function hasMeaningfulAssistantContent(message: UnifiedMessage): boolean {
  if (message.role !== 'assistant') return true
  if (typeof message.content === 'string') return message.content.trim().length > 0
  if (!Array.isArray(message.content)) return false

  return message.content.some((block) => {
    switch (block.type) {
      case 'text':
        return block.text.trim().length > 0
      case 'thinking':
        return block.thinking.trim().length > 0 || !!block.encryptedContent
      case 'tool_use':
      case 'image':
      case 'image_error':
      case 'agent_error':
        return true
      default:
        return false
    }
  })
}

function shouldPreferResidentMessage(resident: UnifiedMessage, fetched: UnifiedMessage): boolean {
  if (hasPendingLocalMessageWrite(resident.id)) return true

  const residentWeight = estimateMessageWeight(resident)
  const fetchedWeight = estimateMessageWeight(fetched)
  if (residentWeight > fetchedWeight) return true

  if (resident.usage && !fetched.usage) return true
  if (resident.meta && !fetched.meta) return true
  if (resident.providerResponseId && !fetched.providerResponseId) return true
  if (hasMeaningfulAssistantContent(resident) && !hasMeaningfulAssistantContent(fetched)) {
    return true
  }

  return false
}

export function mergeLoadedMessagesWithResident(
  session: Session,
  fetchedMessages: UnifiedMessage[],
  windowStart: number,
  fetchedWindowEnd: number,
  knownCount: number,
  fetchedSortOrders: number[] = []
): {
  messages: UnifiedMessage[]
  messageCount: number
  loadedRangeStart: number
  loadedRangeEnd: number
} {
  if (session.messages.length === 0) {
    return {
      messages: fetchedMessages,
      messageCount: Math.max(knownCount, fetchedWindowEnd),
      loadedRangeStart: windowStart,
      loadedRangeEnd: Math.max(fetchedWindowEnd, windowStart + fetchedMessages.length)
    }
  }

  const residentById = new Map(session.messages.map((message) => [message.id, message]))
  const seen = new Set<string>()
  const entries: Array<{ index: number; sequence: number; message: UnifiedMessage }> = []

  fetchedMessages.forEach((fetched, index) => {
    const resident = residentById.get(fetched.id)
    const preferResident = resident && shouldPreferResidentMessage(resident, fetched)
    const message =
      resident && preferResident
        ? resident
        : resident && (resident.usage || fetched.usage)
          ? {
              ...fetched,
              usage: mergeUsageSnapshot(resident.usage, fetched.usage)
            }
          : fetched
    entries.push({
      index: fetchedSortOrders[index] ?? windowStart + index,
      sequence: index,
      message
    })
    seen.add(fetched.id)
  })

  const residentStart = session.loadedRangeStart ?? 0
  const residentEnd = session.loadedRangeEnd ?? residentStart + session.messages.length
  session.messages.forEach((resident, index) => {
    if (seen.has(resident.id)) return
    const logicalIndex = Math.max(0, residentStart + index)
    const isResidentPrefixOutsideFetchedWindow =
      logicalIndex < windowStart && logicalIndex >= residentStart && logicalIndex < knownCount
    const isLocalTailNotInDbYet =
      logicalIndex >= windowStart &&
      logicalIndex >= fetchedWindowEnd &&
      logicalIndex < knownCount &&
      residentEnd > fetchedWindowEnd
    const isMissingFromShortDbSnapshot =
      logicalIndex >= windowStart &&
      logicalIndex < knownCount &&
      session.messageCount > fetchedMessages.length &&
      residentEnd > fetchedWindowEnd
    if (
      !hasPendingLocalMessageWrite(resident.id) &&
      !isResidentPrefixOutsideFetchedWindow &&
      !isLocalTailNotInDbYet &&
      !isMissingFromShortDbSnapshot
    ) {
      return
    }

    entries.push({
      index: logicalIndex,
      sequence: fetchedMessages.length + index,
      message: resident
    })
    seen.add(resident.id)
  })

  entries.sort((left, right) => left.index - right.index || left.sequence - right.sequence)

  const messages = entries.map((entry) => entry.message)
  const loadedRangeStart =
    entries.length > 0 ? Math.min(windowStart, ...entries.map((entry) => entry.index)) : windowStart
  const loadedRangeEnd =
    entries.length > 0
      ? Math.max(fetchedWindowEnd, ...entries.map((entry) => entry.index + 1))
      : fetchedWindowEnd
  const messageCount = Math.max(knownCount, session.messageCount, loadedRangeEnd)

  return {
    messages,
    messageCount,
    loadedRangeStart,
    loadedRangeEnd
  }
}

export function stripTrailingAssistantAgentErrors(messages: UnifiedMessage[]): {
  messages: UnifiedMessage[]
  changed: boolean
} {
  if (messages.length === 0) {
    return { messages, changed: false }
  }

  const trimmedMessages = [...messages]
  let changed = false
  while (trimmedMessages.length > 0) {
    const lastMessage = trimmedMessages[trimmedMessages.length - 1]
    if (lastMessage.role !== 'assistant' || !Array.isArray(lastMessage.content)) break

    const filteredBlocks = lastMessage.content.filter((block) => block.type !== 'agent_error')
    if (filteredBlocks.length === lastMessage.content.length) break

    changed = true
    if (filteredBlocks.length === 0) {
      trimmedMessages.pop()
      continue
    }

    trimmedMessages[trimmedMessages.length - 1] = { ...lastMessage, content: filteredBlocks }
    break
  }

  return changed ? { messages: trimmedMessages, changed: true } : { messages, changed: false }
}

function sanitizeToolReplayConsistency(messages: UnifiedMessage[]): {
  messages: UnifiedMessage[]
  changed: boolean
} {
  if (messages.length === 0) {
    return { messages, changed: false }
  }

  const validToolUseIds = new Set<string>()
  const pairedToolUseIdsByAssistantIndex = new Map<number, Set<string>>()

  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]
    if (message.role !== 'assistant' || !Array.isArray(message.content)) continue

    const blocks = message.content as ContentBlock[]
    const toolUseIds = new Set(
      blocks
        .filter((block): block is ToolUseBlock => block.type === 'tool_use')
        .map((block) => block.id)
    )
    if (toolUseIds.size === 0) continue

    const pairedToolUseIds = new Set<string>()
    for (let candidateIndex = index + 1; candidateIndex < messages.length; candidateIndex += 1) {
      const candidateMessage = messages[candidateIndex]
      if (candidateMessage.role !== 'user' || !Array.isArray(candidateMessage.content)) break

      const candidateBlocks = candidateMessage.content as ContentBlock[]
      if (!candidateBlocks.some((block) => block.type === 'tool_result')) break

      for (const block of candidateBlocks) {
        if (block.type !== 'tool_result' || !toolUseIds.has(block.toolUseId)) continue
        pairedToolUseIds.add(block.toolUseId)
        validToolUseIds.add(block.toolUseId)
      }
    }

    pairedToolUseIdsByAssistantIndex.set(index, pairedToolUseIds)
  }

  let changed = false
  const sanitizedMessages: UnifiedMessage[] = []

  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]
    if (!Array.isArray(message.content)) {
      sanitizedMessages.push(message)
      continue
    }

    const pairedToolUseIds = pairedToolUseIdsByAssistantIndex.get(index)
    const filteredBlocks = (message.content as ContentBlock[]).filter((block) => {
      if (block.type === 'tool_use') {
        return pairedToolUseIds ? pairedToolUseIds.has(block.id) : true
      }
      if (block.type === 'tool_result') {
        return validToolUseIds.has(block.toolUseId)
      }
      return true
    })

    if (filteredBlocks.length === message.content.length) {
      sanitizedMessages.push(message)
      continue
    }

    changed = true
    if (filteredBlocks.length === 0) continue
    sanitizedMessages.push({ ...message, content: filteredBlocks })
  }

  return changed ? { messages: sanitizedMessages, changed: true } : { messages, changed: false }
}

export function sanitizeToolBlocksForResend(messages: UnifiedMessage[]): {
  messages: UnifiedMessage[]
  changed: boolean
} {
  if (messages.length === 0) {
    return { messages, changed: false }
  }

  const trimmed = stripTrailingAssistantAgentErrors(messages)
  const sanitized = sanitizeToolReplayConsistency(trimmed.messages)

  if (!trimmed.changed && !sanitized.changed) {
    return { messages, changed: false }
  }

  return { messages: sanitized.messages, changed: true }
}

export function countToolReplayBlocks(messages: UnifiedMessage[]): {
  messages: number
  toolUses: number
  toolResults: number
} {
  let toolUses = 0
  let toolResults = 0
  for (const message of messages) {
    if (!Array.isArray(message.content)) continue
    for (const block of message.content) {
      if (block.type === 'tool_use') {
        toolUses += 1
      } else if (block.type === 'tool_result') {
        toolResults += 1
      }
    }
  }

  return {
    messages: messages.length,
    toolUses,
    toolResults
  }
}
