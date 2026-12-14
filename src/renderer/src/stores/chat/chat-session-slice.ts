import { nanoid } from 'nanoid'
import { toast } from 'sonner'
import i18n from '../../locales'
import { waitForSessionRunToSettle } from '../../lib/agent/session-run-lifecycle'
import { inferTaskProfile, normalizeTaskProfile, profileConfigFor } from '../../lib/task-profile'
import { useAgentStore } from '../agent-store'
import { useBackgroundSessionStore } from '../background-session-store'
import { useInputDraftStore } from '../input-draft-store'
import { usePlanStore } from '../plan-store'
import { useProviderStore } from '../provider-store'
import { useSettingsStore } from '../settings-store'
import { useTaskStore } from '../task-store'
import { useTeamStore } from '../team-store'
import { useUIStore } from '../ui-store'
import { useWorkspaceStore } from '../workspace-store'
import { invalidateVisibleSessionCacheBridge as invalidateVisibleSessionCache } from './session-visibility-bridge'
import { dedupeSessionsById, syncSessionsById } from './chat-session-index'
import {
  _activeStreamingMessageIds,
  _pendingSessionDeletes,
  _sessionDeleteWriteBarriers,
  _streamingDirtyMessageIds,
  bumpMessageWriteGeneration,
  cancelActiveSessionHydration,
  cleanupDeletedSessionMessages,
  clearDeferredMessageAdds,
  clearPendingMessageFlushes,
  dbAddMessage,
  dbClearAllSessions,
  dbClearMessages,
  dbCreateProject,
  dbCreateSession,
  dbDeleteSession,
  dbUpdateSession,
  dbUpsertMessage,
  scheduleActiveSessionHydration,
  scheduleAfterNextPaint,
  scheduleDeferredSessionMaintenance
} from './chat-persistence-runtime'
import {
  cloneImportedMessages,
  cloneMessagesForNewSession,
  mergeSessionSummary,
  normalizeSessionModelSelectionMode,
  rowToSession,
  sourceForSessionSelection
} from './chat-request-context'
import {
  normalizeSessionMode,
  type ChatStore,
  type ChatStoreGet,
  type ChatStoreSet,
  type Project,
  type Session,
  type SessionModelSelectionMode
} from './chat-types'

type ChatSessionSlice = Pick<
  ChatStore,
  | 'createSession'
  | 'deleteSession'
  | 'setActiveSession'
  | 'updateSessionTitle'
  | 'updateSessionIcon'
  | 'updateSessionMode'
  | 'updateSessionTaskProfile'
  | 'lockSessionTaskProfile'
  | 'setWorkingFolder'
  | 'setSshConnectionId'
  | 'setSessionModelManual'
  | 'setSessionModelAuto'
  | 'setSessionModelInherit'
  | 'updateSessionModel'
  | 'clearSessionModelBinding'
  | 'setSessionPlanId'
  | 'setSessionPromptSnapshot'
  | 'clearSessionPromptSnapshot'
  | 'togglePinSession'
  | 'restoreSession'
  | 'importSession'
  | 'importProjectArchive'
  | 'clearAllSessions'
  | 'upsertSessionFromSync'
  | 'removeSessionFromSync'
  | 'clearSessionMessages'
  | 'duplicateSession'
  | 'forkSessionFromMessage'
>

