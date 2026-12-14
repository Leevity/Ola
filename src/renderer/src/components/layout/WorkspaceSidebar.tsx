import { LOCAL_PERSONAL_WORKSPACE } from '@renderer/lib/workspace-context'
import { localizeSessionTitle } from '@renderer/lib/session-display'
import { OlaBrand } from '@renderer/components/brand/OlaBrand'
import { ToolLibrary } from './ToolLibrary'
import { ConversationHistory, type ConversationHistoryItem } from './ConversationHistory'
import type { Placement } from './workbench-layout'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useStoreWithEqualityFn } from 'zustand/traditional'
import packageJson from '../../../../../package.json'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { cn } from '@renderer/lib/utils'
import {
  Building2,
  Check,
  ChevronsUpDown,
  Home,
  PanelLeftClose,
  Pencil,
  Search,
  Settings,
  UserCircle2
} from 'lucide-react'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@renderer/components/ui/dropdown-menu'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@renderer/components/ui/alert-dialog'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@renderer/components/ui/dialog'
import { WorkingFolderSelectorDialog } from '@renderer/components/chat/WorkingFolderSelectorDialog'
import {
  useChatStore,
  type Project,
  type Session,
  type SessionMode
} from '@renderer/stores/chat-store'
import { useUIStore } from '@renderer/stores/ui-store'
import { useSettingsStore } from '@renderer/stores/settings-store'
import { useAgentStore } from '@renderer/stores/agent-store'
import { useTeamStore } from '@renderer/stores/team-store'
import { useRemoteAccountStore } from '@renderer/stores/remote-account-store'
import { switchWorkspace } from '@renderer/lib/switch-workspace'
import { useWorkspaceStore } from '@renderer/stores/workspace-store'
import { useBackgroundSessionStore } from '@renderer/stores/background-session-store'
import { useRuntimeProjectionStore } from '@renderer/stores/runtime-projection-store'
import { resolveIntlLocale } from '@renderer/lib/i18n-language'
import { clampLeftSidebarWidth, LEFT_SIDEBAR_DEFAULT_WIDTH } from './right-panel-defs'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { IPC } from '@renderer/lib/ipc/channels'
import { openSessionOrFocusDetached } from '@renderer/lib/session-window'
import {
  abortSession,
  clearPendingSessionMessages
} from '@renderer/hooks/use-chat-actions'
const SIDEBAR_TREE_ROW_CLASS = 'workspace-sidebar-row min-h-8 rounded-lg border border-transparent'
const SIDEBAR_TREE_ACTIVE_CLASS = 'workspace-sidebar-row--active text-sidebar-accent-foreground'
const SIDEBAR_TREE_HOVER_CLASS =
  'workspace-sidebar-row--hover text-sidebar-foreground/75 hover:text-sidebar-foreground'
// Session rows are exactly 32px, transparent at rest, and selected with the neutral workbench
// background plus the main text colour — never an accent tint, a border or a shadow.
const PROJECT_SORT_MODES = ['updatedAt', 'name', 'createdAt'] as const
type ProjectSortMode = (typeof PROJECT_SORT_MODES)[number]

type FolderPickerTarget =
  | { type: 'create'; projectName: string; preferredSection?: 'local' | 'ssh' }
  | { type: 'project'; projectId: string }
type ProjectListItem = ReturnType<typeof mapProject>

function mapSession(session: ReturnType<typeof useChatStore.getState>['sessions'][number]): {
  id: string
  title: string
  icon?: string
  mode: SessionMode
  updatedAt: number
  createdAt: number
  pinned?: boolean
  messageCount: number
  projectId?: string
} {
  return {
    id: session.id,
    title: session.title,
    icon: session.icon,
    mode: session.mode,
    updatedAt: session.updatedAt,
    createdAt: session.createdAt,
    pinned: session.pinned,
    messageCount: session.messageCount,
    projectId: session.projectId
  }
}

function mapProject(project: ReturnType<typeof useChatStore.getState>['projects'][number]): {
  id: string
  name: string
  createdAt: number
  updatedAt: number
  workingFolder?: string
  sshConnectionId?: string
  pluginId?: string
  pinned?: boolean
} {
  return {
    id: project.id,
    name: project.name,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    workingFolder: project.workingFolder,
    sshConnectionId: project.sshConnectionId,
    pluginId: project.pluginId,
    pinned: project.pinned
  }
}

function areProjectListsEqual(
  left: ReturnType<typeof useChatStore.getState>['projects'],
  right: ReturnType<typeof useChatStore.getState>['projects']
): boolean {
  if (left === right) return true
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]
    const b = right[index]
    if (a === b) continue
    if (
      a.id !== b.id ||
      a.name !== b.name ||
      a.createdAt !== b.createdAt ||
      a.updatedAt !== b.updatedAt ||
      a.workingFolder !== b.workingFolder ||
      a.sshConnectionId !== b.sshConnectionId ||
      a.pluginId !== b.pluginId ||
      !!a.pinned !== !!b.pinned
    ) {
      return false
    }
  }
  return true
}

