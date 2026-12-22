import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useTheme } from 'next-themes'
import { confirm } from '@renderer/components/ui/confirm-dialog'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@renderer/components/ui/dialog'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { TitleBar } from './TitleBar'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { WorkspaceSidebar } from './WorkspaceSidebar'
import {
  initializeWorkbenchRegistry,
  registerWorkbenchAction,
  runWorkbenchAction
} from '@renderer/lib/workbench'
import { workspaceLayoutStorageKey } from '@renderer/lib/workbench/workspace-layout'
import { SessionTabStrip } from './SessionTabStrip'
import {
  project,
  resolveActiveDrawer,
  resolveVisibleSplitPane,
  type DrawerSide,
  type SplitPaneFocus
} from './workbench-layout'
import { ErrorBoundary } from '@renderer/components/error-boundary'
import { SurfaceStateView } from '@renderer/components/ui/SurfaceState'
import { useUIStore, type AppMode } from '@renderer/stores/ui-store'
import { useChatStore, type SessionMode } from '@renderer/stores/chat-store'
import { useAgentStore } from '@renderer/stores/agent-store'
import { useSettingsStore } from '@renderer/stores/settings-store'
import {
  DEFAULT_OPEN_SETTINGS_SHORTCUT,
  matchesShortcutEvent,
  toWorkbenchShortcutLabel
} from '@renderer/lib/shortcut-utils'
import { useWorkspaceStore } from '@renderer/stores/workspace-store'
import {
  abortSession,
  clearPendingSessionMessages,
  useChatActions
} from '@renderer/hooks/use-chat-actions'
import { toast } from 'sonner'
import {
  exportSessionMarkdownFromDb,
  exportSessionSnapshotFromDb
} from '@renderer/lib/utils/export-chat'
import { AnimatePresence } from 'motion/react'
import { PageTransition, PanelTransition } from '@renderer/components/animate-ui'
import { openSessionOrFocusDetached } from '@renderer/lib/session-window'
import { useShallow } from 'zustand/react/shallow'
import { selectSessionPendingApproval } from '@renderer/lib/agent/session-scoped-agent-state'
import {
  closeSessionInProjectGroup,
  cycleSessionInProjectGroup,
  getVisibleSessionTabsForProject,
  projectKeyOf
} from '@renderer/lib/workbench/project-session-tabs'

const SkillsPage = lazy(async () => {
  const mod = await import('@renderer/components/skills/SkillsPage')
  return { default: mod.SkillsPage }
})

const SettingsPage = lazy(async () => {
  const mod = await import('@renderer/components/settings/SettingsPage')
  return { default: mod.SettingsPage }
})

// UsagePage imports AnalyticsPanel out of SettingsPage, so keeping it static would
// pull the whole settings surface — and recharts — back onto first paint.
const UsagePage = lazy(async () => {
  const mod = await import('@renderer/components/settings/UsagePage')
  return { default: mod.UsagePage }
})

const PetStudioPage = lazy(async () => {
  const mod = await import('@renderer/components/settings/PetStudioPage')
  return { default: mod.PetStudioPage }
})

const SoulsPage = lazy(async () => {
  const mod = await import('@renderer/components/souls/SoulsPage')
  return { default: mod.SoulsPage }
})

const ResourcesPage = lazy(async () => {
  const mod = await import('@renderer/components/resources/ResourcesPage')
  return { default: mod.ResourcesPage }
})

const TranslatePage = lazy(async () => {
  const mod = await import('@renderer/components/translate/TranslatePage')
  return { default: mod.TranslatePage }
})

const ZiweiFortunePage = lazy(async () => {
  const mod = await import('@renderer/components/ziwei/ZiweiFortunePage')
  return { default: mod.ZiweiFortunePage }
})

const DrawPage = lazy(async () => {
  const mod = await import('@renderer/components/draw/DrawPage')
  return { default: mod.DrawPage }
})

const TasksPage = lazy(async () => {
  const mod = await import('../tasks/TasksPage')
  return { default: mod.TasksPage }
})

const ProjectArchivePage = lazy(async () => {
  const mod = await import('@renderer/components/chat/ProjectArchivePage')
  return { default: mod.ProjectArchivePage }
})

const GitPage = lazy(async () => {
  const mod = await import('@renderer/components/chat/GitPage')
  return { default: mod.GitPage }
})

const AccountAuthPage = lazy(async () => {
  const mod = await import('@renderer/components/account/AccountAuthPage')
  return { default: mod.AccountAuthPage }
})

const SubAgentExecutionDetail = lazy(async () => {
  const mod = await import('./SubAgentExecutionDetail')
  return { default: mod.SubAgentExecutionDetail }
})

const CommandPalette = lazy(async () => {
  const mod = await import('./CommandPalette')
  return { default: mod.CommandPalette }
})

const KeyboardShortcutsDialog = lazy(async () => {
  const mod = await import('@renderer/components/settings/KeyboardShortcutsDialog')
  return { default: mod.KeyboardShortcutsDialog }
})

const ConversationGuideDialog = lazy(async () => {
  const mod = await import('@renderer/components/chat/ConversationGuideDialog')
  return { default: mod.ConversationGuideDialog }
})

const ExtensionWorkbenchViewDialog = lazy(async () => {
  const mod = await import('./ExtensionWorkbenchViewDialog')
  return { default: mod.ExtensionWorkbenchViewDialog }
})

const SessionConversationPane = lazy(async () => {
  const mod = await import('./SessionConversationPane')
  return { default: mod.SessionConversationPane }
})

const RightPanel = lazy(async () => {
  const mod = await import('./RightPanel')
  return { default: mod.RightPanel }
})

const PermissionDialog = lazy(async () => {
  const mod = await import('@renderer/components/cowork/PermissionDialog')
  return { default: mod.PermissionDialog }
})

const WorkspaceHome = lazy(async () => {
  const mod = await import('@renderer/components/chat/WorkspaceHome')
  return { default: mod.WorkspaceHome }
})

const RemoteControlHost = lazy(async () => {
  const mod = await import('@renderer/components/remote/RemoteControlHost')
  return { default: mod.RemoteControlHost }
})

const RemoteMeshTaskInbox = lazy(async () => {
  const mod = await import('@renderer/components/remote/RemoteMeshTaskInbox')
  return { default: mod.RemoteMeshTaskInbox }
})

const OlaAIModal = lazy(async () => {
  const mod = await import('@renderer/components/ola-ai/OlaAIModal')
  return { default: mod.OlaAIModal }
})

function LazyPageFallback({ label }: { label: string }): React.JSX.Element {
  return <SurfaceStateView state={{ kind: 'loading', label }} />
}

initializeWorkbenchRegistry()

interface LayoutUpdateInfo {
  newVersion: string
  downloading: boolean
  downloadProgress: number | null
  downloaded?: boolean
}

interface LayoutProps {
  updateInfo: LayoutUpdateInfo | null
  onOpenUpdateDialog: () => void
}

