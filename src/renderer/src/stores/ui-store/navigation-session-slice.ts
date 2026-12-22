import { parseChatRoute, replaceChatRoute } from '@renderer/lib/chat-route'
import { useChatStore } from '@renderer/stores/chat-store'
import {
  DEFAULT_SETTINGS_TAB,
  buildPetStudioRoute,
  buildUsageRoute,
  parseSettingsDestination,
  parseSettingsRoute,
  replaceSettingsRoute
} from '@renderer/lib/settings-route'
import { resolveSettingsNavigationTarget } from '@renderer/components/settings/settings-registry'
import {
  isFullPageToolSurface,
  resolveReturnTarget
} from '@renderer/lib/workbench/navigation-model'
import type { ActiveSurface, ChatView, UIStore } from './types'
import {
  RIGHT_PANEL_REVIEW_TAB_ID,
  closeRightSidePanels,
  keepGlobalRightPanelTabs
} from './preview-helpers'
import {
  browserAliasState,
  getBrowserScopeKey,
  getBrowserStateFromMap,
  resolvePanelScope
} from './browser-helpers'

type UIStoreSet = (
  partial: UIStore | Partial<UIStore> | ((state: UIStore) => UIStore | Partial<UIStore>)
) => void
type UIStoreGet = () => UIStore

const CHAT_SURFACE_NAV_RESET = {
  activeSurface: 'workspace' as const,
  settingsPageOpen: false,
  skillsPageOpen: false,
  soulsPageOpen: false,
  resourcesPageOpen: false,
  translatePageOpen: false,
  drawPageOpen: false,
  ziweiPageOpen: false,
  tasksPageOpen: false,
  pendingInsertText: null
} as const

function replaceChatRouteFromCurrentState(chatView: ChatView): void {
  const chatStore = useChatStore.getState()
  const activeSession = chatStore.activeSessionId
    ? chatStore.sessions.find((item) => item.id === chatStore.activeSessionId)
    : null

  if (chatView === 'session' && activeSession) {
    replaceChatRoute({
      chatView: 'session',
      projectId: activeSession.projectId ?? null,
      sessionId: activeSession.id
    })
    return
  }

  const projectId = chatStore.activeProjectId ?? activeSession?.projectId ?? null
  if (chatView !== 'home' && projectId) {
    replaceChatRoute({ chatView, projectId, sessionId: null })
    return
  }

  replaceChatRoute({ chatView: 'home', projectId: null, sessionId: null })
}

