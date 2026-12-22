import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import {
  clampBottomTerminalDockHeight,
  clampLeftSidebarWidth,
  clampRightPanelWidth,
  clampWorkingFolderPanelWidth
} from '@renderer/components/layout/right-panel-defs'
import { ipcStorage } from '@renderer/lib/ipc/ipc-storage'
import { normalizeSessionTabScopes } from '@renderer/lib/workbench/session-tabs'
import type { ActiveSurface, UIStore } from './ui-store/types'
import { RIGHT_PANEL_REVIEW_TAB_ID, getDefaultRightPanelTabs } from './ui-store/preview-helpers'
import { createWorkspaceLayoutSlice } from './ui-store/workspace-layout-slice'
import { createPanelPreviewSlice } from './ui-store/panel-preview-slice'
import { createNavigationSessionSlice } from './ui-store/navigation-session-slice'

export * from './ui-store/types'

function activeSurfacePatch(activeSurface: ActiveSurface): Partial<UIStore> {
  return {
    activeSurface,
    settingsPageOpen: activeSurface === 'settings',
    accountAuthPageOpen: activeSurface === 'account',
    tasksPageOpen: activeSurface === 'tasks',
    skillsPageOpen: activeSurface === 'capabilities',
    soulsPageOpen: activeSurface === 'personalization',
    resourcesPageOpen: activeSurface === 'resources',
    drawPageOpen: activeSurface === 'draw',
    translatePageOpen: activeSurface === 'translate',
    ziweiPageOpen: activeSurface === 'ziwei'
  }
}

export const useUIStore = create<UIStore>()(
  persist(
    (set, get) => ({
      ...createWorkspaceLayoutSlice(set, get),
      ...createPanelPreviewSlice(set, get),
      ...createNavigationSessionSlice(set, get, activeSurfacePatch)
    }),
    {
      name: 'ola-ui-state',
      version: 1,
      storage: createJSONStorage(() => ipcStorage),
      partialize: (state) => ({
        workspaceLayouts: state.workspaceLayouts,
        sessionTabsByWorkspace: state.sessionTabsByWorkspace,
        openProjectsByWorkspace: state.openProjectsByWorkspace,
        conversationModeBySession: state.conversationModeBySession,
        splitSessionByWorkspace: state.splitSessionByWorkspace,
        leftSidebarOpen: state.leftSidebarOpen,
        leftSidebarWidth: clampLeftSidebarWidth(state.leftSidebarWidth),
        conversationPanelFullWidth: state.conversationPanelFullWidth,
        rightPanelOpen: state.rightPanelOpen,
        runtimeStatusPanelOpen: state.runtimeStatusPanelOpen,
        rightPanelWidth: clampRightPanelWidth(state.rightPanelWidth),
        workingFolderSheetOpen: state.workingFolderSheetOpen,
        workingFolderPanelWidth: clampWorkingFolderPanelWidth(state.workingFolderPanelWidth),
        agentFilesActiveTabBySurface: state.agentFilesActiveTabBySurface,
        agentFilesChangeSource: state.agentFilesChangeSource,
        remoteWorkspaceSection: state.remoteWorkspaceSection,
        bottomTerminalDockOpenByProjectId: state.bottomTerminalDockOpenByProjectId,
        terminalDockAreaByProjectId: state.terminalDockAreaByProjectId,
        bottomTerminalDockHeight: clampBottomTerminalDockHeight(state.bottomTerminalDockHeight)
      }),
      merge: (persisted, current) => {
        const state = persisted as Partial<UIStore>
        return {
          ...current,
          ...state,
          workspaceLayouts:
            state.workspaceLayouts && typeof state.workspaceLayouts === 'object'
              ? state.workspaceLayouts
              : current.workspaceLayouts,
          sessionTabsByWorkspace: normalizeSessionTabScopes(state.sessionTabsByWorkspace),
          splitSessionByWorkspace:
            state.splitSessionByWorkspace && typeof state.splitSessionByWorkspace === 'object'
              ? state.splitSessionByWorkspace
              : current.splitSessionByWorkspace,
          toolbarCollapsedByDefault: undefined,
          leftSidebarOpen:
            typeof state.leftSidebarOpen === 'boolean'
              ? state.leftSidebarOpen
              : !(state as { toolbarCollapsedByDefault?: boolean }).toolbarCollapsedByDefault,
          leftSidebarWidth: clampLeftSidebarWidth(
            state.leftSidebarWidth ?? current.leftSidebarWidth
          ),
          conversationPanelFullWidth:
            typeof state.conversationPanelFullWidth === 'boolean'
              ? state.conversationPanelFullWidth
              : current.conversationPanelFullWidth,
          rightPanelWidth: clampRightPanelWidth(state.rightPanelWidth ?? current.rightPanelWidth),
          runtimeStatusPanelOpen:
            typeof state.runtimeStatusPanelOpen === 'boolean'
              ? state.runtimeStatusPanelOpen
              : current.runtimeStatusPanelOpen,
          rightPanelTabs: getDefaultRightPanelTabs(),
          rightPanelActiveTabId: RIGHT_PANEL_REVIEW_TAB_ID,
          rightPanelTab: 'preview',
          rightPanelSection: 'execution',
          agentFilesActiveTabBySurface:
            state.agentFilesActiveTabBySurface ?? current.agentFilesActiveTabBySurface ?? {},
          agentFilesSelectedChangeKey: null,
          agentFilesChangeSource:
            state.agentFilesChangeSource ?? current.agentFilesChangeSource ?? 'all',
          browserStatesBySession:
            state.browserStatesBySession ?? current.browserStatesBySession ?? {},
          browserWebviewRefsBySession: current.browserWebviewRefsBySession ?? {},
          messageListViewStatesBySession:
            state.messageListViewStatesBySession ?? current.messageListViewStatesBySession ?? {},
          autoModelSelectionsBySession:
            state.autoModelSelectionsBySession ?? current.autoModelSelectionsBySession ?? {},
          autoModelHighConfidenceSelectionsBySession:
            state.autoModelHighConfidenceSelectionsBySession ??
            current.autoModelHighConfidenceSelectionsBySession ??
            {},
          autoModelRoutingStatesBySession:
            state.autoModelRoutingStatesBySession ?? current.autoModelRoutingStatesBySession ?? {},
          planModesBySession: state.planModesBySession ?? current.planModesBySession ?? {},
          workingFolderPanelWidth: clampWorkingFolderPanelWidth(
            state.workingFolderPanelWidth ?? current.workingFolderPanelWidth
          ),
          bottomTerminalDockHeight: clampBottomTerminalDockHeight(
            state.bottomTerminalDockHeight ?? current.bottomTerminalDockHeight
          ),
          terminalDockAreaByProjectId:
            state.terminalDockAreaByProjectId &&
            typeof state.terminalDockAreaByProjectId === 'object'
              ? Object.fromEntries(
                  Object.entries(state.terminalDockAreaByProjectId).filter(
                    ([, area]) => area === 'bottom' || area === 'right'
                  )
                )
              : current.terminalDockAreaByProjectId
        }
      }
    }
  )
)