function areSessionListsEqual(
  left: ReturnType<typeof useChatStore.getState>['sessions'],
  right: ReturnType<typeof useChatStore.getState>['sessions']
): boolean {
  if (left === right) return true
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]
    const b = right[index]
    if (a === b) continue
    if (
      a.id !== b.id ||
      a.title !== b.title ||
      a.icon !== b.icon ||
      a.mode !== b.mode ||
      a.updatedAt !== b.updatedAt ||
      a.createdAt !== b.createdAt ||
      !!a.pinned !== !!b.pinned ||
      a.messageCount !== b.messageCount ||
      a.projectId !== b.projectId
    ) {
      return false
    }
  }
  return true
}

function deriveProjectNameFromFolder(
  folderPath: string | null | undefined,
  fallbackName: string
): string {
  const normalized = folderPath?.trim().replace(/[\\/]+$/, '')
  if (!normalized) return fallbackName
  const parts = normalized.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] || fallbackName
}



function compareProjectNames(
  left: ProjectListItem,
  right: ProjectListItem,
  collator: Intl.Collator
): number {
  return collator.compare(left.name, right.name)
}

function compareProjectIds(left: ProjectListItem, right: ProjectListItem): number {
  return left.id.localeCompare(right.id)
}

function sortProjects(
  left: ProjectListItem,
  right: ProjectListItem,
  mode: ProjectSortMode,
  collator: Intl.Collator
): number {
  if (!!left.pinned !== !!right.pinned) return left.pinned ? -1 : 1
  if (mode === 'name') {
    return (
      compareProjectNames(left, right, collator) ||
      right.updatedAt - left.updatedAt ||
      right.createdAt - left.createdAt ||
      compareProjectIds(left, right)
    )
  }
  if (mode === 'createdAt') {
    return (
      right.createdAt - left.createdAt ||
      compareProjectNames(left, right, collator) ||
      right.updatedAt - left.updatedAt ||
      compareProjectIds(left, right)
    )
  }
  return (
    right.updatedAt - left.updatedAt ||
    compareProjectNames(left, right, collator) ||
    right.createdAt - left.createdAt ||
    compareProjectIds(left, right)
  )
}




function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

interface WorkspaceSidebarProps {
  placement?: Placement
  onCloseDrawer?: () => void
}

