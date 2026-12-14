import { nanoid } from 'nanoid'
import { toast } from 'sonner'
import i18n from '../../locales'
import { invokeMessagePackBinary } from '../../lib/ipc/messagepack-ipc-client'
import {
  DB_PROJECTS_CREATE_MSGPACK_CHANNEL,
  DB_PROJECTS_DELETE_MSGPACK_CHANNEL,
  DB_PROJECTS_ENSURE_DEFAULT_MSGPACK_CHANNEL,
  DB_PROJECTS_UPDATE_MSGPACK_CHANNEL
} from '../../../../shared/messagepack/binary-ipc'
import { waitForSessionRunToSettle } from '../../lib/agent/session-run-lifecycle'
import { useAgentStore } from '../agent-store'
import { useBackgroundSessionStore } from '../background-session-store'
import { useInputDraftStore } from '../input-draft-store'
import { usePlanStore } from '../plan-store'
import { useSettingsStore } from '../settings-store'
import { useTaskStore } from '../task-store'
import { useTeamStore } from '../team-store'
import { useUIStore } from '../ui-store'
import { useWorkspaceStore } from '../workspace-store'
import { invalidateVisibleSessionCacheBridge as invalidateVisibleSessionCache } from './session-visibility-bridge'
import { syncSessionsById } from './chat-session-index'
import {
  _pendingMessageUpserts,
  _sessionCreationGate,
  _sessionDeleteWriteBarriers,
  _sessionMessageWriteQueue,
  bumpMessageWriteGeneration,
  cancelActiveSessionHydration,
  cleanupDeletedSessionMessages,
  clearDeferredMessageAdds,
  flushPendingMessageUpsert,
  scheduleActiveSessionHydration,
  scheduleAfterNextPaint,
  scheduleDeferredSessionMaintenance
} from './chat-persistence-runtime'
import { rowToProject } from './chat-request-context'
import type { ChatStore, ChatStoreGet, ChatStoreSet, ProjectRow } from './chat-types'

type ChatProjectSlice = Pick<
  ChatStore,
  | 'ensureDefaultProject'
  | 'setActiveProject'
  | 'setActiveProjectHome'
  | 'createProject'
  | 'renameProject'
  | 'deleteProject'
  | 'upsertProjectFromSync'
  | 'removeProjectFromSync'
  | 'togglePinProject'
  | 'updateProjectDirectory'
>

