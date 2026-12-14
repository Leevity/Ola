import type { UnifiedMessage } from '../../lib/api/types'
import { invokeMessagePackBinary } from '../../lib/ipc/messagepack-ipc-client'
import {
  DB_MESSAGES_COUNT_MSGPACK_CHANNEL,
  DB_PROJECTS_LIST_MSGPACK_CHANNEL,
  DB_SESSIONS_LIST_MSGPACK_CHANNEL
} from '../../../../shared/messagepack/binary-ipc'
import { usePlanStore } from '../plan-store'
import { useTaskStore } from '../task-store'
import { useUIStore } from '../ui-store'
import { useWorkspaceStore } from '../workspace-store'
import { parseChatRoute } from '../../lib/chat-route'
import { isCompactArtifactMessage } from '../../lib/agent/context-compression'
import {
  MESSAGE_LOAD_SNAPSHOT_TAIL_SIZE,
  matchesMessageLoadSnapshot,
  syncSessionsById
} from './chat-session-index'
import {
  _streamingDirtyMessageIds,
  clearPendingMessageFlushes,
  clearPendingMessageUpsert,
  dbInsertCompactArtifacts,
  dbListMessages,
  dbListMessagesPage,
  dbListMessagesWindowAround,
  dbUpdateSession,
  scheduleDeferredSessionMaintenance,
  workspaceSessionLoadGate
} from './chat-persistence-runtime'
import {
  INITIAL_SESSION_DISPLAY_PAGE_SIZE,
  MESSAGE_WINDOW_MAX_SIZE,
  MESSAGE_WINDOW_TAIL_PRESERVE,
  MIN_INITIAL_SESSION_MESSAGE_PAGE_SIZE,
  RECENT_SESSION_MESSAGE_PAGE_SIZE,
  applyLatestCompactRequestView,
  countToolReplayBlocks,
  getMessageWindowPreserveMode,
  hasMeaningfulAssistantContent,
  isToolResultOnlyUserMessage,
  loadRequestContextMessages,
  mergeLoadedMessagesWithResident,
  rowToMessage,
  rowToProject,
  rowToSession,
  sanitizeToolBlocksForResend,
  trimSessionMessageWindow
} from './chat-request-context'
import type {
  ChatStore,
  ChatStoreGet,
  ChatStoreSet,
  MessageInsertArtifactsResult,
  ProjectRow,
  Session,
  SessionRow
} from './chat-types'

type ChatMessageWindowSlice = Pick<
  ChatStore,
  | 'loadRecentSessionMessages'
  | 'loadOlderSessionMessages'
  | 'loadNewerSessionMessages'
  | 'loadMessageWindowAround'
  | 'insertCompactArtifacts'
  | 'loadSessionMessages'
  | 'loadWindowSessionMessages'
  | 'getSessionMessagesForRequest'
  | 'getFullSessionMessagesForMutation'
  | 'loadFromDb'
>

