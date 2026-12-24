import {
  ArrowLeft,
  CalendarClock,
  Check,
  ChevronDown,
  Download,
  ExternalLink,
  FolderKanban,
  FolderOpen,
  GitBranch,
  HelpCircle,
  Languages,
  ListChecks,
  Loader2,
  MoreHorizontal,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  SquareTerminal,
  UserRound,
  Wand2,
  X
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { useShallow } from 'zustand/react/shallow'
import { Button } from '@renderer/components/ui/button'
import { confirm } from '@renderer/components/ui/confirm-dialog'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@renderer/components/ui/dialog'
import { Input } from '@renderer/components/ui/input'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@renderer/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { IPC } from '@renderer/lib/ipc/channels'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { openSessionOrFocusDetached, openDetachedSessionWindow } from '@renderer/lib/session-window'
import { workspaceLayoutStorageKey } from '@renderer/lib/workbench/workspace-layout'
import {
  getVisibleToolLibraryEntries,
  isFullPageToolSurface,
  type NavigationEntry
} from '@renderer/lib/workbench/navigation-model'
import {
  deriveOpenProjectsFromSessionTabs,
  projectIdFromKey,
  projectKeyOf,
  selectProjectNextSession,
  type ProjectKey
} from '@renderer/lib/workbench/project-session-tabs'
import type { ProjectActionId } from '@renderer/lib/workbench/project-actions'
import { useChatStore } from '@renderer/stores/chat-store'
import { useGitStore } from '@renderer/stores/git-store'
import { useSettingsStore } from '@renderer/stores/settings-store'
import { useUIStore } from '@renderer/stores/ui-store'
import { useWorkspaceStore } from '@renderer/stores/workspace-store'
import { useRemoteAccountStore } from '@renderer/stores/remote-account-store'
import { buildMeshNodesBadgeSummary } from '@renderer/lib/status-badge-model'
import { StatusBadge } from '@renderer/components/ui/StatusBadge'
import { cn } from '@renderer/lib/utils'
import { PendingInboxPopover } from './PendingInboxPopover'
import { ProjectTabStrip, type ProjectTabItem } from './ProjectTabStrip'
import { WindowControls } from './WindowControls'
import { getTitleBarToolPriority } from './workbench-layout'

interface TitleBarUpdateInfo {
  newVersion: string
  downloading: boolean
  downloadProgress: number | null
  downloaded?: boolean
}

interface TitleBarProps {
  updateInfo: TitleBarUpdateInfo | null
  onOpenUpdateDialog: () => void
  title: string
  subtitle?: string | null
  tooltip?: string | null
  showSidebarToggle?: boolean
  insetForMacTrafficLights?: boolean
  sidebarExpanded?: boolean
  onToggleSidebar?: () => void
  rightPanelExpanded?: boolean
  onToggleRightPanel?: () => void
  onOpenFiles?: () => void
  /** Session in the focused split pane; the top rows follow this, not the background pane. */
  focusedSessionId?: string | null
}

export function TitleBar({
  updateInfo,
  onOpenUpdateDialog,
  title,
  showSidebarToggle = true,
  insetForMacTrafficLights = false,
  sidebarExpanded,
  onToggleSidebar,
  rightPanelExpanded,
  onToggleRightPanel,
  onOpenFiles,
  focusedSessionId
}: TitleBarProps): React.JSX.Element {
  const { t } = useTranslation('layout')
  const { t: tCommon } = useTranslation('common')
  const isMac = /Mac/.test(navigator.userAgent)
  const [renameProjectTarget, setRenameProjectTarget] = useState<{
    id: string
    name: string
  } | null>(null)
  const [renameProjectName, setRenameProjectName] = useState('')

  const leftSidebarOpen = useUIStore((s) => s.leftSidebarOpen)
  const toggleLeftSidebar = useUIStore((s) => s.toggleLeftSidebar)
  const rightPanelOpen = useUIStore((s) => s.rightPanelOpen)
  const rightPanelActiveTabId = useUIStore((s) => s.rightPanelActiveTabId)
  const setRightPanelOpen = useUIStore((s) => s.setRightPanelOpen)
  const toggleRightPanel = useUIStore((s) => s.toggleRightPanel)
  const ensureFilesTab = useUIStore((s) => s.ensureFilesTab)
  const closeWorkspaceSessionTab = useUIStore((s) => s.closeWorkspaceSessionTab)
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId)
  const meshNodes = useRemoteAccountStore((s) => s.meshNodes)
  const remoteDevices = useRemoteAccountStore((s) => s.devices)
  const meshBadge = buildMeshNodesBadgeSummary(meshNodes, remoteDevices)
  const activeSessionId = useChatStore((s) => s.activeSessionId)
  const activeSurface = useUIStore((s) => s.activeSurface)
  const isFullPageTool = isFullPageToolSurface(activeSurface)
  const returnFromToolSurface = useUIStore((s) => s.returnFromToolSurface)
  const projects = useChatStore((s) => s.projects)
  const sessions = useChatStore((s) => s.sessions)
  const activeProjectId = useChatStore((s) => s.activeProjectId)
  const scopeKey = workspaceLayoutStorageKey(activeWorkspaceId)
  const openProjectsState = useUIStore((s) => s.openProjectsByWorkspace[scopeKey])
  const storedSessionIds = useUIStore((s) => s.sessionTabsByWorkspace[scopeKey])
  const openWorkspaceProjectTab = useUIStore((s) => s.openWorkspaceProjectTab)
  const closeWorkspaceProjectTab = useUIStore((s) => s.closeWorkspaceProjectTab)
  const selectedRepoPath = useGitStore((s) => s.selectedRepoPath)
  const repoDetailsByPath = useGitStore((s) => s.repoDetailsByPath)
  const scanRepositories = useGitStore((s) => s.scanRepositories)
  const runtimeStatusPanelOpen = useUIStore((s) => s.runtimeStatusPanelOpen)
  const toggleRuntimeStatusPanel = useUIStore((s) => s.toggleRuntimeStatusPanel)
  const setBottomTerminalDockOpen = useUIStore((s) => s.setBottomTerminalDockOpen)
  const chatView = useUIStore((s) => s.chatView)
  const mode = useUIStore((s) => s.mode)
  const settingsPageOpen = useUIStore((s) => s.settingsPageOpen)
  const accountAuthPageOpen = useUIStore((s) => s.accountAuthPageOpen)
  const skillsPageOpen = useUIStore((s) => s.skillsPageOpen)
  const soulsPageOpen = useUIStore((s) => s.soulsPageOpen)
  const resourcesPageOpen = useUIStore((s) => s.resourcesPageOpen)
  const drawPageOpen = useUIStore((s) => s.drawPageOpen)
  const translatePageOpen = useUIStore((s) => s.translatePageOpen)
  const tasksPageOpen = useUIStore((s) => s.tasksPageOpen)
  const sessionContext = useChatStore(
    useShallow((state) => {
      const activeSession = state.activeSessionId
        ? state.sessions.find((session) => session.id === state.activeSessionId)
        : null
      const activeSessionProject = activeSession?.projectId
        ? (state.projects.find((project) => project.id === activeSession.projectId) ?? null)
        : null
      const explicitActiveProject = state.activeProjectId
        ? (state.projects.find((project) => project.id === state.activeProjectId) ?? null)
        : null
      const fallbackHomeProject =
        explicitActiveProject ??
        state.projects.find((project) => !project.pluginId) ??
        state.projects[0] ??
        null
      const currentProject =
        chatView === 'session'
          ? activeSessionProject
          : chatView === 'project' || (chatView === 'home' && mode !== 'chat')
            ? fallbackHomeProject
            : null

      return {
        taskProfile: activeSession?.taskProfile ?? null,
        sessionProjectId: activeSession?.projectId ?? null,
        sessionWorkingFolder:
          activeSession?.workingFolder ?? activeSessionProject?.workingFolder ?? null,
        terminalProjectId: currentProject?.id ?? null,
        terminalProjectName: currentProject?.name ?? null,
        terminalWorkingFolder:
          chatView === 'session'
            ? (activeSession?.workingFolder ?? activeSessionProject?.workingFolder ?? null)
            : (currentProject?.workingFolder ?? null),
        terminalSshConnectionId:
          chatView === 'session'
            ? (activeSession?.sshConnectionId ?? activeSessionProject?.sshConnectionId ?? null)
            : (currentProject?.sshConnectionId ?? null)
      }
    })
  )
  const terminalDockOpen = useUIStore((s) =>
    sessionContext.terminalProjectId
      ? Boolean(s.bottomTerminalDockOpenByProjectId[sessionContext.terminalProjectId])
      : false
  )

  const sessionById = new Map(
    sessions
      .filter((session) => (session.workspaceId ?? 'local-personal') === activeWorkspaceId)
      .map((session) => [session.id, session])
  )
  const openedIds = storedSessionIds ?? []
  const focusedId = focusedSessionId ?? activeSessionId
  const openProjects =
    openProjectsState ?? deriveOpenProjectsFromSessionTabs(openedIds, sessionById, activeSessionId)
  const activeSession = focusedId ? sessionById.get(focusedId) : undefined
  const activeProjectKey: ProjectKey = projectKeyOf(
    activeSession?.projectId ?? activeProjectId ?? null
  )
  const activeProjectIdFromKey = projectIdFromKey(activeProjectKey)
  const projectItems: ProjectTabItem[] = projects
    .filter((project) => (project.workspaceId ?? 'local-personal') === activeWorkspaceId)
    .slice()
    .sort((a, b) => {
      const aBound = a.workingFolder ? 1 : 0
      const bBound = b.workingFolder ? 1 : 0
      if (aBound !== bBound) return bBound - aBound
      return (b.updatedAt ?? 0) - (a.updatedAt ?? 0)
    })
    .map((project) => ({
      key: projectKeyOf(project.id),
      projectId: project.id,
      name: project.name,
      path: project.workingFolder ?? null,
      capabilities: {
        hasWorkingFolder: Boolean(project.workingFolder),
        isSshProject: Boolean(project.sshConnectionId),
        hasSessions: [...sessionById.values()].some((session) => session.projectId === project.id),
        isPinned: Boolean(project.pinned),
        canDelete: !project.pluginId
      }
    }))
  const focusedProject = activeProjectIdFromKey
    ? (projects.find((project) => project.id === activeProjectIdFromKey) ?? null)
    : null
  const showGitShortcut =
    !isFullPageTool &&
    chatView !== 'git' &&
    (activeSession?.taskProfile ?? sessionContext.taskProfile) === 'code' &&
    Boolean(focusedProject?.workingFolder) &&
    !focusedProject?.sshConnectionId
  const gitStatus = selectedRepoPath ? repoDetailsByPath[selectedRepoPath]?.status : undefined
  const gitChangeCount = gitStatus
    ? gitStatus.staged.length +
      gitStatus.unstaged.length +
      gitStatus.untracked.length +
      gitStatus.conflicted.length
    : 0

  // The title-bar shortcut only reflects repositories that actually belong to the focused
  // project. Scanning is read-only and never stages, commits or pushes.
  useEffect(() => {
    if (!showGitShortcut || !focusedProject?.workingFolder) return
    void scanRepositories()
  }, [focusedProject?.workingFolder, scanRepositories, showGitShortcut])

  const handleSelectProject = (key: ProjectKey): void => {
    const targetProjectId = projectIdFromKey(key)
    const nextSessionId = selectProjectNextSession(openProjects, openedIds, sessionById, key)
    const chat = useChatStore.getState()
    chat.setActiveProject(targetProjectId)
    openWorkspaceProjectTab(activeWorkspaceId, key, nextSessionId)
    if (nextSessionId && sessionById.has(nextSessionId)) {
      void openSessionOrFocusDetached(nextSessionId)
      return
    }
    chat.setActiveSession(null)
    const ui = useUIStore.getState()
    if (targetProjectId) ui.navigateToProject()
    else ui.navigateToHome()
  }

  const handleCloseProject = (key: ProjectKey): void => {
    closeWorkspaceProjectTab(activeWorkspaceId, key)
    if (key !== activeProjectKey) return
    const nextKey =
      openProjects.order.find((item) => item !== key && item !== 'unfiled') ?? 'unfiled'
    handleSelectProject(nextKey)
  }

  const handleOpenGitCommit = (): void => {
    if (!activeProjectIdFromKey) return
    const chat = useChatStore.getState()
    chat.setActiveProject(activeProjectIdFromKey)
    const ui = useUIStore.getState()
    sessionStorage.setItem('ola:focus-git-commit', '1')
    ui.navigateToGit(activeProjectIdFromKey)
  }

  const handleCreateProject = (): void => {
    void (async () => {
      const result = (await ipcClient.invoke(IPC.FS_SELECT_FOLDER)) as {
        canceled?: boolean
        path?: string
      } | null
      if (!result || result.canceled || !result.path?.trim()) return
      const folderPath = result.path.trim()
      const normalizedFolder = folderPath.replace(/[\\/]+$/, '')
      const chat = useChatStore.getState()
      const existing = chat.projects.find(
        (project) =>
          (project.workspaceId ?? 'local-personal') === activeWorkspaceId &&
          project.workingFolder?.replace(/[\\/]+$/, '') === normalizedFolder
      )
      if (existing) {
        handleSelectProject(projectKeyOf(existing.id))
        return
      }
      const folderName =
        normalizedFolder.split(/[\\/]/).filter(Boolean).pop() ||
        t('sidebar.newProject', { defaultValue: 'New Project' })
      const projectId = await chat.createProject({
        name: folderName,
        workingFolder: folderPath
      })
      useSettingsStore.getState().pushRecentWorkingTarget({
        workingFolder: folderPath,
        sshConnectionId: null
      })
      const key = projectKeyOf(projectId)
      openWorkspaceProjectTab(activeWorkspaceId, key, null)
      chat.setActiveProject(projectId)
      useUIStore.getState().navigateToProject(projectId)
    })()
  }

  // One shared action matrix backs the project tab context menu; there is no second
  // duplicated project menu in the left sidebar anymore.
  const handleProjectAction = (key: ProjectKey, actionId: ProjectActionId): void => {
    const projectId = projectIdFromKey(key)
    if (!projectId) return
    const chat = useChatStore.getState()
    const ui = useUIStore.getState()
    const targetProject = projects.find((item) => item.id === projectId)
    switch (actionId) {
      case 'open':
        handleSelectProject(key)
        break
      case 'new-session':
        chat.setActiveProject(projectId)
        chat.setActiveSession(null)
        ui.navigateToProject(projectId)
        break
      case 'rename': {
        if (!targetProject) return
        setRenameProjectTarget({ id: projectId, name: targetProject.name })
        setRenameProjectName(targetProject.name)
        break
      }
      case 'bind-folder': {
        void (async () => {
          const result = (await ipcClient.invoke(IPC.FS_SELECT_FOLDER, {
            defaultPath: targetProject?.workingFolder || undefined
          })) as { canceled?: boolean; path?: string } | null
          if (!result || result.canceled || !result.path) return
          const saved = await chat.updateProjectDirectory(projectId, {
            workingFolder: result.path,
            sshConnectionId: null
          })
          if (saved) {
            toast.success(t('sidebar_toast.projectWorkingFolderUpdated'))
          }
        })()
        break
      }
      case 'reveal-folder': {
        if (!targetProject?.workingFolder) return
        void ipcClient.invoke(IPC.SHELL_SHOW_ITEM_IN_FOLDER, targetProject.workingFolder)
        break
      }
      case 'clear-sessions': {
        const projectSessions = chat.sessions.filter((session) => session.projectId === projectId)
        if (projectSessions.length === 0) return
        void (async () => {
          const confirmed = await confirm({
            title: t('sidebar.clearProjectSessionsConfirmTitle', {
              projectName: targetProject?.name ?? ''
            }),
            description: t('sidebar.clearProjectSessionsConfirmDescription', {
              count: projectSessions.length
            }),
            confirmLabel: t('sidebar.clearProjectSessionsConfirmAction'),
            variant: 'destructive'
          })
          if (!confirmed) return
          let deletedCount = 0
          for (const session of projectSessions) {
            if (await chat.deleteSession(session.id)) {
              deletedCount += 1
            }
          }
          if (deletedCount > 0) {
            toast.success(t('sidebar_toast.projectSessionsCleared', { count: deletedCount }))
          }
        })()
        break
      }
      case 'export':
      case 'archive':
        ui.navigateToArchive(projectId)
        break
      case 'channels':
        ui.navigateToChannels(projectId)
        break
      case 'git':
        chat.setActiveProject(projectId)
        sessionStorage.setItem('ola:focus-git-commit', '1')
        ui.navigateToGit(projectId)
        break
      case 'results':
        ui.openTasksPage('results')
        break
      case 'wiki':
      case 'codegraph':
        ui.openSettingsPage('projectIntelligence')
        break
      case 'toggle-pin':
        void chat.togglePinProject(projectId)
        break
      case 'delete': {
        const sessionCount = chat.sessions.filter((s) => s.projectId === projectId).length
        void (async () => {
          const confirmed = await confirm({
            title: tCommon('action.delete'),
            description: t('sidebar.deleteProjectConfirm', {
              projectName: targetProject?.name ?? '',
              count: sessionCount
            }),
            confirmLabel: tCommon('action.delete'),
            variant: 'destructive'
          })
          if (!confirmed) return
          await chat.deleteProject(projectId)
          if (useChatStore.getState().activeProjectId === projectId) {
            ui.navigateToHome()
          }
          toast.success(t('sidebar_toast.projectDeleted'))
        })()
        break
      }
    }
  }

  const chatSurfaceActive =
    !settingsPageOpen &&
    !accountAuthPageOpen &&
    !skillsPageOpen &&
    !soulsPageOpen &&
    !resourcesPageOpen &&
    !drawPageOpen &&
    !translatePageOpen &&
    !tasksPageOpen
  const showInspectorToggle = chatSurfaceActive && chatView === 'session'
  const showRuntimeStatusToggle = chatSurfaceActive && chatView === 'session'
  const showFileManagerToggle =
    chatSurfaceActive &&
    chatView === 'session' &&
    Boolean(sessionContext.sessionProjectId || sessionContext.sessionWorkingFolder)
  const canOpenFileManager = Boolean(sessionContext.sessionWorkingFolder)
  const showProjectTerminalToggle =
    chatSurfaceActive &&
    Boolean(sessionContext.terminalProjectId) &&
    (chatView === 'project' || chatView === 'session' || (chatView === 'home' && mode !== 'chat'))
  const canOpenProjectTerminal = Boolean(
    sessionContext.terminalWorkingFolder || sessionContext.terminalSshConnectionId
  )
  const toolPriority = getTitleBarToolPriority(mode, sessionContext.taskProfile)
  const isSidebarExpanded = sidebarExpanded ?? leftSidebarOpen
  const isRightExpanded = rightPanelExpanded ?? rightPanelOpen
  const handleSidebarToggleClick = onToggleSidebar ?? toggleLeftSidebar
  const handleRightPanelToggleClick = onToggleRightPanel ?? toggleRightPanel
  const handleOpenFilesClick = (): void => {
    if (!canOpenFileManager) return
    if (onOpenFiles) {
      onOpenFiles()
      return
    }
    if (rightPanelOpen && rightPanelActiveTabId === 'files') {
      setRightPanelOpen(false)
    } else {
      ensureFilesTab()
    }
  }
  const handleCloseActiveSession = (): void => {
    if (!activeSessionId) return
    const nextId = closeWorkspaceSessionTab(activeWorkspaceId, activeSessionId, activeSessionId)
    useChatStore.getState().setActiveSession(null)
    useUIStore.getState().navigateToHome()
    if (nextId) {
      void openSessionOrFocusDetached(nextId)
    }
  }
  // Terminal and runtime status are overflow-only: the first row is reserved for project
  // navigation plus at least 48px of continuous native drag space.
  const showInlineFiles = showFileManagerToggle && toolPriority.primaryTools.includes('files')
  const showProjectToolGroup = showGitShortcut || showInlineFiles || showInspectorToggle
  const projectToolButtonClass =
    'workspace-titlebar-toolbutton titlebar-no-drag inline-flex size-[30px] items-center justify-center rounded-[11px] transition-all'

  const handleToggleProjectTerminal = async (): Promise<void> => {
    if (!sessionContext.terminalProjectId || !canOpenProjectTerminal) return

    const nextOpen = !terminalDockOpen
    setBottomTerminalDockOpen(sessionContext.terminalProjectId, nextOpen)
  }

  // Low-frequency chrome actions live in one overflow menu so the bar keeps only the sidebar
  // toggle, the session identity, the panel switches and the system window controls.
  const updateLabel = updateInfo
    ? updateInfo.downloading
      ? typeof updateInfo.downloadProgress === 'number'
        ? tCommon('app.update.downloadingShort', {
            progress: Math.round(updateInfo.downloadProgress)
          })
        : tCommon('app.update.downloading')
      : updateInfo.downloaded
        ? tCommon('app.update.readyShort', { version: updateInfo.newVersion })
        : tCommon('app.update.buttonLabel', { version: updateInfo.newVersion })
    : null
  const moreActionsLabel = t('topbar.moreActions', { defaultValue: 'More actions' })

  const renderToolEntryIcon = (entryId: string): React.JSX.Element => {
    const cls = 'size-4 shrink-0 text-muted-foreground'
    switch (entryId) {
      case 'tasks':
        return <CalendarClock className={cls} />
      case 'resources':
        return <FolderKanban className={cls} />
      case 'draw':
        return <Palette className={cls} />
      case 'translate':
        return <Languages className={cls} />
      case 'capabilities':
        return <Wand2 className={cls} />
      case 'personalization':
        return <UserRound className={cls} />
      default:
        return <ExternalLink className={cls} />
    }
  }

  const getToolEntryLabel = (entryId: string): string => {
    switch (entryId) {
      case 'tasks':
        return t('toolLibrary.items.tasks', { defaultValue: 'Tasks & Automation' })
      case 'resources':
        return t('navRail.resources', { defaultValue: 'Resources' })
      case 'draw':
        return t('navRail.draw', { defaultValue: 'Draw' })
      case 'translate':
        return t('navRail.translate', { defaultValue: 'Translate' })
      case 'capabilities':
        return t('navRail.skills', { defaultValue: 'Skills' })
      case 'personalization':
        return t('navRail.souls', { defaultValue: 'Personas' })
      case 'remote':
        return t('navRail.remote', { defaultValue: 'Remote' })
      default:
        return entryId
    }
  }

  const handleSwitchFullPageTool = (entry: NavigationEntry): void => {
    const ui = useUIStore.getState()
    switch (entry.id) {
      case 'tasks':
        ui.openTasksPage()
        break
      case 'resources':
        ui.openResourcesPage()
        break
      case 'draw':
        ui.openDrawPage()
        break
      case 'translate':
        ui.openTranslatePage()
        break
      case 'capabilities':
        ui.openSkillsPage()
        break
      case 'personalization':
        ui.openSoulsPage()
        break
      case 'remote':
        void ipcClient.invoke(IPC.SSH_WINDOW_OPEN)
        break
    }
  }

  if (isFullPageTool) {
    const toolEntries = getVisibleToolLibraryEntries()
    return (
      <header
        className={cn(
          'workspace-titlebar-surface titlebar-drag relative flex h-10 w-full shrink-0 items-center gap-2 overflow-hidden border-b border-(--workbench-divider) bg-(--workbench-chrome) px-3',
          isMac && insetForMacTrafficLights ? 'pl-[104px]' : ''
        )}
        style={{ paddingRight: isMac ? undefined : 'calc(132px + 0.75rem)' }}
      >
        <button
          type="button"
          data-testid="titlebar-back-to-conversation"
          className="titlebar-no-drag inline-flex h-7 shrink-0 items-center gap-1 rounded-[6px] px-2 text-[13px] text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
          onClick={() => returnFromToolSurface()}
        >
          <ArrowLeft className="size-3.5" aria-hidden="true" />
          {t('topbar.backToConversation', { defaultValue: 'Back to conversation' })}
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              data-testid="titlebar-tool-switcher"
              className="titlebar-no-drag inline-flex h-7 max-w-60 shrink-0 items-center gap-1.5 rounded-[6px] px-2 text-sm font-semibold text-foreground/92 transition-colors hover:bg-accent/60"
            >
              <span className="truncate">{title}</span>
              <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-52">
            {toolEntries.map((entry) => {
              const isCurrent = Boolean(entry.surface && entry.surface === activeSurface)
              return (
                <DropdownMenuItem
                  key={entry.id}
                  onClick={() => handleSwitchFullPageTool(entry)}
                  className="flex items-center gap-2"
                >
                  {renderToolEntryIcon(entry.id)}
                  <span className="min-w-0 flex-1 truncate">{getToolEntryLabel(entry.id)}</span>
                  {isCurrent ? <Check className="size-3.5 shrink-0 text-primary" /> : null}
                </DropdownMenuItem>
              )
            })}
          </DropdownMenuContent>
        </DropdownMenu>
        <div aria-hidden="true" className="titlebar-drag h-full min-w-12 flex-1" />
        {!isMac ? (
          <div className="absolute right-0 top-0 z-10">
            <WindowControls />
          </div>
        ) : null}
      </header>
    )
  }

  return (
    <header
      className={cn(
        'workspace-titlebar-surface titlebar-drag relative flex h-10 w-full shrink-0 items-center gap-3 overflow-hidden border-b border-(--workbench-divider) bg-(--workbench-chrome) px-3',
        isMac && insetForMacTrafficLights ? 'pl-[104px]' : '',
        !isMac ? 'pr-[132px]' : ''
      )}
      style={{
        paddingRight: isMac ? undefined : 'calc(132px + 0.75rem)'
      }}
    >
      <div className="flex min-w-12 flex-1 items-center gap-3">
        {showSidebarToggle ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label={t('commandPalette.toggleSidebar')}
                data-testid="workbench-sidebar-toggle"
                aria-expanded={isSidebarExpanded}
                className="workspace-titlebar-action titlebar-no-drag size-7 shrink-0 rounded-md text-muted-foreground hover:text-foreground"
                onClick={handleSidebarToggleClick}
              >
                {isSidebarExpanded ? (
                  <PanelLeftClose className="size-4" />
                ) : (
                  <PanelLeftOpen className="size-4" />
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t('commandPalette.toggleSidebar')}</TooltipContent>
          </Tooltip>
        ) : null}

        <ProjectTabStrip
          openProjects={(openProjects.order.includes(activeProjectKey)
            ? openProjects.order
            : [activeProjectKey, ...openProjects.order]
          )
            .map((key) => projectItems.find((item) => item.key === key))
            .filter((item): item is ProjectTabItem => Boolean(item))}
          allProjects={projectItems}
          activeKey={activeProjectKey}
          onSelectProject={handleSelectProject}
          onCloseProject={handleCloseProject}
          onCreateProject={handleCreateProject}
          onProjectAction={handleProjectAction}
        />
      </div>

      <div className="flex min-w-0 shrink items-center justify-end gap-1 overflow-hidden pr-1">
        {meshBadge ? (
          <StatusBadge
            kind={meshBadge.kind}
            label={meshBadge.label}
            title={
              meshBadge.redactedCapabilities.length > 0
                ? `在线节点 ${meshBadge.onlineCount}/${meshBadge.totalCount} · 能力: ${meshBadge.redactedCapabilities.join(', ')}`
                : `在线节点 ${meshBadge.onlineCount}/${meshBadge.totalCount}`
            }
            className="titlebar-no-drag"
            data-testid="titlebar-mesh-status-badge"
          />
        ) : null}
        <PendingInboxPopover />

        {showProjectToolGroup && (
          <div className="titlebar-no-drag flex items-center gap-1">
            {showGitShortcut && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    data-testid="titlebar-git-commit"
                    aria-label={t('topbar.gitCommit', { defaultValue: 'Commit changes' })}
                    className={cn(projectToolButtonClass, 'relative')}
                    onClick={handleOpenGitCommit}
                  >
                    <GitBranch className="size-[14px]" />
                    {gitChangeCount > 0 ? (
                      <span className="absolute -right-0.5 -top-0.5 rounded-full bg-primary px-1 text-[9px] leading-[13px] text-primary-foreground">
                        {gitChangeCount}
                      </span>
                    ) : null}
                  </button>
                </TooltipTrigger>
                <TooltipContent>
                  {t('topbar.gitCommit', { defaultValue: 'Commit changes' })}
                </TooltipContent>
              </Tooltip>
            )}

            {showInlineFiles && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-pressed={isRightExpanded && rightPanelActiveTabId === 'files'}
                    data-active={
                      isRightExpanded && rightPanelActiveTabId === 'files' ? 'true' : 'false'
                    }
                    aria-disabled={!canOpenFileManager}
                    className={cn(
                      projectToolButtonClass,
                      !canOpenFileManager && 'cursor-not-allowed opacity-40 hover:bg-transparent'
                    )}
                    onClick={handleOpenFilesClick}
                  >
                    <FolderOpen className="size-[14px]" />
                  </button>
                </TooltipTrigger>
                <TooltipContent>
                  {canOpenFileManager
                    ? isRightExpanded && rightPanelActiveTabId === 'files'
                      ? t('topbar.closeFileManager')
                      : t('topbar.openFileManager')
                    : t('topbar.fileManagerUnavailable')}
                </TooltipContent>
              </Tooltip>
            )}

            {showInspectorToggle && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-pressed={isRightExpanded}
                    data-active={isRightExpanded ? 'true' : 'false'}
                    className={projectToolButtonClass}
                    onClick={handleRightPanelToggleClick}
                  >
                    {isRightExpanded ? (
                      <PanelRightClose className="size-[14px]" />
                    ) : (
                      <PanelRightOpen className="size-[14px]" />
                    )}
                  </button>
                </TooltipTrigger>
                <TooltipContent>
                  {isRightExpanded ? t('topbar.closeInspector') : t('topbar.openInspector')}
                </TooltipContent>
              </Tooltip>
            )}
          </div>
        )}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              data-testid="workbench-titlebar-more"
              aria-label={moreActionsLabel}
              className="workspace-titlebar-action titlebar-no-drag relative inline-flex size-7 items-center justify-center rounded-md transition-all focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-(--workbench-focus)"
            >
              <MoreHorizontal className="size-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60">
            {updateInfo && updateLabel ? (
              <DropdownMenuItem onClick={onOpenUpdateDialog}>
                {updateInfo.downloading ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : updateInfo.downloaded ? (
                  <Check className="size-4" />
                ) : (
                  <Download className="size-4" />
                )}
                {updateLabel}
              </DropdownMenuItem>
            ) : null}
            {(showRuntimeStatusToggle || showFileManagerToggle || showProjectTerminalToggle) && (
              <>
                <DropdownMenuSeparator />
                {showRuntimeStatusToggle ? (
                  <DropdownMenuItem
                    aria-pressed={runtimeStatusPanelOpen}
                    onClick={toggleRuntimeStatusPanel}
                  >
                    <ListChecks className="size-4" />
                    {runtimeStatusPanelOpen
                      ? t('topbar.closeRuntimeStatus')
                      : t('topbar.openRuntimeStatus')}
                  </DropdownMenuItem>
                ) : null}
                {showFileManagerToggle ? (
                  <DropdownMenuItem
                    aria-pressed={isRightExpanded && rightPanelActiveTabId === 'files'}
                    disabled={!canOpenFileManager}
                    onClick={handleOpenFilesClick}
                  >
                    <FolderOpen className="size-4" />
                    {isRightExpanded && rightPanelActiveTabId === 'files'
                      ? t('topbar.closeFileManager')
                      : t('topbar.openFileManager')}
                  </DropdownMenuItem>
                ) : null}
                {showProjectTerminalToggle ? (
                  <DropdownMenuItem
                    aria-pressed={terminalDockOpen}
                    disabled={!canOpenProjectTerminal}
                    onClick={() => void handleToggleProjectTerminal()}
                  >
                    <SquareTerminal className="size-4" />
                    {terminalDockOpen
                      ? t('topbar.closeProjectTerminal')
                      : t('topbar.openProjectTerminal')}
                  </DropdownMenuItem>
                ) : null}
                {!showGitShortcut && activeProjectIdFromKey ? (
                  <DropdownMenuItem onClick={handleOpenGitCommit}>
                    <GitBranch className="size-4" />
                    {t('topbar.gitCommit', { defaultValue: 'Commit changes' })}
                  </DropdownMenuItem>
                ) : null}
              </>
            )}
            {chatSurfaceActive && chatView === 'session' && activeSessionId ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => void openDetachedSessionWindow(activeSessionId)}>
                  <ExternalLink className="size-4" />
                  {t('sidebar.openInNewWindow', { defaultValue: 'Open in new window' })}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={handleCloseActiveSession}>
                  <X className="size-4" />
                  {t('workspaceTabs.closeCurrent', { defaultValue: 'Close conversation' })}
                </DropdownMenuItem>
              </>
            ) : null}
            <DropdownMenuItem onClick={() => useUIStore.getState().setConversationGuideOpen(true)}>
              <HelpCircle className="size-4" />
              {t('topbar.help')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {!isMac && (
        <div className="absolute right-0 top-0 z-10">
          <WindowControls />
        </div>
      )}
      <Dialog
        open={Boolean(renameProjectTarget)}
        onOpenChange={(open) => {
          if (!open) setRenameProjectTarget(null)
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {t('projectActions.rename', { defaultValue: 'Rename project' })}
            </DialogTitle>
          </DialogHeader>
          <form
            onSubmit={(event) => {
              event.preventDefault()
              const trimmed = renameProjectName.trim()
              if (!renameProjectTarget || !trimmed) return
              void useChatStore
                .getState()
                .renameProject(renameProjectTarget.id, trimmed)
                .then(() => {
                  toast.success(tCommon('action.rename'))
                })
              setRenameProjectTarget(null)
            }}
          >
            <Input
              autoFocus
              value={renameProjectName}
              onChange={(event) => setRenameProjectName(event.target.value)}
            />
            <DialogFooter className="mt-4">
              <Button type="button" variant="outline" onClick={() => setRenameProjectTarget(null)}>
                {tCommon('action.cancel')}
              </Button>
              <Button type="submit" disabled={!renameProjectName.trim()}>
                {tCommon('action.save')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </header>
  )
}
