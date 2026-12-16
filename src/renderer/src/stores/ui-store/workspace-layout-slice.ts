import {
  BOTTOM_TERMINAL_DOCK_DEFAULT_HEIGHT,
  LEFT_SIDEBAR_DEFAULT_WIDTH,
  WORKING_FOLDER_PANEL_DEFAULT_WIDTH,
  clampBottomTerminalDockHeight,
  clampLeftSidebarWidth,
  clampWorkingFolderPanelWidth
} from '@renderer/components/layout/right-panel-defs'
import {
  captureWorkspaceLayout,
  restoreWorkspaceLayout,
  workspaceLayoutStorageKey
} from '@renderer/lib/workbench/workspace-layout'
import {
  closeSessionTab,
  openSessionTab,
  pruneSessionTabs,
  reorderSessionTab
} from '@renderer/lib/workbench/session-tabs'
import { resolveSplitSessionId } from '@renderer/lib/workbench/conversation-split'
import { makeSessionModeKey, pruneSessionModeOverride } from '@renderer/lib/conversation-mode'
import { useChatStore } from '@renderer/stores/chat-store'
import { normalizeAppMode, type UIStore } from './types'
import { closeRightSidePanels } from './preview-helpers'

type UIStoreSet = (
  partial: UIStore | Partial<UIStore> | ((state: UIStore) => UIStore | Partial<UIStore>)
) => void
type UIStoreGet = () => UIStore

