import type React from 'react'
import type { WorkspaceLayoutSnapshot } from '@renderer/lib/workbench/workspace-layout'
import type {
  SettingsNavigationTarget,
  SettingsPageId
} from '@renderer/components/settings/settings-registry'
import type { ReturnTarget } from '@renderer/lib/workbench/navigation-model'
import type { OpenProjectsBySpace, ProjectKey } from '@renderer/lib/workbench/project-session-tabs'
import type { ConversationMode } from '@renderer/lib/conversation-mode'
import type { ExtensionWorkbenchViewDefinition } from '../../../../shared/extension-types'

export type AppMode = 'chat' | 'clarify' | 'execute'
/** Modes persisted by earlier releases; `acp` is read back as `execute`. */
export type LegacyAppMode = 'cowork' | 'code' | 'acp'

export function normalizeAppMode(mode: unknown): AppMode {
  if (mode === 'cowork' || mode === 'code' || mode === 'execute' || mode === 'acp') return 'execute'
  if (mode === 'clarify') return 'clarify'
  return 'chat'
}

export type RemoteWorkspaceSection = 'ssh' | 'direct' | 'managed' | 'mobile'

export type ActiveSurface =
  | 'workspace'
  | 'settings'
  | 'account'
  | 'tasks'
  | 'capabilities'
  | 'personalization'
  | 'resources'
  | 'draw'
  | 'translate'
  | 'ziwei'
  | 'usage'
  | 'petStudio'

export type NavItem =
  | 'chat'
  | 'channels'
  | 'resources'
  | 'skills'
  | 'souls'
  | 'remote'
  | 'draw'
  | 'translate'
  | 'ziwei'
  | 'tasks'

export type ChatView = 'home' | 'project' | 'archive' | 'channels' | 'git' | 'session'

export type LegacyRightPanelTab =
  | 'steps'
  | 'orchestration'
  | 'artifacts'
  | 'context'
  | 'files'
  | 'plan'
  | 'preview'
  | 'browser'
  | 'subagents'
  | 'team'
export type RightPanelSection = 'execution' | 'resources' | 'collaboration' | 'monitoring'
export type AgentFilesSurface = 'sheet'
export type AgentFilesTab = 'files' | 'changes'
export type AgentFilesChangeSource = 'all' | 'agent' | 'git'
export type RightPanelTabKind =
  | 'files'
  | 'context'
  | 'review'
  | 'execution'
  | 'preview'
  | 'browser'
  | 'subagent'
  | 'terminal'

export interface RightPanelTabInstance {
  id: string
  kind: RightPanelTabKind
  title: string
  closable: boolean
  sessionId?: string | null
  toolUseId?: string | null
  inlineText?: string | null
  processId?: string
  previewTabId?: string
  projectId?: string | null
  initialChangeId?: string | null
  modified?: boolean
  createdAt: number
}

export type PreviewSource = 'file' | 'dev-server' | 'markdown' | 'diff'
export type DiffSource = 'git' | 'agent'
export type GitChangeSection = 'staged' | 'unstaged' | 'untracked' | 'conflicted'
export type AutoModelRoute = 'main' | 'fast'
export type AutoModelTaskType =
  | 'rewrite'
  | 'summarize'
  | 'translate'
  | 'format'
  | 'qa'
  | 'explain'
  | 'compare'
  | 'extract'
  | 'plan'
  | 'debug'
  | 'implement'
  | 'analyze'
  | 'other'
export type AutoModelConfidence = 'high' | 'medium' | 'low'
export type AutoModelRoutingComplexity = 'simple' | 'medium' | 'complex'
export type AutoModelRoutingRisk = 'low' | 'medium' | 'high'
export type AutoModelDecisionSource =
  | 'classifier'
  | 'legacy-classifier'
  | 'heuristic'
  | 'policy'
  | 'fallback-main'
  | 'fallback-fast'
  | 'fallback-last-high-confidence'

export interface AutoModelSelectionStatus {
  source: 'auto'
  mode?: AppMode
  target: AutoModelRoute
  providerId?: string
  modelId?: string
  providerName?: string
  modelName?: string
  taskType?: AutoModelTaskType
  confidence?: AutoModelConfidence
  decisionSource?: AutoModelDecisionSource
  toolsAllowed?: boolean
  complexity?: AutoModelRoutingComplexity
  risk?: AutoModelRoutingRisk
  reasons?: string[]
  classifierRoute?: AutoModelRoute
  heuristicRoute?: AutoModelRoute
  fallbackReason?: string
  routingDurationMs?: number
  selectedAt: number
}