export function createChatProjectSlice(
  set: ChatStoreSet,
  get: ChatStoreGet
): ChatProjectSlice {
  return {
    ensureDefaultProject: async () => {
      // The historical default project belongs only to the offline local workspace.
      // Remote personal/team spaces must never inherit it implicitly.
      if (useWorkspaceStore.getState().activeWorkspaceId !== 'local-personal') return null
      try {
        const row = await invokeMessagePackBinary<ProjectRow | null>(
          DB_PROJECTS_ENSURE_DEFAULT_MSGPACK_CHANNEL,
          {
            workspaceId: 'local-personal',
            preferredName: i18n.t('sidebar.newProject', { ns: 'layout' })
          }
        )
        if (!row) return null
        if (useWorkspaceStore.getState().activeWorkspaceId !== 'local-personal') return null
        const project = rowToProject(row)
        set((state) => {
          const existing = state.projects.find((item) => item.id === project.id)
          if (existing) {
            Object.assign(existing, project)
          } else {
            state.projects.unshift(project)
          }
          if (!state.activeProjectId) {
            state.activeProjectId = project.id
          }
        })
        return project
      } catch (err) {
        console.error('[ChatStore] Failed to ensure default project:', err)
        return null
      }
    },

    setActiveProject: (id) => {
      if (
        id &&
        !get().projects.some(
          (project) =>
            project.id === id &&
            (project.workspaceId ?? 'local-personal') ===
              useWorkspaceStore.getState().activeWorkspaceId
        )
      )
        return
      const prevSessionId = get().activeSessionId
      let nextSessionId: string | null = null
      set((state) => {
        state.activeProjectId = id
        if (!id) {
          state.activeSessionId = null
          return
        }
        const currentSession = state.sessions.find((s) => s.id === state.activeSessionId)
        if (currentSession?.projectId === id) {
          nextSessionId = state.activeSessionId
          return
        }
        const sessionsInProject = state.sessions
          .filter((s) => s.projectId === id)
          .sort((a, b) => b.updatedAt - a.updatedAt)
        nextSessionId = sessionsInProject[0]?.id ?? null
        state.activeSessionId = nextSessionId
      })
      if (prevSessionId !== nextSessionId) {
        invalidateVisibleSessionCache()
      }
      useUIStore.getState().syncSessionScopedState(nextSessionId, id)
      scheduleDeferredSessionMaintenance(get)
      if (nextSessionId) {
        const planStore = usePlanStore.getState()
        const cachedPlan = planStore.getPlanBySession(nextSessionId)
        planStore.setActivePlan(cachedPlan?.id ?? null)
        scheduleActiveSessionHydration(get, nextSessionId, {
          fallbackPlanId: cachedPlan?.id ?? null
        })
      } else {
        cancelActiveSessionHydration()
        useTaskStore.getState().clearTasks()
        usePlanStore.getState().setActivePlan(null)
      }
    },

    setActiveProjectHome: (id) => {
      const prevSessionId = get().activeSessionId
      set((state) => {
        state.activeProjectId = id
        state.activeSessionId = null
        state.streamingMessageId = null
      })
      if (prevSessionId) {
        invalidateVisibleSessionCache()
      }
      useAgentStore.getState().switchToolCallSession(prevSessionId, null)
      useTaskStore.getState().clearTasks()
      usePlanStore.getState().setActivePlan(null)
      useUIStore.getState().syncSessionScopedState(null, id)
      cancelActiveSessionHydration()
      scheduleDeferredSessionMaintenance(get)
    },

    createProject: async (input) => {
      const now = Date.now()
      const payload = {
        id: nanoid(),
        name: input?.name ?? i18n.t('sidebar.newProject', { ns: 'layout' }),
        workingFolder: input?.workingFolder ?? null,
        sshConnectionId: input?.sshConnectionId ?? null,
        pluginId: input?.pluginId ?? null,
        pinned: false,
        createdAt: now,
        updatedAt: now,
        workspaceId: useWorkspaceStore.getState().activeWorkspaceId
      }

      try {
        const row = await invokeMessagePackBinary<ProjectRow>(
          DB_PROJECTS_CREATE_MSGPACK_CHANNEL,
          payload
        )
        const project = rowToProject(row)
        get().upsertProjectFromSync(row)
        set((state) => {
          state.activeProjectId = project.id
        })
        return project.id
      } catch (err) {
        console.error('[ChatStore] Failed to create project:', err)
        throw err
      }
    },

    renameProject: async (projectId, name) => {
      const nextName = name.trim()
      if (!nextName) return
      const project = get().projects.find((item) => item.id === projectId)
      if (!project) throw new Error('PROJECT_NOT_FOUND')
      const now = Date.now()
      const result = await invokeMessagePackBinary<{
        success: boolean
        project: ProjectRow | null
      }>(DB_PROJECTS_UPDATE_MSGPACK_CHANNEL, {
        id: projectId,
        workspaceId: project.workspaceId ?? useWorkspaceStore.getState().activeWorkspaceId,
        patch: { name: nextName, updatedAt: now }
      })
      if (!result?.success || !result.project) throw new Error('PROJECT_RENAME_FAILED')
      get().upsertProjectFromSync(result.project)
    },

    deleteProject: async (projectId) => {
      const projectWorkspaceId =
        get().projects.find((project) => project.id === projectId)?.workspaceId ??
        useWorkspaceStore.getState().activeWorkspaceId
      const localSessions = get().sessions.filter((session) => session.projectId === projectId)
      const localSessionIds = localSessions.map((session) => session.id)
      const deletedMessageIds = localSessions.flatMap((session) =>
        session.messages.map((message) => message.id)
      )

      let deletedSessionIds = localSessionIds
      const settledRuns = await Promise.all(
        localSessionIds.map((id) => waitForSessionRunToSettle(id))
      )
      if (settledRuns.some((settled) => !settled)) {
        throw new Error('Cannot delete a project while one of its sessions is still stopping.')
      }
      for (const sessionId of localSessionIds) {
        _sessionDeleteWriteBarriers.add(sessionId)
        for (const pendingUpsert of _pendingMessageUpserts.values()) {
          if (pendingUpsert.sessionId === sessionId) {
            flushPendingMessageUpsert(sessionId, pendingUpsert.messageId)
          }
        }
      }
      try {
        await Promise.all(
          localSessionIds.flatMap((sessionId) => [
            _sessionCreationGate.wait(sessionId).catch(() => {}),
            _sessionMessageWriteQueue.pending(sessionId)
          ])
        )
        const result = await invokeMessagePackBinary<{
          projectId: string
          sessionIds: string[]
        } | null>(DB_PROJECTS_DELETE_MSGPACK_CHANNEL, {
          id: projectId,
          workspaceId: projectWorkspaceId
        })
        if (result?.sessionIds) {
          deletedSessionIds = Array.from(new Set([...localSessionIds, ...result.sessionIds]))
        }
        for (const sessionId of deletedSessionIds) _sessionCreationGate.clearFailure(sessionId)
      } catch (err) {
        console.error('[ChatStore] Failed to delete project from DB:', err)
        throw err
      } finally {
        for (const sessionId of localSessionIds) {
          _sessionDeleteWriteBarriers.delete(sessionId)
        }
      }

      let nextActiveSessionId: string | null = null
      let shouldEnsureDefaultProject = false
      const deletedSet = new Set(deletedSessionIds)

      set((state) => {
        state.projects = state.projects.filter((project) => project.id !== projectId)

        state.sessions = state.sessions.filter((session) => {
          const shouldDelete = deletedSet.has(session.id) || session.projectId === projectId
          if (shouldDelete) {
            delete state.streamingMessages[session.id]
          }
          return !shouldDelete
        })
        syncSessionsById(state)

        if (
          state.activeSessionId &&
          !state.sessions.some((session) => session.id === state.activeSessionId)
        ) {
          state.activeSessionId = state.sessions[0]?.id ?? null
        }

        nextActiveSessionId = state.activeSessionId
        const activeSession = state.sessions.find((session) => session.id === nextActiveSessionId)

        if (activeSession?.projectId) {
          state.activeProjectId = activeSession.projectId
        } else if (
          state.activeProjectId === projectId ||
          !state.projects.some((project) => project.id === state.activeProjectId)
        ) {
          state.activeProjectId =
            state.projects.find((project) => !project.pluginId)?.id ?? state.projects[0]?.id ?? null
        }

        shouldEnsureDefaultProject = state.projects.length === 0
      })

      const agentState = useAgentStore.getState()
      const teamState = useTeamStore.getState()
      const planState = usePlanStore.getState()
      const taskState = useTaskStore.getState()

      for (const sessionId of deletedSessionIds) {
        agentState.setSessionStatus(sessionId, null)
        agentState.clearSessionData(sessionId)
        useBackgroundSessionStore.getState().clearSession(sessionId)
        teamState.clearSessionTeam(sessionId)
        bumpMessageWriteGeneration(sessionId)
        clearDeferredMessageAdds(sessionId)
        const plan = planState.getPlanBySession(sessionId)
        if (plan) {
          planState.deletePlan(plan.id)
        }
        taskState.applySyncedDeleteSessionTasks(sessionId)
        useInputDraftStore.getState().removeSessionDraft(sessionId)
      }
      scheduleAfterNextPaint(() => cleanupDeletedSessionMessages(deletedMessageIds))
      const liveSessionId = agentState.liveSessionId
      if (liveSessionId && deletedSessionIds.includes(liveSessionId)) {
        agentState.resetLiveSessionExecution(liveSessionId)
        agentState.switchToolCallSession(null, nextActiveSessionId)
      }

      if (nextActiveSessionId) {
        const planStore = usePlanStore.getState()
        const activePlan = planStore.getPlanBySession(nextActiveSessionId)
        planStore.setActivePlan(activePlan?.id ?? null)
        scheduleActiveSessionHydration(get, nextActiveSessionId, {
          fallbackPlanId: activePlan?.id ?? null
        })
      } else {
        cancelActiveSessionHydration()
        useTaskStore.getState().clearTasks()
        usePlanStore.getState().setActivePlan(null)
      }
      useUIStore.getState().syncSessionScopedState(nextActiveSessionId, get().activeProjectId)

      if (shouldEnsureDefaultProject) {
        await get().ensureDefaultProject()
      }
      scheduleDeferredSessionMaintenance(get)
    },

    upsertProjectFromSync: (row) => {
      const project = rowToProject(row)
      if (project.workspaceId !== useWorkspaceStore.getState().activeWorkspaceId) return
      set((state) => {
        const existing = state.projects.find((item) => item.id === project.id)
        if (existing && project.updatedAt < existing.updatedAt) return
        const directoryChanged =
          existing &&
          (existing.workingFolder !== project.workingFolder ||
            existing.sshConnectionId !== project.sshConnectionId)
        if (existing) Object.assign(existing, project)
        else state.projects.unshift(project)
        if (directoryChanged) {
          for (const session of state.sessions) {
            if (session.projectId !== project.id) continue
            session.workingFolder = project.workingFolder
            session.sshConnectionId = project.sshConnectionId
            delete session.promptSnapshot
          }
        }
      })
    },

    removeProjectFromSync: (projectId) => {
      set((state) => {
        const project = state.projects.find((item) => item.id === projectId)
        if (!project || project.workspaceId !== useWorkspaceStore.getState().activeWorkspaceId)
          return
        state.projects = state.projects.filter((item) => item.id !== projectId)
        if (state.activeProjectId === projectId) {
          state.activeProjectId =
            state.projects.find((item) => !item.pluginId)?.id ?? state.projects[0]?.id ?? null
        }
      })
    },

    togglePinProject: async (projectId) => {
      const now = Date.now()
      const project = get().projects.find((item) => item.id === projectId)
      if (!project) return false
      try {
        const result = await invokeMessagePackBinary<{
          success: boolean
          project: ProjectRow | null
        }>(DB_PROJECTS_UPDATE_MSGPACK_CHANNEL, {
          id: projectId,
          workspaceId: project.workspaceId ?? useWorkspaceStore.getState().activeWorkspaceId,
          patch: { pinned: !project.pinned, updatedAt: now }
        })
        if (!result?.success || !result.project) throw new Error('PROJECT_PIN_UPDATE_FAILED')
        get().upsertProjectFromSync(result.project)
        return true
      } catch (err) {
        console.error('[ChatStore] Failed to update project pin:', err)
        toast.error(i18n.t('sidebar_toast.projectPinUpdateFailed', { ns: 'layout' }))
        return false
      }
    },

    updateProjectDirectory: async (projectId, patch) => {
      const now = Date.now()
      const current = get().projects.find((project) => project.id === projectId)
      if (!current) return false

      const nextWorkingFolder =
        patch.workingFolder !== undefined
          ? (patch.workingFolder ?? undefined)
          : current.workingFolder
      const nextSshConnectionId =
        patch.sshConnectionId !== undefined
          ? (patch.sshConnectionId ?? undefined)
          : current.sshConnectionId

      if (
        nextWorkingFolder === current.workingFolder &&
        nextSshConnectionId === current.sshConnectionId
      ) {
        return true
      }
      try {
        const result = await invokeMessagePackBinary<{
          success: boolean
          project: ProjectRow | null
        }>(DB_PROJECTS_UPDATE_MSGPACK_CHANNEL, {
          id: projectId,
          workspaceId: current.workspaceId ?? useWorkspaceStore.getState().activeWorkspaceId,
          patch: {
            workingFolder: nextWorkingFolder ?? null,
            sshConnectionId: nextSshConnectionId ?? null,
            updatedAt: now
          }
        })
        if (!result?.success || !result.project) throw new Error('PROJECT_DIRECTORY_UPDATE_FAILED')
        get().upsertProjectFromSync(result.project)
        if (nextWorkingFolder) {
          useSettingsStore.getState().pushRecentWorkingTarget({
            workingFolder: nextWorkingFolder,
            sshConnectionId: nextSshConnectionId ?? null
          })
        }
        return true
      } catch (err) {
        console.error('[ChatStore] Failed to update project directory:', err)
        toast.error(i18n.t('sidebar_toast.projectDirectoryUpdateFailed', { ns: 'layout' }))
        return false
      }
    }
  }
}