export function createWorkspaceLayoutSlice(set: UIStoreSet, get: UIStoreGet) {
  return {
    workspaceLayouts: {} as UIStore['workspaceLayouts'],
    sessionTabsByWorkspace: {} as UIStore['sessionTabsByWorkspace'],
    openProjectsByWorkspace: {} as UIStore['openProjectsByWorkspace'],
    activeConversationPane: 'primary' as UIStore['activeConversationPane'],
    setActiveConversationPane: ((pane) =>
      set({ activeConversationPane: pane })) as UIStore['setActiveConversationPane'],
    openWorkspaceProjectTab: ((workspaceId, projectKey, sessionId) =>
      set((state) => {
        const scopeKey = workspaceLayoutStorageKey(workspaceId)
        const existing = state.openProjectsByWorkspace[scopeKey] ?? {
          order: ['unfiled'],
          lastSession: {}
        }
        const order = existing.order.includes(projectKey)
          ? existing.order
          : [...existing.order, projectKey]
        const lastSession =
          sessionId !== undefined
            ? { ...existing.lastSession, [projectKey]: sessionId ?? undefined }
            : existing.lastSession
        return {
          openProjectsByWorkspace: {
            ...state.openProjectsByWorkspace,
            [scopeKey]: { order, lastSession }
          }
        }
      })) as UIStore['openWorkspaceProjectTab'],
    closeWorkspaceProjectTab: ((workspaceId, projectKey) =>
      set((state) => {
        const scopeKey = workspaceLayoutStorageKey(workspaceId)
        const existing = state.openProjectsByWorkspace[scopeKey] ?? {
          order: ['unfiled'],
          lastSession: {}
        }
        const nextOrder = existing.order.filter((k) => k !== projectKey)
        if (nextOrder.length === 0) nextOrder.push('unfiled')
        const nextLastSession = { ...existing.lastSession }
        delete nextLastSession[projectKey]
        return {
          openProjectsByWorkspace: {
            ...state.openProjectsByWorkspace,
            [scopeKey]: { order: nextOrder, lastSession: nextLastSession }
          }
        }
      })) as UIStore['closeWorkspaceProjectTab'],
    conversationModeBySession: {} as UIStore['conversationModeBySession'],
    setSessionConversationMode: ((workspaceId, sessionId, mode) =>
      set((state) => ({
        conversationModeBySession: {
          ...state.conversationModeBySession,
          [makeSessionModeKey(workspaceId, sessionId)]: mode
        }
      }))) as UIStore['setSessionConversationMode'],
    clearSessionConversationMode: ((workspaceId, sessionId) =>
      set((state) => ({
        conversationModeBySession: pruneSessionModeOverride(
          state.conversationModeBySession,
          workspaceId,
          sessionId
        )
      }))) as UIStore['clearSessionConversationMode'],
    splitSessionByWorkspace: {} as UIStore['splitSessionByWorkspace'],
    openWorkspaceSessionTab: ((workspaceId, sessionId) =>
      set((state) => {
        const key = workspaceLayoutStorageKey(workspaceId)
        const current = state.sessionTabsByWorkspace[key]
        const next = openSessionTab(current, sessionId)
        if (JSON.stringify(current ?? []) === JSON.stringify(next)) return state
        return {
          sessionTabsByWorkspace: {
            ...state.sessionTabsByWorkspace,
            [key]: next
          }
        }
      })) as UIStore['openWorkspaceSessionTab'],
    reorderWorkspaceSessionTab: ((workspaceId, sessionId, targetSessionId) =>
      set((state) => {
        const key = workspaceLayoutStorageKey(workspaceId)
        const current = state.sessionTabsByWorkspace[key]
        const next = reorderSessionTab(current, sessionId, targetSessionId)
        if (JSON.stringify(current ?? []) === JSON.stringify(next)) return state
        return { sessionTabsByWorkspace: { ...state.sessionTabsByWorkspace, [key]: next } }
      })) as UIStore['reorderWorkspaceSessionTab'],
    closeWorkspaceSessionTab: ((workspaceId, sessionId, activeSessionId) => {
      const key = workspaceLayoutStorageKey(workspaceId)
      const result = closeSessionTab(get().sessionTabsByWorkspace[key], sessionId, activeSessionId)
      set((state) => ({
        sessionTabsByWorkspace: { ...state.sessionTabsByWorkspace, [key]: result.tabs }
      }))
      return result.nextSessionId
    }) as UIStore['closeWorkspaceSessionTab'],
    pruneWorkspaceSessionTabs: ((workspaceId, validSessionIds) =>
      set((state) => {
        const key = workspaceLayoutStorageKey(workspaceId)
        const current = state.sessionTabsByWorkspace[key]
        const next = pruneSessionTabs(current, validSessionIds)
        if (JSON.stringify(current ?? []) === JSON.stringify(next)) return state
        return { sessionTabsByWorkspace: { ...state.sessionTabsByWorkspace, [key]: next } }
      })) as UIStore['pruneWorkspaceSessionTabs'],
    openWorkspaceSplit: ((workspaceId, sessionId, activeSessionId) =>
      set((state) => {
        const key = workspaceLayoutStorageKey(workspaceId)
        const validSessionIds = new Set(
          useChatStore
            .getState()
            .sessions.filter((session) => (session.workspaceId ?? 'local-personal') === workspaceId)
            .map((session) => session.id)
        )
        const next = resolveSplitSessionId(activeSessionId, sessionId, validSessionIds)
        if (state.splitSessionByWorkspace[key] === next) return state
        return {
          splitSessionByWorkspace: { ...state.splitSessionByWorkspace, [key]: next }
        }
      })) as UIStore['openWorkspaceSplit'],
    closeWorkspaceSplit: ((workspaceId) =>
      set((state) => {
        const key = workspaceLayoutStorageKey(workspaceId)
        if (!state.splitSessionByWorkspace[key]) return state
        return {
          splitSessionByWorkspace: { ...state.splitSessionByWorkspace, [key]: null }
        }
      })) as UIStore['closeWorkspaceSplit'],
    saveWorkspaceLayout: ((workspaceId) =>
      set((state) => ({
        workspaceLayouts: {
          ...state.workspaceLayouts,
          [workspaceLayoutStorageKey(workspaceId)]: captureWorkspaceLayout(state)
        }
      }))) as UIStore['saveWorkspaceLayout'],
    restoreWorkspaceLayout: ((workspaceId) =>
      set((state) => {
        // The workspace-id fallback keeps layouts written before window scoping.
        const layout = restoreWorkspaceLayout(
          state.workspaceLayouts[workspaceLayoutStorageKey(workspaceId)] ??
            state.workspaceLayouts[workspaceId]
        )
        // A malformed persisted layout is ignored; default current layout
        // remains usable and users never lose workspace data to reset it.
        if (!layout) return {}
        return layout
      })) as UIStore['restoreWorkspaceLayout'],
    mode: 'execute' as UIStore['mode'],
    setMode: ((mode) => set({ mode: normalizeAppMode(mode) })) as UIStore['setMode'],
    activeNavItem: 'chat' as UIStore['activeNavItem'],
    setActiveNavItem: ((item) =>
      set({
        activeNavItem: item,
        leftSidebarOpen: true,
        ...closeRightSidePanels()
      })) as UIStore['setActiveNavItem'],
    leftSidebarOpen: true,
    leftSidebarWidth: LEFT_SIDEBAR_DEFAULT_WIDTH,
    toggleLeftSidebar: (() =>
      set((state) => {
        const leftSidebarOpen = !state.leftSidebarOpen
        return {
          leftSidebarOpen,
          ...closeRightSidePanels()
        }
      })) as UIStore['toggleLeftSidebar'],
    setLeftSidebarOpen: ((open) =>
      set({
        leftSidebarOpen: open,
        ...(open ? closeRightSidePanels() : {})
      })) as UIStore['setLeftSidebarOpen'],
    setLeftSidebarWidth: ((width) =>
      set({ leftSidebarWidth: clampLeftSidebarWidth(width) })) as UIStore['setLeftSidebarWidth'],
    conversationPanelFullWidth: false,
    setConversationPanelFullWidth: ((fullWidth) =>
      set({ conversationPanelFullWidth: fullWidth })) as UIStore['setConversationPanelFullWidth'],
    runtimeStatusPanelOpen: true,
    toggleRuntimeStatusPanel: (() =>
      set((state) => ({
        runtimeStatusPanelOpen: !state.runtimeStatusPanelOpen
      }))) as UIStore['toggleRuntimeStatusPanel'],
    setRuntimeStatusPanelOpen: ((open) =>
      set({ runtimeStatusPanelOpen: open })) as UIStore['setRuntimeStatusPanelOpen'],
    runtimeStatusPanelTriggerHovered: false,
    setRuntimeStatusPanelTriggerHovered: ((hovering) =>
      set({
        runtimeStatusPanelTriggerHovered: hovering
      })) as UIStore['setRuntimeStatusPanelTriggerHovered'],
    workingFolderSheetOpen: false,
    toggleWorkingFolderSheet: (() =>
      set((state) => ({
        workingFolderSheetOpen: !state.workingFolderSheetOpen
      }))) as UIStore['toggleWorkingFolderSheet'],
    setWorkingFolderSheetOpen: ((open) =>
      set({ workingFolderSheetOpen: open })) as UIStore['setWorkingFolderSheetOpen'],
    workingFolderPanelWidth: WORKING_FOLDER_PANEL_DEFAULT_WIDTH,
    setWorkingFolderPanelWidth: ((width) =>
      set({
        workingFolderPanelWidth: clampWorkingFolderPanelWidth(width)
      })) as UIStore['setWorkingFolderPanelWidth'],
    bottomTerminalDockOpenByProjectId: {} as UIStore['bottomTerminalDockOpenByProjectId'],
    terminalDockAreaByProjectId: {} as UIStore['terminalDockAreaByProjectId'],
    bottomTerminalDockHeight: BOTTOM_TERMINAL_DOCK_DEFAULT_HEIGHT,
    setBottomTerminalDockOpen: ((projectId, open) =>
      set((state) => ({
        bottomTerminalDockOpenByProjectId: {
          ...state.bottomTerminalDockOpenByProjectId,
          [projectId]: open
        }
      }))) as UIStore['setBottomTerminalDockOpen'],
    setTerminalDockArea: ((projectId, area) =>
      set((state) => ({
        terminalDockAreaByProjectId: {
          ...state.terminalDockAreaByProjectId,
          [projectId]: area
        }
      }))) as UIStore['setTerminalDockArea'],
    toggleBottomTerminalDock: ((projectId) =>
      set((state) => ({
        bottomTerminalDockOpenByProjectId: {
          ...state.bottomTerminalDockOpenByProjectId,
          [projectId]: !state.bottomTerminalDockOpenByProjectId[projectId]
        }
      }))) as UIStore['toggleBottomTerminalDock'],
    isBottomTerminalDockOpen: ((projectId) =>
      projectId
        ? Boolean(get().bottomTerminalDockOpenByProjectId[projectId])
        : false) as UIStore['isBottomTerminalDockOpen'],
    setBottomTerminalDockHeight: ((height) =>
      set({
        bottomTerminalDockHeight: clampBottomTerminalDockHeight(height)
      })) as UIStore['setBottomTerminalDockHeight']
  }
}