export function createChatMessageWindowSlice(
  set: ChatStoreSet,
  get: ChatStoreGet
): ChatMessageWindowSlice {
  return {
    loadRecentSessionMessages: async (sessionId, force = false, limit) => {
      const session = get().sessions.find((s) => s.id === sessionId)
      if (!session) return
      const knownCount = session.messageCount ?? session.messages.length
      const sessionTailMessageIds = session.messages
        .slice(-MESSAGE_LOAD_SNAPSHOT_TAIL_SIZE)
        .map((message) => message.id)
      const requestedLimit = Math.max(
        MIN_INITIAL_SESSION_MESSAGE_PAGE_SIZE,
        Math.min(
          limit ?? INITIAL_SESSION_DISPLAY_PAGE_SIZE,
          knownCount || MIN_INITIAL_SESSION_MESSAGE_PAGE_SIZE
        )
      )
      if (!force && session.messagesLoaded && session.messages.length > 0) {
        const loadedAtTail = session.loadedRangeEnd === knownCount
        if (loadedAtTail && session.messages.length >= requestedLimit) return
      }
      if (knownCount === 0) {
        set((state) => {
          const target = state.sessions.find((s) => s.id === sessionId)
          if (!target) return
          target.messages = []
          target.messagesLoaded = true
          target.messageCount = 0
          target.loadedRangeStart = 0
          target.loadedRangeEnd = 0
          target.lastKnownMessageCount = 0
        })
        return
      }
      try {
        const nextLimit = Math.max(
          MIN_INITIAL_SESSION_MESSAGE_PAGE_SIZE,
          Math.min(limit ?? INITIAL_SESSION_DISPLAY_PAGE_SIZE, knownCount)
        )
        let effectiveKnownCount = knownCount
        let windowStart = Math.max(0, effectiveKnownCount - nextLimit)
        let msgRows = await dbListMessagesPage({
          sessionId,
          workspaceId: session.workspaceId ?? 'local-personal',
          limit: nextLimit,
          offset: windowStart
        })

        if (msgRows.length === 0) {
          const actualCount = await invokeMessagePackBinary<number>(
            DB_MESSAGES_COUNT_MSGPACK_CHANNEL,
            { sessionId, workspaceId: session.workspaceId ?? 'local-personal' }
          )
          if (actualCount !== effectiveKnownCount) {
            effectiveKnownCount = actualCount
            windowStart = Math.max(0, effectiveKnownCount - nextLimit)
            msgRows = await dbListMessagesPage({
              sessionId,
              workspaceId: session.workspaceId ?? 'local-personal',
              limit: nextLimit,
              offset: windowStart
            })
          }
        }

        let messages = msgRows.map(rowToMessage)
        let messageSortOrders = msgRows.map((row) => row.sort_order)

        while (
          windowStart > 0 &&
          messages.length > 0 &&
          messages.every((message) => isToolResultOnlyUserMessage(message))
        ) {
          const prependCount = Math.min(nextLimit, windowStart)
          const prependOffset = Math.max(0, windowStart - prependCount)
          const prependRows = await dbListMessagesPage({
            sessionId,
            workspaceId: session.workspaceId ?? 'local-personal',
            limit: prependCount,
            offset: prependOffset
          })
          const prependMessages = prependRows.map(rowToMessage)
          const prependSortOrders = prependRows.map((row) => row.sort_order)
          if (prependMessages.length === 0) break
          messages = [...prependMessages, ...messages]
          messageSortOrders = [...prependSortOrders, ...messageSortOrders]
          windowStart = prependOffset
        }

        const latestSession = get().sessions.find((s) => s.id === sessionId)
        if (!matchesMessageLoadSnapshot(latestSession, knownCount, sessionTailMessageIds)) {
          return
        }

        set((state) => {
          const target = state.sessions.find((s) => s.id === sessionId)
          if (!target || !matchesMessageLoadSnapshot(target, knownCount, sessionTailMessageIds)) {
            return
          }
          if (
            !force &&
            target.messagesLoaded &&
            target.loadedRangeStart === 0 &&
            target.loadedRangeEnd >= effectiveKnownCount &&
            target.messages.length >= effectiveKnownCount
          ) {
            return
          }
          const merged = mergeLoadedMessagesWithResident(
            target,
            messages,
            windowStart,
            Math.max(windowStart + messages.length, ...messageSortOrders.map((order) => order + 1)),
            effectiveKnownCount,
            messageSortOrders
          )
          target.messages = merged.messages
          target.messagesLoaded = true
          target.messageCount = merged.messageCount
          target.loadedRangeStart = merged.loadedRangeStart
          target.loadedRangeEnd = merged.loadedRangeEnd
          target.lastKnownMessageCount = merged.messageCount
          trimSessionMessageWindow(target, 'tail')
        })
      } catch (err) {
        console.error('[ChatStore] Failed to load recent session messages:', err)
      }
    },

    loadOlderSessionMessages: async (sessionId, limit = RECENT_SESSION_MESSAGE_PAGE_SIZE) => {
      const session = get().sessions.find((s) => s.id === sessionId)
      if (!session) return 0
      if (!session.messagesLoaded) {
        await get().loadRecentSessionMessages(sessionId)
      }
      const latest = get().sessions.find((s) => s.id === sessionId)
      if (!latest) return 0
      const olderCount = Math.max(0, latest.loadedRangeStart)
      if (olderCount === 0) return 0
      const nextCount = Math.min(limit, olderCount)
      let offset = olderCount - nextCount
      try {
        const msgRows = await dbListMessagesPage({
          sessionId,
          workspaceId: session.workspaceId ?? 'local-personal',
          limit: nextCount,
          offset
        })
        let olderMessages = msgRows.map(rowToMessage)

        while (
          offset > 0 &&
          olderMessages.length > 0 &&
          olderMessages.every((message) => isToolResultOnlyUserMessage(message))
        ) {
          const prependCount = Math.min(limit, offset)
          const prependOffset = Math.max(0, offset - prependCount)
          const prependRows = await dbListMessagesPage({
            sessionId,
            workspaceId: session.workspaceId ?? 'local-personal',
            limit: prependCount,
            offset: prependOffset
          })
          const prependMessages = prependRows.map(rowToMessage)
          if (prependMessages.length === 0) break
          olderMessages = [...prependMessages, ...olderMessages]
          offset = prependOffset
        }

        if (olderMessages.length === 0) return 0
        set((state) => {
          const target = state.sessions.find((s) => s.id === sessionId)
          if (!target) return
          const existingIds = new Set(target.messages.map((message) => message.id))
          const merged = olderMessages.filter((message) => !existingIds.has(message.id))
          if (merged.length === 0) return
          target.messages = [...merged, ...target.messages]
          target.messagesLoaded = true
          target.loadedRangeStart = offset
          target.loadedRangeEnd = Math.max(target.loadedRangeEnd, offset + target.messages.length)
          target.lastKnownMessageCount = target.messageCount
          trimSessionMessageWindow(target, getMessageWindowPreserveMode(target, 'head'))
        })
        return olderMessages.length
      } catch (err) {
        console.error('[ChatStore] Failed to load older session messages:', err)
        return 0
      }
    },

    loadNewerSessionMessages: async (sessionId, limit = RECENT_SESSION_MESSAGE_PAGE_SIZE) => {
      const session = get().sessions.find((s) => s.id === sessionId)
      if (!session) return 0
      if (!session.messagesLoaded) {
        await get().loadRecentSessionMessages(sessionId)
      }

      const latest = get().sessions.find((s) => s.id === sessionId)
      if (!latest) return 0
      const newerCount = Math.max(0, latest.messageCount - latest.loadedRangeEnd)
      if (newerCount === 0) return 0

      try {
        const nextCount = Math.min(limit, newerCount)
        const msgRows = await dbListMessagesPage({
          sessionId,
          workspaceId: latest.workspaceId ?? 'local-personal',
          limit: nextCount,
          offset: latest.loadedRangeEnd
        })
        const newerMessages = msgRows.map(rowToMessage)
        if (newerMessages.length === 0) return 0

        set((state) => {
          const target = state.sessions.find((candidate) => candidate.id === sessionId)
          if (!target) return
          const existingIds = new Set(target.messages.map((message) => message.id))
          const appended = newerMessages.filter((message) => !existingIds.has(message.id))
          if (appended.length === 0) return
          target.messages = [...target.messages, ...appended]
          target.messagesLoaded = true
          target.loadedRangeEnd = Math.min(
            target.messageCount,
            target.loadedRangeEnd + appended.length
          )
          target.lastKnownMessageCount = target.messageCount
          trimSessionMessageWindow(target, getMessageWindowPreserveMode(target, 'tail'))
        })
        return newerMessages.length
      } catch (err) {
        console.error('[ChatStore] Failed to load newer session messages:', err)
        return 0
      }
    },

    loadMessageWindowAround: async (
      sessionId,
      anchor,
      limit = INITIAL_SESSION_DISPLAY_PAGE_SIZE
    ) => {
      const session = get().sessions.find((s) => s.id === sessionId)
      if (!session) return
      const safeLimit = Math.max(
        MIN_INITIAL_SESSION_MESSAGE_PAGE_SIZE,
        Math.min(MESSAGE_WINDOW_MAX_SIZE, Math.floor(limit))
      )
      try {
        const result = await dbListMessagesWindowAround({
          sessionId,
          workspaceId: session.workspaceId ?? 'local-personal',
          messageId: anchor.messageId,
          sortOrder: anchor.sortOrder,
          limit: safeLimit
        })
        if (!result.success) {
          throw new Error(result.error || 'Failed to load message window')
        }

        const messages = result.rows.map(rowToMessage)
        const messageSortOrders = result.rows.map((row) => row.sort_order)
        set((state) => {
          const target = state.sessions.find((s) => s.id === sessionId)
          if (!target) return
          const merged = mergeLoadedMessagesWithResident(
            target,
            messages,
            result.start,
            result.end,
            result.total,
            messageSortOrders
          )
          target.messages = merged.messages
          target.messagesLoaded = true
          target.messageCount = result.total
          target.loadedRangeStart = merged.loadedRangeStart
          target.loadedRangeEnd = merged.loadedRangeEnd
          target.lastKnownMessageCount = result.total
          trimSessionMessageWindow(
            target,
            getMessageWindowPreserveMode(
              target,
              result.end >= result.total - MESSAGE_WINDOW_TAIL_PRESERVE ? 'tail' : 'head'
            )
          )
        })
      } catch (err) {
        console.error('[ChatStore] Failed to load message window:', err)
      }
    },

    insertCompactArtifacts: async (sessionId, artifacts, options) => {
      const artifactMessages = artifacts.filter(isCompactArtifactMessage)
      if (artifactMessages.length === 0) return false

      const session = get().sessions.find((s) => s.id === sessionId)
      if (!session) return false

      const insertBeforeMessageId = options?.insertBeforeMessageId ?? null
      const insertBeforeIndex = insertBeforeMessageId
        ? session.messages.findIndex((message) => message.id === insertBeforeMessageId)
        : -1
      const fallbackInsertSortOrder =
        typeof options?.insertSortOrder === 'number' && Number.isFinite(options.insertSortOrder)
          ? options.insertSortOrder
          : options?.insertAtEnd
            ? session.messageCount
            : insertBeforeIndex >= 0
              ? session.loadedRangeStart + insertBeforeIndex
              : session.loadedRangeEnd

      let result: MessageInsertArtifactsResult
      try {
        result = await dbInsertCompactArtifacts(sessionId, artifactMessages, {
          insertBeforeMessageId,
          insertSortOrder: fallbackInsertSortOrder
        })
      } catch (err) {
        console.error('[ChatStore] Failed to insert compact artifacts:', err)
        return false
      }

      const now = Date.now()
      const removedArtifactIds: string[] = []
      const insertedArtifactIds = artifactMessages.map((artifact) => artifact.id)

      set((state) => {
        const target = state.sessions.find((s) => s.id === sessionId)
        if (!target) return

        const oldMessageCount = target.messageCount
        const wasLoadedAtTail = target.loadedRangeEnd >= oldMessageCount
        const residentWithoutArtifacts: UnifiedMessage[] = []

        for (const message of target.messages) {
          if (isCompactArtifactMessage(message)) {
            removedArtifactIds.push(message.id)
            continue
          }
          residentWithoutArtifacts.push(message)
        }

        let residentInsertIndex = -1
        if (insertBeforeMessageId) {
          residentInsertIndex = residentWithoutArtifacts.findIndex(
            (message) => message.id === insertBeforeMessageId
          )
        }
        if (
          residentInsertIndex < 0 &&
          result.start >= target.loadedRangeStart &&
          result.start <= target.loadedRangeEnd
        ) {
          residentInsertIndex = Math.min(
            residentWithoutArtifacts.length,
            Math.max(0, result.start - target.loadedRangeStart)
          )
        }
        if (
          residentInsertIndex < 0 &&
          (options?.insertAtEnd ||
            wasLoadedAtTail ||
            result.end >= result.total - MESSAGE_WINDOW_TAIL_PRESERVE)
        ) {
          residentInsertIndex = residentWithoutArtifacts.length
        }

        const revisedArtifacts = artifactMessages.map((artifact) => ({
          ...artifact,
          _revision: (artifact._revision ?? 0) + 1
        }))
        target.messages =
          residentInsertIndex >= 0
            ? [
                ...residentWithoutArtifacts.slice(0, residentInsertIndex),
                ...revisedArtifacts,
                ...residentWithoutArtifacts.slice(residentInsertIndex)
              ]
            : residentWithoutArtifacts
        target.messagesLoaded = target.messages.length > 0 || result.total === 0
        target.messageCount = result.total
        if (wasLoadedAtTail || residentInsertIndex === residentWithoutArtifacts.length) {
          target.loadedRangeEnd = result.total
          target.loadedRangeStart = Math.max(0, result.total - target.messages.length)
          trimSessionMessageWindow(target, 'tail')
        } else {
          target.loadedRangeStart = Math.min(target.loadedRangeStart, result.total)
          target.loadedRangeEnd = Math.min(
            result.total,
            target.loadedRangeStart + target.messages.length
          )
          trimSessionMessageWindow(target, getMessageWindowPreserveMode(target, 'head'))
        }
        target.lastKnownMessageCount = result.total
        target.updatedAt = now
      })

      const touchedArtifactIds = [...new Set([...removedArtifactIds, ...insertedArtifactIds])]
      clearPendingMessageFlushes(touchedArtifactIds)
      for (const messageId of touchedArtifactIds) {
        clearPendingMessageUpsert(sessionId, messageId)
        _streamingDirtyMessageIds.delete(messageId)
      }
      dbUpdateSession(sessionId, { updatedAt: now })
      return true
    },

    loadSessionMessages: async (sessionId, force = false) => {
      const session = get().sessions.find((s) => s.id === sessionId)
      if (!session) return
      const knownCount = session.messageCount ?? session.messages.length
      const sessionTailMessageIds = session.messages
        .slice(-MESSAGE_LOAD_SNAPSHOT_TAIL_SIZE)
        .map((message) => message.id)
      const shouldSkip =
        !force &&
        session.messagesLoaded &&
        session.loadedRangeStart === 0 &&
        knownCount <= session.messages.length
      if (shouldSkip) return
      try {
        const msgRows = await dbListMessages(session)
        const messages = msgRows.map(rowToMessage)
        const messageSortOrders = msgRows.map((row) => row.sort_order)
        const latestSession = get().sessions.find((s) => s.id === sessionId)
        if (!matchesMessageLoadSnapshot(latestSession, knownCount, sessionTailMessageIds)) {
          return
        }
        set((state) => {
          const target = state.sessions.find((s) => s.id === sessionId)
          if (!target || !matchesMessageLoadSnapshot(target, knownCount, sessionTailMessageIds)) {
            return
          }
          const merged = mergeLoadedMessagesWithResident(
            target,
            messages,
            0,
            Math.max(messages.length, ...messageSortOrders.map((order) => order + 1)),
            messages.length,
            messageSortOrders
          )
          target.messages = merged.messages
          target.messagesLoaded = true
          target.messageCount = merged.messageCount
          target.loadedRangeStart = merged.loadedRangeStart
          target.loadedRangeEnd = merged.loadedRangeEnd
          target.lastKnownMessageCount = merged.messageCount
        })
      } catch (err) {
        console.error('[ChatStore] Failed to load session messages:', err)
      }
    },

    loadWindowSessionMessages: async (sessionId, offset, limit) => {
      const session = get().sessions.find((s) => s.id === sessionId)
      if (!session) return
      const knownCount = session.messageCount ?? session.messages.length
      const sessionTailMessageIds = session.messages
        .slice(-MESSAGE_LOAD_SNAPSHOT_TAIL_SIZE)
        .map((message) => message.id)
      const safeOffset = Math.max(0, offset)
      const safeLimit = Math.max(MIN_INITIAL_SESSION_MESSAGE_PAGE_SIZE, limit)
      try {
        const msgRows = await dbListMessagesPage({
          sessionId,
          workspaceId: session.workspaceId ?? 'local-personal',
          limit: safeLimit,
          offset: safeOffset
        })
        const messages = msgRows.map(rowToMessage)
        const messageSortOrders = msgRows.map((row) => row.sort_order)
        const latestSession = get().sessions.find((s) => s.id === sessionId)
        if (!matchesMessageLoadSnapshot(latestSession, knownCount, sessionTailMessageIds)) {
          return
        }
        set((state) => {
          const target = state.sessions.find((s) => s.id === sessionId)
          if (!target || !matchesMessageLoadSnapshot(target, knownCount, sessionTailMessageIds)) {
            return
          }
          const merged = mergeLoadedMessagesWithResident(
            target,
            messages,
            safeOffset,
            Math.max(safeOffset + messages.length, ...messageSortOrders.map((order) => order + 1)),
            knownCount,
            messageSortOrders
          )
          target.messages = merged.messages
          target.messagesLoaded = true
          target.messageCount = merged.messageCount
          target.loadedRangeStart = merged.loadedRangeStart
          target.loadedRangeEnd = merged.loadedRangeEnd
          target.lastKnownMessageCount = merged.messageCount
          trimSessionMessageWindow(target, 'tail')
        })
      } catch (err) {
        console.error('[ChatStore] Failed to load window session messages:', err)
      }
    },

    getSessionMessagesForRequest: async (sessionId, options) => {
      const session = get().sessions.find((s) => s.id === sessionId)
      if (!session) return []
      const includeTrailingAssistantPlaceholder =
        options?.includeTrailingAssistantPlaceholder ?? true

      let messages = await loadRequestContextMessages(session, options?.requestContextMaxMessages)
      const initialShape = countToolReplayBlocks(messages)
      const preCompactSanitized = sanitizeToolBlocksForResend(messages)
      messages = applyLatestCompactRequestView(preCompactSanitized.messages)
      const postCompactSanitized = sanitizeToolBlocksForResend(messages)
      messages = postCompactSanitized.messages
      if (preCompactSanitized.changed || postCompactSanitized.changed) {
        console.warn('[ChatStore] Sanitized tool replay request context', {
          sessionId,
          preCompactChanged: preCompactSanitized.changed,
          postCompactChanged: postCompactSanitized.changed,
          before: initialShape,
          after: countToolReplayBlocks(messages)
        })
      }

      // Always strip empty assistant messages — they cause API errors ("must not be empty").
      // When includeTrailingAssistantPlaceholder is true we still keep a trailing assistant
      // message that has real content (used for the "continue" bubble path).
      messages = messages.filter((message, index) => {
        if (message.role !== 'assistant') return true
        if (hasMeaningfulAssistantContent(message)) return true
        // Keep a trailing assistant placeholder only when the caller explicitly opts in
        // (i.e. continuing on an existing bubble that already has content).
        if (includeTrailingAssistantPlaceholder && index === messages.length - 1) return true
        return false
      })

      return messages
    },

    getFullSessionMessagesForMutation: async (sessionId) => {
      const session = get().sessions.find((s) => s.id === sessionId)
      if (!session) return []
      return loadRequestContextMessages(session, null)
    },

    loadFromDb: async () => {
      const workspaceId = useWorkspaceStore.getState().activeWorkspaceId
      const loadToken = workspaceSessionLoadGate.begin(workspaceId)
      const isCurrentLoad = (): boolean =>
        workspaceSessionLoadGate.accepts(loadToken, useWorkspaceStore.getState().activeWorkspaceId)
      try {
        const isInitialLoad = !get()._loaded
        const initialRoute =
          isInitialLoad && typeof window !== 'undefined'
            ? parseChatRoute(window.location.hash)
            : null
        const [projectRows, sessionRows] = await Promise.all([
          invokeMessagePackBinary<ProjectRow[]>(DB_PROJECTS_LIST_MSGPACK_CHANNEL, {
            workspaceId
          }),
          invokeMessagePackBinary<SessionRow[]>(DB_SESSIONS_LIST_MSGPACK_CHANNEL, {
            workspaceId
          })
        ])
        if (!isCurrentLoad()) return
        let projects = projectRows
          .filter((row) => (row.workspace_id ?? 'local-personal') === workspaceId)
          .map(rowToProject)

        if (projects.length === 0) {
          const ensured = await get().ensureDefaultProject()
          if (!isCurrentLoad()) return
          projects = ensured ? [ensured] : []
        }

        const projectMap = new Map(projects.map((project) => [project.id, project]))

        const sessions: Session[] = sessionRows
          .filter((row) => (row.workspace_id ?? 'local-personal') === workspaceId)
          .map((row) => {
            const session = rowToSession(row, [])
            if (session.projectId) {
              const project = projectMap.get(session.projectId)
              if (project) {
                session.workingFolder = project.workingFolder
                session.sshConnectionId = project.sshConnectionId
              }
            }
            if (session.messageCount === 0) {
              session.messagesLoaded = true
              session.loadedRangeStart = 0
              session.loadedRangeEnd = 0
              session.lastKnownMessageCount = 0
            }
            return session
          })

        if (!isCurrentLoad()) return

        let nextActiveSessionId: string | null = null
        let nextActiveProjectId: string | null = null

        set((state) => {
          state.projects = projects
          state.sessions = sessions
          syncSessionsById(state)
          state._loaded = true

          const routeSessionId =
            initialRoute?.sessionId &&
            sessions.some((session) => session.id === initialRoute.sessionId)
              ? initialRoute.sessionId
              : null
          const preservedActiveSessionId =
            state.activeSessionId &&
            sessions.some((session) => session.id === state.activeSessionId)
              ? state.activeSessionId
              : null

          nextActiveSessionId = isInitialLoad
            ? routeSessionId
            : (preservedActiveSessionId ?? sessions[0]?.id ?? null)
          state.activeSessionId = nextActiveSessionId

          const activeSession = sessions.find((session) => session.id === nextActiveSessionId)
          const routeProjectId =
            initialRoute?.projectId &&
            projects.some((project) => project.id === initialRoute.projectId)
              ? initialRoute.projectId
              : null
          if (activeSession) {
            nextActiveProjectId = activeSession.projectId ?? null
          } else {
            nextActiveProjectId =
              routeProjectId ??
              state.activeProjectId ??
              projects.find((project) => !project.pluginId)?.id ??
              projects[0]?.id ??
              null
          }
          state.activeProjectId = nextActiveProjectId
        })

        useUIStore
          .getState()
          .pruneWorkspaceSessionTabs(workspaceId, new Set(sessions.map((session) => session.id)))

        if (nextActiveSessionId) {
          const planStore = usePlanStore.getState()
          const [, , activePlan] = await Promise.all([
            get().loadRecentSessionMessages(nextActiveSessionId),
            useTaskStore.getState().loadTasksForSession(nextActiveSessionId),
            planStore.loadPlanForSession(nextActiveSessionId)
          ])
          planStore.setActivePlan(activePlan?.id ?? null)
        } else {
          useTaskStore.getState().clearTasks()
          usePlanStore.getState().setActivePlan(null)
        }
        if (!isCurrentLoad()) return
        useUIStore.getState().syncSessionScopedState(nextActiveSessionId, nextActiveProjectId)
        scheduleDeferredSessionMaintenance(get)
      } catch (err) {
        if (!isCurrentLoad()) return
        console.error('[ChatStore] Failed to load from DB:', err)
        set({ _loaded: true })
      }
    }
  }
}