export function Layout({ updateInfo, onOpenUpdateDialog }: LayoutProps): React.JSX.Element {
  const { t } = useTranslation('layout')
  const mode = useUIStore((s) => s.mode)
  const activeSurface = useUIStore((s) => s.activeSurface)
  const tasksPageOpen = activeSurface === 'tasks'
  const setMode = useUIStore((s) => s.setMode)
  const leftSidebarOpen = useUIStore((s) => s.leftSidebarOpen)
  const leftSidebarWidth = useUIStore((s) => s.leftSidebarWidth)
  const setLeftSidebarOpen = useUIStore((s) => s.setLeftSidebarOpen)
  const rightPanelOpen = useUIStore((s) => s.rightPanelOpen)
  const rightPanelWidth = useUIStore((s) => s.rightPanelWidth)
  const rightPanelActiveTabId = useUIStore((s) => s.rightPanelActiveTabId)
  const setRightPanelOpen = useUIStore((s) => s.setRightPanelOpen)
  const ensureFilesTab = useUIStore((s) => s.ensureFilesTab)
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId)
  const splitSessionKey = workspaceLayoutStorageKey(activeWorkspaceId)
  const splitSessionId = useUIStore((s) => s.splitSessionByWorkspace[splitSessionKey] ?? null)
  const openWorkspaceSplit = useUIStore((s) => s.openWorkspaceSplit)
  const closeWorkspaceSplit = useUIStore((s) => s.closeWorkspaceSplit)
  const subAgentExecutionDetailOpen = useUIStore((s) => s.subAgentExecutionDetailOpen)
  const subAgentExecutionDetailToolUseId = useUIStore((s) => s.subAgentExecutionDetailToolUseId)
  const subAgentExecutionDetailInlineText = useUIStore((s) => s.subAgentExecutionDetailInlineText)
  const closeSubAgentExecutionDetail = useUIStore((s) => s.closeSubAgentExecutionDetail)
  const chatView = useUIStore((s) => s.chatView)
  const activeSessionView = useChatStore(
    useShallow((s) => {
      const activeSession = s.sessions.find((session) => session.id === s.activeSessionId)
      const explicitActiveProject = s.activeProjectId
        ? (s.projects.find((project) => project.id === s.activeProjectId) ?? null)
        : null
      const fallbackHomeProject =
        explicitActiveProject ??
        s.projects.find((project) => !project.pluginId) ??
        s.projects[0] ??
        null
      const activeProject = explicitActiveProject ?? fallbackHomeProject
      return {
        activeProjectId: activeSession?.projectId ?? s.activeProjectId ?? null,
        activeProjectName: activeProject?.name ?? null,
        activeProjectWorkingFolder: activeProject?.workingFolder ?? null,
        activeSessionProjectId: activeSession?.projectId ?? null,
        activeSessionTitle: activeSession?.title ?? null,
        activeSessionMode: activeSession?.mode as SessionMode | undefined
      }
    })
  )
  const {
    activeProjectId,
    activeProjectName,
    activeProjectWorkingFolder,
    activeSessionProjectId,
    activeSessionTitle,
    activeSessionMode
  } = activeSessionView
  const activeSessionId = useChatStore((s) => s.activeSessionId)
  const updateSessionMode = useChatStore((s) => s.updateSessionMode)
  const streamingMessageId = useChatStore((s) => s.streamingMessageId)
  const { pendingApproval, pendingApprovalCount: pendingToolCallCount } = useAgentStore(
    useShallow((s) => selectSessionPendingApproval(s, activeSessionId))
  )
  const resolveApproval = useAgentStore((s) => s.resolveApproval)
  const initBackgroundProcessTracking = useAgentStore((s) => s.initBackgroundProcessTracking)
  const openSettingsShortcut = useSettingsStore(
    (s) => s.customShortcuts?.openSettings || DEFAULT_OPEN_SETTINGS_SHORTCUT
  )

  const { resolvedTheme, setTheme: ntSetTheme } = useTheme()
  const { stopStreaming } = useChatActions()
  const shellRef = useRef<HTMLDivElement | null>(null)
  const [shellWidth, setShellWidth] = useState(() =>
    typeof window === 'undefined' ? 1440 : window.innerWidth
  )
  const [drawer, setDrawer] = useState<DrawerSide>(null)
  const [focusedSplitPane, setFocusedSplitPane] = useState<SplitPaneFocus>('primary')
  const splitSession = useChatStore((s) =>
    splitSessionId ? s.sessions.find((session) => session.id === splitSessionId) : null
  )
  const focusedSessionId =
    splitSession && splitSession.id !== activeSessionId && focusedSplitPane === 'secondary'
      ? (splitSession.id ?? activeSessionId)
      : activeSessionId
  const drawerReturnFocusRef = useRef<HTMLElement | null>(null)

  const runningSubAgentNamesSig = useAgentStore((s) => s.runningSubAgentNamesSig)
  const runningSubAgentCount = runningSubAgentNamesSig
    ? runningSubAgentNamesSig.split('\u0000').length
    : 0
  const runningSubAgentLabel = runningSubAgentNamesSig
    ? runningSubAgentNamesSig.split('\u0000').join(', ')
    : ''

  const shouldUseStaticWindowTitle = import.meta.env.MODE === 'test' || navigator.webdriver

  const handleModeChange = useCallback(
    (nextMode: AppMode): void => {
      setMode(nextMode)
      if (chatView === 'session' && activeSessionId) {
        updateSessionMode(activeSessionId, nextMode)
      }
    },
    [activeSessionId, chatView, setMode, updateSessionMode]
  )

  const handleCreateChatSession = useCallback((): void => {
    const store = useChatStore.getState()
    const uiStore = useUIStore.getState()
    // New conversations belong to the focused project. Tools with a saved source restore
    // that project instead of silently creating an unfiled draft.
    const focusedProjectId = store.activeSessionId
      ? (store.sessions.find((session) => session.id === store.activeSessionId)?.projectId ??
        store.activeProjectId)
      : (store.activeProjectId ?? uiStore.navigationReturnTarget?.projectId ?? null)
    store.setActiveProject(focusedProjectId ?? null)
    store.setActiveSession(null)
    if (focusedProjectId) uiStore.navigateToProject()
    else uiStore.navigateToHome()
  }, [])

  const handleImportSessions = useCallback((): void => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.json'
    input.onchange = async () => {
      const file = input.files?.[0]
      if (!file) return
      try {
        const text = await file.text()
        const data = JSON.parse(text)
        const sessions = Array.isArray(data) ? data : [data]
        const store = useChatStore.getState()
        let imported = 0
        for (const session of sessions) {
          if (session && session.id && Array.isArray(session.messages)) {
            const exists = store.sessions.some((existing) => existing.id === session.id)
            if (!exists) {
              store.restoreSession(session)
              imported++
            }
          }
        }
        if (imported > 0) {
          toast.success(t('layout.importedSessions', { count: imported }))
        } else {
          toast.info(t('layout.noNewSessions'))
        }
      } catch (err) {
        toast.error(
          t('layout.importFailed', { error: err instanceof Error ? err.message : String(err) })
        )
      }
    }
    input.click()
  }, [t])

  useEffect(() => {
    const disposers = [
      registerWorkbenchAction({
        id: 'workspace.open-tasks',
        title: t('commandPalette.openTasks', { defaultValue: 'Open tasks' }),
        keywords: ['tasks', 'kanban', 'gantt', '任务', '定时任务'],
        group: t('commandPalette.actions'),
        run: () => useUIStore.getState().openTasksPage()
      }),
      registerWorkbenchAction({
        id: 'workspace.open-resources',
        title: t('navRail.resources', { defaultValue: 'Resources' }),
        keywords: ['resources', 'agents', 'templates', 'commands', '资源'],
        group: t('commandPalette.actions'),
        run: () => useUIStore.getState().openResourcesPage()
      }),
      registerWorkbenchAction({
        id: 'workspace.open-draw',
        title: t('navRail.draw', { defaultValue: 'Draw' }),
        keywords: ['draw', 'image', 'generate', '绘图', '画图'],
        group: t('commandPalette.actions'),
        run: () => useUIStore.getState().openDrawPage()
      }),
      registerWorkbenchAction({
        id: 'workspace.open-translate',
        title: t('navRail.translate'),
        keywords: ['translate', 'translation', '翻译', 'i18n'],
        group: t('commandPalette.actions'),
        run: () => useUIStore.getState().openTranslatePage()
      }),
      registerWorkbenchAction({
        id: 'workspace.open-skills',
        title: t('navRail.skills', { defaultValue: 'Skills' }),
        keywords: ['skills', 'capabilities', 'plugins', '技能', '扩展'],
        group: t('commandPalette.actions'),
        run: () => useUIStore.getState().openSkillsPage()
      }),
      registerWorkbenchAction({
        id: 'workspace.open-souls',
        title: t('navRail.souls', { defaultValue: 'Personas' }),
        keywords: ['souls', 'persona', 'memory', '人格', '记忆'],
        group: t('commandPalette.actions'),
        run: () => useUIStore.getState().openSoulsPage()
      }),
      registerWorkbenchAction({
        id: 'workspace.import-sessions',
        title: t('commandPalette.importSessions'),
        keywords: ['import', 'restore', 'backup', 'json'],
        group: t('commandPalette.actions'),
        shortcut: 'Ctrl+Shift+O',
        run: handleImportSessions
      }),
      registerWorkbenchAction({
        id: 'workspace.toggle-auto-approve',
        title: t('layout.toggleGlobalToolApproval', {
          defaultValue: 'Toggle global tool auto-approval'
        }),
        keywords: ['tools', 'approve', 'permission'],
        group: t('commandPalette.actions'),
        shortcut: 'Ctrl+Shift+A',
        run: async () => {
          const current = useSettingsStore.getState().autoApprove
          const nextAutoApprove = !current
          if (nextAutoApprove) {
            const confirmed = await confirm({
              title: t('layout.globalToolApprovalConfirm', {
                defaultValue:
                  'Enable global tool auto-approval? This changes approval settings across conversations but does not change the permission policy or conversation mode. Applicable tool authorization rules still apply.'
              })
            })
            if (!confirmed) return
          }
          useSettingsStore.getState().updateSettings({ autoApprove: nextAutoApprove })
          toast.success(current ? t('layout.autoApproveOff') : t('layout.autoApproveOn'))
        }
      }),
      registerWorkbenchAction({
        id: 'workspace.delete-all-sessions',
        title: t('shortcuts.deleteAllSessions', { ns: 'settings' }),
        keywords: ['delete', 'clear', 'all', 'sessions'],
        group: t('commandPalette.actions'),
        shortcut: 'Ctrl+Shift+Del',
        enabledWhen: () => useChatStore.getState().sessions.length > 0,
        run: async () => {
          const store = useChatStore.getState()
          const count = store.sessions.length
          if (count === 0) return
          const confirmed = await confirm({
            title: t('layout.deleteAllConfirm', { count }),
            variant: 'destructive'
          })
          if (!confirmed) return
          store.clearAllSessions()
          toast.success(t('layout.deletedSessions', { count }))
        }
      }),
      registerWorkbenchAction({
        id: 'workspace.backup-sessions',
        title: t('shortcuts.backupSessions', { ns: 'settings' }),
        keywords: ['backup', 'export', 'json', 'sessions'],
        group: t('commandPalette.actions'),
        shortcut: 'Ctrl+Shift+S',
        run: async () => {
          const sessions = useChatStore.getState().sessions
          if (sessions.length === 0) {
            toast.error(t('layout.noSessionsToBackup'))
            return
          }
          try {
            const latestSessions = await Promise.all(sessions.map(exportSessionSnapshotFromDb))
            const blob = new Blob([JSON.stringify(latestSessions, null, 2)], {
              type: 'application/json'
            })
            const url = URL.createObjectURL(blob)
            const anchor = document.createElement('a')
            anchor.href = url
            anchor.download = `ola-backup-${new Date().toISOString().slice(0, 10)}.json`
            anchor.click()
            URL.revokeObjectURL(url)
            toast.success(t('layout.backedUpSessions', { count: latestSessions.length }))
          } catch (error) {
            toast.error(error instanceof Error ? error.message : String(error))
          }
        }
      }),
      registerWorkbenchAction({
        id: 'workspace.new-chat',
        title: t('commandPalette.newChat'),
        keywords: ['new', 'chat', 'conversation'],
        group: t('commandPalette.actions'),
        shortcut: 'Ctrl+N',
        run: handleCreateChatSession
      }),
      registerWorkbenchAction({
        id: 'workspace.open-settings',
        title: t('commandPalette.openSettings'),
        keywords: ['settings', 'preferences'],
        group: t('commandPalette.actions'),
        shortcut: toWorkbenchShortcutLabel(openSettingsShortcut),
        run: () => useUIStore.getState().openSettingsPage()
      }),
      registerWorkbenchAction({
        id: 'workspace.show-shortcuts',
        title: t('commandPalette.keyboardShortcuts'),
        keywords: ['keyboard', 'shortcuts', 'help'],
        group: t('commandPalette.actions'),
        shortcut: 'Ctrl+/',
        run: () => useUIStore.getState().setShortcutsOpen(true)
      }),
      registerWorkbenchAction({
        id: 'workspace.toggle-theme',
        title: t('commandPalette.toggleTheme'),
        keywords: ['theme', 'dark', 'light'],
        group: t('commandPalette.actions'),
        shortcut: 'Ctrl+Shift+D',
        run: () => {
          const next = resolvedTheme === 'dark' ? 'light' : 'dark'
          useSettingsStore.getState().updateSettings({ theme: next })
          ntSetTheme(next)
        }
      }),
      registerWorkbenchAction({
        id: 'workspace.toggle-sidebar',
        title: t('commandPalette.toggleSidebar'),
        keywords: ['sidebar', 'navigation'],
        group: t('commandPalette.actions'),
        shortcut: 'Ctrl+B',
        run: () => useUIStore.getState().toggleLeftSidebar()
      }),
      registerWorkbenchAction({
        id: 'workspace.toggle-right-panel',
        title: t('shortcuts.toggleRightPanel', { ns: 'settings' }),
        keywords: ['panel', 'preview', 'details'],
        group: t('shortcuts.navigation', { ns: 'settings' }),
        shortcut: 'Ctrl+Shift+B',
        run: () => useUIStore.getState().toggleRightPanel()
      }),
      registerWorkbenchAction({
        id: 'workspace.open-command-palette',
        title: t('commandPalette.title', { defaultValue: 'Command palette' }),
        keywords: ['command', 'search', 'actions'],
        group: t('commandPalette.actions'),
        shortcut: 'Ctrl+K',
        showInPalette: false,
        run: () => {
          const ui = useUIStore.getState()
          if (ui.commandPaletteOpen) {
            ui.setCommandPaletteOpen(false)
          } else {
            ui.openCommandPalette()
          }
        }
      })
    ]
    return () => disposers.forEach((dispose) => dispose())
  }, [
    handleCreateChatSession,
    handleImportSessions,
    handleModeChange,
    ntSetTheme,
    openSettingsShortcut,
    resolvedTheme,
    t
  ])

  useEffect(() => {
    void initBackgroundProcessTracking()
  }, [initBackgroundProcessTracking])

  useEffect(() => {
    const target = shellRef.current
    if (!target || typeof ResizeObserver === 'undefined') {
      const handleResize = (): void => setShellWidth(window.innerWidth)
      window.addEventListener('resize', handleResize)
      handleResize()
      return () => window.removeEventListener('resize', handleResize)
    }

    let frameId: number | null = null
    const flushWidth = (nextWidth: number): void => {
      if (nextWidth > 0) setShellWidth(nextWidth)
    }
    flushWidth(target.getBoundingClientRect().width)

    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? target.getBoundingClientRect().width
      if (frameId !== null) cancelAnimationFrame(frameId)
      frameId = requestAnimationFrame(() => {
        frameId = null
        flushWidth(width)
      })
    })
    observer.observe(target)
    return () => {
      if (frameId !== null) cancelAnimationFrame(frameId)
      observer.disconnect()
    }
  }, [])

  // Update window title (show pending approvals + streaming state + SubAgent)
  useEffect(() => {
    if (shouldUseStaticWindowTitle) {
      document.title = 'Ola'
      return
    }

    const base = activeSessionTitle ? `${activeSessionTitle} — Ola` : 'Ola'
    const prefix =
      pendingToolCallCount > 0
        ? `(${pendingToolCallCount} pending) `
        : runningSubAgentCount > 0
          ? `🧠 ${runningSubAgentLabel} | `
          : streamingMessageId
            ? '⏳ '
            : ''
    document.title = `${prefix}${base}`
  }, [
    activeSessionTitle,
    pendingToolCallCount,
    runningSubAgentCount,
    runningSubAgentLabel,
    shouldUseStaticWindowTitle,
    streamingMessageId
  ])

  // Sync UI mode only when session info changes, so manual top-bar toggles are respected
  useEffect(() => {
    if (!activeSessionMode) return
    const normalizedSessionMode: AppMode = activeSessionMode
    const currentMode = useUIStore.getState().mode
    if (currentMode !== normalizedSessionMode) {
      queueMicrotask(() => {
        if (useUIStore.getState().mode !== normalizedSessionMode) {
          useUIStore.getState().setMode(normalizedSessionMode)
        }
      })
    }
  }, [activeSessionId, activeSessionMode, activeSessionProjectId])

  useEffect(() => {
    if (chatView !== 'session' || activeSessionId) return
    // A standalone surface (tasks, translate, draw, ...) owns activeSurface. Do not let a
    // stale chat-view effect navigate back to the workspace and overwrite that surface.
    if (useUIStore.getState().activeSurface !== 'workspace') return
    if (activeProjectId) {
      useUIStore.getState().navigateToProject()
      return
    }
    useUIStore.getState().navigateToHome()
  }, [activeProjectId, activeSessionId, chatView])

  // Close detail panel when switching sessions
  const prevActiveSessionRef = useRef<string | null>(null)
  useEffect(() => {
    const prev = prevActiveSessionRef.current
    prevActiveSessionRef.current = activeSessionId
    if (prev !== null && prev !== activeSessionId) {
      useUIStore.getState().closeDetailPanel()
      useUIStore.getState().closeSubAgentExecutionDetail()
    }
  }, [activeSessionId])

  const settingsPageOpen = activeSurface === 'settings'
  const usagePageOpen = activeSurface === 'usage'
  const petStudioPageOpen = activeSurface === 'petStudio'
  const accountAuthPageOpen = activeSurface === 'account'
  const conversationGuideOpen = useUIStore((s) => s.conversationGuideOpen)
  const setConversationGuideOpen = useUIStore((s) => s.setConversationGuideOpen)
  const commandPaletteOpen = useUIStore((s) => s.commandPaletteOpen)
  const shortcutsOpen = useUIStore((s) => s.shortcutsOpen)
  const extensionWorkbenchViewOpen = useUIStore((s) => Boolean(s.extensionWorkbenchView))
  const skillsPageOpen = activeSurface === 'capabilities'
  const soulsPageOpen = activeSurface === 'personalization'
  const resourcesPageOpen = activeSurface === 'resources'
  const drawPageOpen = activeSurface === 'draw'
  const translatePageOpen = activeSurface === 'translate'
  const ziweiPageOpen = activeSurface === 'ziwei'

  useEffect(() => {
    const off = ipcClient.on('ziwei:open-conversation', () => {
      useUIStore.getState().openZiweiPage()
    })
    return () => {
      off?.()
    }
  }, [])
  const activeWorkspaceSessionIds = useChatStore(
    useShallow((s) =>
      s.sessions
        .filter((session) => (session.workspaceId ?? 'local-personal') === activeWorkspaceId)
        .map((session) => session.id)
    )
  )
  const activeWorkspaceSessions = useMemo(
    () => new Set(activeWorkspaceSessionIds),
    [activeWorkspaceSessionIds]
  )

  useEffect(() => {
    if (!splitSessionId || !splitSession || splitSessionId === activeSessionId) {
      if (splitSessionId) closeWorkspaceSplit(activeWorkspaceId)
    }
  }, [activeSessionId, activeWorkspaceId, closeWorkspaceSplit, splitSession, splitSessionId])
  const contentHeader = useMemo(() => {
    if (tasksPageOpen) {
      return { title: t('navRail.tasks', { defaultValue: 'Tasks' }), subtitle: null }
    }
    if (resourcesPageOpen) {
      return { title: t('navRail.resources', { defaultValue: 'Resources' }), subtitle: null }
    }
    if (skillsPageOpen) {
      return { title: t('navRail.skills', { defaultValue: 'Tools' }), subtitle: null }
    }
    if (soulsPageOpen) {
      return { title: t('navRail.souls', { defaultValue: 'SOUL' }), subtitle: null }
    }
    if (settingsPageOpen) {
      return { title: t('navRail.settings', { defaultValue: 'Settings' }), subtitle: null }
    }
    if (drawPageOpen) {
      return { title: t('navRail.draw', { defaultValue: 'Drawing' }), subtitle: null }
    }
    if (translatePageOpen) {
      return { title: t('navRail.translate', { defaultValue: 'Translate' }), subtitle: null }
    }
    if (ziweiPageOpen) {
      return { title: t('sidebar.ziweiFortune', { defaultValue: 'Ziwei Fortune' }), subtitle: null }
    }
    if (chatView === 'project') {
      return {
        title: activeProjectName ?? t('sidebar.projects', { defaultValue: 'Projects' }),
        subtitle: null,
        tooltip: activeProjectWorkingFolder
      }
    }
    if (chatView === 'archive') {
      return {
        title: t('sidebar.projectArchive', { defaultValue: 'Project archive' }),
        subtitle: null,
        tooltip: activeProjectWorkingFolder
      }
    }
    if (chatView === 'channels') {
      return {
        title: t('sidebar.projectChannels', { defaultValue: 'Channels' }),
        subtitle: null,
        tooltip: activeProjectWorkingFolder
      }
    }
    if (chatView === 'git') {
      return {
        title: t('sidebar.projectGit', { defaultValue: 'Git' }),
        subtitle: null,
        tooltip: activeProjectWorkingFolder
      }
    }
    if (chatView === 'session') {
      return {
        title:
          !splitSession || splitSession.id === activeSessionId
            ? (activeSessionTitle ?? t('sidebar.newChat', { defaultValue: 'New chat' }))
            : '',
        subtitle: null,
        tooltip: null
      }
    }
    return {
      title: t('sidebar.newChat', { defaultValue: 'New Chat' }),
      subtitle: null,
      tooltip: mode !== 'chat' ? activeProjectWorkingFolder : null
    }
  }, [
    activeProjectName,
    activeProjectWorkingFolder,
    activeSessionId,
    activeSessionTitle,
    chatView,
    drawPageOpen,
    mode,
    resourcesPageOpen,
    settingsPageOpen,
    skillsPageOpen,
    soulsPageOpen,
    splitSession,
    t,
    tasksPageOpen,
    translatePageOpen,
    ziweiPageOpen
  ])

  useEffect(() => {
    const currentSessionId = (): string | null => useChatStore.getState().activeSessionId
    const currentSession = () => {
      const store = useChatStore.getState()
      return store.sessions.find((session) => session.id === store.activeSessionId)
    }
    const group = t('commandPalette.currentSession')
    const disposers = [
      registerWorkbenchAction({
        id: 'session.duplicate',
        title: t('shortcuts.duplicateSession', { ns: 'settings' }),
        keywords: ['duplicate', 'copy', 'session'],
        group,
        shortcut: 'Ctrl+D',
        enabledWhen: () => Boolean(currentSession()),
        run: () => {
          const sessionId = currentSessionId()
          if (!sessionId) return
          useChatStore.getState().duplicateSession(sessionId)
          toast.success(t('layout.sessionDuplicated'))
        }
      }),
      registerWorkbenchAction({
        id: 'session.toggle-pin',
        title: t('shortcuts.pinUnpinSession', { ns: 'settings' }),
        keywords: ['pin', 'unpin', 'session'],
        group,
        shortcut: 'Ctrl+P',
        enabledWhen: () => Boolean(currentSession()),
        run: () => {
          const session = currentSession()
          if (!session) return
          useChatStore.getState().togglePinSession(session.id)
          toast.success(session.pinned ? t('layout.unpinned') : t('layout.pinned'))
        }
      }),
      registerWorkbenchAction({
        id: 'session.clear-messages',
        title: t('shortcuts.clearConversation', { ns: 'settings' }),
        keywords: ['clear', 'messages', 'conversation'],
        group,
        shortcut: 'Ctrl+L',
        enabledWhen: () => Boolean(currentSession()),
        run: async () => {
          const session = currentSession()
          if (!session) return
          if (session.messageCount > 0) {
            const confirmed = await confirm({
              title: t('layout.clearConfirm', { count: session.messageCount }),
              variant: 'destructive'
            })
            if (!confirmed) return
          }
          if (!(await useChatStore.getState().clearSessionMessages(session.id))) return
          if (session.messageCount > 0) toast.success(t('layout.conversationCleared'))
        }
      }),
      registerWorkbenchAction({
        id: 'session.export-markdown',
        title: t('commandPalette.exportCurrentChat'),
        keywords: ['export', 'markdown', 'conversation'],
        group,
        shortcut: 'Ctrl+Shift+E',
        enabledWhen: () => Boolean(currentSession()?.messageCount),
        run: async () => {
          const session = currentSession()
          if (!session?.messageCount) return
          try {
            const markdown = await exportSessionMarkdownFromDb(session)
            const filename =
              session.title
                .replace(/[^a-zA-Z0-9-_ ]/g, '')
                .slice(0, 50)
                .trim() || 'conversation'
            const blob = new Blob([markdown], { type: 'text/markdown' })
            const url = URL.createObjectURL(blob)
            const anchor = document.createElement('a')
            anchor.href = url
            anchor.download = `${filename}.md`
            anchor.click()
            URL.revokeObjectURL(url)
            toast.success(t('layout.exportedConversation'))
          } catch (error) {
            toast.error(error instanceof Error ? error.message : String(error))
          }
        }
      }),
      registerWorkbenchAction({
        id: 'session.copy-markdown',
        title: t('shortcuts.copyConversation', { ns: 'settings' }),
        keywords: ['copy', 'markdown', 'clipboard', 'conversation'],
        group,
        shortcut: 'Ctrl+Shift+C',
        enabledWhen: () => Boolean(currentSession()?.messageCount),
        run: async () => {
          const session = currentSession()
          if (!session?.messageCount) return
          try {
            const markdown = await exportSessionMarkdownFromDb(session)
            await navigator.clipboard.writeText(markdown)
            toast.success(t('layout.conversationCopied'))
          } catch (error) {
            toast.error(error instanceof Error ? error.message : String(error))
          }
        }
      }),
      registerWorkbenchAction({
        id: 'session.delete-current',
        title: t('commandPalette.deleteCurrentSession'),
        keywords: ['delete', 'remove', 'session'],
        group,
        enabledWhen: () => {
          const session = currentSession()
          if (!session) return false
          const workspaceId = useWorkspaceStore.getState().activeWorkspaceId
          return (
            useChatStore
              .getState()
              .sessions.filter((item) => (item.workspaceId ?? 'local-personal') === workspaceId)
              .length > 1
          )
        },
        run: async () => {
          const sessionId = currentSessionId()
          if (!sessionId) return
          abortSession(sessionId)
          if (!(await useChatStore.getState().deleteSession(sessionId))) {
            toast.error(t('sidebar_toast.deleteFailed'))
          } else {
            clearPendingSessionMessages(sessionId)
          }
        }
      }),
      ...(
        [
          {
            id: 'session.previous',
            title: t('shortcuts.previousSession', { ns: 'settings' }),
            shortcut: 'Ctrl+↑',
            direction: -1 as const
          },
          {
            id: 'session.next',
            title: t('shortcuts.nextSession', { ns: 'settings' }),
            shortcut: 'Ctrl+↓',
            direction: 1 as const
          }
        ] as const
      ).map((item) =>
        registerWorkbenchAction({
          id: item.id,
          title: item.title,
          keywords: ['navigate', 'switch', 'session'],
          group: t('shortcuts.navigation', { ns: 'settings' }),
          shortcut: item.shortcut,
          enabledWhen: () => {
            const workspaceId = useWorkspaceStore.getState().activeWorkspaceId
            return (
              useChatStore
                .getState()
                .sessions.filter(
                  (session) => (session.workspaceId ?? 'local-personal') === workspaceId
                ).length > 1
            )
          },
          run: () => {
            const store = useChatStore.getState()
            const workspaceId = useWorkspaceStore.getState().activeWorkspaceId
            const sessions = store.sessions
              .filter((session) => (session.workspaceId ?? 'local-personal') === workspaceId)
              .sort((a, b) => {
                if (a.pinned && !b.pinned) return -1
                if (!a.pinned && b.pinned) return 1
                return b.updatedAt - a.updatedAt
              })
            if (sessions.length < 2) return
            const index = sessions.findIndex((session) => session.id === store.activeSessionId)
            const nextIndex = (index + item.direction + sessions.length) % sessions.length
            void openSessionOrFocusDetached(sessions[nextIndex].id)
          }
        })
      ),
      ...(
        [
          {
            id: 'conversation.scroll-top',
            title: t('shortcuts.scrollTop', { ns: 'settings' }),
            key: 'Home',
            shortcut: 'Ctrl+Home'
          },
          {
            id: 'conversation.scroll-bottom',
            title: t('shortcuts.scrollBottom', { ns: 'settings' }),
            key: 'End',
            shortcut: 'Ctrl+End'
          }
        ] as const
      ).map((item) =>
        registerWorkbenchAction({
          id: item.id,
          title: item.title,
          keywords: ['scroll', 'conversation', 'messages'],
          group: t('shortcuts.chatGroup', { ns: 'settings' }),
          shortcut: item.shortcut,
          run: () => {
            const container = document.querySelector('.overflow-y-auto')
            if (container) {
              container.scrollTo({
                top: item.key === 'Home' ? 0 : container.scrollHeight,
                behavior: 'smooth'
              })
            }
          }
        })
      ),
      registerWorkbenchAction({
        id: 'workspace.cycle-right-panel-tab',
        title: t('shortcuts.cycleRightTab', { ns: 'settings' }),
        keywords: ['panel', 'tab', 'cycle', 'right'],
        group: t('shortcuts.navigation', { ns: 'settings' }),
        shortcut: 'Ctrl+Shift+T',
        run: () => {
          const ui = useUIStore.getState()
          if (!ui.rightPanelOpen) {
            ui.setRightPanelOpen(true)
            return
          }
          const tabs = ui.rightPanelTabs
          if (tabs.length === 0) {
            ui.setRightPanelOpen(true)
            return
          }
          const index = tabs.findIndex((tab) => tab.id === ui.rightPanelActiveTabId)
          const next = tabs[((index >= 0 ? index : 0) + 1) % tabs.length]
          if (next) ui.setRightPanelActiveTab(next.id)
        }
      }),
      registerWorkbenchAction({
        id: 'conversation.stop-streaming',
        title: t('shortcuts.stopStreaming', { ns: 'settings' }),
        keywords: ['stop', 'cancel', 'generation'],
        group: t('shortcuts.chatGroup', { ns: 'settings' }),
        shortcut: 'Escape',
        run: stopStreaming
      })
    ]
    return () => disposers.forEach((dispose) => dispose())
  }, [activeSessionId, stopStreaming, t])

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = async (e: KeyboardEvent): Promise<void> => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return
      const target = e.target
      if (target instanceof HTMLElement) {
        const tagName = target.tagName.toLowerCase()
        if (tagName === 'input' || tagName === 'textarea' || target.isContentEditable) {
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
            e.preventDefault()
            runWorkbenchAction('workspace.open-command-palette')
          }
          return
        }
      }
      // Ctrl+Shift+N: New independent chat session
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === 'N' || e.key === 'n')) {
        e.preventDefault()
        runWorkbenchAction('workspace.new-chat')
        return
      }
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        runWorkbenchAction('workspace.open-command-palette')
        return
      }
      // Ctrl+N: New independent chat session
      if ((e.metaKey || e.ctrlKey) && e.key === 'n') {
        e.preventDefault()
        runWorkbenchAction('workspace.new-chat')
      }
      // Custom or default Mod+,: Open settings
      if (
        matchesShortcutEvent(
          e,
          useSettingsStore.getState().customShortcuts?.openSettings ||
            DEFAULT_OPEN_SETTINGS_SHORTCUT
        )
      ) {
        e.preventDefault()
        runWorkbenchAction('workspace.open-settings')
      }
      // Ctrl+B: Toggle left sidebar
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key === 'b') {
        e.preventDefault()
        runWorkbenchAction('workspace.toggle-sidebar')
      }
      // Ctrl+Shift+B: Toggle right panel
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === 'B') {
        e.preventDefault()
        runWorkbenchAction('workspace.toggle-right-panel')
      }
      // Ctrl+L: Clear current conversation
      if ((e.metaKey || e.ctrlKey) && e.key === 'l') {
        e.preventDefault()
        runWorkbenchAction('session.clear-messages')
      }
      // Ctrl+D: Duplicate current session
      if ((e.metaKey || e.ctrlKey) && e.key === 'd') {
        e.preventDefault()
        runWorkbenchAction('session.duplicate')
      }
      // Ctrl+P: Pin/unpin current session
      if ((e.metaKey || e.ctrlKey) && e.key === 'p') {
        e.preventDefault()
        runWorkbenchAction('session.toggle-pin')
      }
      // Ctrl+Up/Down: Navigate between sessions
      if ((e.metaKey || e.ctrlKey) && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault()
        runWorkbenchAction(e.key === 'ArrowDown' ? 'session.next' : 'session.previous')
      }
      // Ctrl+Home/End: Scroll to top/bottom of messages
      if ((e.metaKey || e.ctrlKey) && (e.key === 'Home' || e.key === 'End')) {
        e.preventDefault()
        runWorkbenchAction(
          e.key === 'Home' ? 'conversation.scroll-top' : 'conversation.scroll-bottom'
        )
      }
      // Escape: Stop streaming
      if (e.key === 'Escape' && streamingMessageId) {
        e.preventDefault()
        runWorkbenchAction('conversation.stop-streaming')
      }
      // Ctrl+/: Keyboard shortcuts
      if ((e.metaKey || e.ctrlKey) && e.key === '/') {
        e.preventDefault()
        runWorkbenchAction('workspace.show-shortcuts')
      }
      // Ctrl+Shift+C: Copy conversation as markdown
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === 'C' || e.key === 'c')) {
        e.preventDefault()
        runWorkbenchAction('session.copy-markdown')
        return
      }
      // Ctrl+Shift+A: Toggle auto-approve tools
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === 'A' || e.key === 'a')) {
        e.preventDefault()
        runWorkbenchAction('workspace.toggle-auto-approve')
        return
      }
      // Ctrl+Shift+Delete: Clear all sessions
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === 'Delete') {
        e.preventDefault()
        runWorkbenchAction('workspace.delete-all-sessions')
        return
      }
      // Ctrl+Shift+T: Cycle right panel tab forward
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === 'T' || e.key === 't')) {
        e.preventDefault()
        runWorkbenchAction('workspace.cycle-right-panel-tab')
        return
      }
      // Ctrl+Shift+D: Toggle dark/light theme
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === 'D' || e.key === 'd')) {
        e.preventDefault()
        const current = resolvedTheme
        const next = current === 'dark' ? 'light' : 'dark'
        runWorkbenchAction('workspace.toggle-theme')
        toast.success(`${t('layout.theme')}: ${next}`)
        return
      }
      // Ctrl+Shift+O: Import sessions from JSON backup
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === 'O' || e.key === 'o')) {
        e.preventDefault()
        runWorkbenchAction('workspace.import-sessions')
        return
      }
      // Ctrl+Shift+S: Backup all sessions as JSON
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === 'S' || e.key === 's')) {
        e.preventDefault()
        runWorkbenchAction('workspace.backup-sessions')
        return
      }
      // Ctrl+Shift+E: Export current conversation
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === 'E') {
        e.preventDefault()
        runWorkbenchAction('session.export-markdown')
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [activeSessionId, resolvedTheme, streamingMessageId, t])

  // Ctrl+Tab / Ctrl+Shift+Tab cycle only inside the focused project's open conversations.
  useEffect(() => {
    const handleTabCycle = (event: KeyboardEvent): void => {
      if (!event.ctrlKey || event.metaKey || event.altKey || event.key !== 'Tab') return
      if (useUIStore.getState().activeSurface !== 'workspace') return
      const chat = useChatStore.getState()
      const ui = useUIStore.getState()
      const scopeKey = workspaceLayoutStorageKey(activeWorkspaceId)
      const openedIds = ui.sessionTabsByWorkspace[scopeKey] ?? []
      if (openedIds.length === 0) return
      const sessionById = new Map(
        chat.sessions
          .filter((session) => (session.workspaceId ?? 'local-personal') === activeWorkspaceId)
          .map((session) => [session.id, session])
      )
      const focusedId = focusedSessionId ?? chat.activeSessionId
      const targetSession =
        (focusedId ? sessionById.get(focusedId) : undefined) ??
        (chat.activeProjectId
          ? { id: '', projectId: chat.activeProjectId }
          : { id: '', projectId: null })
      const projectKey = projectKeyOf(targetSession.projectId)
      const visible = getVisibleSessionTabsForProject(openedIds, sessionById, projectKey)
      if (visible.length === 0) return
      event.preventDefault()
      const nextId = cycleSessionInProjectGroup(
        visible,
        focusedSessionId ?? chat.activeSessionId,
        event.shiftKey ? -1 : 1
      )
      if (nextId) void openSessionOrFocusDetached(nextId)
    }
    window.addEventListener('keydown', handleTabCycle)
    return () => window.removeEventListener('keydown', handleTabCycle)
  }, [activeWorkspaceId, focusedSessionId])

  // The main process owns Mod+W and forwards it only for the primary window. Close the
  // focused conversation tab; the last one returns to the same project's empty state.
  useEffect(() => {
    const handleCloseActiveTab = (): void => {
      const ui = useUIStore.getState()
      if (ui.activeSurface !== 'workspace') return
      const chat = useChatStore.getState()
      const closingId = focusedSessionId ?? chat.activeSessionId
      if (!closingId) return
      const scopeKey = workspaceLayoutStorageKey(activeWorkspaceId)
      const openedIds = ui.sessionTabsByWorkspace[scopeKey] ?? []
      const sessionById = new Map(
        chat.sessions
          .filter((session) => (session.workspaceId ?? 'local-personal') === activeWorkspaceId)
          .map((session) => [session.id, session])
      )
      const closingSession = sessionById.get(closingId)
      const projectKey = projectKeyOf(closingSession?.projectId ?? chat.activeProjectId)
      const { nextActiveSessionId } = closeSessionInProjectGroup(
        openedIds,
        sessionById,
        projectKey,
        closingId,
        closingId
      )
      ui.closeWorkspaceSessionTab(activeWorkspaceId, closingId, closingId)
      if (nextActiveSessionId && sessionById.has(nextActiveSessionId)) {
        void openSessionOrFocusDetached(nextActiveSessionId)
        return
      }
      chat.setActiveSession(null)
      chat.setActiveProject(projectKey === 'unfiled' ? null : projectKey.slice('project:'.length))
      if (projectKey === 'unfiled') ui.navigateToHome()
      else ui.navigateToProject()
    }
    window.addEventListener('ola:close-active-tab', handleCloseActiveTab)
    return () => window.removeEventListener('ola:close-active-tab', handleCloseActiveTab)
  }, [activeWorkspaceId, focusedSessionId])

  const hasSplitPane = Boolean(splitSession && splitSession.id !== activeSessionId)
  const projection = useMemo(
    () =>
      project({
        width: shellWidth,
        left: leftSidebarWidth,
        right: rightPanelWidth,
        split: hasSplitPane,
        leftOpen: leftSidebarOpen,
        rightOpen: rightPanelOpen
      }),
    [shellWidth, leftSidebarWidth, rightPanelWidth, hasSplitPane, leftSidebarOpen, rightPanelOpen]
  )
  const activeDrawer = resolveActiveDrawer(drawer, projection)

  const openDrawer = useCallback((side: Exclude<DrawerSide, null>) => {
    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      drawerReturnFocusRef.current = document.activeElement
    }
    setDrawer(side)
  }, [])

  const closeDrawer = useCallback(() => {
    setDrawer(null)
    const trigger = drawerReturnFocusRef.current
    drawerReturnFocusRef.current = null
    if (trigger && trigger.isConnected) {
      queueMicrotask(() => trigger.focus())
    }
  }, [])

  useEffect(() => {
    if (drawer !== null && activeDrawer === null) {
      setDrawer(null)
    }
  }, [activeDrawer, drawer])

  useEffect(() => {
    if (!hasSplitPane && focusedSplitPane !== 'primary') {
      setFocusedSplitPane('primary')
    }
  }, [focusedSplitPane, hasSplitPane])

  useEffect(() => {
    if (!activeDrawer) return
    const handleEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      event.preventDefault()
      closeDrawer()
    }
    window.addEventListener('keydown', handleEscape)
    return () => window.removeEventListener('keydown', handleEscape)
  }, [activeDrawer, closeDrawer])

  const showEmbeddedSidebar = !usagePageOpen && !petStudioPageOpen && projection.left === 'inline'
  const showLeftDrawer =
    !usagePageOpen && !petStudioPageOpen && projection.left === 'drawer' && activeDrawer === 'left'
  const { showPrimary: showPrimarySplitPane, showSecondary: showSecondarySplitPane } =
    resolveVisibleSplitPane(projection.onePaneVisible, focusedSplitPane)

  const handleToggleSidebar = useCallback(() => {
    if (!leftSidebarOpen) {
      setLeftSidebarOpen(true)
      const projectedIfOpen = project({
        width: shellWidth,
        left: leftSidebarWidth,
        right: rightPanelWidth,
        split: hasSplitPane,
        leftOpen: true,
        rightOpen: rightPanelOpen
      })
      if (projectedIfOpen.left === 'drawer') openDrawer('left')
      return
    }
    if (projection.left === 'drawer') {
      if (activeDrawer === 'left') closeDrawer()
      else openDrawer('left')
      return
    }
    setLeftSidebarOpen(false)
  }, [
    activeDrawer,
    closeDrawer,
    hasSplitPane,
    leftSidebarOpen,
    leftSidebarWidth,
    openDrawer,
    projection.left,
    rightPanelOpen,
    rightPanelWidth,
    setLeftSidebarOpen,
    shellWidth
  ])

  const handleToggleRightPanel = useCallback(() => {
    if (!rightPanelOpen) {
      setRightPanelOpen(true)
      const projectedIfOpen = project({
        width: shellWidth,
        left: leftSidebarWidth,
        right: rightPanelWidth,
        split: hasSplitPane,
        leftOpen: leftSidebarOpen,
        rightOpen: true
      })
      if (projectedIfOpen.right === 'drawer') openDrawer('right')
      return
    }
    if (projection.right === 'drawer') {
      if (activeDrawer === 'right') closeDrawer()
      else openDrawer('right')
      return
    }
    setRightPanelOpen(false)
  }, [
    activeDrawer,
    closeDrawer,
    hasSplitPane,
    leftSidebarOpen,
    leftSidebarWidth,
    openDrawer,
    projection.right,
    rightPanelOpen,
    rightPanelWidth,
    setRightPanelOpen,
    shellWidth
  ])

  const handleOpenFiles = useCallback(() => {
    const filesVisible =
      rightPanelOpen &&
      rightPanelActiveTabId === 'files' &&
      (projection.right === 'inline' || activeDrawer === 'right')
    if (filesVisible) {
      if (projection.right === 'drawer') closeDrawer()
      else setRightPanelOpen(false)
      return
    }
    ensureFilesTab()
    const projectedIfOpen = project({
      width: shellWidth,
      left: leftSidebarWidth,
      right: rightPanelWidth,
      split: hasSplitPane,
      leftOpen: leftSidebarOpen,
      rightOpen: true
    })
    if (projectedIfOpen.right === 'drawer') openDrawer('right')
  }, [
    activeDrawer,
    closeDrawer,
    ensureFilesTab,
    hasSplitPane,
    leftSidebarOpen,
    leftSidebarWidth,
    openDrawer,
    projection.right,
    rightPanelActiveTabId,
    rightPanelOpen,
    rightPanelWidth,
    setRightPanelOpen,
    shellWidth
  ])

  const mainContent = accountAuthPageOpen ? (
    <div className="h-screen overflow-hidden bg-background">
      <PageTransition
        key="account-auth-page-shell"
        className="h-full min-h-0 w-full overflow-hidden"
      >
        <Suspense
          fallback={
            <LazyPageFallback
              label={t('surfaceState.pages.account', { defaultValue: 'Account' })}
            />
          }
        >
          <AccountAuthPage />
        </Suspense>
      </PageTransition>
    </div>
  ) : usagePageOpen ? (
    <div className="h-screen overflow-hidden bg-background">
      <PageTransition key="usage-page-shell" className="h-full min-h-0 w-full overflow-hidden">
        <Suspense
          fallback={
            <LazyPageFallback
              label={t('surfaceState.pages.usage', { defaultValue: 'Usage & Analytics' })}
            />
          }
        >
          <UsagePage />
        </Suspense>
      </PageTransition>
    </div>
  ) : petStudioPageOpen ? (
    <div className="h-screen overflow-hidden bg-background">
      <PageTransition key="pet-studio-page-shell" className="h-full min-h-0 w-full overflow-hidden">
        <Suspense
          fallback={
            <LazyPageFallback
              label={t('surfaceState.pages.petStudio', { defaultValue: 'Pet Studio' })}
            />
          }
        >
          <PetStudioPage />
        </Suspense>
      </PageTransition>
    </div>
  ) : (
    <div
      ref={shellRef}
      data-workbench-shell="main"
      className="relative flex h-screen min-h-0 min-w-0 overflow-hidden bg-(--workbench-ground) text-(--workbench-fg)"
    >
      <AnimatePresence initial={false}>
        {showEmbeddedSidebar && (
          <PanelTransition side="left" disabled={false} className="z-10 h-full shrink-0">
            <WorkspaceSidebar placement="inline" />
          </PanelTransition>
        )}
      </AnimatePresence>

      {showLeftDrawer ? (
        <>
          <div
            aria-hidden="true"
            className="fixed inset-0 z-40 bg-black/25"
            onClick={closeDrawer}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t('sidebar.workspaceNavigation', { defaultValue: 'Workspace navigation' })}
            className="fixed inset-y-2 left-2 z-50 flex"
          >
            <WorkspaceSidebar placement="drawer" onCloseDrawer={closeDrawer} />
          </div>
        </>
      ) : null}

      <div
        className={`flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-(--workbench-canvas) ${
          showEmbeddedSidebar ? 'border-l border-(--workbench-divider)' : ''
        }`}
      >
        <TitleBar
          updateInfo={updateInfo}
          onOpenUpdateDialog={onOpenUpdateDialog}
          title={contentHeader.title}
          subtitle={contentHeader.subtitle}
          tooltip={contentHeader.tooltip}
          showSidebarToggle={!showEmbeddedSidebar}
          insetForMacTrafficLights={!showEmbeddedSidebar}
          sidebarExpanded={showEmbeddedSidebar || showLeftDrawer}
          onToggleSidebar={handleToggleSidebar}
          rightPanelExpanded={
            projection.right === 'inline' ? rightPanelOpen : activeDrawer === 'right'
          }
          onToggleRightPanel={handleToggleRightPanel}
          onOpenFiles={handleOpenFiles}
          focusedSessionId={focusedSessionId}
        />

        {activeSurface === 'workspace' && <SessionTabStrip focusedSessionId={focusedSessionId} />}

        <div className="flex min-h-0 flex-1 overflow-hidden">
          <AnimatePresence mode="wait">
            {tasksPageOpen ? (
              <PageTransition
                key="tasks-page"
                className="flex-1 min-w-0 bg-background overflow-hidden"
              >
                <Suspense
                  fallback={
                    <LazyPageFallback label={t('navRail.tasks', { defaultValue: 'Tasks' })} />
                  }
                >
                  <TasksPage />
                </Suspense>
              </PageTransition>
            ) : resourcesPageOpen ? (
              <PageTransition
                key="resources-page"
                className="flex-1 min-w-0 bg-background overflow-hidden"
              >
                <Suspense
                  fallback={
                    <LazyPageFallback
                      label={t('navRail.resources', { defaultValue: 'Resources' })}
                    />
                  }
                >
                  <ResourcesPage />
                </Suspense>
              </PageTransition>
            ) : skillsPageOpen ? (
              <PageTransition
                key="skills-page"
                className="flex-1 min-w-0 bg-background overflow-hidden"
              >
                <Suspense
                  fallback={
                    <LazyPageFallback label={t('navRail.skills', { defaultValue: 'Skills' })} />
                  }
                >
                  <SkillsPage />
                </Suspense>
              </PageTransition>
            ) : soulsPageOpen ? (
              <PageTransition
                key="souls-page"
                className="flex-1 min-w-0 bg-background overflow-hidden"
              >
                <Suspense
                  fallback={
                    <LazyPageFallback label={t('navRail.souls', { defaultValue: 'SOUL' })} />
                  }
                >
                  <SoulsPage />
                </Suspense>
              </PageTransition>
            ) : drawPageOpen ? (
              <PageTransition
                key="draw-page"
                className="flex-1 min-w-0 bg-background overflow-hidden"
              >
                <Suspense
                  fallback={
                    <LazyPageFallback label={t('navRail.draw', { defaultValue: 'Draw' })} />
                  }
                >
                  <DrawPage />
                </Suspense>
              </PageTransition>
            ) : translatePageOpen ? (
              <PageTransition
                key="translate-page"
                className="flex-1 min-w-0 bg-background overflow-hidden"
              >
                <Suspense
                  fallback={
                    <LazyPageFallback
                      label={t('navRail.translate', { defaultValue: 'Translate' })}
                    />
                  }
                >
                  <TranslatePage />
                </Suspense>
              </PageTransition>
            ) : ziweiPageOpen ? (
              <PageTransition
                key="ziwei-page"
                className="flex-1 min-w-0 bg-background overflow-hidden"
              >
                <Suspense
                  fallback={
                    <LazyPageFallback
                      label={t('sidebar.ziweiFortune', { defaultValue: 'Ziwei Fortune' })}
                    />
                  }
                >
                  <ZiweiFortunePage />
                </Suspense>
              </PageTransition>
            ) : chatView === 'home' || chatView === 'project' ? (
              <PageTransition
                key="workspace-home"
                className="flex flex-1 min-w-0 flex-col overflow-hidden"
              >
                <Suspense
                  fallback={
                    <LazyPageFallback label={t('sidebar.newChat', { defaultValue: 'Home' })} />
                  }
                >
                  <WorkspaceHome />
                </Suspense>
              </PageTransition>
            ) : chatView === 'archive' || chatView === 'channels' ? (
              <PageTransition
                key={chatView === 'channels' ? 'project-channels' : 'project-archive'}
                className="flex flex-1 min-w-0 flex-col overflow-hidden"
              >
                <Suspense
                  fallback={
                    <LazyPageFallback
                      label={t('sidebar.projectArchive', { defaultValue: 'Project archive' })}
                    />
                  }
                >
                  <ProjectArchivePage />
                </Suspense>
              </PageTransition>
            ) : chatView === 'git' ? (
              <PageTransition
                key={`project-git-${activeProjectId ?? 'unfiled'}`}
                className="flex flex-1 min-w-0 flex-col overflow-hidden"
              >
                <Suspense
                  fallback={
                    <LazyPageFallback label={t('sidebar.projectGit', { defaultValue: 'Git' })} />
                  }
                >
                  <GitPage />
                </Suspense>
              </PageTransition>
            ) : (
              <PageTransition
                key="main-layout"
                className="flex flex-1 min-w-0 flex-col overflow-hidden"
              >
                <ErrorBoundary
                  renderFallback={(error, reset) => (
                    <SurfaceStateView
                      state={{
                        kind: 'error',
                        title: t('layout.somethingWentWrong', {
                          defaultValue: 'Something went wrong'
                        }),
                        detail:
                          error?.message ||
                          t('layout.unexpectedError', {
                            defaultValue: 'An unexpected error occurred.'
                          }),
                        retry: reset,
                        retryLabel: t('layout.tryAgain', { defaultValue: 'Try again' })
                      }}
                    />
                  )}
                >
                  <div className="flex flex-1 overflow-hidden">
                    <div
                      className="relative flex min-w-0 flex-1 flex-col overflow-hidden"
                      onDragOver={(event) => {
                        if (event.dataTransfer.types.includes('text/session-tab')) {
                          event.preventDefault()
                          event.dataTransfer.dropEffect = 'copy'
                        }
                      }}
                      onDrop={(event) => {
                        const sessionId = event.dataTransfer.getData('text/session-tab')
                        if (!sessionId) return
                        event.preventDefault()
                        if (activeWorkspaceSessions.has(sessionId)) {
                          openWorkspaceSplit(activeWorkspaceId, sessionId, activeSessionId)
                        }
                      }}
                    >
                      {hasSplitPane && projection.onePaneVisible ? (
                        <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-(--workbench-divider) bg-(--workbench-shell) px-3 text-xs">
                          <div className="flex min-w-0 items-center gap-1">
                            <button
                              type="button"
                              aria-pressed={focusedSplitPane === 'primary'}
                              onClick={() => setFocusedSplitPane('primary')}
                              className={`max-w-44 truncate rounded-[6px] px-2.5 py-1 font-medium transition-colors ${
                                focusedSplitPane === 'primary'
                                  ? 'bg-(--desk-selected) text-(--desk-on-selected)'
                                  : 'text-(--desk-muted) hover:bg-(--desk-hover) hover:text-(--desk-ink)'
                              }`}
                            >
                              {activeSessionTitle ??
                                t('sidebar.newChat', { defaultValue: 'New chat' })}
                            </button>
                            <button
                              type="button"
                              aria-pressed={focusedSplitPane === 'secondary'}
                              onClick={() => setFocusedSplitPane('secondary')}
                              className={`max-w-44 truncate rounded-[6px] px-2.5 py-1 font-medium transition-colors ${
                                focusedSplitPane === 'secondary'
                                  ? 'bg-(--desk-selected) text-(--desk-on-selected)'
                                  : 'text-(--desk-muted) hover:bg-(--desk-hover) hover:text-(--desk-ink)'
                              }`}
                            >
                              {splitSession?.title ??
                                t('sidebar.newChat', { defaultValue: 'New chat' })}
                            </button>
                          </div>
                          <button
                            type="button"
                            aria-label={t('layout.closeSplitConversation', {
                              defaultValue: 'Close split conversation'
                            })}
                            onClick={() => closeWorkspaceSplit(activeWorkspaceId)}
                            className="inline-flex size-6 items-center justify-center rounded-[6px] text-(--desk-muted) hover:bg-(--desk-hover) hover:text-(--desk-ink)"
                          >
                            <X className="size-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      ) : null}
                      <div className="relative flex min-h-0 flex-1 overflow-hidden">
                        {/* A single window lets the header and the active tab name the session, so the
                            pane drops its duplicate title. Split view has two conversations in one
                            window, so each pane keeps its own light title. */}
                        <div
                          ref={(el) => {
                            if (el) el.inert = !showPrimarySplitPane
                          }}
                          aria-hidden={!showPrimarySplitPane ? true : undefined}
                          onPointerDownCapture={() => {
                            if (hasSplitPane) setFocusedSplitPane('primary')
                          }}
                          onFocusCapture={() => {
                            if (hasSplitPane) setFocusedSplitPane('primary')
                          }}
                          className={
                            showPrimarySplitPane
                              ? `flex min-w-0 flex-1 overflow-hidden transition-colors duration-[120ms] ${
                                  hasSplitPane && focusedSplitPane === 'primary'
                                    ? 'workbench-pane-focused'
                                    : ''
                                }`
                              : 'pointer-events-none absolute inset-0 -z-10 flex overflow-hidden opacity-0'
                          }
                        >
                          <Suspense
                            fallback={
                              <LazyPageFallback
                                label={t('sidebar.newChat', { defaultValue: 'Conversation' })}
                              />
                            }
                          >
                            <SessionConversationPane
                              windowHeaderOwnsTitle={
                                !splitSession || splitSession.id === activeSessionId
                              }
                            />
                          </Suspense>
                        </div>
                        {hasSplitPane && splitSession ? (
                          <>
                            {!projection.onePaneVisible ? (
                              <div
                                role="separator"
                                aria-label={t('layout.splitConversation', {
                                  defaultValue: 'Split conversation'
                                })}
                                className="w-px shrink-0 bg-border/70"
                              />
                            ) : null}
                            <div
                              ref={(el) => {
                                if (el) el.inert = !showSecondarySplitPane
                              }}
                              aria-hidden={!showSecondarySplitPane ? true : undefined}
                              onPointerDownCapture={() => setFocusedSplitPane('secondary')}
                              onFocusCapture={() => setFocusedSplitPane('secondary')}
                              className={
                                showSecondarySplitPane
                                  ? `relative flex min-w-0 flex-1 overflow-hidden transition-colors duration-[120ms] ${
                                      focusedSplitPane === 'secondary'
                                        ? 'workbench-pane-focused'
                                        : ''
                                    }`
                                  : 'pointer-events-none absolute inset-0 -z-10 flex overflow-hidden opacity-0'
                              }
                            >
                              <Suspense
                                fallback={
                                  <LazyPageFallback
                                    label={t('sidebar.newChat', { defaultValue: 'Conversation' })}
                                  />
                                }
                              >
                                <SessionConversationPane
                                  sessionId={splitSession.id}
                                  allowOpenInNewWindow
                                />
                              </Suspense>
                              {/* Sits left of the pane's own "…" menu instead of on top of it. */}
                              {!projection.onePaneVisible ? (
                                <button
                                  type="button"
                                  aria-label={t('layout.closeSplitConversation', {
                                    defaultValue: 'Close split conversation'
                                  })}
                                  title={t('layout.closeSplitConversation', {
                                    defaultValue: 'Close split conversation'
                                  })}
                                  onClick={() => closeWorkspaceSplit(activeWorkspaceId)}
                                  className="absolute right-12 top-3 z-10 rounded-md border border-border/60 bg-background/90 p-1 text-muted-foreground shadow-sm backdrop-blur transition-colors hover:text-foreground"
                                >
                                  <X className="size-3.5" aria-hidden="true" />
                                </button>
                              ) : null}
                            </div>
                          </>
                        ) : null}
                      </div>
                    </div>
                    {rightPanelOpen || activeDrawer === 'right' ? (
                      <Suspense fallback={null}>
                        <RightPanel
                          placement={projection.right}
                          drawerOpen={activeDrawer === 'right'}
                          onCloseDrawer={closeDrawer}
                        />
                      </Suspense>
                    ) : null}
                  </div>
                </ErrorBoundary>
              </PageTransition>
            )}
          </AnimatePresence>
        </div>
      </div>
    </div>
  )

  const isConversationPaneVisible =
    !accountAuthPageOpen &&
    !settingsPageOpen &&
    !usagePageOpen &&
    !petStudioPageOpen &&
    !tasksPageOpen &&
    !resourcesPageOpen &&
    !skillsPageOpen &&
    !soulsPageOpen &&
    !drawPageOpen &&
    !translatePageOpen &&
    !ziweiPageOpen &&
    chatView !== 'home' &&
    chatView !== 'project' &&
    chatView !== 'archive' &&
    chatView !== 'channels' &&
    chatView !== 'git' &&
    Boolean(activeSessionId)

  const modalFallbackApproval =
    pendingApproval &&
    (!isConversationPaneVisible ||
      (pendingApproval.sessionId &&
        pendingApproval.sessionId !== activeSessionId &&
        pendingApproval.sessionId !== splitSession?.id))
      ? pendingApproval
      : null

  return (
    <TooltipProvider delayDuration={0}>
      {mainContent}

      <Dialog
        open={subAgentExecutionDetailOpen}
        onOpenChange={(open) => {
          if (!open) closeSubAgentExecutionDetail()
        }}
      >
        <DialogContent
          showCloseButton={false}
          className="h-[calc(100vh-2rem)] w-[calc(100vw-2rem)] max-w-[1400px] overflow-hidden p-0 sm:max-w-[1400px]"
        >
          <DialogHeader className="sr-only">
            <DialogTitle>
              {t('subAgentsPanel.executionDetailTitle', { defaultValue: 'Execution details' })}
            </DialogTitle>
          </DialogHeader>
          {subAgentExecutionDetailOpen ? (
            <Suspense fallback={null}>
              <SubAgentExecutionDetail
                toolUseId={subAgentExecutionDetailToolUseId}
                inlineText={subAgentExecutionDetailInlineText ?? undefined}
                onClose={closeSubAgentExecutionDetail}
              />
            </Suspense>
          ) : null}
        </DialogContent>
      </Dialog>

      {commandPaletteOpen ? (
        <Suspense fallback={null}>
          <CommandPalette />
        </Suspense>
      ) : null}
      {shortcutsOpen ? (
        <Suspense fallback={null}>
          <KeyboardShortcutsDialog />
        </Suspense>
      ) : null}
      <Suspense fallback={null}>
        <RemoteControlHost />
        <RemoteMeshTaskInbox />
        <OlaAIModal />
      </Suspense>
      {extensionWorkbenchViewOpen ? (
        <Suspense fallback={null}>
          <ExtensionWorkbenchViewDialog />
        </Suspense>
      ) : null}
      {conversationGuideOpen ? (
        <Suspense fallback={null}>
          <ConversationGuideDialog
            open={conversationGuideOpen}
            onOpenChange={setConversationGuideOpen}
          />
        </Suspense>
      ) : null}
      {settingsPageOpen ? (
        <Suspense fallback={null}>
          <SettingsPage />
        </Suspense>
      ) : null}
      {modalFallbackApproval ? (
        <Suspense fallback={null}>
          <PermissionDialog
            toolCall={modalFallbackApproval}
            onAllow={() => resolveApproval(modalFallbackApproval.id, true)}
            onDeny={() => resolveApproval(modalFallbackApproval.id, false)}
          />
        </Suspense>
      ) : null}
    </TooltipProvider>
  )
}