export type AutoModelRoutingState = 'idle' | 'routing'

export interface PreviewPanelState {
  source: PreviewSource
  filePath: string
  viewMode: 'preview' | 'code'
  viewerType: string
  sshConnectionId?: string
  port?: number
  projectDir?: string
  markdownContent?: string
  markdownTitle?: string
  sessionId?: string | null
  projectId?: string | null
  targetLine?: number
  targetColumn?: number
  targetPositionKey?: number
  // Diff tabs (source === 'diff')
  diffSource?: DiffSource
  diffOriginal?: string
  diffModified?: string
  diffLanguage?: string
  diffModifiedEditable?: boolean
  diffIsBinary?: boolean
  /** git object prefix the original side was read from: 'HEAD' or '' (index). */
  diffOriginalRef?: string
  gitRepoPath?: string
  gitSection?: GitChangeSection
  agentRunId?: string
  agentChangeId?: string
}

export interface OpenDiffParams {
  filePath: string
  diffSource: DiffSource
  original: string
  modified: string
  modifiedEditable?: boolean
  isBinary?: boolean
  language?: string
  sshConnectionId?: string
  sessionId?: string | null
  projectId?: string | null
  diffOriginalRef?: string
  gitRepoPath?: string
  gitSection?: GitChangeSection
  agentRunId?: string
  agentChangeId?: string
  mirrorToRightPanel?: boolean
}

export interface PreviewPanelTab extends PreviewPanelState {
  id: string
  title: string
  modified?: boolean
  draftContent?: string
}

export interface MessageListViewState {
  scrollOffset: number
  messageCount: number
  loadedRangeStart: number
  loadedRangeEnd: number
}

export interface BrowserErrorInfo {
  code: number
  desc: string
  url: string
}

export interface BrowserPanelSessionState {
  url: string
  loading: boolean
  pageTitle: string
  canGoBack: boolean
  canGoForward: boolean
  errorInfo: BrowserErrorInfo | null
}

export type SettingsTab = SettingsPageId
export type { SettingsNavigationTarget }

export type DetailPanelContent =
  | { type: 'team' }
  | { type: 'subagent'; toolUseId?: string; text?: string }
  | { type: 'terminal'; processId: string }
  | { type: 'change-review'; runId: string; initialChangeId?: string | null }
  | { type: 'document'; title: string; content: string }
  | { type: 'report'; title: string; data: unknown }

export interface PanelScope {
  sessionId: string | null
  projectId: string | null
}