export function createNavigationSessionSlice(
  set: UIStoreSet,
  get: UIStoreGet,
  activeSurfacePatch: (activeSurface: ActiveSurface) => Partial<UIStore>
) {
  return {
    settingsOpen: false,
    setSettingsOpen: ((open) => set({ settingsOpen: open })) as UIStore['setSettingsOpen'],
    activeSurface: 'workspace' as UIStore['activeSurface'],
    navigationReturnTarget: null as UIStore['navigationReturnTarget'],
    captureNavigationReturnTarget: ((workspaceId) => {
      const state = get()
      if (state.activeSurface !== 'workspace') return
      const chatState = useChatStore.getState()
      const activeSession = chatState.sessions.find((s) => s.id === chatState.activeSessionId)
      const resolvedWorkspaceId = workspaceId ?? activeSession?.workspaceId ?? 'local-personal'
      const paneSessionId = chatState.activeSessionId
      const paneSession = chatState.sessions.find((s) => s.id === paneSessionId)
      set({
        navigationReturnTarget: {
          workspaceId: resolvedWorkspaceId,
          projectId: paneSession?.projectId ?? chatState.activeProjectId ?? null,
          sessionId: paneSessionId ?? null,
          pane: 'primary',
          view: state.chatView
        }
      })
    }) as UIStore['captureNavigationReturnTarget'],
    clearNavigationReturnTarget: (() =>
      set({ navigationReturnTarget: null })) as UIStore['clearNavigationReturnTarget'],
    returnFromToolSurface: ((workspaceId) => {
      const state = get()
      const chatState = useChatStore.getState()
      const resolvedWorkspaceId =
        workspaceId ?? state.navigationReturnTarget?.workspaceId ?? 'local-personal'
      const validSessionIds = new Set(
        chatState.sessions
          .filter((s) => (s.workspaceId ?? 'local-personal') === resolvedWorkspaceId)
          .map((s) => s.id)
      )
      const validProjectIds = new Set(
        chatState.projects
          .filter((p) => (p.workspaceId ?? 'local-personal') === resolvedWorkspaceId)
          .map((p) => p.id)
      )
      const resolved = resolveReturnTarget(state.navigationReturnTarget, {
        workspaceId: resolvedWorkspaceId,
        validSessionIds,
        validProjectIds
      })
      if (resolved.sessionId) {
        chatState.setActiveSession(resolved.sessionId)
      } else if (resolved.projectId) {
        chatState.setActiveProject(resolved.projectId)
      }
      set({
        ...activeSurfacePatch('workspace'),
        chatView: resolved.view,
        navigationReturnTarget: null
      })
    }) as UIStore['returnFromToolSurface'],
    setActiveSurface: ((activeSurface) => {
      if ((activeSurface as string) === 'data') {
        set(activeSurfacePatch('workspace'))
        return
      }
      if (isFullPageToolSurface(activeSurface) || activeSurface === 'settings') {
        get().captureNavigationReturnTarget()
      }
      set(activeSurfacePatch(activeSurface))
    }) as UIStore['setActiveSurface'],
    settingsPageOpen: false,
    settingsTab: DEFAULT_SETTINGS_TAB,
    openSettingsPage: ((tab) => {
      const target = resolveSettingsNavigationTarget(tab)
      if (target === 'petStudio') {
        get().openPetStudioPage()
        return
      }
      set({
        ...activeSurfacePatch('settings'),
        settingsOpen: false,
        settingsTab: target,
        ...closeRightSidePanels()
      })
      replaceSettingsRoute(target)
    }) as UIStore['openSettingsPage'],
    openUsagePage: (() => {
      get().captureNavigationReturnTarget()
      set({ ...activeSurfacePatch('usage'), settingsOpen: false, ...closeRightSidePanels() })
      if (window.location.hash !== buildUsageRoute()) {
        window.history.replaceState(null, '', buildUsageRoute())
      }
    }) as UIStore['openUsagePage'],
    openPetStudioPage: (() => {
      get().captureNavigationReturnTarget()
      set({ ...activeSurfacePatch('petStudio'), settingsOpen: false, ...closeRightSidePanels() })
      if (window.location.hash !== buildPetStudioRoute()) {
        window.history.replaceState(null, '', buildPetStudioRoute())
      }
    }) as UIStore['openPetStudioPage'],
    closeSettingsPage: (() => {
      if (get().activeSurface === 'settings') set(activeSurfacePatch('workspace'))
      if (parseSettingsRoute(window.location.hash)) {
        replaceChatRouteFromCurrentState(get().chatView)
      }
    }) as UIStore['closeSettingsPage'],
    accountAuthPageOpen: false,
    openAccountAuthPage: (() =>
      set({
        ...activeSurfacePatch('account'),
        ...closeRightSidePanels()
      })) as UIStore['openAccountAuthPage'],
    closeAccountAuthPage: (() => {
      if (get().activeSurface === 'account') set(activeSurfacePatch('workspace'))
    }) as UIStore['closeAccountAuthPage'],
    setSettingsTab: ((tab) => {
      set({ settingsTab: tab })
      if (get().settingsPageOpen || parseSettingsRoute(window.location.hash)) {
        replaceSettingsRoute(tab)
      }
    }) as UIStore['setSettingsTab'],
    skillsPageOpen: false,
    openSkillsPage: (() => {
      get().captureNavigationReturnTarget()
      set({
        activeNavItem: 'skills',
        ...activeSurfacePatch('capabilities'),
        ...closeRightSidePanels()
      })
    }) as UIStore['openSkillsPage'],
    closeSkillsPage: (() => {
      if (get().activeSurface === 'capabilities') get().returnFromToolSurface()
    }) as UIStore['closeSkillsPage'],
    soulsPageOpen: false,
    openSoulsPage: (() => {
      get().captureNavigationReturnTarget()
      set({
        activeNavItem: 'souls',
        ...activeSurfacePatch('personalization'),
        ...closeRightSidePanels()
      })
    }) as UIStore['openSoulsPage'],
    closeSoulsPage: (() => {
      if (get().activeSurface === 'personalization') get().returnFromToolSurface()
    }) as UIStore['closeSoulsPage'],
    remoteWorkspaceSection: 'ssh' as UIStore['remoteWorkspaceSection'],
    setRemoteWorkspaceSection: ((remoteWorkspaceSection) =>
      set({ remoteWorkspaceSection })) as UIStore['setRemoteWorkspaceSection'],
    resourcesPageOpen: false,
    openResourcesPage: (() => {
      get().captureNavigationReturnTarget()
      set({
        activeNavItem: 'resources',
        ...activeSurfacePatch('resources'),
        ...closeRightSidePanels()
      })
    }) as UIStore['openResourcesPage'],
    closeResourcesPage: (() => {
      if (get().activeSurface === 'resources') get().returnFromToolSurface()
    }) as UIStore['closeResourcesPage'],
    translatePageOpen: false,
    openTranslatePage: (() => {
      get().captureNavigationReturnTarget()
      set({
        activeNavItem: 'translate',
        ...activeSurfacePatch('translate'),
        ...closeRightSidePanels()
      })
    }) as UIStore['openTranslatePage'],
    closeTranslatePage: (() => {
      if (get().activeSurface === 'translate') get().returnFromToolSurface()
    }) as UIStore['closeTranslatePage'],
    drawPageOpen: false,
    openDrawPage: (() => {
      get().captureNavigationReturnTarget()
      set({
        activeNavItem: 'draw',
        ...activeSurfacePatch('draw'),
        ...closeRightSidePanels()
      })
    }) as UIStore['openDrawPage'],
    closeDrawPage: (() => {
      if (get().activeSurface === 'draw') get().returnFromToolSurface()
    }) as UIStore['closeDrawPage'],
    ziweiPageOpen: false,
    openZiweiPage: (() => {
      get().captureNavigationReturnTarget()
      set({
        activeNavItem: 'ziwei',
        ...activeSurfacePatch('ziwei'),
        ...closeRightSidePanels()
      })
    }) as UIStore['openZiweiPage'],
    closeZiweiPage: (() => {
      if (get().activeSurface === 'ziwei') get().returnFromToolSurface()
    }) as UIStore['closeZiweiPage'],
    tasksPageOpen: false,
    tasksSurface: 'schedule' as UIStore['tasksSurface'],
    tasksActiveTab: 'tasks' as UIStore['tasksActiveTab'],
    setTasksSurface: ((tasksSurface) => set({ tasksSurface })) as UIStore['setTasksSurface'],
    setTasksActiveTab: ((tasksActiveTab) =>
      set({ tasksActiveTab })) as UIStore['setTasksActiveTab'],
    openTasksPage: ((surface) => {
      get().captureNavigationReturnTarget()
      set({
        activeNavItem: 'tasks',
        ...(surface ? { tasksSurface: surface } : {}),
        ...activeSurfacePatch('tasks'),
        ...closeRightSidePanels()
      })
    }) as UIStore['openTasksPage'],
    closeTasksPage: (() => {
      if (get().activeSurface === 'tasks') get().returnFromToolSurface()
    }) as UIStore['closeTasksPage'],
    shortcutsOpen: false,
    setShortcutsOpen: ((open) => set({ shortcutsOpen: open })) as UIStore['setShortcutsOpen'],
    commandPaletteOpen: false,
    commandPaletteRequestId: 0,
    setCommandPaletteOpen: ((open) =>
      set({ commandPaletteOpen: open })) as UIStore['setCommandPaletteOpen'],
    openCommandPalette: (() =>
      set((state) => ({
        commandPaletteOpen: true,
        commandPaletteRequestId: state.commandPaletteRequestId + 1
      }))) as UIStore['openCommandPalette'],
    extensionWorkbenchView: null as UIStore['extensionWorkbenchView'],
    openExtensionWorkbenchView: ((extensionId, extensionName, view) =>
      set({
        extensionWorkbenchView: { extensionId, extensionName, view }
      })) as UIStore['openExtensionWorkbenchView'],
    closeExtensionWorkbenchView: (() =>
      set({ extensionWorkbenchView: null })) as UIStore['closeExtensionWorkbenchView'],
    changelogDialogOpen: false,
    setChangelogDialogOpen: ((open) =>
      set({ changelogDialogOpen: open })) as UIStore['setChangelogDialogOpen'],
    conversationGuideOpen: false,
    setConversationGuideOpen: ((open) =>
      set({ conversationGuideOpen: open })) as UIStore['setConversationGuideOpen'],
    pendingInsertText: null as UIStore['pendingInsertText'],
    setPendingInsertText: ((text) =>
      set({ pendingInsertText: text })) as UIStore['setPendingInsertText'],
    activeScopedSessionId: null as UIStore['activeScopedSessionId'],
    activeScopedProjectId: null as UIStore['activeScopedProjectId'],
    syncSessionScopedState: ((sessionId, projectId) =>
      set((state) => {
        const scope = resolvePanelScope(state, sessionId, projectId)
        const scopeChanged =
          state.activeScopedSessionId !== scope.sessionId ||
          state.activeScopedProjectId !== scope.projectId
        const browserState = getBrowserStateFromMap(
          state.browserStatesBySession,
          scope.sessionId,
          scope.projectId
        )
        const browserWebviewRefsBySession = state.browserWebviewRefsBySession ?? {}
        const planModesBySession = state.planModesBySession ?? {}
        const browserWebviewRef = browserWebviewRefsBySession[getBrowserScopeKey(scope)] ?? null
        const scopedPanelState = scopeChanged
          ? {
              rightPanelTabs: keepGlobalRightPanelTabs(state.rightPanelTabs),
              rightPanelActiveTabId: RIGHT_PANEL_REVIEW_TAB_ID,
              previewPanelOpen: false,
              previewPanelState: null,
              activePreviewPanelTabId: null,
              subAgentExecutionDetailOpen: false,
              subAgentExecutionDetailToolUseId: null,
              subAgentExecutionDetailInlineText: null,
              selectedSubAgentToolUseId: null
            }
          : {}
        return {
          activeScopedSessionId: scope.sessionId,
          activeScopedProjectId: scope.projectId,
          planMode: scope.sessionId ? (planModesBySession[scope.sessionId] ?? false) : false,
          browserWebviewRef,
          ...browserAliasState(browserState),
          ...scopedPanelState
        }
      })) as UIStore['syncSessionScopedState'],
    messageListViewStatesBySession: {} as UIStore['messageListViewStatesBySession'],
    setMessageListViewState: ((sessionId, state) =>
      set((current) => ({
        messageListViewStatesBySession: state
          ? { ...current.messageListViewStatesBySession, [sessionId]: state }
          : Object.fromEntries(
              Object.entries(current.messageListViewStatesBySession).filter(
                ([key]) => key !== sessionId
              )
            )
      }))) as UIStore['setMessageListViewState'],
    getMessageListViewState: ((sessionId) =>
      sessionId
        ? (get().messageListViewStatesBySession[sessionId] ?? null)
        : null) as UIStore['getMessageListViewState'],
    releaseDormantSessionUiState: ((keepSessionId) =>
      set((state) => {
        const keep = (key: string): boolean => key === keepSessionId
        const messageListViewStatesBySession = state.messageListViewStatesBySession ?? {}
        const autoModelSelectionsBySession = state.autoModelSelectionsBySession ?? {}
        const autoModelHighConfidenceSelectionsBySession =
          state.autoModelHighConfidenceSelectionsBySession ?? {}
        const autoModelRoutingStatesBySession = state.autoModelRoutingStatesBySession ?? {}
        const planModesBySession = state.planModesBySession ?? {}
        return {
          messageListViewStatesBySession: Object.fromEntries(
            Object.entries(messageListViewStatesBySession).filter(([k]) => keep(k))
          ),
          autoModelSelectionsBySession: Object.fromEntries(
            Object.entries(autoModelSelectionsBySession).filter(([k]) => keep(k))
          ),
          autoModelHighConfidenceSelectionsBySession: Object.fromEntries(
            Object.entries(autoModelHighConfidenceSelectionsBySession).filter(([k]) => keep(k))
          ),
          autoModelRoutingStatesBySession: Object.fromEntries(
            Object.entries(autoModelRoutingStatesBySession).filter(([k]) => keep(k))
          ),
          planModesBySession: Object.fromEntries(
            Object.entries(planModesBySession).filter(([k]) => keep(k))
          )
        }
      })) as UIStore['releaseDormantSessionUiState'],
    autoModelSelectionsBySession: {} as UIStore['autoModelSelectionsBySession'],
    autoModelHighConfidenceSelectionsBySession:
      {} as UIStore['autoModelHighConfidenceSelectionsBySession'],
    autoModelRoutingStatesBySession: {} as UIStore['autoModelRoutingStatesBySession'],
    setAutoModelSelection: ((sessionId, status) =>
      set((state) => ({
        autoModelSelectionsBySession: {
          ...state.autoModelSelectionsBySession,
          [sessionId]: status
        }
      }))) as UIStore['setAutoModelSelection'],
    getAutoModelSelection: ((sessionId) =>
      sessionId
        ? (get().autoModelSelectionsBySession[sessionId] ?? null)
        : null) as UIStore['getAutoModelSelection'],
    setAutoModelHighConfidenceSelection: ((sessionId, status) =>
      set((state) => ({
        autoModelHighConfidenceSelectionsBySession: {
          ...state.autoModelHighConfidenceSelectionsBySession,
          [sessionId]: status
        }
      }))) as UIStore['setAutoModelHighConfidenceSelection'],
    getAutoModelHighConfidenceSelection: ((sessionId) =>
      sessionId
        ? (get().autoModelHighConfidenceSelectionsBySession[sessionId] ?? null)
        : null) as UIStore['getAutoModelHighConfidenceSelection'],
    setAutoModelRoutingState: ((sessionId, status) =>
      set((state) => ({
        autoModelRoutingStatesBySession: {
          ...state.autoModelRoutingStatesBySession,
          [sessionId]: status
        }
      }))) as UIStore['setAutoModelRoutingState'],
    getAutoModelRoutingState: ((sessionId) =>
      sessionId
        ? (get().autoModelRoutingStatesBySession[sessionId] ?? 'idle')
        : 'idle') as UIStore['getAutoModelRoutingState'],
    planMode: false,
    enterPlanMode: ((sessionId) =>
      set((state) => {
        const resolvedSessionId =
          sessionId ?? state.activeScopedSessionId ?? useChatStore.getState().activeSessionId
        return {
          planMode: true,
          planModesBySession: resolvedSessionId
            ? { ...state.planModesBySession, [resolvedSessionId]: true }
            : state.planModesBySession
        }
      })) as UIStore['enterPlanMode'],
    exitPlanMode: ((sessionId) =>
      set((state) => {
        const resolvedSessionId =
          sessionId ?? state.activeScopedSessionId ?? useChatStore.getState().activeSessionId
        const nextPlanModesBySession = { ...state.planModesBySession }
        if (resolvedSessionId) {
          delete nextPlanModesBySession[resolvedSessionId]
        }
        const nextPlanMode = resolvedSessionId
          ? Boolean(nextPlanModesBySession[resolvedSessionId])
          : false
        return {
          planMode: nextPlanMode,
          planModesBySession: nextPlanModesBySession
        }
      })) as UIStore['exitPlanMode'],
    planModesBySession: {} as UIStore['planModesBySession'],
    isPlanModeEnabled: ((sessionId) => {
      const resolvedSessionId =
        sessionId ?? get().activeScopedSessionId ?? useChatStore.getState().activeSessionId
      if (!resolvedSessionId) return false
      return Boolean(get().planModesBySession[resolvedSessionId])
    }) as UIStore['isPlanModeEnabled'],
    chatView: 'home' as UIStore['chatView'],
    navigateToHome: (() => {
      // 进入主页（新建会话视图）意味着没有活动会话，立即退订当前会话，
      // 避免旧的 MessageList 在视图退场动画期间继续全量重渲染与 IPC 加载造成卡顿。
      if (useChatStore.getState().activeSessionId) {
        useChatStore.getState().setActiveSession(null)
      }
      set({ activeNavItem: 'chat', chatView: 'home', ...CHAT_SURFACE_NAV_RESET })
      replaceChatRoute({ chatView: 'home', projectId: null, sessionId: null })
    }) as UIStore['navigateToHome'],
    navigateToProject: ((projectId) => {
      const resolvedProjectId = projectId ?? useChatStore.getState().activeProjectId ?? null
      set({ activeNavItem: 'chat', chatView: 'project', ...CHAT_SURFACE_NAV_RESET })
      replaceChatRoute({ chatView: 'project', projectId: resolvedProjectId, sessionId: null })
    }) as UIStore['navigateToProject'],
    navigateToArchive: ((projectId) => {
      const resolvedProjectId = projectId ?? useChatStore.getState().activeProjectId ?? null
      set({ activeNavItem: 'chat', chatView: 'archive', ...CHAT_SURFACE_NAV_RESET })
      replaceChatRoute({ chatView: 'archive', projectId: resolvedProjectId, sessionId: null })
    }) as UIStore['navigateToArchive'],
    navigateToChannels: ((projectId) => {
      const resolvedProjectId = projectId ?? useChatStore.getState().activeProjectId ?? null
      set({ activeNavItem: 'chat', chatView: 'channels', ...CHAT_SURFACE_NAV_RESET })
      replaceChatRoute({ chatView: 'channels', projectId: resolvedProjectId, sessionId: null })
    }) as UIStore['navigateToChannels'],
    navigateToGit: ((projectId) => {
      const resolvedProjectId = projectId ?? useChatStore.getState().activeProjectId ?? null
      set({ activeNavItem: 'chat', chatView: 'git', ...CHAT_SURFACE_NAV_RESET })
      replaceChatRoute({ chatView: 'git', projectId: resolvedProjectId, sessionId: null })
    }) as UIStore['navigateToGit'],
    navigateToSession: ((sessionId) => {
      const store = useChatStore.getState()
      const resolvedSessionId = sessionId ?? store.activeSessionId ?? null
      const resolvedSession = resolvedSessionId
        ? store.sessions.find((item) => item.id === resolvedSessionId)
        : null
      const resolvedProjectId = resolvedSession
        ? (resolvedSession.projectId ?? null)
        : (store.activeProjectId ?? null)
      set({ activeNavItem: 'chat', chatView: 'session', ...CHAT_SURFACE_NAV_RESET })
      replaceChatRoute({
        chatView: resolvedSessionId ? 'session' : resolvedProjectId ? 'project' : 'home',
        projectId: resolvedProjectId,
        sessionId: resolvedSessionId
      })
    }) as UIStore['navigateToSession'],
    applyRouteFromLocation: ((options) => {
      if (window.location.hash === buildUsageRoute()) {
        set({ ...activeSurfacePatch('usage'), settingsOpen: false, ...closeRightSidePanels() })
        return
      }
      if (window.location.hash === buildPetStudioRoute()) {
        set({
          ...activeSurfacePatch('petStudio'),
          settingsOpen: false,
          ...closeRightSidePanels()
        })
        return
      }
      const settingsDestination = parseSettingsDestination(window.location.hash)
      if (settingsDestination === 'petStudio') {
        get().openPetStudioPage()
        return
      }
      const settingsRoute = parseSettingsRoute(window.location.hash)
      if (settingsRoute) {
        set({
          ...activeSurfacePatch('settings'),
          settingsOpen: false,
          settingsTab: settingsRoute.tab,
          ...closeRightSidePanels()
        })
        if (window.location.hash !== settingsRoute.canonicalHash) {
          window.history.replaceState(null, '', settingsRoute.canonicalHash)
        }
        return
      }

      if (
        options?.deferred &&
        get().activeSurface !== 'workspace' &&
        get().activeSurface !== 'settings'
      ) {
        return
      }
      if (get().activeSurface !== 'workspace' && get().activeSurface !== 'settings') {
        set(activeSurfacePatch('workspace'))
      }
      get().applyChatRouteFromLocation()
    }) as UIStore['applyRouteFromLocation'],
    applyChatRouteFromLocation: (() => {
      const route = parseChatRoute(window.location.hash)
      const chatStore = useChatStore.getState()
      let resolvedRouteProjectId = route.projectId

      if (route.projectId) {
        const hasProject = chatStore.projects.some((project) => project.id === route.projectId)
        if (hasProject) {
          chatStore.setActiveProject(route.projectId)
        } else {
          resolvedRouteProjectId = null
        }
      }

      if (route.sessionId) {
        const session = chatStore.sessions.find((item) => item.id === route.sessionId)
        if (session) {
          chatStore.setActiveSession(session.id)
          set({ activeNavItem: 'chat', chatView: 'session', ...CHAT_SURFACE_NAV_RESET })
          replaceChatRoute({
            chatView: 'session',
            projectId: session.projectId ?? null,
            sessionId: session.id
          })
          return
        }
      }

      chatStore.setActiveSession(null)

      if (route.chatView !== 'home') {
        const resolvedProjectId = resolvedRouteProjectId ?? chatStore.activeProjectId ?? null
        if (!resolvedProjectId) {
          set({ activeNavItem: 'chat', chatView: 'home', ...CHAT_SURFACE_NAV_RESET })
          replaceChatRoute({ chatView: 'home', projectId: null, sessionId: null })
          return
        }
      }

      set({ activeNavItem: 'chat', chatView: route.chatView, ...CHAT_SURFACE_NAV_RESET })
      replaceChatRoute({
        chatView: route.chatView,
        projectId: resolvedRouteProjectId ?? chatStore.activeProjectId ?? null,
        sessionId: null
      })
    }) as UIStore['applyChatRouteFromLocation']
  }
}
