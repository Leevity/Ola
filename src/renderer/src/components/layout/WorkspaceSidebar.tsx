import { LOCAL_PERSONAL_WORKSPACE } from '@renderer/lib/workspace-context'
import { localizeSessionTitle } from '@renderer/lib/session-display'
import { OlaBrand } from '@renderer/components/brand/OlaBrand'
import { ToolLibrary } from './ToolLibrary'
import { ConversationHistory, type ConversationHistoryItem } from './ConversationHistory'
import type { Placement } from './workbench-layout'
import { useCallback, useEffect, useMemo } from 'react'
import { useStoreWithEqualityFn } from 'zustand/traditional'
import packageJson from '../../../../../package.json'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { cn } from '@renderer/lib/utils'
import {
  Building2,
  Check,
  ChevronsUpDown,
  ExternalLink,
  Home,
  LogIn,
  LogOut,
  PanelLeftClose,
  Pencil,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  UserCircle2
} from 'lucide-react'
import { Button } from '@renderer/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@renderer/components/ui/dropdown-menu'
import { useChatStore, type SessionMode } from '@renderer/stores/chat-store'
import { useUIStore } from '@renderer/stores/ui-store'
import { useSettingsStore } from '@renderer/stores/settings-store'
import { useAgentStore } from '@renderer/stores/agent-store'
import { useRemoteAccountStore } from '@renderer/stores/remote-account-store'
import { switchWorkspace } from '@renderer/lib/switch-workspace'
import { useWorkspaceStore } from '@renderer/stores/workspace-store'
import { useBackgroundSessionStore } from '@renderer/stores/background-session-store'
import { useRuntimeProjectionStore } from '@renderer/stores/runtime-projection-store'
import { useOlaAIButlerStore } from '@renderer/stores/ola-ai-butler-store'
import { clampLeftSidebarWidth, LEFT_SIDEBAR_DEFAULT_WIDTH } from './right-panel-defs'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { IPC } from '@renderer/lib/ipc/channels'
import { openSessionOrFocusDetached } from '@renderer/lib/session-window'

const SIDEBAR_TREE_ROW_CLASS = 'workspace-sidebar-row min-h-8 rounded-lg border border-transparent'
const SIDEBAR_TREE_ACTIVE_CLASS = 'workspace-sidebar-row--active text-sidebar-accent-foreground'
const SIDEBAR_TREE_HOVER_CLASS =
  'workspace-sidebar-row--hover text-sidebar-foreground/75 hover:text-sidebar-foreground'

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

interface WorkspaceSidebarProps {
  placement?: Placement
  onCloseDrawer?: () => void
}