export interface UIStore {
  workspaceLayouts: Record<string, WorkspaceLayoutSnapshot>
  sessionTabsByWorkspace: Record<string, string[]>
  openProjectsByWorkspace: OpenProjectsBySpace
  activeConversationPane: 'primary' | 'secondary'
  setActiveConversationPane: (pane: 'primary' | 'secondary') => void
  openWorkspaceProjectTab: (
    workspaceId: string,
    projectKey: ProjectKey,
    sessionId?: string | null
  ) => void
  closeWorkspaceProjectTab: (workspaceId: string, projectKey: ProjectKey) => void
  conversationModeBySession: Record<string, ConversationMode>
  setSessionConversationMode: (
    workspaceId: string,
    sessionId: string,
    mode: ConversationMode
  ) => void
  clearSessionConversationMode: (workspaceId: string, sessionId: string) => void
  splitSessionByWorkspace: Record<string, string | null>
  openWorkspaceSessionTab: (workspaceId: string, sessionId: string) => void
  reorderWorkspaceSessionTab: (
    workspaceId: string,
    sessionId: string,
    targetSessionId: string
  ) => void
  closeWorkspaceSessionTab: (
    workspaceId: string,
    sessionId: string,
    activeSessionId: string | null
  ) => string | null
  pruneWorkspaceSessionTabs: (workspaceId: string, validSessionIds: ReadonlySet<string>) => void
  openWorkspaceSplit: (
    workspaceId: string,
    sessionId: string,
    activeSessionId: string | null
  ) => void
  closeWorkspaceSplit: (workspaceId: string) => void
  saveWorkspaceLayout: (workspaceId: string) => void
  restoreWorkspaceLayout: (workspaceId: string) => void
  mode: AppMode
  setMode: (mode: AppMode) => void
  activeNavItem: NavItem
  setActiveNavItem: (item: NavItem) => void
  leftSidebarOpen: boolean
  leftSidebarWidth: number
  toggleLeftSidebar: () => void
  setLeftSidebarOpen: (open: boolean) => void
  setLeftSidebarWidth: (width: number) => void
  conversationPanelFullWidth: boolean
  setConversationPanelFullWidth: (fullWidth: boolean) => void
  rightPanelOpen: boolean
  toggleRightPanel: () => void
  setRightPanelOpen: (open: boolean) => void
  runtimeStatusPanelOpen: boolean
  toggleRuntimeStatusPanel: () => void
  setRuntimeStatusPanelOpen: (open: boolean) => void
  workingFolderSheetOpen: boolean
  toggleWorkingFolderSheet: () => void
  setWorkingFolderSheetOpen: (open: boolean) => void
  workingFolderPanelWidth: number
  setWorkingFolderPanelWidth: (width: number) => void
  bottomTerminalDockOpenByProjectId: Record<string, boolean>
  setBottomTerminalDockOpen: (projectId: string, open: boolean) => void
  terminalDockAreaByProjectId: Record<string, 'bottom' | 'right'>
  setTerminalDockArea: (projectId: string, area: 'bottom' | 'right') => void
  toggleBottomTerminalDock: (projectId: string) => void
  isBottomTerminalDockOpen: (projectId?: string | null) => boolean
  bottomTerminalDockHeight: number
  setBottomTerminalDockHeight: (height: number) => void
  rightPanelTab: LegacyRightPanelTab
  setRightPanelTab: (tab: LegacyRightPanelTab) => void
  rightPanelSection: RightPanelSection
  setRightPanelSection: (section: RightPanelSection) => void
  rightPanelTabs: RightPanelTabInstance[]
  rightPanelActiveTabId: string
  setRightPanelActiveTab: (tabId: string) => void
  openReviewTab: (initialChangeId?: string | null) => void
  ensureFilesTab: () => void
  ensureExecutionTab: () => void
  ensureBrowserTab: (url?: string, sessionId?: string | null, projectId?: string | null) => void
  ensureSubAgentTab: (
    toolUseId?: string | null,
    inlineText?: string | null,
    title?: string | null,
    sessionId?: string | null
  ) => void
  ensureTerminalTab: (processId: string, title?: string | null) => void
  closeRightPanelTab: (tabId: string) => void
  rightPanelWidth: number
  setRightPanelWidth: (width: number) => void
  agentFilesActiveTabBySurface: Partial<Record<AgentFilesSurface, AgentFilesTab>>
  agentFilesSelectedChangeKey: string | null
  agentFilesChangeSource: AgentFilesChangeSource
  setAgentFilesActiveTab: (surface: AgentFilesSurface, tab: AgentFilesTab) => void
  setAgentFilesSelectedChangeKey: (key: string | null) => void
  setAgentFilesChangeSource: (source: AgentFilesChangeSource) => void
  isHoveringRightPanel: boolean
  setIsHoveringRightPanel: (hovering: boolean) => void
  runtimeStatusPanelTriggerHovered: boolean
  setRuntimeStatusPanelTriggerHovered: (hovering: boolean) => void
  settingsOpen: boolean
  setSettingsOpen: (open: boolean) => void
  activeSurface: ActiveSurface
  setActiveSurface: (surface: ActiveSurface) => void
  settingsPageOpen: boolean
  settingsTab: SettingsTab
  openSettingsPage: (tab?: SettingsNavigationTarget) => void
  openUsagePage: () => void
  openPetStudioPage: () => void
  closeSettingsPage: () => void
  accountAuthPageOpen: boolean
  openAccountAuthPage: () => void
  closeAccountAuthPage: () => void
  setSettingsTab: (tab: SettingsTab) => void
  skillsPageOpen: boolean
  openSkillsPage: () => void
  closeSkillsPage: () => void
  soulsPageOpen: boolean
  openSoulsPage: () => void
  closeSoulsPage: () => void
  remoteWorkspaceSection: RemoteWorkspaceSection
  setRemoteWorkspaceSection: (section: RemoteWorkspaceSection) => void
  resourcesPageOpen: boolean
  openResourcesPage: () => void
  closeResourcesPage: () => void
  translatePageOpen: boolean
  openTranslatePage: () => void
  closeTranslatePage: () => void
  drawPageOpen: boolean
  openDrawPage: () => void
  closeDrawPage: () => void
  ziweiPageOpen: boolean
  openZiweiPage: () => void
  closeZiweiPage: () => void
  tasksPageOpen: boolean
  tasksSurface: 'schedule' | 'board' | 'runs' | 'attention' | 'results'
  tasksActiveTab: 'tasks' | 'runs'
  setTasksSurface: (surface: 'schedule' | 'board' | 'runs' | 'attention' | 'results') => void
  setTasksActiveTab: (tab: 'tasks' | 'runs') => void
  openTasksPage: (surface?: 'schedule' | 'board' | 'runs' | 'attention' | 'results') => void
  closeTasksPage: () => void
  shortcutsOpen: boolean
  setShortcutsOpen: (open: boolean) => void
  commandPaletteOpen: boolean
  commandPaletteRequestId: number
  setCommandPaletteOpen: (open: boolean) => void
  openCommandPalette: () => void
  navigationReturnTarget: ReturnTarget | null
  captureNavigationReturnTarget: (workspaceId?: string) => void
  clearNavigationReturnTarget: () => void
  returnFromToolSurface: (workspaceId?: string) => void
  extensionWorkbenchView: {
    extensionId: string
    extensionName: string
    view: ExtensionWorkbenchViewDefinition
  } | null
  openExtensionWorkbenchView: (
    extensionId: string,
    extensionName: string,
    view: ExtensionWorkbenchViewDefinition
  ) => void
  closeExtensionWorkbenchView: () => void
  changelogDialogOpen: boolean
  setChangelogDialogOpen: (open: boolean) => void
  conversationGuideOpen: boolean
  setConversationGuideOpen: (open: boolean) => void
  pendingInsertText: string | null
  setPendingInsertText: (text: string | null) => void
  detailPanelOpen: boolean
  detailPanelContent: DetailPanelContent | null
  openDetailPanel: (content: DetailPanelContent) => void
  closeDetailPanel: () => void
  previewPanelOpen: boolean
  previewPanelState: PreviewPanelState | null
  previewPanelTabs: PreviewPanelTab[]
  activePreviewPanelTabId: string | null
  openFilePreview: (
    filePath: string,
    viewMode?: 'preview' | 'code',
    sshConnectionId?: string,
    sessionId?: string | null,
    targetLine?: number,
    targetColumn?: number
  ) => void
  openDevServerPreview: (projectDir: string, port: number, sessionId?: string | null) => void
  openMarkdownPreview: (title: string, content: string, sessionId?: string | null) => void
  openPreviewTab: (
    state: PreviewPanelState,
    preserveExistingViewMode?: boolean,
    mirrorToRightPanel?: boolean
  ) => void
  openDiff: (params: OpenDiffParams) => void
  closePreviewTab: (tabId: string) => void
  setActivePreviewTab: (tabId: string | null) => void
  updatePreviewTab: (tabId: string, patch: Partial<PreviewPanelTab>) => void
  closePreviewPanel: (sessionId?: string | null) => void
  setPreviewViewMode: (mode: 'preview' | 'code', sessionId?: string | null) => void
  activeScopedSessionId: string | null
  activeScopedProjectId: string | null
  syncSessionScopedState: (sessionId: string | null, projectId?: string | null) => void
  messageListViewStatesBySession: Record<string, MessageListViewState | undefined>
  setMessageListViewState: (sessionId: string, state: MessageListViewState | null) => void
  getMessageListViewState: (sessionId?: string | null) => MessageListViewState | null
  releaseDormantSessionUiState: (sessionId?: string | null) => void
  autoModelSelectionsBySession: Record<string, AutoModelSelectionStatus | null>
  autoModelHighConfidenceSelectionsBySession: Record<string, AutoModelSelectionStatus | null>
  autoModelRoutingStatesBySession: Record<string, AutoModelRoutingState>
  setAutoModelSelection: (sessionId: string, status: AutoModelSelectionStatus | null) => void
  getAutoModelSelection: (sessionId?: string | null) => AutoModelSelectionStatus | null
  setAutoModelHighConfidenceSelection: (
    sessionId: string,
    status: AutoModelSelectionStatus | null
  ) => void
  getAutoModelHighConfidenceSelection: (
    sessionId?: string | null
  ) => AutoModelSelectionStatus | null
  setAutoModelRoutingState: (sessionId: string, status: AutoModelRoutingState) => void
  getAutoModelRoutingState: (sessionId?: string | null) => AutoModelRoutingState
  selectedFiles: string[]
  setSelectedFiles: (files: string[]) => void
  toggleFileSelection: (filePath: string) => void
  clearSelectedFiles: () => void
  selectedOrchestrationRunId: string | null
  selectedOrchestrationMemberId: string | null
  orchestrationConsoleOpen: boolean
  orchestrationConsoleView: 'overview' | 'member' | 'tasks'
  openOrchestrationPanel: (runId?: string | null, memberId?: string | null) => void
  openOrchestrationMember: (runId: string, memberId?: string | null) => void
  closeOrchestrationPanel: () => void
  openSubAgentsPanel: (toolUseId?: string | null, sessionId?: string | null) => void
  browserStatesBySession: Record<string, BrowserPanelSessionState | undefined>
  getBrowserState: (
    sessionId?: string | null,
    projectId?: string | null
  ) => BrowserPanelSessionState
  patchBrowserState: (
    sessionId: string | null | undefined,
    patch: Partial<BrowserPanelSessionState>,
    projectId?: string | null
  ) => void
  browserUrl: string
  setBrowserUrl: (url: string, sessionId?: string | null, projectId?: string | null) => void
  openBrowserTab: (url?: string, sessionId?: string | null, projectId?: string | null) => void
  browserLoading: boolean
  setBrowserLoading: (
    loading: boolean,
    sessionId?: string | null,
    projectId?: string | null
  ) => void
  browserPageTitle: string
  setBrowserPageTitle: (title: string, sessionId?: string | null, projectId?: string | null) => void
  browserCanGoBack: boolean
  setBrowserCanGoBack: (can: boolean, sessionId?: string | null, projectId?: string | null) => void
  browserCanGoForward: boolean
  setBrowserCanGoForward: (
    can: boolean,
    sessionId?: string | null,
    projectId?: string | null
  ) => void
  browserErrorInfo: BrowserErrorInfo | null
  setBrowserErrorInfo: (
    info: BrowserErrorInfo | null,
    sessionId?: string | null,
    projectId?: string | null
  ) => void
  browserWebviewRefsBySession: Record<
    string,
    React.RefObject<Electron.WebviewTag | null> | null | undefined
  >
  browserWebContentsIdsBySession: Record<string, number | undefined>
  getBrowserWebviewRef: (
    sessionId?: string | null,
    projectId?: string | null
  ) => React.RefObject<Electron.WebviewTag | null> | null
  getBrowserWebContentsId: (sessionId?: string | null, projectId?: string | null) => number | null
  browserWebviewRef: React.RefObject<Electron.WebviewTag | null> | null
  setBrowserWebviewRef: (
    ref: React.RefObject<Electron.WebviewTag | null> | null,
    sessionId?: string | null,
    projectId?: string | null
  ) => void
  setBrowserWebContentsId: (
    webContentsId: number | null,
    sessionId?: string | null,
    projectId?: string | null
  ) => void
  subAgentExecutionDetailOpen: boolean
  subAgentExecutionDetailToolUseId: string | null
  subAgentExecutionDetailInlineText: string | null
  openSubAgentExecutionDetail: (
    toolUseId: string,
    inlineText?: string | null,
    title?: string | null,
    sessionId?: string | null
  ) => void
  closeSubAgentExecutionDetail: () => void
  selectedSubAgentToolUseId: string | null
  setSelectedSubAgentToolUseId: (toolUseId: string | null) => void
  setSelectedOrchestrationRunId: (runId: string | null) => void
  setSelectedOrchestrationMemberId: (memberId: string | null) => void
  setOrchestrationConsoleView: (view: 'overview' | 'member' | 'tasks') => void
  planMode: boolean
  enterPlanMode: (sessionId?: string | null) => void
  exitPlanMode: (sessionId?: string | null) => void
  planModesBySession: Record<string, boolean>
  isPlanModeEnabled: (sessionId?: string | null) => boolean
  chatView: ChatView
  navigateToHome: () => void
  navigateToProject: (projectId?: string | null) => void
  navigateToArchive: (projectId?: string | null) => void
  navigateToChannels: (projectId?: string | null) => void
  navigateToGit: (projectId?: string | null) => void
  navigateToSession: (sessionId?: string | null) => void
  applyRouteFromLocation: (options?: { deferred?: boolean }) => void
  applyChatRouteFromLocation: () => void
}