export function WorkspaceSidebar({
  placement = 'inline',
  onCloseDrawer
}: WorkspaceSidebarProps = {}): React.JSX.Element {
  const { t } = useTranslation('layout')
  const { t: tCommon } = useTranslation('common')
  const isMac = /Mac/.test(navigator.userAgent)
  const chatView = useUIStore((state) => state.chatView)
  const settingsPageOpen = useUIStore((state) => state.settingsPageOpen)
  const skillsPageOpen = useUIStore((state) => state.skillsPageOpen)
  const soulsPageOpen = useUIStore((state) => state.soulsPageOpen)
  const syncPageOpen = useUIStore((state) => state.syncPageOpen)
  const resourcesPageOpen = useUIStore((state) => state.resourcesPageOpen)
  const drawPageOpen = useUIStore((state) => state.drawPageOpen)
  const translatePageOpen = useUIStore((state) => state.translatePageOpen)
  const tasksPageOpen = useUIStore((state) => state.tasksPageOpen)
  const leftSidebarWidth = useUIStore((state) => state.leftSidebarWidth)
  const setLeftSidebarWidth = useUIStore((state) => state.setLeftSidebarWidth)
  const toggleLeftSidebar = useUIStore((state) => state.toggleLeftSidebar)
  const persistedLeftSidebarWidth = useSettingsStore((state) => state.leftSidebarWidth)
  const updateSettings = useSettingsStore((state) => state.updateSettings)
  const account = useRemoteAccountStore((state) => state.account)
  const activeWorkspaceId = useWorkspaceStore((state) => state.activeWorkspaceId)
  const olaWorkspaces = useWorkspaceStore((state) => state.olaWorkspaces)
  const workspaces = useMemo(() => [LOCAL_PERSONAL_WORKSPACE, ...olaWorkspaces], [olaWorkspaces])
  const openAccountAuthPage = useUIStore((state) => state.openAccountAuthPage)
  const projectsRaw = useStoreWithEqualityFn(
    useChatStore,
    (state) => state.projects,
    areProjectListsEqual
  )
  const sessionsRaw = useStoreWithEqualityFn(
    useChatStore,
    (state) => state.sessions,
    areSessionListsEqual
  )
  const projects = useMemo(
    () =>
      projectsRaw
        .filter((project) => (project.workspaceId ?? 'local-personal') === activeWorkspaceId)
        .map(mapProject),
    [activeWorkspaceId, projectsRaw]
  )
  const sessions = useMemo(
    () =>
      sessionsRaw
        .filter((session) => (session.workspaceId ?? 'local-personal') === activeWorkspaceId)
        .map(mapSession),
    [activeWorkspaceId, sessionsRaw]
  )
  const activeProjectId = useChatStore((state) => state.activeProjectId)
  const activeSessionId = useChatStore((state) => state.activeSessionId)
  const streamingSessionIdsSig = useChatStore((state) =>
    Object.keys(state.streamingMessages).sort().join('\u0000')
  )
  const createProject = useChatStore((state) => state.createProject)
  const setActiveProjectHome = useChatStore((state) => state.setActiveProjectHome)
  const renameProject = useChatStore((state) => state.renameProject)
  const deleteProject = useChatStore((state) => state.deleteProject)
  const updateProjectDirectory = useChatStore((state) => state.updateProjectDirectory)
  const deleteSession = useChatStore((state) => state.deleteSession)
  const updateSessionTitle = useChatStore((state) => state.updateSessionTitle)
  const clearSessionMessages = useChatStore((state) => state.clearSessionMessages)
  const importSession = useChatStore((state) => state.importSession)
  const importProjectArchive = useChatStore((state) => state.importProjectArchive)
  const runningSessions = useAgentStore((state) => state.runningSessions)
  const runningSubAgentSessionIdsSig = useAgentStore((state) => state.runningSubAgentSessionIdsSig)
  const runningBackgroundSessionIdsSig = useAgentStore((state) =>
    Object.values(state.backgroundProcesses)
      .filter((process) => process.sessionId && process.status === 'running')
      .map((process) => process.sessionId as string)
      .sort()
      .join('\u0000')
  )
  const activeTeamSessionId = useTeamStore((state) => state.activeTeam?.sessionId ?? null)
  const waitingReplySessionIdsSig = useBackgroundSessionStore((state) => {
    const ids = new Set<string>()
    for (const item of state.inboxItems) {
      if (item.type === 'ask_user') ids.add(item.sessionId)
    }
    return [...ids].sort().join('\u0000')
  })
  const waitingProjectionIdsSig = useRuntimeProjectionStore((state) =>
    Object.values(state.projections)
      .filter((projection) => projection.status === 'waiting_user')
      .map((projection) => projection.sessionId)
      .sort()
      .join('\u0000')
  )
  const pendingApprovalCacheIdsSig = useAgentStore((state) => {
    const ids = new Set<string>()
    if (state.liveSessionId && state.pendingToolCalls.length > 0) {
      ids.add(state.liveSessionId)
    }
    for (const [sid, bucket] of Object.entries(state.sessionToolCallsCache)) {
      if (bucket.pending.length > 0) ids.add(sid)
    }
    return [...ids].sort().join('\u0000')
  })
  const language = useSettingsStore((state) => state.language)
  const relativeTimeLocale = useMemo(() => resolveIntlLocale(language), [language])
  const projectNameCollator = useMemo(
    () => new Intl.Collator(relativeTimeLocale, { numeric: true, sensitivity: 'base' }),
    [relativeTimeLocale]
  )
  const importSessionInputRef = useRef<HTMLInputElement>(null)
  const importProjectInputRef = useRef<HTMLInputElement>(null)
  const [renameDialog, setRenameDialog] = useState<
    | { type: 'project'; id: string; currentName: string }
    | { type: 'session'; id: string; currentName: string }
    | null
  >(null)
  const [renameValue, setRenameValue] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<
    | { type: 'project'; id: string; name: string; sessionCount: number }
    | { type: 'session'; id: string; title: string }
    | null
  >(null)
  const [clearSessionTarget, setClearSessionTarget] = useState<{
    id: string
    title: string
    pendingCount: number
  } | null>(null)
  const [clearProjectSessionsTarget, setClearProjectSessionsTarget] = useState<{
    id: string
    name: string
    clearableCount: number
    runningCount: number
  } | null>(null)
  const [folderPickerTarget, setFolderPickerTarget] = useState<FolderPickerTarget | null>(null)
  // Project ordering lives in the top-bar project picker; the sidebar only needs a stable
  // order for its folder-picker lookups.
  const projectSortMode: ProjectSortMode = 'updatedAt'
  const runningSubAgentSessionIds = useMemo(
    () => new Set(runningSubAgentSessionIdsSig ? runningSubAgentSessionIdsSig.split('\u0000') : []),
    [runningSubAgentSessionIdsSig]
  )
  const runningBackgroundSessionIds = useMemo(
    () =>
      new Set(runningBackgroundSessionIdsSig ? runningBackgroundSessionIdsSig.split('\u0000') : []),
    [runningBackgroundSessionIdsSig]
  )
  const waitingReplySessionIds = useMemo(
    () => new Set(waitingReplySessionIdsSig ? waitingReplySessionIdsSig.split('\u0000') : []),
    [waitingReplySessionIdsSig]
  )
  const waitingApprovalSessionIds = useMemo(() => {
    const ids = new Set<string>()
    for (const sig of [waitingProjectionIdsSig, pendingApprovalCacheIdsSig]) {
      if (!sig) continue
      for (const id of sig.split('\u0000')) {
        if (id) ids.add(id)
      }
    }
    return ids
  }, [waitingProjectionIdsSig, pendingApprovalCacheIdsSig])
  const pendingActionSessionIds = useMemo(() => {
    const ids = new Set<string>([...waitingApprovalSessionIds, ...waitingReplySessionIds])
    return [...ids]
  }, [waitingApprovalSessionIds, waitingReplySessionIds])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return
      if (event.key.toLowerCase() !== 'j') return
      if (pendingActionSessionIds.length === 0) return
      const target = event.target
      if (target instanceof HTMLElement) {
        const tag = target.tagName.toLowerCase()
        if (tag === 'input' || tag === 'textarea' || target.isContentEditable) return
      }
      event.preventDefault()
      const currentIdx = activeSessionId ? pendingActionSessionIds.indexOf(activeSessionId) : -1
      const nextSessionId =
        pendingActionSessionIds[(currentIdx + 1) % pendingActionSessionIds.length]
      if (nextSessionId) {
        useChatStore.getState().setActiveSession(nextSessionId)
        useUIStore.getState().setActiveNavItem('chat')
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [pendingActionSessionIds, activeSessionId])
  const streamingSessionIds = useMemo(
    () => new Set(streamingSessionIdsSig ? streamingSessionIdsSig.split('\u0000') : []),
    [streamingSessionIdsSig]
  )
  const visibleProjects = useMemo(
    () =>
      projects
        .filter((project) => !project.pluginId)
        .slice()
        .sort((left, right) => sortProjects(left, right, projectSortMode, projectNameCollator)),
    [projectNameCollator, projectSortMode, projects]
  )
  const folderPickerProjectId =
    folderPickerTarget?.type === 'project' ? folderPickerTarget.projectId : null
  const folderPickerProject = folderPickerProjectId
    ? visibleProjects.find((project) => project.id === folderPickerProjectId)
    : undefined
  const chatSurfaceActive =
    !settingsPageOpen &&
    !skillsPageOpen &&
    !soulsPageOpen &&
    !syncPageOpen &&
    !resourcesPageOpen &&
    !drawPageOpen &&
    !translatePageOpen &&
    !tasksPageOpen
  const scopedProjectId = useMemo<string | null>(() => {
    if (chatView === 'session' && activeSessionId) {
      const activeSession = sessions.find((session) => session.id === activeSessionId)
      if (activeSession) return activeSession.projectId ?? null
    }
    return activeProjectId ?? null
  }, [activeProjectId, activeSessionId, chatView, sessions])
  const historyItems = useMemo<ConversationHistoryItem[]>(
    () =>
      sessions
        .filter((session) => (session.projectId ?? null) === scopedProjectId)
        .map((session) => {
          const project = projects.find((item) => item.id === session.projectId) ?? null
          const attention = pendingActionSessionIds.includes(session.id)
          const running =
            runningSessions[session.id] === 'running' ||
            runningSessions[session.id] === 'retrying' ||
            streamingSessionIds.has(session.id)
          return {
            id: session.id,
            title: localizeSessionTitle(session.title, (key: string) => t(key)),
            projectId: session.projectId ?? null,
            projectName: project?.name ?? null,
            pinned: session.pinned,
            updatedAt: session.updatedAt,
            isActive:
              chatSurfaceActive && chatView === 'session' && activeSessionId === session.id,
            statusLabel: attention
              ? t('sidebar.pending', { defaultValue: 'Pending' })
              : running
                ? t('sidebar.running', { defaultValue: 'Running' })
                : null,
            statusTone: attention ? 'attention' : running ? 'running' : null
          }
        }),
    [
      activeSessionId,
      chatSurfaceActive,
      chatView,
      pendingActionSessionIds,
      projects,
      runningSessions,
      scopedProjectId,
      sessions,
      streamingSessionIds,
      t
    ]
  )

  const currentSidebarWidth = clampLeftSidebarWidth(
    leftSidebarWidth || persistedLeftSidebarWidth || LEFT_SIDEBAR_DEFAULT_WIDTH
  )

  const openCommandPalette = useCallback(() => {
    useUIStore.getState().openCommandPalette()
  }, [])

  const handleWorkspaceChange = useCallback(
    async (workspaceId: string) => {
      if (!(await switchWorkspace(workspaceId))) toast.error(t('sidebar.workspaceBusy'))
    },
    [t]
  )

  const openRemoteWindow = useCallback(() => {
    void ipcClient.invoke(IPC.SSH_WINDOW_OPEN)
  }, [])

  const openChatHome = useCallback(() => {
    const uiStore = useUIStore.getState()
    setActiveProjectHome(null)
    uiStore.setMode('execute')
    uiStore.navigateToHome()
  }, [setActiveProjectHome])

  const openProjectHome = useCallback(
    (projectId: string) => {
      const uiStore = useUIStore.getState()
      setActiveProjectHome(projectId)
      if (uiStore.mode === 'chat') {
        uiStore.setMode('execute')
      }
      uiStore.navigateToProject(projectId)
    },
    [setActiveProjectHome]
  )

  const handleCreateChatSession = useCallback(() => {
    if (scopedProjectId) {
      openProjectHome(scopedProjectId)
      return
    }
    openChatHome()
  }, [openChatHome, openProjectHome, scopedProjectId])

  const openSession = useCallback((sessionId: string) => {
    void openSessionOrFocusDetached(sessionId)
  }, [])

  const handleImportSessionFile = useCallback(
    async (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0]
      event.target.value = ''
      if (!file) return
      try {
        const text = await file.text()
        const payload = JSON.parse(text) as unknown
        if (!isRecord(payload) || payload.type !== 'session' || !('session' in payload)) {
          throw new Error('invalid-session-file')
        }
        importSession(payload.session as Session, activeProjectId)
        toast.success(t('sidebar.importSuccess'))
      } catch {
        toast.error(t('sidebar.importFailed'))
      }
    },
    [activeProjectId, importSession, t]
  )

  const handleImportProjectFile = useCallback(
    async (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0]
      event.target.value = ''
      if (!file) return
      try {
        const text = await file.text()
        const payload = JSON.parse(text) as unknown
        if (
          !isRecord(payload) ||
          payload.type !== 'project' ||
          !('project' in payload) ||
          !('sessions' in payload) ||
          !Array.isArray(payload.sessions)
        ) {
          throw new Error('invalid-project-file')
        }
        importProjectArchive({
          project: payload.project as Project,
          sessions: payload.sessions as Session[]
        })
        toast.success(t('sidebar.importSuccess'))
      } catch {
        toast.error(t('sidebar.importFailed'))
      }
    },
    [importProjectArchive, t]
  )

  const handleCreateProjectWithDirectory = useCallback(
    async (workingFolder: string, sshConnectionId: string | null) => {
      try {
        const projectId = await createProject({
          name: deriveProjectNameFromFolder(workingFolder, t('sidebar.newProject')),
          workingFolder,
          sshConnectionId: sshConnectionId ?? undefined
        })
        openProjectHome(projectId)
        toast.success(t('sidebar_toast.projectCreated'))
      } catch {
        toast.error(t('sidebar_toast.projectCreateFailed'))
      }
    },
    [createProject, openProjectHome, t]
  )

  const confirmClearSessionMessages = useCallback(async () => {
    if (!clearSessionTarget) return
    if (!(await clearSessionMessages(clearSessionTarget.id))) return
    clearPendingSessionMessages(clearSessionTarget.id)
    toast.success(t('sidebar_toast.messagesCleared'))
    setClearSessionTarget(null)
  }, [clearSessionMessages, clearSessionTarget, t])

  const isSessionRunning = useCallback(
    (sessionId: string): boolean =>
      runningSessions[sessionId] === 'running' ||
      runningSessions[sessionId] === 'retrying' ||
      runningSubAgentSessionIds.has(sessionId) ||
      runningBackgroundSessionIds.has(sessionId) ||
      streamingSessionIds.has(sessionId) ||
      activeTeamSessionId === sessionId,
    [
      activeTeamSessionId,
      runningBackgroundSessionIds,
      runningSessions,
      runningSubAgentSessionIds,
      streamingSessionIds
    ]
  )

  const confirmClearProjectSessions = useCallback(async () => {
    if (!clearProjectSessionsTarget) return
    const projectSessions = useChatStore
      .getState()
      .sessions.filter((session) => session.projectId === clearProjectSessionsTarget.id)
    const clearableSessions = projectSessions.filter((session) => !isSessionRunning(session.id))
    let deletedCount = 0
    for (const session of clearableSessions) {
      if (await deleteSession(session.id)) {
        clearPendingSessionMessages(session.id)
        deletedCount += 1
      }
    }
    setClearProjectSessionsTarget(null)
    if (clearableSessions.length === 0 || deletedCount === 0) {
      toast.info(t('sidebar_toast.noProjectSessionsCleared'))
      return
    }
    if (deletedCount < clearableSessions.length) toast.error(t('sidebar_toast.deleteFailed'))
    else toast.success(t('sidebar_toast.projectSessionsCleared', { count: deletedCount }))
  }, [clearProjectSessionsTarget, deleteSession, isSessionRunning, t])

  const confirmRename = useCallback(async () => {
    if (!renameDialog) return
    const nextName = renameValue.trim()
    if (!nextName) return
    if (renameDialog.type === 'project') {
      try {
        await renameProject(renameDialog.id, nextName)
      } catch {
        toast.error(t('sidebar_toast.projectRenameFailed'))
        return
      }
    } else {
      updateSessionTitle(renameDialog.id, nextName)
    }
    setRenameDialog(null)
    toast.success(tCommon('action.rename'))
  }, [renameDialog, renameProject, renameValue, t, tCommon, updateSessionTitle])

  const confirmDelete = useCallback(async () => {
    if (!deleteTarget) return
    if (deleteTarget.type === 'project') {
      try {
        await deleteProject(deleteTarget.id)
      } catch {
        toast.error(t('sidebar_toast.projectDeleteFailed'))
        return
      }
      if (useChatStore.getState().activeProjectId === deleteTarget.id) {
        useUIStore.getState().navigateToHome()
      }
      toast.success(t('sidebar_toast.projectDeleted'))
    } else {
      const hasRunning =
        runningSessions[deleteTarget.id] === 'running' ||
        runningSessions[deleteTarget.id] === 'retrying' ||
        runningSubAgentSessionIds.has(deleteTarget.id) ||
        runningBackgroundSessionIds.has(deleteTarget.id) ||
        streamingSessionIds.has(deleteTarget.id) ||
        activeTeamSessionId === deleteTarget.id
      if (hasRunning) {
        abortSession(deleteTarget.id)
      }
      if (await deleteSession(deleteTarget.id)) {
        clearPendingSessionMessages(deleteTarget.id)
        toast.success(t('sidebar_toast.sessionDeleted'))
      } else toast.error(t('sidebar_toast.deleteFailed'))
    }
    setDeleteTarget(null)
  }, [
    activeTeamSessionId,
    deleteProject,
    deleteSession,
    deleteTarget,
    runningBackgroundSessionIds,
    runningSessions,
    runningSubAgentSessionIds,
    streamingSessionIds,
    t
  ])

  const navItems = [
    {
      key: 'new-chat',
      label: t('sidebar.newChat'),
      icon: <Pencil className="size-4 shrink-0" />,
      active: false,
      onClick: handleCreateChatSession
    },
    {
      key: 'search',
      label: t('sidebar.searchLabel'),
      icon: <Search className="size-4 shrink-0" />,
      active: false,
      onClick: openCommandPalette
    }
  ]

  const renderNavItem = (item: (typeof navItems)[number]): React.JSX.Element => (
    <button
      key={item.key}
      type="button"
      onClick={item.onClick}
      className={cn(
        'flex h-8 w-full items-center gap-2.5 px-2.5 text-[13px] font-medium transition-colors',
        SIDEBAR_TREE_ROW_CLASS,
        item.active ? SIDEBAR_TREE_ACTIVE_CLASS : SIDEBAR_TREE_HOVER_CLASS
      )}
    >
      {item.icon}
      <span className="truncate">{item.label}</span>
    </button>
  )

  return (
    <>
      <aside
        className={cn(
          'workspace-sidebar-surface relative flex h-full shrink-0 flex-col bg-(--workbench-sidebar) text-(--workbench-fg)',
          placement === 'drawer' ? 'shadow-(--desk-shadow-floating)' : ''
        )}
        style={{ width: currentSidebarWidth }}
      >
        <div
          className={cn(
            'workspace-sidebar-titlebar titlebar-drag flex h-10 shrink-0 items-center gap-2 px-2',
            isMac ? 'pl-[104px]' : ''
          )}
        >
          <Button
            variant="ghost"
            size="icon"
            className="workspace-titlebar-action titlebar-no-drag size-7 shrink-0 rounded-md text-sidebar-foreground/70 hover:text-sidebar-foreground"
            onClick={() =>
              placement === 'drawer' && onCloseDrawer ? onCloseDrawer() : toggleLeftSidebar()
            }
            title={t('commandPalette.toggleSidebar')}
          >
            <PanelLeftClose className="size-4" />
          </Button>
          <div className="min-w-0 flex-1 truncate text-sm font-semibold text-sidebar-foreground/90">
            <OlaBrand />
          </div>
        </div>

        <div className="shrink-0 px-2 pb-1.5">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                id="ola-workspace-switcher"
                data-active-workspace-id={activeWorkspaceId}
                type="button"
                aria-label={t('sidebar.workspaceSwitcher', { defaultValue: 'Switch workspace' })}
                className="flex h-8 w-full items-center gap-2 rounded-lg border border-border/50 bg-background/60 px-2.5 text-left text-[12.5px] font-medium text-sidebar-foreground transition-colors hover:border-border/80 hover:bg-background/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {(() => {
                  const currentWorkspace =
                    workspaces.find((w) => w.id === activeWorkspaceId) ?? LOCAL_PERSONAL_WORKSPACE
                  const isPersonal = currentWorkspace.kind === 'local-personal'
                  const SpaceIcon = isPersonal ? Home : Building2
                  return (
                    <>
                      <SpaceIcon className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate">
                        {isPersonal
                          ? t('sidebar.localWorkspace', { defaultValue: 'Personal Space' })
                          : currentWorkspace.name}
                      </span>
                      <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground/70" />
                    </>
                  )
                })()}
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              className="w-[var(--radix-dropdown-menu-trigger-width)] min-w-52"
            >
              <DropdownMenuLabel className="text-[11px] font-medium text-muted-foreground">
                {t('workspaceTabs.workspaces', { defaultValue: 'Workspaces' })}
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              {workspaces.map((workspace) => {
                const isPersonal = workspace.kind === 'local-personal'
                const selected = workspace.id === activeWorkspaceId
                const SpaceIcon = isPersonal ? Home : Building2
                const label = isPersonal
                  ? t('sidebar.localWorkspace', { defaultValue: 'Personal Space' })
                  : workspace.name
                return (
                  <DropdownMenuItem
                    key={workspace.id}
                    data-workspace-id={workspace.id}
                    onSelect={() => void handleWorkspaceChange(workspace.id)}
                    className="flex items-center gap-2 text-xs"
                  >
                    <SpaceIcon className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">{label}</span>
                    {selected ? <Check className="size-3.5 shrink-0 text-primary" /> : null}
                  </DropdownMenuItem>
                )
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        <div className="flex min-h-0 flex-1 flex-col">
          <div className="space-y-1 px-2 py-1.5">
            {navItems.map(renderNavItem)}

            <ToolLibrary onOpenRemoteWindow={openRemoteWindow} />
          </div>

          <div className="mt-1 min-h-0 flex-1 overflow-y-auto px-2 pb-3">
            <ConversationHistory
              items={historyItems}
              onSelect={(sessionId) => void openSession(sessionId)}
              onNewConversation={handleCreateChatSession}
            />
          </div>
        </div>

        <div className="mt-auto space-y-1 border-t border-(--workbench-divider) px-2 pb-2 pt-1.5">
          <button
            type="button"
            onClick={() => useUIStore.getState().openSettingsPage('general')}
            className={cn(
              'flex h-8 w-full items-center gap-2.5 px-2.5 text-[13px] font-medium transition-colors',
              SIDEBAR_TREE_ROW_CLASS,
              settingsPageOpen ? SIDEBAR_TREE_ACTIVE_CLASS : SIDEBAR_TREE_HOVER_CLASS
            )}
          >
            <Settings className="size-4 shrink-0" />
            <span className="truncate">{t('sidebar.systemSettings')}</span>
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                className={cn(
                  'h-12 w-full justify-start gap-2 rounded-xl px-2 text-left',
                  SIDEBAR_TREE_ROW_CLASS,
                  SIDEBAR_TREE_HOVER_CLASS
                )}
              >
                <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-semibold">
                  {(account?.displayName || account?.email || 'O')[0].toUpperCase()}
                </span>
                <span className="min-w-0 flex-1 truncate">
                  <span className="block truncate text-[12px]">
                    {account?.displayName || account?.email || t('accountAuth.login')}
                  </span>
                  <span className="block truncate text-[10px] text-muted-foreground">
                    {account
                      ? t('sidebar.accountMenu.signedIn', { defaultValue: 'Ola account' })
                      : t('sidebar.accountMenu.signedOut', { defaultValue: 'Not signed in' })}
                  </span>
                </span>
                <UserCircle2 className="size-4 shrink-0 text-muted-foreground" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="start" className="w-64 rounded-xl p-1.5">
              <DropdownMenuLabel className="px-3 py-2">
                <span className="block truncate">
                  {account?.displayName ||
                    t('sidebar.accountMenu.user', { defaultValue: 'Ola user' })}
                </span>
                <span className="block truncate text-xs font-normal text-muted-foreground">
                  {account?.email ||
                    t('sidebar.accountMenu.signInHint', {
                      defaultValue: 'Sign in to access your account, teams, and devices'
                    })}
                </span>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              {account ? (
                <DropdownMenuItem
                  onClick={() =>
                    void ipcClient.invoke(IPC.SHELL_OPEN_EXTERNAL, 'https://lbxai.cn/account')
                  }
                >
                  <UserCircle2 className="size-4" />
                  {t('sidebar.accountMenu.center', { defaultValue: 'Account center' })}
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem onClick={openAccountAuthPage}>
                  <UserCircle2 className="size-4" />
                  {t('sidebar.accountMenu.signIn', { defaultValue: 'Sign in to Ola' })}
                </DropdownMenuItem>
              )}
              {account && (
                <DropdownMenuItem onClick={() => useRemoteAccountStore.getState().logout()}>
                  <UserCircle2 className="size-4" />
                  {t('sidebar.accountMenu.signOut', { defaultValue: 'Sign out' })}
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
              <div className="px-3 py-1 text-[10px] text-muted-foreground">
                Ola v{packageJson.version}
              </div>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        <input
          ref={importSessionInputRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={handleImportSessionFile}
        />
        <input
          ref={importProjectInputRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={handleImportProjectFile}
        />
        <div
          className="titlebar-no-drag absolute -right-[4px] top-0 h-full w-2 cursor-col-resize rounded transition-colors hover:bg-(--workbench-stroke)"
          onMouseDown={(event) => {
            event.preventDefault()
            const startX = event.clientX
            const startWidth = currentSidebarWidth
            const handleMouseMove = (mouseEvent: MouseEvent): void => {
              setLeftSidebarWidth(startWidth + (mouseEvent.clientX - startX))
            }
            const handleMouseUp = (): void => {
              const nextWidth = clampLeftSidebarWidth(useUIStore.getState().leftSidebarWidth)
              setLeftSidebarWidth(nextWidth)
              updateSettings({ leftSidebarWidth: nextWidth })
              window.removeEventListener('mousemove', handleMouseMove)
              window.removeEventListener('mouseup', handleMouseUp)
            }
            window.addEventListener('mousemove', handleMouseMove)
            window.addEventListener('mouseup', handleMouseUp)
          }}
        />
      </aside>

      <Dialog open={!!renameDialog} onOpenChange={(open) => !open && setRenameDialog(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{tCommon('action.rename')}</DialogTitle>
          </DialogHeader>
          <Input value={renameValue} onChange={(event) => setRenameValue(event.target.value)} />
          <DialogFooter>
            <Button variant="outline" onClick={() => setRenameDialog(null)}>
              {tCommon('action.cancel')}
            </Button>
            <Button onClick={confirmRename}>{tCommon('action.save')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <WorkingFolderSelectorDialog
        open={!!folderPickerTarget}
        onOpenChange={(open) => {
          if (!open) setFolderPickerTarget(null)
        }}
        workingFolder={folderPickerProject?.workingFolder}
        sshConnectionId={folderPickerProject?.sshConnectionId}
        projectName={
          folderPickerTarget?.type === 'create' ? folderPickerTarget.projectName : undefined
        }
        createMode={folderPickerTarget?.type === 'create'}
        preferredSection={
          folderPickerTarget?.type === 'create' ? folderPickerTarget.preferredSection : undefined
        }
        onSelectLocalFolder={async (folderPath) => {
          if (folderPickerTarget?.type === 'create') {
            await handleCreateProjectWithDirectory(folderPath, null)
            return
          }
          if (!folderPickerProjectId) return
          const saved = await updateProjectDirectory(folderPickerProjectId, {
            workingFolder: folderPath,
            sshConnectionId: null
          })
          if (saved) toast.success(t('sidebar_toast.projectWorkingFolderUpdated'))
        }}
        onSelectSshFolder={async (folderPath, connectionId) => {
          if (folderPickerTarget?.type === 'create') {
            await handleCreateProjectWithDirectory(folderPath, connectionId)
            return
          }
          if (!folderPickerProjectId) return
          const saved = await updateProjectDirectory(folderPickerProjectId, {
            workingFolder: folderPath,
            sshConnectionId: connectionId
          })
          if (saved) toast.success(t('sidebar_toast.projectWorkingFolderUpdated'))
        }}
      />

      <AlertDialog
        open={!!clearSessionTarget}
        onOpenChange={(open) => !open && setClearSessionTarget(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('sidebar.clearMessagesConfirmTitle', {
                title: clearSessionTarget?.title ?? ''
              })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t('sidebar.clearMessagesConfirmDescription')}
              {(clearSessionTarget?.pendingCount ?? 0) > 0
                ? ` ${t('sidebar.clearQueuedMessagesNotice', {
                    count: clearSessionTarget?.pendingCount ?? 0
                  })}`
                : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tCommon('action.cancel')}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={confirmClearSessionMessages}>
              {t('sidebar.clearMessagesConfirmAction')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={!!clearProjectSessionsTarget}
        onOpenChange={(open) => !open && setClearProjectSessionsTarget(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('sidebar.clearProjectSessionsConfirmTitle', {
                projectName: clearProjectSessionsTarget?.name ?? ''
              })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t('sidebar.clearProjectSessionsConfirmDescription', {
                count: clearProjectSessionsTarget?.clearableCount ?? 0
              })}
              {(clearProjectSessionsTarget?.runningCount ?? 0) > 0
                ? ` ${t('sidebar.clearProjectSessionsRunningNotice', {
                    count: clearProjectSessionsTarget?.runningCount ?? 0
                  })}`
                : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tCommon('action.cancel')}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={confirmClearProjectSessions}>
              {t('sidebar.clearProjectSessionsConfirmAction')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!deleteTarget} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{tCommon('action.delete')}</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget?.type === 'project'
                ? t('sidebar.deleteProjectConfirm', {
                    projectName: deleteTarget.name,
                    count: deleteTarget.sessionCount
                  })
                : t('sidebar.deleteConfirm', { title: deleteTarget?.title ?? '' })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tCommon('action.cancel')}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void confirmDelete()}>
              {tCommon('action.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
