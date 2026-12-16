import { clampRightPanelWidth } from '@renderer/components/layout/right-panel-defs'
import { useChatStore } from '@renderer/stores/chat-store'
import type { RightPanelTabInstance, UIStore } from './types'
import {
  RIGHT_PANEL_REVIEW_TAB_ID,
  activatePreviewTab,
  buildFilePreviewState,
  createExecutionTab,
  createFilesTab,
  createReviewTab,
  ensureReviewTab,
  ensureRightPanelTabs,
  getDefaultRightPanelTabs,
  nextRightPanelActiveTab,
  normalizeAgentChangeKey,
  normalizeScopeId,
  previewTabTitle,
  rightPanelPreviewTabId,
  withPreviewScope,
  withPreviewTab
} from './preview-helpers'
import {
  getBrowserScopeKey,
  getBrowserStateFromMap,
  isActiveBrowserScope,
  resolvePanelScope,
  updateBrowserStateForSession
} from './browser-helpers'

type UIStoreSet = (
  partial: UIStore | Partial<UIStore> | ((state: UIStore) => UIStore | Partial<UIStore>)
) => void
type UIStoreGet = () => UIStore

export function createPanelPreviewSlice(set: UIStoreSet, get: UIStoreGet) {
  return {
    rightPanelOpen: false,
    toggleRightPanel: (() =>
      set((state) => {
        const nextOpen = !state.rightPanelOpen
        if (!nextOpen) return { rightPanelOpen: false }
        const sanitized = ensureRightPanelTabs(state.rightPanelTabs)
        const rightPanelTabs = sanitized.length > 0 ? sanitized : [createReviewTab()]
        const rightPanelActiveTabId = rightPanelTabs.some(
          (tab) => tab.id === state.rightPanelActiveTabId
        )
          ? state.rightPanelActiveTabId
          : (rightPanelTabs[0]?.id ?? RIGHT_PANEL_REVIEW_TAB_ID)
        return {
          rightPanelOpen: true,
          rightPanelTabs,
          rightPanelActiveTabId
        }
      })) as UIStore['toggleRightPanel'],
    setRightPanelOpen: ((open) =>
      set((state) => {
        if (!open) return { rightPanelOpen: false }
        const sanitized = ensureRightPanelTabs(state.rightPanelTabs)
        const rightPanelTabs = sanitized.length > 0 ? sanitized : [createReviewTab()]
        const rightPanelActiveTabId = rightPanelTabs.some(
          (tab) => tab.id === state.rightPanelActiveTabId
        )
          ? state.rightPanelActiveTabId
          : (rightPanelTabs[0]?.id ?? RIGHT_PANEL_REVIEW_TAB_ID)
        return {
          rightPanelOpen: true,
          rightPanelTabs,
          rightPanelActiveTabId
        }
      })) as UIStore['setRightPanelOpen'],
    rightPanelTab: 'preview' as UIStore['rightPanelTab'],
    setRightPanelTab: ((tab) => {
      if (tab === 'browser') {
        get().ensureBrowserTab()
        return
      }
      if (tab === 'files') {
        set((state) => ({
          workingFolderSheetOpen: true,
          agentFilesActiveTabBySurface: {
            ...state.agentFilesActiveTabBySurface,
            sheet: 'files'
          },
          rightPanelTab: tab
        }))
        return
      }
      if (tab === 'subagents') {
        get().ensureSubAgentTab()
        return
      }
      if (tab === 'team' || tab === 'orchestration') {
        get().openOrchestrationPanel()
        return
      }
      set((state) => ({
        rightPanelTabs: ensureReviewTab(state.rightPanelTabs),
        rightPanelActiveTabId: RIGHT_PANEL_REVIEW_TAB_ID,
        rightPanelTab: tab,
        rightPanelOpen: true
      }))
    }) as UIStore['setRightPanelTab'],
    rightPanelSection: 'execution' as UIStore['rightPanelSection'],
    setRightPanelSection: ((section) =>
      set({ rightPanelSection: section })) as UIStore['setRightPanelSection'],
    rightPanelTabs: getDefaultRightPanelTabs(),
    rightPanelActiveTabId: RIGHT_PANEL_REVIEW_TAB_ID,
    setRightPanelActiveTab: ((tabId) =>
      set((state) => {
        const sanitized = ensureRightPanelTabs(state.rightPanelTabs)
        const targetTab = sanitized.find((tab) => tab.id === tabId)
        if (!targetTab) {
          return {
            rightPanelTabs: ensureReviewTab(sanitized),
            rightPanelActiveTabId: RIGHT_PANEL_REVIEW_TAB_ID,
            rightPanelOpen: true
          }
        }
        return {
          rightPanelTabs: sanitized,
          rightPanelActiveTabId: tabId,
          rightPanelOpen: true,
          ...(targetTab.kind === 'preview' && targetTab.previewTabId
            ? {
                activePreviewPanelTabId: targetTab.previewTabId,
                previewPanelState: activatePreviewTab(
                  state.previewPanelTabs,
                  targetTab.previewTabId
                ),
                previewPanelOpen: true,
                detailPanelOpen: false,
                detailPanelContent: null
              }
            : {})
        }
      })) as UIStore['setRightPanelActiveTab'],
    openReviewTab: ((initialChangeId) =>
      set((state) => {
        const existing = state.rightPanelTabs.find((tab) => tab.kind === 'files')
        const tab = existing ?? createFilesTab()
        const rightPanelTabs = existing
          ? ensureRightPanelTabs(state.rightPanelTabs)
          : ensureRightPanelTabs([tab, ...state.rightPanelTabs])
        return {
          rightPanelTabs,
          rightPanelActiveTabId: tab.id,
          rightPanelOpen: true,
          agentFilesActiveTabBySurface: {
            ...state.agentFilesActiveTabBySurface,
            sheet: 'changes'
          },
          agentFilesSelectedChangeKey:
            normalizeAgentChangeKey(initialChangeId) ?? state.agentFilesSelectedChangeKey
        }
      })) as UIStore['openReviewTab'],
    ensureFilesTab: (() =>
      set((state) => {
        const existing = state.rightPanelTabs.find((tab) => tab.kind === 'files')
        const tab = existing ?? createFilesTab()
        const rightPanelTabs = existing
          ? ensureRightPanelTabs(state.rightPanelTabs)
          : ensureRightPanelTabs([tab, ...state.rightPanelTabs])
        return {
          rightPanelTabs,
          rightPanelActiveTabId: tab.id,
          rightPanelOpen: true
        }
      })) as UIStore['ensureFilesTab'],
    ensureExecutionTab: (() =>
      set((state) => {
        const existing = state.rightPanelTabs.find((tab) => tab.kind === 'execution')
        const tab = existing ?? createExecutionTab()
        const rightPanelTabs = existing
          ? ensureRightPanelTabs(state.rightPanelTabs)
          : ensureRightPanelTabs([...state.rightPanelTabs, tab])
        return {
          rightPanelTabs,
          rightPanelActiveTabId: tab.id,
          rightPanelTab: 'context',
          rightPanelOpen: true
        }
      })) as UIStore['ensureExecutionTab'],
    ensureBrowserTab: ((url, sessionId, projectId) =>
      set((state) => {
        const existing = state.rightPanelTabs.find((tab) => tab.kind === 'browser')
        const tab: RightPanelTabInstance = existing ?? {
          id: 'browser',
          kind: 'browser',
          title: 'Browser',
          closable: true,
          createdAt: Date.now()
        }
        const rightPanelTabs = existing
          ? ensureRightPanelTabs(state.rightPanelTabs)
          : ensureRightPanelTabs([...state.rightPanelTabs, tab])
        return {
          rightPanelTabs,
          rightPanelActiveTabId: tab.id,
          rightPanelTab: 'browser',
          rightPanelOpen: true,
          ...updateBrowserStateForSession(
            state,
            sessionId,
            {
              errorInfo: null,
              ...(url !== undefined ? { url } : {})
            },
            projectId
          )
        }
      })) as UIStore['ensureBrowserTab'],
    ensureSubAgentTab: ((toolUseId, inlineText, title, requestedSessionId) =>
      set((state) => {
        const sessionId =
          normalizeScopeId(requestedSessionId) ??
          state.activeScopedSessionId ??
          useChatStore.getState().activeSessionId ??
          null
        const tabScopeId = sessionId ?? 'global'
        const tabId = toolUseId
          ? `subagent:${tabScopeId}:${toolUseId}`
          : `subagent:${tabScopeId}:overview`
        const existing = state.rightPanelTabs.find((tab) => tab.id === tabId)
        const tab: RightPanelTabInstance = existing
          ? {
              ...existing,
              sessionId: sessionId ?? existing.sessionId ?? null,
              title: title?.trim() || existing.title,
              inlineText: inlineText?.trim() ? inlineText : existing.inlineText
            }
          : {
              id: tabId,
              kind: 'subagent',
              title: title?.trim() || (toolUseId ? 'SubAgent' : 'SubAgents'),
              closable: true,
              sessionId,
              toolUseId: toolUseId ?? null,
              inlineText: inlineText?.trim() ? inlineText : null,
              createdAt: Date.now()
            }
        const rightPanelTabs = ensureRightPanelTabs(
          existing
            ? state.rightPanelTabs.map((item) => (item.id === tabId ? tab : item))
            : [...state.rightPanelTabs, tab]
        )
        return {
          selectedSubAgentToolUseId: toolUseId ?? null,
          subAgentExecutionDetailOpen: false,
          subAgentExecutionDetailToolUseId: toolUseId ?? null,
          subAgentExecutionDetailInlineText: inlineText?.trim() ? inlineText : null,
          orchestrationConsoleOpen: false,
          rightPanelTabs,
          rightPanelActiveTabId: tabId,
          rightPanelTab: 'subagents',
          rightPanelOpen: true
        }
      })) as UIStore['ensureSubAgentTab'],
    ensureTerminalTab: ((processId, title) =>
      set((state) => {
        const tabId = `terminal:${processId}`
        const sessionId =
          state.activeScopedSessionId ?? useChatStore.getState().activeSessionId ?? null
        const existing = state.rightPanelTabs.find((tab) => tab.id === tabId)
        const tab: RightPanelTabInstance = existing
          ? {
              ...existing,
              sessionId: sessionId ?? existing.sessionId ?? null,
              title: title?.trim() || existing.title
            }
          : {
              id: tabId,
              kind: 'terminal',
              title: title?.trim() || 'Terminal',
              closable: true,
              sessionId,
              processId,
              createdAt: Date.now()
            }
        const rightPanelTabs = ensureRightPanelTabs(
          existing
            ? state.rightPanelTabs.map((item) => (item.id === tabId ? tab : item))
            : [...state.rightPanelTabs, tab]
        )
        return {
          rightPanelTabs,
          rightPanelActiveTabId: tabId,
          rightPanelTab: 'context',
          rightPanelOpen: true
        }
      })) as UIStore['ensureTerminalTab'],
    closeRightPanelTab: ((tabId) =>
      set((state) => {
        const target = state.rightPanelTabs.find((tab) => tab.id === tabId)
        const nextPreviewTabs =
          target?.kind === 'preview' && target.previewTabId
            ? state.previewPanelTabs.filter((tab) => tab.id !== target.previewTabId)
            : state.previewPanelTabs
        const nextRightPanelTabs = ensureRightPanelTabs(
          state.rightPanelTabs.filter((tab) => tab.id !== tabId)
        )
        // Closing the last tab collapses the right panel entirely.
        const panelEmpty = nextRightPanelTabs.length === 0
        const rightPanelActiveTabId =
          state.rightPanelActiveTabId === tabId
            ? nextRightPanelActiveTab(state.rightPanelTabs, tabId)
            : nextRightPanelTabs.some((tab) => tab.id === state.rightPanelActiveTabId)
              ? state.rightPanelActiveTabId
              : (nextRightPanelTabs[0]?.id ?? RIGHT_PANEL_REVIEW_TAB_ID)
        const nextActiveRightPanelTab = nextRightPanelTabs.find(
          (tab) => tab.id === rightPanelActiveTabId
        )
        const nextActivePreviewTabId =
          nextActiveRightPanelTab?.kind === 'preview'
            ? (nextActiveRightPanelTab.previewTabId ?? null)
            : target?.kind === 'preview' && target.previewTabId === state.activePreviewPanelTabId
              ? null
              : state.activePreviewPanelTabId
        return {
          rightPanelTabs: nextRightPanelTabs,
          rightPanelActiveTabId,
          ...(panelEmpty ? { rightPanelOpen: false } : {}),
          ...(target?.kind === 'preview'
            ? {
                previewPanelTabs: nextPreviewTabs,
                activePreviewPanelTabId: nextActivePreviewTabId,
                previewPanelState: activatePreviewTab(nextPreviewTabs, nextActivePreviewTabId),
                previewPanelOpen: nextPreviewTabs.length > 0 ? state.previewPanelOpen : false
              }
            : {}),
          ...(target?.kind === 'subagent'
            ? {
                subAgentExecutionDetailOpen: false,
                subAgentExecutionDetailToolUseId: null,
                subAgentExecutionDetailInlineText: null
              }
            : {})
        }
      })) as UIStore['closeRightPanelTab'],
    rightPanelWidth: 384,
    setRightPanelWidth: ((width) =>
      set({ rightPanelWidth: clampRightPanelWidth(width) })) as UIStore['setRightPanelWidth'],
    agentFilesActiveTabBySurface: {} as UIStore['agentFilesActiveTabBySurface'],
    agentFilesSelectedChangeKey: null as UIStore['agentFilesSelectedChangeKey'],
    agentFilesChangeSource: 'all' as UIStore['agentFilesChangeSource'],
    setAgentFilesActiveTab: ((surface, tab) =>
      set((state) => ({
        agentFilesActiveTabBySurface: {
          ...state.agentFilesActiveTabBySurface,
          [surface]: tab
        }
      }))) as UIStore['setAgentFilesActiveTab'],
    setAgentFilesSelectedChangeKey: ((key) =>
      set({ agentFilesSelectedChangeKey: key })) as UIStore['setAgentFilesSelectedChangeKey'],
    setAgentFilesChangeSource: ((source) =>
      set({ agentFilesChangeSource: source })) as UIStore['setAgentFilesChangeSource'],
    isHoveringRightPanel: false,
    setIsHoveringRightPanel: ((hovering) =>
      set({ isHoveringRightPanel: hovering })) as UIStore['setIsHoveringRightPanel'],
    detailPanelOpen: false,
    detailPanelContent: null as UIStore['detailPanelContent'],
    openDetailPanel: ((content) => {
      if (content.type === 'change-review') {
        set({ detailPanelOpen: false, detailPanelContent: content })
        get().openReviewTab(content.initialChangeId ?? null)
        return
      }
      if (content.type === 'terminal') {
        set({ detailPanelOpen: false, detailPanelContent: content })
        get().ensureTerminalTab(content.processId)
        return
      }
      if (content.type === 'subagent') {
        set({ detailPanelOpen: false, detailPanelContent: content })
        get().ensureSubAgentTab(content.toolUseId ?? null, content.text ?? null)
        return
      }
      set({
        detailPanelOpen: true,
        detailPanelContent: content,
        previewPanelOpen: false,
        previewPanelState: null,
        rightPanelOpen: true
      })
    }) as UIStore['openDetailPanel'],
    closeDetailPanel: (() =>
      set({ detailPanelOpen: false, detailPanelContent: null })) as UIStore['closeDetailPanel'],
    previewPanelOpen: false,
    previewPanelState: null as UIStore['previewPanelState'],
    previewPanelTabs: [] as UIStore['previewPanelTabs'],
    activePreviewPanelTabId: null as UIStore['activePreviewPanelTabId'],
    openPreviewTab: ((previewState, preserveExistingViewMode = false, mirrorToRightPanel = true) =>
      set((state) => {
        const scope = resolvePanelScope(state, previewState.sessionId, previewState.projectId)
        const scopedPreviewState = withPreviewScope(previewState, scope)
        const nextTab = withPreviewTab(scopedPreviewState)
        const existing = state.previewPanelTabs.find((tab) => tab.id === nextTab.id)
        const nextTabs = existing
          ? state.previewPanelTabs.map((tab) =>
              tab.id === nextTab.id
                ? {
                    ...tab,
                    ...nextTab,
                    viewMode: preserveExistingViewMode ? tab.viewMode : nextTab.viewMode,
                    modified: tab.modified,
                    draftContent: tab.draftContent
                  }
                : tab
            )
          : [...state.previewPanelTabs, nextTab]
        const activePreviewPanelTabId = nextTab.id
        const previewBase = {
          previewPanelOpen: true,
          previewPanelTabs: nextTabs,
          activePreviewPanelTabId,
          previewPanelState: activatePreviewTab(nextTabs, activePreviewPanelTabId),
          detailPanelOpen: false,
          detailPanelContent: null
        }
        if (!mirrorToRightPanel) return previewBase

        const previewRightPanelTabId = rightPanelPreviewTabId(nextTab.id)
        const existingRightPanelTab = state.rightPanelTabs.find(
          (tab) => tab.id === previewRightPanelTabId
        )
        const rightPanelTab: RightPanelTabInstance = {
          ...(existingRightPanelTab ?? {
            id: previewRightPanelTabId,
            kind: 'preview' as const,
            closable: true,
            createdAt: Date.now()
          }),
          title: previewTabTitle(nextTab),
          sessionId: scope.sessionId,
          projectId: scope.projectId,
          previewTabId: nextTab.id,
          modified: existing?.modified ?? nextTab.modified ?? false
        }
        const rightPanelTabs = ensureRightPanelTabs(
          existingRightPanelTab
            ? state.rightPanelTabs.map((tab) =>
                tab.id === previewRightPanelTabId ? rightPanelTab : tab
              )
            : [...state.rightPanelTabs, rightPanelTab]
        )
        return {
          ...previewBase,
          rightPanelTabs,
          rightPanelActiveTabId: previewRightPanelTabId,
          rightPanelOpen: true
        }
      })) as UIStore['openPreviewTab'],
    openDiff: ((params) =>
      get().openPreviewTab(
        {
          source: 'diff',
          filePath: params.filePath,
          viewMode: 'code',
          viewerType: 'diff',
          sshConnectionId: params.sshConnectionId || undefined,
          sessionId: params.sessionId,
          projectId: params.projectId,
          diffSource: params.diffSource,
          diffOriginal: params.original,
          diffModified: params.modified,
          diffLanguage: params.language,
          diffModifiedEditable: params.modifiedEditable ?? false,
          diffIsBinary: params.isBinary ?? false,
          diffOriginalRef: params.diffOriginalRef,
          gitRepoPath: params.gitRepoPath,
          gitSection: params.gitSection,
          agentRunId: params.agentRunId,
          agentChangeId: params.agentChangeId
        },
        false,
        params.mirrorToRightPanel ?? true
      )) as UIStore['openDiff'],
    closePreviewTab: ((tabId) =>
      set((state) => {
        const index = state.previewPanelTabs.findIndex((tab) => tab.id === tabId)
        if (index < 0) return {}
        const nextTabs = state.previewPanelTabs.filter((tab) => tab.id !== tabId)
        const rightPanelTabId = rightPanelPreviewTabId(tabId)
        const nextRightPanelTabs = ensureRightPanelTabs(
          state.rightPanelTabs.filter((tab) => tab.id !== rightPanelTabId)
        )
        const nextActiveId =
          state.activePreviewPanelTabId === tabId
            ? (nextTabs[Math.min(index, nextTabs.length - 1)]?.id ?? null)
            : state.activePreviewPanelTabId
        return {
          previewPanelTabs: nextTabs,
          activePreviewPanelTabId: nextActiveId,
          previewPanelState: activatePreviewTab(nextTabs, nextActiveId),
          previewPanelOpen: nextTabs.length > 0 ? state.previewPanelOpen : false,
          rightPanelTabs: nextRightPanelTabs,
          rightPanelActiveTabId:
            state.rightPanelActiveTabId === rightPanelTabId
              ? (nextRightPanelTabs.find(
                  (tab) => tab.id === rightPanelPreviewTabId(nextActiveId ?? '')
                )?.id ?? RIGHT_PANEL_REVIEW_TAB_ID)
              : state.rightPanelActiveTabId
        }
      })) as UIStore['closePreviewTab'],
    setActivePreviewTab: ((tabId) =>
      set((state) => {
        const rightPanelTabId = tabId ? rightPanelPreviewTabId(tabId) : null
        return {
          activePreviewPanelTabId: tabId,
          previewPanelState: activatePreviewTab(state.previewPanelTabs, tabId),
          previewPanelOpen: tabId ? true : state.previewPanelOpen,
          detailPanelOpen: tabId ? false : state.detailPanelOpen,
          detailPanelContent: tabId ? null : state.detailPanelContent,
          ...(rightPanelTabId && state.rightPanelTabs.some((tab) => tab.id === rightPanelTabId)
            ? {
                rightPanelActiveTabId: rightPanelTabId,
                rightPanelOpen: true
              }
            : {})
        }
      })) as UIStore['setActivePreviewTab'],
    updatePreviewTab: ((tabId, patch) =>
      set((state) => {
        const nextTabs = state.previewPanelTabs.map((tab) =>
          tab.id === tabId ? { ...tab, ...patch } : tab
        )
        const updatedTab = nextTabs.find((tab) => tab.id === tabId)
        const rightPanelTabId = rightPanelPreviewTabId(tabId)
        return {
          previewPanelTabs: nextTabs,
          previewPanelState: activatePreviewTab(nextTabs, state.activePreviewPanelTabId),
          rightPanelTabs: updatedTab
            ? state.rightPanelTabs.map((tab) =>
                tab.id === rightPanelTabId
                  ? {
                      ...tab,
                      title: previewTabTitle(updatedTab),
                      modified: updatedTab.modified ?? false
                    }
                  : tab
              )
            : state.rightPanelTabs
        }
      })) as UIStore['updatePreviewTab'],
    openFilePreview: ((filePath, viewMode, sshConnectionId, sessionId, targetLine, targetColumn) =>
      get().openPreviewTab(
        buildFilePreviewState(
          filePath,
          viewMode,
          sshConnectionId,
          sessionId,
          undefined,
          targetLine,
          targetColumn
        ),
        viewMode === undefined && !targetLine
      )) as UIStore['openFilePreview'],
    openDevServerPreview: ((projectDir, port, sessionId) =>
      get().openPreviewTab({
        source: 'dev-server',
        filePath: '',
        viewMode: 'preview',
        viewerType: 'dev-server',
        port,
        projectDir,
        sessionId
      })) as UIStore['openDevServerPreview'],
    openMarkdownPreview: ((title, content, sessionId) =>
      get().openPreviewTab({
        source: 'markdown',
        filePath: '',
        viewMode: 'preview',
        viewerType: 'markdown',
        markdownContent: content,
        markdownTitle: title,
        sessionId
      })) as UIStore['openMarkdownPreview'],
    closePreviewPanel: (() => set({ previewPanelOpen: false })) as UIStore['closePreviewPanel'],
    setPreviewViewMode: ((mode) =>
      set((state) => ({
        previewPanelTabs: state.previewPanelTabs.map((tab) =>
          tab.id === state.activePreviewPanelTabId ? { ...tab, viewMode: mode } : tab
        ),
        previewPanelState: state.previewPanelState
          ? { ...state.previewPanelState, viewMode: mode }
          : null
      }))) as UIStore['setPreviewViewMode'],
    selectedFiles: [] as UIStore['selectedFiles'],
    setSelectedFiles: ((files) => set({ selectedFiles: files })) as UIStore['setSelectedFiles'],
    toggleFileSelection: ((filePath) =>
      set((state) => ({
        selectedFiles: state.selectedFiles.includes(filePath)
          ? state.selectedFiles.filter((file) => file !== filePath)
          : [...state.selectedFiles, filePath]
      }))) as UIStore['toggleFileSelection'],
    clearSelectedFiles: (() => set({ selectedFiles: [] })) as UIStore['clearSelectedFiles'],
    selectedOrchestrationRunId: null as UIStore['selectedOrchestrationRunId'],
    selectedOrchestrationMemberId: null as UIStore['selectedOrchestrationMemberId'],
    orchestrationConsoleOpen: false,
    orchestrationConsoleView: 'overview' as UIStore['orchestrationConsoleView'],
    openOrchestrationPanel: ((runId, memberId) =>
      set({
        selectedOrchestrationRunId: runId ?? null,
        selectedOrchestrationMemberId: memberId ?? null,
        orchestrationConsoleOpen: true,
        orchestrationConsoleView: memberId ? 'member' : 'overview',
        rightPanelTab: 'orchestration',
        rightPanelSection: 'collaboration',
        rightPanelOpen: true
      })) as UIStore['openOrchestrationPanel'],
    openOrchestrationMember: ((runId, memberId) =>
      set({
        selectedOrchestrationRunId: runId,
        selectedOrchestrationMemberId: memberId ?? null,
        orchestrationConsoleOpen: true,
        orchestrationConsoleView: memberId ? 'member' : 'overview',
        rightPanelTab: 'orchestration',
        rightPanelSection: 'collaboration',
        rightPanelOpen: true
      })) as UIStore['openOrchestrationMember'],
    closeOrchestrationPanel: (() =>
      set({
        orchestrationConsoleOpen: false,
        selectedOrchestrationRunId: null,
        selectedOrchestrationMemberId: null
      })) as UIStore['closeOrchestrationPanel'],
    openSubAgentsPanel: ((toolUseId, sessionId) =>
      get().ensureSubAgentTab(
        toolUseId ?? null,
        null,
        null,
        sessionId
      )) as UIStore['openSubAgentsPanel'],
    browserStatesBySession: {} as UIStore['browserStatesBySession'],
    getBrowserState: ((sessionId, projectId) => {
      const state = get()
      const scope = resolvePanelScope(state, sessionId, projectId)
      return getBrowserStateFromMap(state.browserStatesBySession, scope.sessionId, scope.projectId)
    }) as UIStore['getBrowserState'],
    patchBrowserState: ((sessionId, patch, projectId) =>
      set((state) =>
        updateBrowserStateForSession(state, sessionId, patch, projectId)
      )) as UIStore['patchBrowserState'],
    browserUrl: '',
    setBrowserUrl: ((url, sessionId, projectId) =>
      set((state) =>
        updateBrowserStateForSession(state, sessionId, { url }, projectId)
      )) as UIStore['setBrowserUrl'],
    openBrowserTab: ((url, sessionId, projectId) =>
      get().ensureBrowserTab(url, sessionId, projectId)) as UIStore['openBrowserTab'],
    browserLoading: false,
    setBrowserLoading: ((loading, sessionId, projectId) =>
      set((state) =>
        updateBrowserStateForSession(state, sessionId, { loading }, projectId)
      )) as UIStore['setBrowserLoading'],
    browserPageTitle: '',
    setBrowserPageTitle: ((pageTitle, sessionId, projectId) =>
      set((state) =>
        updateBrowserStateForSession(state, sessionId, { pageTitle }, projectId)
      )) as UIStore['setBrowserPageTitle'],
    browserCanGoBack: false,
    setBrowserCanGoBack: ((canGoBack, sessionId, projectId) =>
      set((state) =>
        updateBrowserStateForSession(state, sessionId, { canGoBack }, projectId)
      )) as UIStore['setBrowserCanGoBack'],
    browserCanGoForward: false,
    setBrowserCanGoForward: ((canGoForward, sessionId, projectId) =>
      set((state) =>
        updateBrowserStateForSession(state, sessionId, { canGoForward }, projectId)
      )) as UIStore['setBrowserCanGoForward'],
    browserErrorInfo: null as UIStore['browserErrorInfo'],
    setBrowserErrorInfo: ((errorInfo, sessionId, projectId) =>
      set((state) =>
        updateBrowserStateForSession(state, sessionId, { errorInfo }, projectId)
      )) as UIStore['setBrowserErrorInfo'],
    browserWebviewRefsBySession: {} as UIStore['browserWebviewRefsBySession'],
    browserWebContentsIdsBySession: {} as UIStore['browserWebContentsIdsBySession'],
    getBrowserWebviewRef: ((sessionId, projectId) => {
      const state = get()
      const scope = resolvePanelScope(state, sessionId, projectId)
      return state.browserWebviewRefsBySession[getBrowserScopeKey(scope)] ?? null
    }) as UIStore['getBrowserWebviewRef'],
    getBrowserWebContentsId: ((sessionId, projectId) => {
      const state = get()
      const scope = resolvePanelScope(state, sessionId, projectId)
      return state.browserWebContentsIdsBySession[getBrowserScopeKey(scope)] ?? null
    }) as UIStore['getBrowserWebContentsId'],
    browserWebviewRef: null as UIStore['browserWebviewRef'],
    setBrowserWebviewRef: ((ref, sessionId, projectId) =>
      set((state) => {
        const scope = resolvePanelScope(state, sessionId, projectId)
        const key = getBrowserScopeKey(scope)
        const browserWebviewRefsBySession = { ...state.browserWebviewRefsBySession }
        if (ref) {
          browserWebviewRefsBySession[key] = ref
        } else {
          delete browserWebviewRefsBySession[key]
        }
        return {
          browserWebviewRefsBySession,
          ...(isActiveBrowserScope(state, scope) ? { browserWebviewRef: ref } : {})
        }
      })) as UIStore['setBrowserWebviewRef'],
    setBrowserWebContentsId: ((webContentsId, sessionId, projectId) =>
      set((state) => {
        const scope = resolvePanelScope(state, sessionId, projectId)
        const key = getBrowserScopeKey(scope)
        const browserWebContentsIdsBySession = { ...state.browserWebContentsIdsBySession }
        if (typeof webContentsId === 'number' && webContentsId > 0) {
          browserWebContentsIdsBySession[key] = webContentsId
        } else {
          delete browserWebContentsIdsBySession[key]
        }
        return { browserWebContentsIdsBySession }
      })) as UIStore['setBrowserWebContentsId'],
    subAgentExecutionDetailOpen: false,
    subAgentExecutionDetailToolUseId: null as UIStore['subAgentExecutionDetailToolUseId'],
    subAgentExecutionDetailInlineText: null as UIStore['subAgentExecutionDetailInlineText'],
    openSubAgentExecutionDetail: ((toolUseId, inlineText, title, sessionId) =>
      get().ensureSubAgentTab(
        toolUseId,
        inlineText ?? null,
        title ?? null,
        sessionId
      )) as UIStore['openSubAgentExecutionDetail'],
    closeSubAgentExecutionDetail: (() =>
      set({
        subAgentExecutionDetailOpen: false,
        subAgentExecutionDetailToolUseId: null,
        subAgentExecutionDetailInlineText: null
      })) as UIStore['closeSubAgentExecutionDetail'],
    selectedSubAgentToolUseId: null as UIStore['selectedSubAgentToolUseId'],
    setSelectedSubAgentToolUseId: ((toolUseId) =>
      set({ selectedSubAgentToolUseId: toolUseId })) as UIStore['setSelectedSubAgentToolUseId'],
    setSelectedOrchestrationRunId: ((runId) =>
      set({ selectedOrchestrationRunId: runId })) as UIStore['setSelectedOrchestrationRunId'],
    setSelectedOrchestrationMemberId: ((memberId) =>
      set({
        selectedOrchestrationMemberId: memberId,
        orchestrationConsoleView: memberId ? 'member' : 'overview'
      })) as UIStore['setSelectedOrchestrationMemberId'],
    setOrchestrationConsoleView: ((view) =>
      set({ orchestrationConsoleView: view })) as UIStore['setOrchestrationConsoleView']
  }
}