export function createChatSessionSlice(
  set: ChatStoreSet,
  get: ChatStoreGet
): ChatSessionSlice {
  return {
    createSession: (mode, projectId, options) => {
      const id = nanoid()
      const now = Date.now()
      const { newSessionDefaultModel } = useSettingsStore.getState()
      const preserveProjectless = options?.preserveProjectless === true

      const activeWorkspaceId = useWorkspaceStore.getState().activeWorkspaceId
      let targetProjectId = preserveProjectless
        ? (projectId ?? null)
        : (projectId ??
          get().activeProjectId ??
          get().projects.find((project) => !project.pluginId)?.id ??
          get().projects[0]?.id ??
          null)

      const requestedProject = get().projects.find((project) => project.id === targetProjectId)
      const targetProject =
        requestedProject && (requestedProject.workspaceId ?? 'local-personal') === activeWorkspaceId
          ? requestedProject
          : undefined
      if (!targetProject) targetProjectId = null
      const taskProfile =
        options?.taskProfile ??
        inferTaskProfile(
          mode,
          targetProjectId,
          targetProject?.workingFolder ?? options?.workingFolder
        )
      const settingsState = useSettingsStore.getState()
      const profileConfig =
        options?.profileConfigSnapshot ??
        profileConfigFor(
          taskProfile,
          settingsState.workProfileConfig,
          settingsState.codeProfileConfig
        )

      if (targetProject) {
        targetProjectId = targetProject.id
      }

      const projectModelSource = targetProject?.modelSource
      const projectHasLegacyModelBinding = Boolean(
        targetProject?.providerId && targetProject?.modelId
      )
      const projectHasModelBinding = Boolean(projectModelSource || projectHasLegacyModelBinding)
      const hasFixedDefaultModel = Boolean(
        !projectHasModelBinding &&
          newSessionDefaultModel?.useGlobalActiveModel === false &&
          newSessionDefaultModel.providerId &&
          newSessionDefaultModel.modelId
      )
      const localSelection = useProviderStore.getState()
      const isGlobalAutoMode = useSettingsStore.getState().mainModelSelectionMode === 'auto'
      const workspaceSelection = !isGlobalAutoMode
        ? (useWorkspaceStore.getState().getModelSelection(activeWorkspaceId) ??
          (localSelection.activeProviderId && localSelection.activeModelId
            ? { providerId: localSelection.activeProviderId, modelId: localSelection.activeModelId }
            : undefined))
        : undefined
      const sessionProviderId = projectHasLegacyModelBinding
        ? targetProject?.providerId
        : hasFixedDefaultModel
          ? newSessionDefaultModel?.providerId
          : workspaceSelection?.providerId
      const sessionModelId = projectHasLegacyModelBinding
        ? targetProject?.modelId
        : hasFixedDefaultModel
          ? newSessionDefaultModel?.modelId
          : workspaceSelection?.modelId
      const modelSelectionMode: SessionModelSelectionMode =
        projectHasModelBinding || hasFixedDefaultModel || workspaceSelection ? 'manual' : 'inherit'

      const modelSource =
        projectModelSource ??
        sourceForSessionSelection(activeWorkspaceId, sessionProviderId, sessionModelId)
      const newSession: Session = {
        id,
        title: 'New Conversation',
        mode: normalizeSessionMode(mode),
        taskProfile,
        taskProfileLocked: false,
        scenarioPolicy: options?.scenarioPolicy ?? null,
        profileConfigSnapshot: profileConfig,
        messages: [],
        messageCount: 0,
        messagesLoaded: true,
        loadedRangeStart: 0,
        loadedRangeEnd: 0,
        lastKnownMessageCount: 0,
        createdAt: now,
        updatedAt: now,
        projectId: targetProjectId ?? undefined,
        workingFolder: targetProject?.workingFolder ?? options?.workingFolder ?? undefined,
        sshConnectionId: targetProject?.sshConnectionId ?? options?.sshConnectionId ?? undefined,
        planId: options?.planId ?? undefined,
        modelSelectionMode,
        providerId: sessionProviderId,
        modelId: sessionModelId,
        modelSource,
        workspaceId: activeWorkspaceId
      }
      set((state) => {
        state.sessions.push(newSession)
        syncSessionsById(state)
        state.activeSessionId = id
        if (targetProjectId) {
          state.activeProjectId = targetProjectId
        }
      })
      dbCreateSession(newSession)
      if (!targetProjectId && !preserveProjectless) {
        void get()
          .ensureDefaultProject()
          .then((project) => {
            if (!project) return
            set((state) => {
              const session = state.sessions.find((item) => item.id === id)
              if (!session || session.projectId) return
              session.projectId = project.id
              session.workingFolder = project.workingFolder
              session.sshConnectionId = project.sshConnectionId
              state.activeProjectId = project.id
            })
            dbUpdateSession(id, {
              projectId: project.id,
              workingFolder: project.workingFolder ?? null,
              sshConnectionId: project.sshConnectionId ?? null
            })
          })
      }
      useTaskStore.getState().clearTasks()
      usePlanStore.getState().setActivePlan(null)
      useUIStore.getState().syncSessionScopedState(id)
      cancelActiveSessionHydration()
      scheduleDeferredSessionMaintenance(get)
      return id
    },

    deleteSession: async (id) => {
      const deletedSession = get().sessions.find((session) => session.id === id)
      if (!deletedSession || _pendingSessionDeletes.has(id)) return false
      _pendingSessionDeletes.add(id)
      let persistenceFailed = false
      let runSettled = false
      try {
        runSettled = await waitForSessionRunToSettle(id)
        if (!runSettled) return false
        _sessionDeleteWriteBarriers.add(id)
        await dbDeleteSession(id, deletedSession.workspaceId)
      } catch (error) {
        console.error('[ChatStore] Failed to delete session from DB:', error)
        persistenceFailed = true
      } finally {
        _sessionDeleteWriteBarriers.delete(id)
        _pendingSessionDeletes.delete(id)
      }
      if (persistenceFailed) {
        const currentSession = get().sessions.find((session) => session.id === id)
        currentSession?.messages.forEach((message, index) => {
          dbUpsertMessage(id, message, index)
        })
        return false
      }
      const wasActiveSession = get().activeSessionId === id
      const deletedProjectId = deletedSession?.projectId ?? null
      const deletedStreamingMsgId = get().streamingMessages[id]
      const deletedMessageIds = deletedSession?.messages.map((message) => message.id) ?? []
      const currentChatView = useUIStore.getState().chatView
      let nextActiveId: string | null = null

      set((state) => {
        const idx = state.sessions.findIndex((s) => s.id === id)
        if (idx !== -1) {
          state.sessions.splice(idx, 1)
          syncSessionsById(state)
        }

        if (wasActiveSession) {
          state.activeSessionId = null
          state.activeProjectId = deletedProjectId
        }

        nextActiveId = state.activeSessionId
        delete state.streamingMessages[id]
      })

      // Clean up deferred streaming state for deleted session
      if (deletedStreamingMsgId) {
        _activeStreamingMessageIds.delete(deletedStreamingMsgId)
        _streamingDirtyMessageIds.delete(deletedStreamingMsgId)
      }
      clearDeferredMessageAdds(id)

      const agentState = useAgentStore.getState()
      const wasLiveSession = agentState.liveSessionId === id
      agentState.setSessionStatus(id, null)
      agentState.clearSessionData(id)
      useBackgroundSessionStore.getState().clearSession(id)
      if (wasLiveSession) {
        agentState.resetLiveSessionExecution(id)
      }
      useTeamStore.getState().clearSessionTeam(id)
      const plan = usePlanStore.getState().getPlanBySession(id)
      if (plan) usePlanStore.getState().deletePlan(plan.id)
      useTaskStore.getState().applySyncedDeleteSessionTasks(id)
      useInputDraftStore.getState().removeSessionDraft(id)
      scheduleAfterNextPaint(() => cleanupDeletedSessionMessages(deletedMessageIds))
      if (wasLiveSession) {
        agentState.switchToolCallSession(null, nextActiveId)
      }

      if (nextActiveId) {
        const planStore = usePlanStore.getState()
        const cachedPlan = planStore.getPlanBySession(nextActiveId)
        planStore.setActivePlan(cachedPlan?.id ?? null)
        scheduleActiveSessionHydration(get, nextActiveId, {
          fallbackPlanId: cachedPlan?.id ?? null
        })
      } else {
        cancelActiveSessionHydration()
        useTaskStore.getState().clearTasks()
        usePlanStore.getState().setActivePlan(null)
      }
      useUIStore.getState().syncSessionScopedState(nextActiveId, get().activeProjectId)
      if (wasActiveSession && !nextActiveId) {
        if (deletedProjectId && currentChatView !== 'home') {
          useUIStore.getState().navigateToProject(deletedProjectId)
        } else {
          useUIStore.getState().navigateToHome()
        }
      }
      scheduleDeferredSessionMaintenance(get)
      return true
    },

    setActiveSession: (id) => {
      if (
        id &&
        !get().sessions.some(
          (session) =>
            session.id === id &&
            (session.workspaceId ?? 'local-personal') ===
              useWorkspaceStore.getState().activeWorkspaceId
        )
      )
        return
      const prevId = get().activeSessionId
      invalidateVisibleSessionCache()
      set((state) => {
        state.activeSessionId = id
        const activeSession = state.sessions.find((session) => session.id === id)
        if (activeSession?.projectId) {
          state.activeProjectId = activeSession.projectId
        } else if (id) {
          state.activeProjectId = null
        }
        state.streamingMessageId = id ? (state.streamingMessages[id] ?? null) : null
      })
      useUIStore.getState().syncSessionScopedState(id, get().activeProjectId)
      scheduleDeferredSessionMaintenance(get)
      // Switch per-session tool calls in agent-store
      useAgentStore.getState().switchToolCallSession(prevId, id)
      // Load tasks for the new session
      if (id) {
        const planStore = usePlanStore.getState()
        const activePlan = planStore.getPlanBySession(id)
        planStore.setActivePlan(activePlan?.id ?? null)
        scheduleActiveSessionHydration(get, id, {
          fallbackPlanId: activePlan?.id ?? null
        })
      } else {
        cancelActiveSessionHydration()
        useTaskStore.getState().clearTasks()
        usePlanStore.getState().setActivePlan(null)
        usePlanStore.getState().releaseDormantPlans(null)
      }
    },

    updateSessionTitle: (id, title) => {
      const now = Date.now()
      set((state) => {
        const session = state.sessions.find((s) => s.id === id)
        if (session) {
          session.title = title
          session.updatedAt = now
        }
      })
      dbUpdateSession(id, { title, updatedAt: now })
    },

    updateSessionIcon: (id, icon) => {
      const now = Date.now()
      set((state) => {
        const session = state.sessions.find((s) => s.id === id)
        if (session) {
          session.icon = icon
          session.updatedAt = now
        }
      })
      dbUpdateSession(id, { icon, updatedAt: now })
    },

    updateSessionMode: (id, mode) => {
      const normalizedMode = normalizeSessionMode(mode)
      const now = Date.now()
      set((state) => {
        const session = state.sessions.find((s) => s.id === id)
        if (session) {
          const shouldClearPromptSnapshot =
            session.mode !== normalizedMode ||
            (session.mode === 'chat') !== (normalizedMode === 'chat')
          session.mode = normalizedMode
          if (shouldClearPromptSnapshot) {
            delete session.promptSnapshot
          }
          session.updatedAt = now
        }
      })
      dbUpdateSession(id, { mode: normalizedMode, updatedAt: now })
    },

    updateSessionTaskProfile: (id, taskProfile) => {
      const session = get().sessions.find((item) => item.id === id)
      if (!session) return false
      const normalized = normalizeTaskProfile(taskProfile)
      const now = Date.now()
      const settingsState = useSettingsStore.getState()
      set((state) => {
        const target = state.sessions.find((item) => item.id === id)
        if (!target) return
        target.taskProfile = normalized
        target.profileConfigSnapshot = profileConfigFor(
          normalized,
          settingsState.workProfileConfig,
          settingsState.codeProfileConfig
        )
        target.updatedAt = now
      })
      dbUpdateSession(id, {
        taskProfile: normalized,
        taskProfileLocked: false,
        updatedAt: now
      })
      return true
    },

    lockSessionTaskProfile: (_id) => {
      // Task profile remains switchable across the session lifecycle.
    },

    setWorkingFolder: (sessionId, folder) => {
      const session = get().sessions.find((item) => item.id === sessionId)
      if (!session || session.projectId) return

      set((state) => {
        const target = state.sessions.find((item) => item.id === sessionId)
        if (target) {
          target.workingFolder = folder
          delete target.promptSnapshot
        }
      })
      dbUpdateSession(sessionId, { workingFolder: folder })
    },

    setSshConnectionId: (sessionId, connectionId) => {
      const session = get().sessions.find((item) => item.id === sessionId)
      if (!session) return
      if (session.projectId) {
        void get().updateProjectDirectory(session.projectId, {
          sshConnectionId: connectionId
        })
        return
      }

      set((state) => {
        const target = state.sessions.find((item) => item.id === sessionId)
        if (target) {
          target.sshConnectionId = connectionId ?? undefined
          delete target.promptSnapshot
        }
      })
      dbUpdateSession(sessionId, { sshConnectionId: connectionId })
    },

    setSessionModelManual: (sessionId, providerId, modelId) => {
      const now = Date.now()
      const current = get().sessions.find((item) => item.id === sessionId)
      if (!current) return
      const modelSource = sourceForSessionSelection(
        current.workspaceId ?? 'local-personal',
        providerId,
        modelId
      )
      if (!modelSource) return
      if (modelSource.kind !== 'local' && modelSource.workspaceId !== current.workspaceId) return
      set((state) => {
        const session = state.sessions.find((s) => s.id === sessionId)
        if (session) {
          session.modelSelectionMode = 'manual'
          session.providerId = providerId
          session.modelId = modelId
          session.modelSource = modelSource
          delete session.promptSnapshot
          session.updatedAt = now
        }
      })
      dbUpdateSession(sessionId, {
        modelSelectionMode: 'manual',
        providerId,
        modelId,
        modelSource: JSON.stringify(modelSource),
        updatedAt: now
      })
    },

    setSessionModelAuto: (sessionId) => {
      const now = Date.now()
      set((state) => {
        const session = state.sessions.find((s) => s.id === sessionId)
        if (session) {
          session.modelSelectionMode = 'auto'
          delete session.providerId
          delete session.modelId
          delete session.modelSource
          delete session.promptSnapshot
          session.updatedAt = now
        }
      })
      dbUpdateSession(sessionId, {
        modelSelectionMode: 'auto',
        providerId: null,
        modelId: null,
        modelSource: null,
        updatedAt: now
      })
    },

    setSessionModelInherit: (sessionId) => {
      const now = Date.now()
      set((state) => {
        const session = state.sessions.find((s) => s.id === sessionId)
        if (session) {
          session.modelSelectionMode = 'inherit'
          delete session.providerId
          delete session.modelId
          delete session.modelSource
          delete session.promptSnapshot
          session.updatedAt = now
        }
      })
      dbUpdateSession(sessionId, {
        modelSelectionMode: 'inherit',
        providerId: null,
        modelId: null,
        modelSource: null,
        updatedAt: now
      })
    },

    updateSessionModel: (sessionId, providerId, modelId) => {
      get().setSessionModelManual(sessionId, providerId, modelId)
    },

    clearSessionModelBinding: (sessionId) => {
      get().setSessionModelInherit(sessionId)
    },

    setSessionPlanId: (sessionId, planId) => {
      const now = Date.now()
      set((state) => {
        const session = state.sessions.find((s) => s.id === sessionId)
        if (session) {
          session.planId = planId ?? undefined
          session.updatedAt = now
        }
      })
      dbUpdateSession(sessionId, { planId, updatedAt: now })
    },

    setSessionPromptSnapshot: (sessionId, snapshot) => {
      set((state) => {
        const session = state.sessions.find((s) => s.id === sessionId)
        if (!session) return
        session.promptSnapshot = {
          mode: snapshot.mode,
          planMode: snapshot.planMode,
          systemPrompt: snapshot.systemPrompt,
          toolDefs: snapshot.toolDefs.slice(),
          projectId: snapshot.projectId,
          workingFolder: snapshot.workingFolder,
          sshConnectionId: snapshot.sshConnectionId,
          contextCacheKey: snapshot.contextCacheKey,
          systemHash: snapshot.systemHash,
          toolsHash: snapshot.toolsHash,
          toolCount: snapshot.toolCount,
          createdAt: snapshot.createdAt
        }
      })
    },

    clearSessionPromptSnapshot: (sessionId) => {
      set((state) => {
        const session = state.sessions.find((s) => s.id === sessionId)
        if (!session?.promptSnapshot) return
        delete session.promptSnapshot
      })
    },

    togglePinSession: (sessionId) => {
      let pinned = false
      set((state) => {
        const session = state.sessions.find((s) => s.id === sessionId)
        if (session) {
          session.pinned = !session.pinned
          pinned = session.pinned
        }
      })
      dbUpdateSession(sessionId, { pinned })
    },

    restoreSession: (session) => {
      let targetProjectId =
        session.projectId ??
        get().activeProjectId ??
        get().projects.find((project) => !project.pluginId)?.id ??
        get().projects[0]?.id ??
        null

      const project = get().projects.find((item) => item.id === targetProjectId)
      if (project) {
        targetProjectId = project.id
      }

      const normalizedSession: Session = {
        ...session,
        mode: normalizeSessionMode(session.mode),
        scenarioPolicy: session.scenarioPolicy ?? null,
        promptSnapshot: undefined,
        projectId: targetProjectId ?? undefined,
        workingFolder: session.workingFolder ?? project?.workingFolder,
        sshConnectionId: session.sshConnectionId ?? project?.sshConnectionId,
        messageCount: session.messageCount ?? session.messages.length,
        messagesLoaded: session.messagesLoaded ?? true,
        loadedRangeStart: session.loadedRangeStart ?? 0,
        loadedRangeEnd: session.loadedRangeEnd ?? session.messages.length,
        lastKnownMessageCount:
          session.lastKnownMessageCount ?? session.messageCount ?? session.messages.length,
        modelSelectionMode: normalizeSessionModelSelectionMode(
          session.modelSelectionMode,
          session.providerId,
          session.modelId
        )
      }
      set((state) => {
        state.sessions.push(normalizedSession)
        syncSessionsById(state)
        state.activeSessionId = normalizedSession.id
        if (targetProjectId) {
          state.activeProjectId = targetProjectId
        }
      })
      dbCreateSession(normalizedSession)
      if (!targetProjectId) {
        void get()
          .ensureDefaultProject()
          .then((defaultProject) => {
            if (!defaultProject) return
            set((state) => {
              const target = state.sessions.find((item) => item.id === normalizedSession.id)
              if (!target || target.projectId) return
              target.projectId = defaultProject.id
              target.workingFolder = defaultProject.workingFolder
              target.sshConnectionId = defaultProject.sshConnectionId
              state.activeProjectId = defaultProject.id
            })
            dbUpdateSession(normalizedSession.id, {
              projectId: defaultProject.id,
              workingFolder: defaultProject.workingFolder ?? null,
              sshConnectionId: defaultProject.sshConnectionId ?? null
            })
          })
      }
      normalizedSession.messages.forEach((msg, i) => dbAddMessage(normalizedSession.id, msg, i))
      useTaskStore.getState().clearTasks()
      const activePlan = usePlanStore.getState().getPlanBySession(normalizedSession.id)
      usePlanStore.getState().setActivePlan(activePlan?.id ?? null)
      useUIStore.getState().syncSessionScopedState(normalizedSession.id)
    },

    importSession: (session, projectId) => {
      let targetProjectId =
        projectId ??
        session.projectId ??
        get().activeProjectId ??
        get().projects.find((project) => !project.pluginId)?.id ??
        get().projects[0]?.id ??
        null

      const project = get().projects.find((item) => item.id === targetProjectId)
      if (project) {
        targetProjectId = project.id
      }

      const importedMessages = cloneImportedMessages(session.messages)
      const normalizedSession: Session = {
        ...session,
        id: nanoid(),
        messages: importedMessages,
        messageCount: importedMessages.length,
        messagesLoaded: true,
        loadedRangeStart: 0,
        loadedRangeEnd: importedMessages.length,
        lastKnownMessageCount: importedMessages.length,
        promptSnapshot: undefined,
        projectId: targetProjectId ?? undefined,
        workingFolder: project?.workingFolder ?? session.workingFolder,
        sshConnectionId: project?.sshConnectionId ?? session.sshConnectionId,
        pluginId: undefined,
        externalChatId: undefined,
        pluginChatType: undefined,
        pluginSenderId: undefined,
        pluginSenderName: undefined,
        modelSelectionMode: normalizeSessionModelSelectionMode(
          session.modelSelectionMode,
          session.providerId,
          session.modelId
        )
      }

      set((state) => {
        state.sessions.push(normalizedSession)
        syncSessionsById(state)
        state.activeSessionId = normalizedSession.id
        if (targetProjectId) {
          state.activeProjectId = targetProjectId
        }
      })
      dbCreateSession(normalizedSession)
      if (!targetProjectId) {
        void get()
          .ensureDefaultProject()
          .then((defaultProject) => {
            if (!defaultProject) return
            set((state) => {
              const target = state.sessions.find((item) => item.id === normalizedSession.id)
              if (!target || target.projectId) return
              target.projectId = defaultProject.id
              target.workingFolder = defaultProject.workingFolder
              target.sshConnectionId = defaultProject.sshConnectionId
              state.activeProjectId = defaultProject.id
            })
            dbUpdateSession(normalizedSession.id, {
              projectId: defaultProject.id,
              workingFolder: defaultProject.workingFolder ?? null,
              sshConnectionId: defaultProject.sshConnectionId ?? null
            })
          })
      }
      normalizedSession.messages.forEach((msg, i) => dbAddMessage(normalizedSession.id, msg, i))
      useTaskStore.getState().clearTasks()
      const activePlan = usePlanStore.getState().getPlanBySession(normalizedSession.id)
      usePlanStore.getState().setActivePlan(activePlan?.id ?? null)
      useUIStore.getState().syncSessionScopedState(normalizedSession.id)
      return normalizedSession.id
    },

    importProjectArchive: ({ project, sessions }) => {
      const now = Date.now()
      const importedProject: Project = {
        ...project,
        id: nanoid(),
        createdAt: now,
        updatedAt: now,
        pluginId: undefined
      }

      set((state) => {
        state.projects.unshift(importedProject)
        state.activeProjectId = importedProject.id
      })

      dbCreateProject(importedProject)

      const importedSessionIds: string[] = []
      for (const session of sessions) {
        const importedSessionId = get().importSession(session, importedProject.id)
        importedSessionIds.push(importedSessionId)
      }

      set((state) => {
        state.activeProjectId = importedProject.id
        state.activeSessionId = importedSessionIds[0] ?? state.activeSessionId
      })

      return importedProject.id
    },

    clearAllSessions: () => {
      const workspaceId = useWorkspaceStore.getState().activeWorkspaceId
      const sessions = get().sessions.filter(
        (session) => (session.workspaceId ?? 'local-personal') === workspaceId
      )
      const ids = sessions.map((s) => s.id)
      const activeSessionWasCleared = Boolean(
        get().activeSessionId && ids.includes(get().activeSessionId as string)
      )
      const activeProject = get().activeProjectId
        ? get().projects.find((project) => project.id === get().activeProjectId)
        : null
      const activeProjectWasCleared = Boolean(
        activeProject && (activeProject.workspaceId ?? 'local-personal') === workspaceId
      )
      const deletedMessageIds = sessions.flatMap((s) => s.messages.map((message) => message.id))
      set((state) => {
        state.sessions = state.sessions.filter(
          (session) => (session.workspaceId ?? 'local-personal') !== workspaceId
        )
        syncSessionsById(state)
        if (activeSessionWasCleared) state.activeSessionId = null
        if (activeProjectWasCleared) state.activeProjectId = null
      })
      // Clean up agent-store, team-store, plan-store, task-store for all sessions
      const agentState = useAgentStore.getState()
      const teamState = useTeamStore.getState()
      const planState = usePlanStore.getState()
      const taskState = useTaskStore.getState()
      for (const id of ids) {
        agentState.setSessionStatus(id, null)
        agentState.clearSessionData(id)
        useBackgroundSessionStore.getState().clearSession(id)
        teamState.clearSessionTeam(id)
        bumpMessageWriteGeneration(id)
        clearDeferredMessageAdds(id)
        const plan = planState.getPlanBySession(id)
        if (plan) planState.deletePlan(plan.id)
        taskState.applySyncedDeleteSessionTasks(id)
        useInputDraftStore.getState().removeSessionDraft(id)
      }
      clearPendingMessageFlushes(deletedMessageIds)
      for (const messageId of deletedMessageIds) {
        _streamingDirtyMessageIds.delete(messageId)
      }
      useUIStore
        .getState()
        .syncSessionScopedState(
          activeSessionWasCleared ? null : get().activeSessionId,
          activeProjectWasCleared ? null : get().activeProjectId
        )
      dbClearAllSessions(workspaceId, ids)
    },

    upsertSessionFromSync: (row, options) => {
      const syncedSession = rowToSession(row, [])

      set((state) => {
        const existing = dedupeSessionsById(state, row.id)
        if (existing) {
          mergeSessionSummary(existing, syncedSession, options)
        } else {
          state.sessions.push(syncedSession)
          syncSessionsById(state)
        }

        if (state.activeSessionId === row.id) {
          state.activeProjectId = syncedSession.projectId ?? null
          state.streamingMessageId = state.streamingMessages[row.id] ?? null
        } else if (!state.activeProjectId && syncedSession.projectId) {
          state.activeProjectId = syncedSession.projectId
        }
      })

      scheduleDeferredSessionMaintenance(get)
    },

    removeSessionFromSync: (sessionId) => {
      // The initiating window waits for the same database acknowledgement before cleanup.
      if (_pendingSessionDeletes.has(sessionId)) return
      const deletedSession = get().sessions.find((session) => session.id === sessionId)
      if (!deletedSession) return

      const wasActiveSession = get().activeSessionId === sessionId
      const deletedProjectId = deletedSession.projectId ?? null
      const deletedMessageIds = deletedSession.messages.map((message) => message.id)
      const currentChatView = useUIStore.getState().chatView

      set((state) => {
        state.sessions = state.sessions.filter((session) => session.id !== sessionId)
        syncSessionsById(state)

        if (wasActiveSession) {
          state.activeSessionId = null
          state.activeProjectId = deletedProjectId
        }

        delete state.streamingMessages[sessionId]
        state.streamingMessageId = state.activeSessionId
          ? (state.streamingMessages[state.activeSessionId] ?? null)
          : null
      })

      bumpMessageWriteGeneration(sessionId)
      clearDeferredMessageAdds(sessionId)
      scheduleAfterNextPaint(() => cleanupDeletedSessionMessages(deletedMessageIds))

      const agentState = useAgentStore.getState()
      const wasLiveSession = agentState.liveSessionId === sessionId
      agentState.setSessionStatus(sessionId, null)
      agentState.clearSessionData(sessionId)
      useBackgroundSessionStore.getState().clearSession(sessionId)
      if (wasLiveSession) {
        agentState.resetLiveSessionExecution(sessionId)
        agentState.switchToolCallSession(sessionId, null)
      }
      useTeamStore.getState().clearSessionTeam(sessionId)
      const plan = usePlanStore.getState().getPlanBySession(sessionId)
      if (plan) usePlanStore.getState().deletePlan(plan.id)
      useTaskStore.getState().applySyncedDeleteSessionTasks(sessionId)
      useInputDraftStore.getState().removeSessionDraft(sessionId)
      useUIStore.getState().syncSessionScopedState(get().activeSessionId, get().activeProjectId)

      if (wasActiveSession) {
        useTaskStore.getState().clearTasks()
        usePlanStore.getState().setActivePlan(null)

        if (deletedProjectId && currentChatView !== 'home') {
          useUIStore.getState().navigateToProject(deletedProjectId)
        } else {
          useUIStore.getState().navigateToHome()
        }
      }

      scheduleDeferredSessionMaintenance(get)
    },

    clearSessionMessages: async (sessionId) => {
      const agentState = useAgentStore.getState()
      const runStatus = agentState.runningSessions[sessionId]
      if (
        runStatus === 'running' ||
        runStatus === 'retrying' ||
        (agentState.isRunning && agentState.liveSessionId === sessionId) ||
        get().streamingMessages[sessionId]
      ) {
        toast.error(
          i18n.t('chat:input.clearConversationRunning', {
            defaultValue: 'Stop this conversation before clearing it.'
          })
        )
        return false
      }
      const now = Date.now()
      let releaseTaskClear: (() => void) | undefined
      try {
        releaseTaskClear = useTaskStore.getState().beginSessionTaskClear(sessionId)
        await dbClearMessages(sessionId, now)
      } catch (error) {
        releaseTaskClear?.()
        console.error('[ChatStore] Failed to clear session conversation:', error)
        toast.error(
          i18n.t('chat:input.clearConversationFailed', {
            defaultValue: 'Could not clear this conversation. Please retry.'
          })
        )
        return false
      }
      try {
        const deletedMessageIds =
          get()
            .sessions.find((s) => s.id === sessionId)
            ?.messages.map((message) => message.id) ?? []
        set((state) => {
          const session = state.sessions.find((s) => s.id === sessionId)
          if (session) {
            session.messages = []
            session.messageCount = 0
            session.messagesLoaded = true
            session.loadedRangeStart = 0
            session.loadedRangeEnd = 0
            session.lastKnownMessageCount = 0
            delete session.promptSnapshot
            session.updatedAt = now
          }
        })
        clearPendingMessageFlushes(deletedMessageIds)
        clearDeferredMessageAdds(sessionId)
        for (const messageId of deletedMessageIds) {
          _streamingDirtyMessageIds.delete(messageId)
        }
        useAgentStore.getState().setSessionStatus(sessionId, null)
        useAgentStore.getState().clearSessionData(sessionId)
        useBackgroundSessionStore.getState().clearSession(sessionId)
        useAgentStore.getState().resetLiveSessionExecution(sessionId)
        useTeamStore.getState().clearSessionTeam(sessionId)
        const plan = usePlanStore.getState().getPlanBySession(sessionId)
        if (plan) usePlanStore.getState().deletePlan(plan.id)
        useTaskStore.getState().confirmSessionTasksCleared(sessionId)
        useInputDraftStore.getState().removeSessionDraft(sessionId)
        return true
      } finally {
        releaseTaskClear?.()
      }
    },

    duplicateSession: async (sessionId) => {
      await get().loadSessionMessages(sessionId)
      const source = get().sessions.find((s) => s.id === sessionId)
      if (!source) return null
      const newId = nanoid()
      const now = Date.now()
      const clonedMessages = cloneMessagesForNewSession(source.messages)
      const newSession: Session = {
        id: newId,
        title: `${source.title} (copy)`,
        icon: source.icon,
        mode: source.mode,
        taskProfile: source.taskProfile,
        taskProfileLocked: source.taskProfileLocked,
        scenarioPolicy: source.scenarioPolicy,
        profileConfigSnapshot: source.profileConfigSnapshot,
        messages: clonedMessages,
        messageCount: clonedMessages.length,
        messagesLoaded: true,
        loadedRangeStart: 0,
        loadedRangeEnd: clonedMessages.length,
        lastKnownMessageCount: clonedMessages.length,
        createdAt: now,
        updatedAt: now,
        projectId: source.projectId,
        workingFolder: source.workingFolder,
        sshConnectionId: source.sshConnectionId,
        modelSelectionMode: normalizeSessionModelSelectionMode(
          source.modelSelectionMode,
          source.providerId,
          source.modelId
        ),
        providerId: source.providerId,
        modelId: source.modelId,
        workspaceId: source.workspaceId ?? 'local-personal'
      }
      set((state) => {
        state.sessions.push(newSession)
        syncSessionsById(state)
        state.activeSessionId = newId
        if (source.projectId) {
          state.activeProjectId = source.projectId
        }
      })
      dbCreateSession(newSession)
      clonedMessages.forEach((msg, i) => dbAddMessage(newId, msg, i))
      useTaskStore.getState().clearTasks()
      usePlanStore.getState().setActivePlan(null)
      useUIStore.getState().syncSessionScopedState(newId)
      return newId
    },

    forkSessionFromMessage: async (sessionId, messageId) => {
      await get().loadSessionMessages(sessionId)
      const source = get().sessions.find((s) => s.id === sessionId)
      if (!source) return null

      const messageIndex = source.messages.findIndex((message) => message.id === messageId)
      if (messageIndex < 0) return null

      const newId = nanoid()
      const now = Date.now()
      const clonedMessages = cloneMessagesForNewSession(source.messages.slice(0, messageIndex + 1))
      const newSession: Session = {
        id: newId,
        title: source.title,
        icon: source.icon,
        mode: source.mode,
        taskProfile: source.taskProfile,
        taskProfileLocked: source.taskProfileLocked,
        scenarioPolicy: source.scenarioPolicy,
        profileConfigSnapshot: source.profileConfigSnapshot,
        messages: clonedMessages,
        messageCount: clonedMessages.length,
        messagesLoaded: true,
        loadedRangeStart: 0,
        loadedRangeEnd: clonedMessages.length,
        lastKnownMessageCount: clonedMessages.length,
        createdAt: now,
        updatedAt: now,
        projectId: source.projectId,
        workingFolder: source.workingFolder,
        sshConnectionId: source.sshConnectionId,
        modelSelectionMode: normalizeSessionModelSelectionMode(
          source.modelSelectionMode,
          source.providerId,
          source.modelId
        ),
        providerId: source.providerId,
        modelId: source.modelId,
        workspaceId: source.workspaceId ?? 'local-personal'
      }

      set((state) => {
        state.sessions.push(newSession)
        syncSessionsById(state)
        state.activeSessionId = newId
        if (source.projectId) {
          state.activeProjectId = source.projectId
        }
      })

      dbCreateSession(newSession)
      clonedMessages.forEach((msg, i) => dbAddMessage(newId, msg, i))
      useTaskStore.getState().clearTasks()
      usePlanStore.getState().setActivePlan(null)
      useUIStore.getState().syncSessionScopedState(newId)
      return newId
    }
  }
}