export function WorkspaceSidebar({
  placement = 'inline',
  onCloseDrawer
}: WorkspaceSidebarProps = {}): React.JSX.Element {
  const { t } = useTranslation('layout')
  const isMac = /Mac/.test(navigator.userAgent)
  const chatView = useUIStore((state) => state.chatView)
  const settingsPageOpen = useUIStore((state) => state.settingsPageOpen)
  const skillsPageOpen = useUIStore((state) => state.skillsPageOpen)
  const soulsPageOpen = useUIStore((state) => state.soulsPageOpen)
  const resourcesPageOpen = useUIStore((state) => state.resourcesPageOpen)
  const drawPageOpen = useUIStore((state) => state.drawPageOpen)
  const translatePageOpen = useUIStore((state) => state.translatePageOpen)
  const ziweiPageOpen = useUIStore((state) => state.ziweiPageOpen)
  const tasksPageOpen = useUIStore((state) => state.tasksPageOpen)
  const leftSidebarWidth = useUIStore((state) => state.leftSidebarWidth)
  const olaAiOpen = useOlaAIButlerStore((state) => state.isOpen)
  const olaAiEngineState = useOlaAIButlerStore((state) => state.status?.engineState ?? 'stopped')
  const olaAiDownloadPhase = useOlaAIButlerStore((state) => state.downloadProgress?.phase ?? null)
  const setLeftSidebarWidth = useUIStore((state) => state.setLeftSidebarWidth)
  const toggleLeftSidebar = useUIStore((state) => state.toggleLeftSidebar)
  const persistedLeftSidebarWidth = useSettingsStore((state) => state.leftSidebarWidth)
  const updateSettings = useSettingsStore((state) => state.updateSettings)
  const account = useRemoteAccountStore((state) => state.account)
  const accountUsage = useRemoteAccountStore((state) => state.usage)
  const accountUsageLoading = useRemoteAccountStore((state) => state.usageLoading)
  const accountUsageError = useRemoteAccountStore((state) => state.usageError)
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
  const setActiveProjectHome = useChatStore((state) => state.setActiveProjectHome)
  const runningSessions = useAgentStore((state) => state.runningSessions)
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

  const chatSurfaceActive =
    !settingsPageOpen &&
    !skillsPageOpen &&
    !soulsPageOpen &&
    !resourcesPageOpen &&
    !drawPageOpen &&
    !translatePageOpen &&
    !ziweiPageOpen &&
    !tasksPageOpen

  const scopedProjectId = useMemo<string | null>(() => {
    if (chatView === 'session' && activeSessionId) {
      const activeSession = sessions.find((session) => session.id === activeSessionId)
      if (activeSession) return activeSession.projectId ?? null
    }
    return activeProjectId ?? null
  }, [activeProjectId, activeSessionId, chatView, sessions])

  const ziweiSession = useMemo(
    () =>
      sessions.find(
        (session) =>
          (session.title === '紫微运势' || session.title === 'Ziwei Fortune') && !session.projectId
      ) ?? null,
    [sessions]
  )
  const ziweiUnread = Boolean(ziweiSession && pendingActionSessionIds.includes(ziweiSession.id))
  const ziweiActive =
    ziweiPageOpen ||
    Boolean(
      ziweiSession &&
        chatSurfaceActive &&
        chatView === 'session' &&
        activeSessionId === ziweiSession.id
    )

  const handleOpenZiweiFortune = useCallback(
    (_quickAction?: 'edit_profile' | 'daily_fortune') => {
      const store = useChatStore.getState()
      let targetId = ziweiSession?.id ?? null
      if (!targetId) {
        targetId = store.createSession('chat', null, {
          preserveProjectless: true,
          workingFolder: undefined
        })
        store.updateSessionTitle(targetId, '紫微运势')
      }
      store.setActiveSession(targetId)
      useUIStore.getState().openZiweiPage()
      if (placement === 'drawer' && onCloseDrawer) {
        onCloseDrawer()
      }
    },
    [onCloseDrawer, placement, ziweiSession]
  )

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
            isActive: chatSurfaceActive && chatView === 'session' && activeSessionId === session.id,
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

      <div className="flex min-h-0 flex-1 flex-col">
        {/* Tier 1: 全局主助手 */}
        <section
          data-sidebar-tier="global-assistant"
          aria-label={t('sidebar.tiers.globalAssistant', { defaultValue: '全局主助手' })}
          className="space-y-1 px-2 pb-1.5 pt-1"
        >
          <div className="px-2.5 pb-0.5 text-[10px] font-semibold tracking-wider text-muted-foreground/70">
            {t('sidebar.tiers.globalAssistant', { defaultValue: '全局主助手' })}
          </div>
          {navItems.map(renderNavItem)}
          <button
            type="button"
            onClick={() => useOlaAIButlerStore.getState().toggleOpen()}
            className={cn(
              'flex h-8 w-full items-center gap-2.5 px-2.5 text-[13px] font-medium transition-colors',
              SIDEBAR_TREE_ROW_CLASS,
              olaAiOpen ? SIDEBAR_TREE_ACTIVE_CLASS : SIDEBAR_TREE_HOVER_CLASS
            )}
            title={t('olaAi.shortcutHint', {
              defaultValue:
                'Local small model engine, env check, MCP diagnostics & daily briefing (⌘⇧O)'
            })}
          >
            <ShieldCheck className="size-4 shrink-0 text-primary" />
            <span className="truncate">{t('olaAi.title', { defaultValue: 'Ola Core' })}</span>
            <span
              aria-label={
                olaAiEngineState === 'running'
                  ? t('olaAi.engine.localRunning', { defaultValue: '本地运行中' })
                  : t('olaAi.engine.unconfigured', { defaultValue: '未配置' })
              }
              className={cn(
                'ml-auto size-2 shrink-0 rounded-full',
                olaAiDownloadPhase === 'downloading' ||
                  olaAiDownloadPhase === 'queued' ||
                  olaAiDownloadPhase === 'verifying' ||
                  olaAiDownloadPhase === 'installing'
                  ? 'animate-pulse bg-blue-500'
                  : olaAiEngineState === 'running'
                    ? 'bg-emerald-500'
                    : olaAiEngineState === 'error'
                      ? 'bg-amber-500'
                      : 'bg-muted-foreground/50'
              )}
            />
          </button>
          <div
            data-testid="sidebar-ziwei-fortune"
            className={cn(
              'group flex h-8 w-full items-center gap-1.5 px-2.5 text-[13px] font-medium transition-colors',
              SIDEBAR_TREE_ROW_CLASS,
              ziweiActive ? SIDEBAR_TREE_ACTIVE_CLASS : SIDEBAR_TREE_HOVER_CLASS
            )}
          >
            <button
              type="button"
              onClick={() => handleOpenZiweiFortune()}
              className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
              title={t('sidebar.ziweiFortune', { defaultValue: 'Ziwei Fortune' })}
            >
              <Sparkles className="size-4 shrink-0 text-violet-500" />
              <span className="truncate">
                {t('sidebar.ziweiFortune', { defaultValue: 'Ziwei Fortune' })}
              </span>
              {ziweiUnread ? (
                <span
                  aria-label={t('sidebar.unread', { defaultValue: 'Unread' })}
                  className="size-2 shrink-0 rounded-full bg-red-500"
                />
              ) : null}
            </button>
            <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation()
                  handleOpenZiweiFortune('edit_profile')
                }}
                className="rounded p-1 text-muted-foreground hover:bg-background/80 hover:text-foreground"
                title={t('sidebar.ziweiEditProfile', { defaultValue: 'Edit birth profile' })}
              >
                <Pencil className="size-3" />
              </button>
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation()
                  handleOpenZiweiFortune('daily_fortune')
                }}
                className="rounded p-1 text-muted-foreground hover:bg-background/80 hover:text-foreground"
                title={t('sidebar.ziweiToday', { defaultValue: "Today's fortune" })}
              >
                <Sparkles className="size-3" />
              </button>
            </div>
          </div>
        </section>

        {/* Tier 2: 项目工作区 */}
        <section
          data-sidebar-tier="project-workspace"
          aria-label={t('sidebar.tiers.projectWorkspace', { defaultValue: '项目工作区' })}
          className="flex min-h-0 flex-1 flex-col border-t border-(--workbench-divider) pt-1.5"
        >
          <div className="px-4 pb-1 text-[10px] font-semibold tracking-wider text-muted-foreground/70">
            {t('sidebar.tiers.projectWorkspace', { defaultValue: '项目工作区' })}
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
          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
            <ConversationHistory
              items={historyItems}
              onSelect={(sessionId) => void openSession(sessionId)}
              onNewConversation={handleCreateChatSession}
            />
          </div>
        </section>
      </div>

      {/* Tier 3: 工具库与系统 */}
      <div
        data-sidebar-tier="tool-library"
        className="mt-auto space-y-1 border-t border-(--workbench-divider) px-2 pb-2 pt-1.5"
      >
        <div className="px-2.5 pb-0.5 text-[10px] font-semibold tracking-wider text-muted-foreground/70">
          {t('sidebar.tiers.toolLibrary', { defaultValue: '工具库' })}
        </div>
        <ToolLibrary onOpenRemoteWindow={openRemoteWindow} />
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
        <DropdownMenu
          onOpenChange={(open) => {
            if (open && account) {
              void useRemoteAccountStore.getState().refreshUsage()
            }
          }}
        >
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
              <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground/70" />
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
            {account && (
              <>
                <DropdownMenuSeparator />
                <div className="space-y-1.5 px-3 py-2">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-medium text-foreground/85">
                      {t('sidebar.accountMenu.defaultModelQuota', {
                        defaultValue: '默认模型额度'
                      })}
                    </span>
                    {accountUsage?.period ? (
                      <span className="text-[10px] text-muted-foreground">
                        {accountUsage.period}
                      </span>
                    ) : null}
                  </div>
                  {accountUsage ? (
                    accountUsage.unlimited ? (
                      <div className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
                        {t('sidebar.accountMenu.quotaUnlimited', { defaultValue: '不限额度' })}
                      </div>
                    ) : (
                      <>
                        <div className="flex items-baseline justify-between text-xs">
                          <span className="font-semibold tabular-nums text-foreground">
                            {t('sidebar.accountMenu.quotaRemaining', {
                              defaultValue: '剩余 {{count}} 次',
                              count: accountUsage.remaining + accountUsage.bonusRemaining
                            })}
                          </span>
                          <span className="text-[10px] tabular-nums text-muted-foreground">
                            {accountUsage.used} / {accountUsage.limit}
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                          <div
                            className="h-full rounded-full bg-primary transition-all"
                            style={{
                              width: `${
                                accountUsage.limit > 0
                                  ? Math.min(
                                      100,
                                      Math.round((accountUsage.used / accountUsage.limit) * 100)
                                    )
                                  : 0
                              }%`
                            }}
                          />
                        </div>
                        {accountUsage.bonusRemaining > 0 && (
                          <div className="text-[10px] text-amber-600 dark:text-amber-400">
                            {t('sidebar.accountMenu.quotaBonus', {
                              defaultValue: '含赠送额度 +{{count}} 次',
                              count: accountUsage.bonusRemaining
                            })}
                          </div>
                        )}
                      </>
                    )
                  ) : (
                    <div className="space-y-0.5 text-[11px] text-muted-foreground">
                      <div>
                        {accountUsageLoading
                          ? t('sidebar.accountMenu.quotaLoading', { defaultValue: '正在获取额度…' })
                          : t('sidebar.accountMenu.quotaUnavailable', {
                              defaultValue: '暂无额度数据'
                            })}
                      </div>
                      {!accountUsageLoading && accountUsageError ? (
                        <div
                          className="truncate text-[10px] text-destructive/80"
                          title={accountUsageError}
                        >
                          {accountUsageError}
                        </div>
                      ) : null}
                    </div>
                  )}
                </div>
              </>
            )}
            <DropdownMenuSeparator />
            {account ? (
              <DropdownMenuItem
                onClick={() =>
                  void ipcClient.invoke(IPC.SHELL_OPEN_EXTERNAL, 'https://lbxai.cn/account')
                }
              >
                <UserCircle2 className="size-4" />
                <span className="flex-1">
                  {t('sidebar.accountMenu.center', { defaultValue: 'Account center' })}
                </span>
                <ExternalLink className="size-3.5 text-muted-foreground/70" />
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem onClick={openAccountAuthPage}>
                <LogIn className="size-4" />
                {t('sidebar.accountMenu.signIn', { defaultValue: 'Sign in to Ola' })}
              </DropdownMenuItem>
            )}
            {account && (
              <DropdownMenuItem
                onClick={() => useRemoteAccountStore.getState().logout()}
                className="text-destructive focus:text-destructive"
              >
                <LogOut className="size-4" />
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
  )
}
