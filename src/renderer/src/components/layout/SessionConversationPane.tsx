import { useCallback, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect } from 'react'
import {
  Check,
  ClipboardCopy,
  Eraser,
  ExternalLink,
  ImageDown,
  FileOutput,
  Loader2,
  Maximize2,
  MoreHorizontal,
  Minimize2,
  Pencil,
  Trash2
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { Button } from '@renderer/components/ui/button'
import { confirm } from '@renderer/components/ui/confirm-dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@renderer/components/ui/dropdown-menu'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@renderer/components/ui/dialog'
import { Input } from '@renderer/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { MessageList } from '@renderer/components/chat/MessageList'
import { ActivityCapsule } from '@renderer/components/chat/ActivityCapsule'
import { ContextCompressionPreviewDialog } from '@renderer/components/chat/ContextCompressionPreviewDialog'
import { ImageEditDialog } from '@renderer/components/chat/ImageEditDialog'
import { InputArea } from '@renderer/components/chat/InputArea'
import { InteractionPanel } from '@renderer/components/chat/InteractionPanel'
import { RunCue } from '@renderer/components/chat/RunCue'
import { ResumeAction } from '@renderer/components/chat/ResumeAction'
import { LOCAL_PERSONAL_WORKSPACE_ID } from '@renderer/lib/workspace-context'
import { ConversationModeMenu } from '@renderer/components/chat/ConversationModeMenu'
import { GoalFooterPill } from '@renderer/components/goal/GoalSessionControls'
import {
  SessionStatusRow,
  type SessionEnvironmentKind
} from '@renderer/components/chat/SessionStatusRow'
import { ProjectTerminalDock } from '@renderer/components/terminal/ProjectTerminalDock'
import { WorkingFolderSelectorDialog } from '@renderer/components/chat/WorkingFolderSelectorDialog'
import { getProjectTerminalDockLayout } from '@renderer/lib/workbench/project-terminal-dock-layout'
import { useSessionUsageSummary } from '@renderer/lib/session-usage'
import { RuntimeStatusPanel } from './RuntimeStatusPanel'
import {
  abortSession,
  clearPendingSessionMessages,
  type ContextCompressionPreview,
  useChatActions
} from '@renderer/hooks/use-chat-actions'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { IPC } from '@renderer/lib/ipc/channels'
import { openDetachedSessionWindow } from '@renderer/lib/session-window'
import {
  exportSessionMarkdownFromDb,
  exportSessionResultReportFromDb
} from '@renderer/lib/utils/export-chat'
import { copySessionAsImageToClipboard } from '@renderer/lib/utils/export-session-image'
import { writeTextToClipboard } from '@renderer/lib/utils/clipboard'
import { cn } from '@renderer/lib/utils'
import { selectSessionPendingApproval } from '@renderer/lib/agent/session-scoped-agent-state'
import {
  isPlanAwaitingDecision,
  makeSessionModeKey,
  mapConversationModeToSendParams,
  resolveAcpAvailability,
  resolveEffectiveConversationMode,
  type ConversationMode
} from '@renderer/lib/conversation-mode'
import { isTsRuntimeAvailable } from '@renderer/lib/ipc/ts-runtime-bridge'
import { useAgentStore } from '@renderer/stores/agent-store'
import { normalizeSessionMode, useChatStore } from '@renderer/stores/chat-store'
import { useGoalStore } from '@renderer/stores/goal-store'
import { usePlanStore } from '@renderer/stores/plan-store'
import { useSettingsStore } from '@renderer/stores/settings-store'
import { useSshStore } from '@renderer/stores/ssh-store'
import { useUIStore } from '@renderer/stores/ui-store'
import { useWorkspaceStore } from '@renderer/stores/workspace-store'
import { useMotionProfile } from '@renderer/hooks/use-motion-level'
import { toast } from 'sonner'

interface SessionConversationPaneProps {
  sessionId?: string | null
  allowOpenInNewWindow?: boolean
  windowHeaderOwnsTitle?: boolean
}

const TERMINAL_DOCK_TRANSITION = {
  duration: 0.24,
  ease: [0.22, 1, 0.36, 1] as const
}

export function SessionConversationPane({
  sessionId,
  allowOpenInNewWindow = true,
  windowHeaderOwnsTitle = false
}: SessionConversationPaneProps): React.JSX.Element {
  const { t } = useTranslation('layout')
  const { t: tChat } = useTranslation('chat')
  const renameSessionLabel = t('sidebar.renameSession', { defaultValue: 'Rename session' }).replace(
    /[:：]\s*$/,
    ''
  )
  const clearConversationLabel = t('layout.clearConversation', {
    defaultValue: 'Clear conversation'
  })
  const resolvedSessionId = useChatStore((state) => sessionId ?? state.activeSessionId)
  const sessionView = useChatStore(
    useShallow((state) => {
      const targetSessionId = sessionId ?? state.activeSessionId
      const currentSession = targetSessionId
        ? state.sessions.find((item) => item.id === targetSessionId)
        : undefined
      const currentProject = currentSession?.projectId
        ? state.projects.find((item) => item.id === currentSession.projectId)
        : undefined

      return {
        sessionId: targetSessionId,
        workspaceId: currentSession?.workspaceId ?? LOCAL_PERSONAL_WORKSPACE_ID,
        title: currentSession?.title ?? null,
        projectId: currentSession?.projectId ?? null,
        projectName: currentProject?.name ?? null,
        workingFolder: currentSession?.workingFolder ?? currentProject?.workingFolder,
        sshConnectionId: currentSession?.sshConnectionId ?? currentProject?.sshConnectionId ?? null,
        messageCount: currentSession?.messageCount ?? 0,
        scenarioPolicy: currentSession?.scenarioPolicy ?? null
      }
    })
  )
  const streamingMessageId = useChatStore((state) =>
    resolvedSessionId ? (state.streamingMessages[resolvedSessionId] ?? null) : null
  )
  const terminalDockOpen = useUIStore((state) =>
    sessionView.projectId
      ? Boolean(state.bottomTerminalDockOpenByProjectId[sessionView.projectId])
      : false
  )
  const preferredTerminalDockArea = useUIStore((state) =>
    sessionView.projectId
      ? (state.terminalDockAreaByProjectId[sessionView.projectId] ?? 'bottom')
      : 'bottom'
  )
  const conversationPanelFullWidth = useUIStore((state) => state.conversationPanelFullWidth)
  const setConversationPanelFullWidth = useUIStore((state) => state.setConversationPanelFullWidth)
  // The dock animates height and offset, so it only takes the animated branch when
  // transforms are allowed; `reduced` and `off` mount it directly instead.
  const motionProfile = useMotionProfile()
  const isStreaming = Boolean(streamingMessageId)
  const {
    sendMessage,
    stopStreaming,
    continueLastToolExecution,
    retryLastMessage,
    editAndResend,
    deleteMessage,
    manualCompressContext,
    previewContextCompressionAt,
    applyContextCompressionPreview
  } = useChatActions()
  const updateSessionTitle = useChatStore((state) => state.updateSessionTitle)
  const clearSessionMessages = useChatStore((state) => state.clearSessionMessages)
  const deleteSession = useChatStore((state) => state.deleteSession)
  const paneRef = useRef<HTMLDivElement | null>(null)
  const [terminalLayoutWidth, setTerminalLayoutWidth] = useState(0)
  const [copiedAll, setCopiedAll] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [folderDialogOpen, setFolderDialogOpen] = useState(false)
  const [compressionPreviewOpen, setCompressionPreviewOpen] = useState(false)
  const [compressionPreviewLoading, setCompressionPreviewLoading] = useState(false)
  const [compressionPreviewApplying, setCompressionPreviewApplying] = useState(false)
  const [compressionPreview, setCompressionPreview] = useState<ContextCompressionPreview | null>(
    null
  )
  const compressionPreviewRequestRef = useRef(0)
  const compressionPreviewPendingRef = useRef(false)
  const compressionApplyPendingRef = useRef(false)
  const [renameDialogOpen, setRenameDialogOpen] = useState(false)
  const [renameValue, setRenameValue] = useState('')
  const [pathExpanded, setPathExpanded] = useState(false)
  const [pathCopied, setPathCopied] = useState(false)
  const sessionMode = useChatStore((state) => {
    const session = state.sessions.find((item) => item.id === resolvedSessionId)
    return normalizeSessionMode(session?.mode)
  })
  const sessionWorkspaceId = useChatStore(
    (state) => state.sessions.find((item) => item.id === resolvedSessionId)?.workspaceId ?? null
  )
  const activeWorkspaceId = useWorkspaceStore((state) => state.activeWorkspaceId)
  // The alias is resolved inside the loaded connection set; a raw id, host or credential
  // never reaches the status row.
  const sshAlias = useSshStore((state) =>
    sessionView.sshConnectionId
      ? (state.connections.find((item) => item.id === sessionView.sshConnectionId)?.name ?? null)
      : null
  )
  const planActive = useUIStore((state) =>
    Boolean(state.planModesBySession[resolvedSessionId ?? ''])
  )
  const goalActive = useGoalStore(
    (state) => state.goalsBySession[resolvedSessionId ?? '']?.status === 'active'
  )
  const sessionUsage = useSessionUsageSummary({
    workspaceId: sessionWorkspaceId ?? activeWorkspaceId,
    sessionId: resolvedSessionId
  })
  const environmentKind: SessionEnvironmentKind = sessionView.sshConnectionId
    ? 'ssh'
    : sessionView.workingFolder
      ? sessionView.projectId
        ? 'local'
        : 'default'
      : 'unbound'
  const environmentLabel = sessionView.sshConnectionId
    ? (sshAlias ?? tChat('sessionStatus.ssh'))
    : sessionView.workingFolder
      ? sessionView.projectId
        ? tChat('sessionStatus.local')
        : tChat('sessionStatus.defaultSpace')
      : tChat('sessionStatus.unbound')
  const [tsRuntimeAvailable, setTsRuntimeAvailable] = useState(true)
  useEffect(() => {
    let cancelled = false
    void isTsRuntimeAvailable()
      .then((available) => {
        if (!cancelled) setTsRuntimeAvailable(available)
      })
      .catch(() => {
        if (!cancelled) setTsRuntimeAvailable(false)
      })
    return () => {
      cancelled = true
    }
  }, [])
  const acpAvailability = useMemo(
    () =>
      resolveAcpAvailability({
        scenarioPolicy: sessionView.scenarioPolicy,
        tsRuntimeAvailable
      }),
    [sessionView.scenarioPolicy, tsRuntimeAvailable]
  )
  const acpAvailable = acpAvailability.available
  const acpUnavailableReason =
    acpAvailability.reason === 'runtime-unavailable'
      ? tChat('conversationMode.acp.unavailableRuntime', {
          defaultValue: 'TS Runtime is unavailable; ACP delegation cannot be enabled'
        })
      : acpAvailability.reason === 'scenario-policy'
        ? tChat('conversationMode.acp.unavailableScenario', {
            defaultValue: 'The active scenario policy disables sub-agent delegation'
          })
        : tChat('conversationMode.acp.unavailable', {
            defaultValue: 'Delegation is unavailable in this session'
          })
  const modeLabel =
    sessionMode === 'clarify'
      ? tChat('sessionStatus.modeClarify')
      : sessionMode === 'execute'
        ? tChat('sessionStatus.modeExecute')
        : tChat('sessionStatus.modeChat')
  const effectiveWorkspaceId = sessionWorkspaceId ?? activeWorkspaceId
  const sessionTaskProfile = useChatStore(
    (state) => state.sessions.find((item) => item.id === resolvedSessionId)?.taskProfile
  )
  const sessionModeOverride = useUIStore((state) =>
    resolvedSessionId
      ? state.conversationModeBySession[makeSessionModeKey(effectiveWorkspaceId, resolvedSessionId)]
      : undefined
  )
  const defaultConversationMode = useSettingsStore((state) => state.defaultConversationMode)
  const legacyDefaultProfile = useSettingsStore((state) => state.defaultTaskProfile)
  const hasPendingApproval = useAgentStore((state) =>
    resolvedSessionId
      ? selectSessionPendingApproval(state, resolvedSessionId).pendingApprovalCount > 0
      : false
  )
  const resolvedConversationMode = useMemo(
    () =>
      resolveEffectiveConversationMode({
        workspaceId: effectiveWorkspaceId,
        sessionId: resolvedSessionId,
        isRunning: isStreaming,
        runningSnapshotMode: undefined,
        hasActivePlanOrApproval: planActive,
        sessionAppMode: sessionMode,
        sessionTaskProfile,
        sessionEnablePlanMode: planActive,
        prefs: {
          defaultConversationMode,
          nextBySession:
            resolvedSessionId && sessionModeOverride
              ? {
                  [makeSessionModeKey(effectiveWorkspaceId, resolvedSessionId)]: sessionModeOverride
                }
              : {}
        },
        legacyDefaultProfile
      }),
    [
      defaultConversationMode,
      effectiveWorkspaceId,
      isStreaming,
      legacyDefaultProfile,
      planActive,
      resolvedSessionId,
      sessionMode,
      sessionModeOverride,
      sessionTaskProfile
    ]
  )
  const handleConversationModeChange = useCallback(
    (nextMode: ConversationMode): void => {
      if (!resolvedSessionId || isStreaming || hasPendingApproval) return
      const planStatus = usePlanStore.getState().plansBySession[resolvedSessionId]?.status
      if (nextMode !== 'plan' && isPlanAwaitingDecision(planStatus)) {
        toast.error(t('commandPalette.modeActivePlan'))
        return
      }
      const params = mapConversationModeToSendParams(nextMode)
      if (nextMode === 'acp' && !acpAvailable) {
        toast.error(acpUnavailableReason)
        return
      }
      if (params.enablePlanMode && !sessionView.workingFolder) {
        toast.error(
          tChat('input.planModeUnavailable', {
            defaultValue: 'Plan Mode needs a project working folder.'
          })
        )
        return
      }
      const ui = useUIStore.getState()
      ui.setMode(params.appMode)
      ui.setSessionConversationMode(effectiveWorkspaceId, resolvedSessionId, nextMode)
      if (params.enablePlanMode) ui.enterPlanMode(resolvedSessionId)
      else if (planActive) ui.exitPlanMode(resolvedSessionId)
      const session = useChatStore.getState().sessions.find((item) => item.id === resolvedSessionId)
      if (session) {
        if (session.mode !== params.appMode) {
          useChatStore.getState().updateSessionMode(resolvedSessionId, params.appMode)
        }
        if (params.taskProfile && session.taskProfile !== params.taskProfile) {
          useChatStore.getState().updateSessionTaskProfile(resolvedSessionId, params.taskProfile)
        }
      }
    },
    [
      acpAvailable,
      acpUnavailableReason,
      effectiveWorkspaceId,
      hasPendingApproval,
      isStreaming,
      planActive,
      resolvedSessionId,
      sessionView.workingFolder,
      t,
      tChat
    ]
  )
  const handleSetDefaultConversationMode = useCallback((nextMode: ConversationMode): void => {
    useSettingsStore.getState().updateSettings({ defaultConversationMode: nextMode })
  }, [])

  useEffect(() => {
    compressionPreviewRequestRef.current += 1
    compressionPreviewPendingRef.current = false
    setCompressionPreviewOpen(false)
    setCompressionPreviewLoading(false)
    setCompressionPreview(null)
  }, [resolvedSessionId])

  const handleRequestContextCompression = useCallback(
    async (messageId: string) => {
      if (compressionPreviewPendingRef.current || compressionApplyPendingRef.current) return
      compressionPreviewPendingRef.current = true
      const requestId = ++compressionPreviewRequestRef.current
      setCompressionPreviewOpen(true)
      setCompressionPreviewLoading(true)
      setCompressionPreview(null)
      try {
        const preview = await previewContextCompressionAt(messageId)
        if (requestId !== compressionPreviewRequestRef.current) return
        if (!preview || preview.sessionId !== resolvedSessionId) {
          toast.error(t('agent:contextCompression.previewFailed'))
          setCompressionPreviewOpen(false)
          return
        }
        setCompressionPreview(preview)
      } catch (error) {
        if (requestId !== compressionPreviewRequestRef.current) return
        console.error('[SessionConversationPane] Context compression preview failed', error)
        toast.error(t('agent:contextCompression.previewFailed'))
        setCompressionPreviewOpen(false)
      } finally {
        if (requestId === compressionPreviewRequestRef.current) {
          compressionPreviewPendingRef.current = false
          setCompressionPreviewLoading(false)
        }
      }
    },
    [previewContextCompressionAt, resolvedSessionId, t]
  )

  const handleApplyContextCompressionPreview = useCallback(async () => {
    if (!compressionPreview || compressionApplyPendingRef.current) return
    compressionApplyPendingRef.current = true
    const requestId = compressionPreviewRequestRef.current
    setCompressionPreviewApplying(true)
    try {
      const result = await applyContextCompressionPreview(compressionPreview)
      if (requestId !== compressionPreviewRequestRef.current) return
      if (result === 'compressed') {
        setCompressionPreviewOpen(false)
        setCompressionPreview(null)
        toast.success(t('agent:contextCompression.previewApplied'))
      } else if (result === 'blocked') {
        toast.error(t('agent:contextCompression.previewExpired'))
      } else {
        toast.error(t('agent:contextCompression.previewApplyFailed'))
      }
    } catch (error) {
      if (requestId !== compressionPreviewRequestRef.current) return
      console.error('[SessionConversationPane] Context compression apply failed', error)
      toast.error(t('agent:contextCompression.previewApplyFailed'))
    } finally {
      compressionApplyPendingRef.current = false
      setCompressionPreviewApplying(false)
    }
  }, [applyContextCompressionPreview, compressionPreview, t])

  const compactSessionHeader = sessionView.messageCount === 0
  const hasProjectFolderAction = Boolean(sessionView.workingFolder)
  const hasTranscriptActions = sessionView.messageCount > 0
  const showSessionActionBar =
    hasProjectFolderAction || hasTranscriptActions || allowOpenInNewWindow
  const showTerminalDock = Boolean(
    sessionView.projectId &&
      terminalDockOpen &&
      (sessionView.workingFolder || sessionView.sshConnectionId)
  )
  const terminalDockLayout = getProjectTerminalDockLayout({
    workspaceWidth: terminalLayoutWidth,
    leftWidth: 0,
    terminalOpen: showTerminalDock,
    preferredArea: preferredTerminalDockArea
  })

  useEffect(() => {
    const pane = paneRef.current
    if (!pane) return
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width
      if (typeof width === 'number') setTerminalLayoutWidth(width)
    })
    observer.observe(pane)
    return () => observer.disconnect()
  }, [])

  const updateSessionProjectDirectory = useCallback(
    async (patch: Partial<{ workingFolder: string | null; sshConnectionId: string | null }>) => {
      const projectId = sessionView.projectId
      if (!projectId) return
      await useChatStore.getState().updateProjectDirectory(projectId, patch)
    },
    [sessionView.projectId]
  )

  const handleOpenWorkingFolder = useCallback(async (): Promise<void> => {
    if (!sessionView.workingFolder) return
    await ipcClient.invoke(IPC.SHELL_OPEN_PATH, sessionView.workingFolder)
  }, [sessionView.workingFolder])

  const handleCopyAll = useCallback(async (): Promise<void> => {
    if (!resolvedSessionId) return
    const session = useChatStore.getState().sessions.find((item) => item.id === resolvedSessionId)
    if (!session) return
    try {
      const ok = await writeTextToClipboard(await exportSessionMarkdownFromDb(session))
      if (!ok) {
        toast.error(tChat('messageActions.copyFailed', { defaultValue: 'Failed to copy text' }))
        return
      }
      setCopiedAll(true)
      window.setTimeout(() => setCopiedAll(false), 2000)
    } catch (error) {
      console.error('Copy conversation failed:', error)
      toast.error(tChat('messageActions.copyFailed', { defaultValue: 'Failed to copy text' }))
    }
  }, [resolvedSessionId, tChat])

  const handleCopyResultReport = useCallback(async (): Promise<void> => {
    if (!resolvedSessionId) return
    const session = useChatStore.getState().sessions.find((item) => item.id === resolvedSessionId)
    if (!session) return
    try {
      const ok = await writeTextToClipboard(await exportSessionResultReportFromDb(session))
      if (!ok) {
        toast.error(tChat('messageActions.copyFailed', { defaultValue: 'Failed to copy text' }))
        return
      }
      toast.success(t('layout.resultReportCopied', { defaultValue: 'Result report copied' }))
    } catch (error) {
      console.error('Copy result report failed:', error)
      toast.error(tChat('messageActions.copyFailed', { defaultValue: 'Failed to copy text' }))
    }
  }, [resolvedSessionId, t, tChat])

  const handleExportImage = useCallback(async (): Promise<void> => {
    if (!resolvedSessionId) return

    setExporting(true)
    try {
      const contentNode = paneRef.current?.querySelector(
        '[data-message-content]'
      ) as HTMLElement | null
      await copySessionAsImageToClipboard({
        sessionId: resolvedSessionId,
        width: contentNode?.clientWidth
      })
      toast.success(t('layout.imageCopied', { defaultValue: 'Image copied to clipboard' }))
    } catch (error) {
      console.error('Export image failed:', error)
      toast.error(t('layout.exportImageFailed', { defaultValue: 'Export image failed' }), {
        description: String(error)
      })
    } finally {
      setExporting(false)
    }
  }, [resolvedSessionId, t])

  const handleOpenInWindow = useCallback(async (): Promise<void> => {
    if (!resolvedSessionId) return
    await openDetachedSessionWindow(resolvedSessionId)
  }, [resolvedSessionId])

  const handleTogglePanelWidth = useCallback((): void => {
    setConversationPanelFullWidth(!conversationPanelFullWidth)
  }, [conversationPanelFullWidth, setConversationPanelFullWidth])

  const handleOpenRenameDialog = useCallback((): void => {
    const nextTitle = sessionView.title?.trim()
    setRenameValue(nextTitle || '')
    setRenameDialogOpen(true)
  }, [sessionView.title])

  const handleRenameSession = useCallback((): void => {
    if (!resolvedSessionId) return
    const nextTitle = renameValue.trim()
    if (!nextTitle) return
    updateSessionTitle(resolvedSessionId, nextTitle)
    setRenameDialogOpen(false)
  }, [renameValue, resolvedSessionId, updateSessionTitle])

  const handleClearConversation = useCallback(async (): Promise<void> => {
    if (!resolvedSessionId || sessionView.messageCount === 0) return
    const confirmed = await confirm({
      title: t('layout.clearConfirm', { count: sessionView.messageCount }),
      variant: 'destructive'
    })
    if (!confirmed) return
    if (!(await clearSessionMessages(resolvedSessionId))) return
    toast.success(t('layout.conversationCleared'))
  }, [clearSessionMessages, resolvedSessionId, sessionView.messageCount, t])

  const handleDeleteSession = useCallback(async (): Promise<void> => {
    if (!resolvedSessionId) return
    const confirmed = await confirm({
      title: t('layout.deleteConfirm', {
        title: sessionView.title ?? t('sidebar.newChat', { defaultValue: 'New chat' })
      }),
      variant: 'destructive'
    })
    if (!confirmed) return
    abortSession(resolvedSessionId)
    if (await deleteSession(resolvedSessionId)) clearPendingSessionMessages(resolvedSessionId)
    else toast.error(t('sidebar_toast.deleteFailed'))
  }, [deleteSession, resolvedSessionId, sessionView.title, t])

  const handleOpenExecutionRecord = useCallback((): void => {
    useUIStore.getState().ensureExecutionTab()
  }, [])

  const handleFocusInteraction = useCallback((): void => {
    if (!resolvedSessionId) return
    const target = paneRef.current?.querySelector<HTMLElement>(
      `[data-interaction-panel-session="${CSS.escape(resolvedSessionId)}"]`
    )
    if (!target) return
    target.scrollIntoView({ block: 'nearest' })
    const primaryButton = target.querySelector<HTMLElement>('[data-interaction-primary="true"]')
    primaryButton?.focus()
  }, [resolvedSessionId])

  const handleCopyWorkingPath = useCallback((): void => {
    if (!sessionView.workingFolder) return
    void writeTextToClipboard(sessionView.workingFolder).then((ok) => {
      if (!ok) {
        toast.error(tChat('messageActions.copyFailed', { defaultValue: 'Failed to copy text' }))
        return
      }
      setPathCopied(true)
      toast.success(t('layout.pathCopied', { defaultValue: 'Path copied' }))
      setTimeout(() => setPathCopied(false), 1200)
    })
  }, [sessionView.workingFolder, t, tChat])

  const conversationRoot = useMemo(() => resolvedSessionId ?? 'empty', [resolvedSessionId])
  const showInlineSessionTitle = !windowHeaderOwnsTitle
  const showHeaderMetadataRow =
    showInlineSessionTitle || Boolean(sessionView.projectId || sessionView.workingFolder)

  if (!resolvedSessionId) {
    return (
      <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
        {t('sidebar.newChat', { defaultValue: 'New chat' })}
      </div>
    )
  }

  return (
    <div ref={paneRef} className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <RuntimeStatusPanel sessionId={resolvedSessionId} />
      {showHeaderMetadataRow || showSessionActionBar ? (
        <div
          className={cn(
            'flex shrink-0 items-center gap-3 px-4 pt-2.5',
            showInlineSessionTitle ? (compactSessionHeader ? 'pb-1' : 'pb-2') : 'pb-1.5'
          )}
        >
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {showInlineSessionTitle ? (
                <div
                  className={cn(
                    'min-w-0 truncate text-(--desk-ink)',
                    compactSessionHeader ? 'text-[13px] font-medium' : 'text-[14px] font-medium'
                  )}
                >
                  {sessionView.title ?? t('sidebar.newChat', { defaultValue: 'New chat' })}
                </div>
              ) : null}
              {sessionView.projectId || sessionView.workingFolder ? (
                <div className="flex min-w-0 max-w-full items-center gap-1.5 text-[12px] leading-[18px] text-(--desk-muted)">
                  {showInlineSessionTitle ? (
                    <span className="shrink-0 text-(--desk-line)">/</span>
                  ) : null}
                  {sessionView.workingFolder ? (
                    <>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <button
                            type="button"
                            onClick={() => setPathExpanded((prev) => !prev)}
                            aria-expanded={pathExpanded}
                            className={cn(
                              'min-w-0 rounded-[4px] text-left text-[12px] leading-[18px] text-(--desk-muted) hover:text-(--desk-ink) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--desk-action)',
                              pathExpanded ? 'break-all' : 'max-w-[320px] truncate'
                            )}
                          >
                            {pathExpanded
                              ? sessionView.workingFolder
                              : (sessionView.projectName ?? sessionView.workingFolder)}
                          </button>
                        </TooltipTrigger>
                        <TooltipContent>{sessionView.workingFolder}</TooltipContent>
                      </Tooltip>
                      <button
                        type="button"
                        onClick={handleCopyWorkingPath}
                        aria-label={t('layout.copyPath', { defaultValue: 'Copy path' })}
                        title={t('layout.copyPath', { defaultValue: 'Copy path' })}
                        className="inline-flex size-5 shrink-0 items-center justify-center rounded-[4px] text-(--desk-muted) hover:bg-(--desk-hover) hover:text-(--desk-ink) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--desk-action)"
                      >
                        {pathCopied ? (
                          <Check className="size-3" aria-hidden="true" />
                        ) : (
                          <ClipboardCopy className="size-3" aria-hidden="true" />
                        )}
                      </button>
                    </>
                  ) : (
                    <span className="truncate text-[12px] leading-[18px] text-(--desk-muted)">
                      {sessionView.projectName ??
                        t('sidebar.projects', { defaultValue: 'Project' })}
                    </span>
                  )}
                </div>
              ) : null}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {showSessionActionBar ? (
              <div className="flex items-center">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-7 rounded-md text-muted-foreground/80 hover:text-foreground"
                      aria-label={t('layout.moreActions', { defaultValue: 'Conversation actions' })}
                    >
                      <MoreHorizontal className="size-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-52">
                    {hasProjectFolderAction ? (
                      <DropdownMenuItem onClick={() => void handleOpenWorkingFolder()}>
                        <ExternalLink className="size-4" />
                        {t('layout.openFolder', { defaultValue: 'Open folder' })}
                      </DropdownMenuItem>
                    ) : null}
                    {allowOpenInNewWindow ? (
                      <DropdownMenuItem onClick={() => void handleOpenInWindow()}>
                        <ExternalLink className="size-4" />
                        {t('sidebar.openInNewWindow', { defaultValue: 'Open in new window' })}
                      </DropdownMenuItem>
                    ) : null}
                    <DropdownMenuItem onClick={handleOpenRenameDialog}>
                      <Pencil className="size-4" />
                      {renameSessionLabel}
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={handleTogglePanelWidth}>
                      {conversationPanelFullWidth ? (
                        <Minimize2 className="size-4" />
                      ) : (
                        <Maximize2 className="size-4" />
                      )}
                      {conversationPanelFullWidth
                        ? t('layout.useStandardWidth', { defaultValue: 'Use standard width' })
                        : t('layout.useFullWidth', { defaultValue: 'Use full width' })}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={handleCopyAll}
                      disabled={isStreaming || !hasTranscriptActions}
                    >
                      {copiedAll ? (
                        <Check className="size-4" />
                      ) : (
                        <ClipboardCopy className="size-4" />
                      )}
                      {t('layout.copyAll', { defaultValue: 'Copy conversation' })}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() => void handleCopyResultReport()}
                      disabled={isStreaming || !hasTranscriptActions}
                    >
                      <FileOutput className="size-4" />
                      {t('layout.copyResultReport', { defaultValue: 'Copy result report' })}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() => void handleExportImage()}
                      disabled={exporting || isStreaming || !hasTranscriptActions}
                    >
                      {exporting ? (
                        <Loader2 className="size-4 animate-spin" />
                      ) : (
                        <ImageDown className="size-4" />
                      )}
                      {t('layout.exportImage', { defaultValue: 'Copy as image' })}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() => void handleClearConversation()}
                      disabled={sessionView.messageCount === 0}
                    >
                      <Eraser className="size-4" />
                      {clearConversationLabel}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      variant="destructive"
                      onClick={() => void handleDeleteSession()}
                    >
                      <Trash2 className="size-4" />
                      {t('layout.deleteConversation', { defaultValue: 'Delete conversation' })}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      <div
        data-terminal-dock-area={terminalDockLayout.effectiveArea}
        className={`flex min-h-0 flex-1 ${terminalDockLayout.effectiveArea === 'right' ? 'flex-row' : 'flex-col'}`}
      >
        <div
          key={conversationRoot}
          className={cn(
            'relative flex min-h-0 min-w-0 flex-1 flex-col',
            terminalDockLayout.effectiveArea === 'right' && 'min-w-[220px]'
          )}
        >
          <ActivityCapsule sessionId={resolvedSessionId} />
          {resolvedSessionId ? (
            <ResumeAction
              workspaceId={sessionView.workspaceId}
              sessionId={resolvedSessionId}
              fullWidth={conversationPanelFullWidth}
            />
          ) : null}
          <MessageList
            sessionId={resolvedSessionId}
            fullWidth={conversationPanelFullWidth}
            onRetry={retryLastMessage}
            onContinue={continueLastToolExecution}
            onEditUserMessage={editAndResend}
            onDeleteMessage={deleteMessage}
            onRequestContextCompression={handleRequestContextCompression}
            onCancelRequestRetry={stopStreaming}
          />
          <ContextCompressionPreviewDialog
            open={compressionPreviewOpen}
            preview={compressionPreview}
            loading={compressionPreviewLoading}
            applying={compressionPreviewApplying}
            onOpenChange={(open) => {
              if (!open && !compressionPreviewLoading && !compressionPreviewApplying) {
                compressionPreviewRequestRef.current += 1
                setCompressionPreviewOpen(false)
                setCompressionPreview(null)
              }
            }}
            onConfirm={() => void handleApplyContextCompressionPreview()}
          />
          <RunCue
            sessionId={resolvedSessionId}
            fullWidth={conversationPanelFullWidth}
            showStopButton={!isStreaming}
            onStop={stopStreaming}
            onOpenExecution={handleOpenExecutionRecord}
            onFocusInteraction={handleFocusInteraction}
          />
          <InteractionPanel sessionId={resolvedSessionId} fullWidth={conversationPanelFullWidth} />
          <InputArea
            sessionId={resolvedSessionId}
            onSend={(text, images, options) =>
              sendMessage(text, images, undefined, resolvedSessionId, undefined, undefined, {
                ...options,
                clearCompletedTasksOnTurnStart: true
              })
            }
            onStop={stopStreaming}
            onSelectFolder={sessionView.projectId ? () => setFolderDialogOpen(true) : undefined}
            workingFolder={sessionView.workingFolder}
            hideWorkingFolderIndicator
            hideModeSwitch
            onCompressContext={manualCompressContext}
            isStreaming={isStreaming}
            fullWidth={conversationPanelFullWidth}
          />
          <div className="shrink-0 px-4 pb-2">
            <SessionStatusRow
              environmentKind={environmentKind}
              environmentLabel={environmentLabel}
              environmentTooltip={sessionView.workingFolder ?? null}
              modeLabel={
                resolvedConversationMode.mode === 'acp'
                  ? tChat('conversationMode.acp.label', { defaultValue: 'ACP (Delegate)' })
                  : modeLabel
              }
              modeControl={
                <ConversationModeMenu
                  mode={resolvedConversationMode.mode}
                  isLegacyClarify={resolvedConversationMode.isLegacyClarify}
                  isRunning={resolvedConversationMode.isLockedByRun || isStreaming}
                  hasPendingApproval={hasPendingApproval}
                  acpAvailable={acpAvailable}
                  acpUnavailableReason={acpUnavailableReason}
                  defaultMode={defaultConversationMode}
                  onSelectMode={handleConversationModeChange}
                  onSetDefaultMode={handleSetDefaultConversationMode}
                  className="conversation-mode-trigger h-6 bg-transparent px-2 text-[11px] leading-[16px] text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                />
              }
              goalControl={<GoalFooterPill sessionId={resolvedSessionId} />}
              planActive={planActive}
              goalActive={goalActive}
              summary={sessionUsage.summary}
              loading={sessionUsage.loading}
              className={cn(
                'mx-auto w-full',
                conversationPanelFullWidth ? 'max-w-none' : 'max-w-[760px]'
              )}
            />
          </div>
          {terminalDockLayout.effectiveArea === 'bottom' && motionProfile.transform ? (
            <AnimatePresence initial={false}>
              {showTerminalDock ? (
                <motion.div
                  key={`terminal-dock-${sessionView.projectId}`}
                  initial={{ height: 0, opacity: 0, y: 12 }}
                  animate={{ height: 'auto', opacity: 1, y: 0 }}
                  exit={{ height: 0, opacity: 0, y: 12 }}
                  transition={{
                    height: TERMINAL_DOCK_TRANSITION,
                    y: TERMINAL_DOCK_TRANSITION,
                    opacity: { duration: 0.16, ease: 'easeOut' }
                  }}
                  className="min-h-0 overflow-hidden"
                  style={{ willChange: 'height, opacity, transform' }}
                >
                  <ProjectTerminalDock
                    projectId={sessionView.projectId!}
                    projectName={sessionView.projectName}
                    workingFolder={sessionView.workingFolder ?? null}
                    sshConnectionId={sessionView.sshConnectionId}
                    dockArea="bottom"
                    canMove
                    moveDisabledReason={
                      !terminalDockLayout.canMoveRight
                        ? t('terminalDock.rightDockNeedsSpace', {
                            defaultValue: 'Expand the workspace to move the terminal to the right.'
                          })
                        : undefined
                    }
                  />
                </motion.div>
              ) : null}
            </AnimatePresence>
          ) : terminalDockLayout.effectiveArea === 'bottom' && showTerminalDock ? (
            <ProjectTerminalDock
              projectId={sessionView.projectId!}
              projectName={sessionView.projectName}
              workingFolder={sessionView.workingFolder ?? null}
              sshConnectionId={sessionView.sshConnectionId}
              dockArea="bottom"
              canMove
              moveDisabledReason={
                !terminalDockLayout.canMoveRight
                  ? t('terminalDock.rightDockNeedsSpace', {
                      defaultValue: 'Expand the workspace to move the terminal to the right.'
                    })
                  : undefined
              }
            />
          ) : null}
        </div>
        {terminalDockLayout.effectiveArea === 'right' && showTerminalDock ? (
          <div className="min-h-0 w-[38%] min-w-[180px] max-w-[520px] shrink-0 border-l border-border/50">
            <ProjectTerminalDock
              projectId={sessionView.projectId!}
              projectName={sessionView.projectName}
              workingFolder={sessionView.workingFolder ?? null}
              sshConnectionId={sessionView.sshConnectionId}
              dockArea="right"
              canMove
            />
          </div>
        ) : null}
      </div>

      <Dialog open={renameDialogOpen} onOpenChange={setRenameDialogOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{renameSessionLabel}</DialogTitle>
          </DialogHeader>
          <Input
            value={renameValue}
            onChange={(event) => setRenameValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                handleRenameSession()
              }
            }}
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setRenameDialogOpen(false)}>
              {t('action.cancel', { ns: 'common' })}
            </Button>
            <Button onClick={handleRenameSession} disabled={!renameValue.trim()}>
              {t('action.save', { ns: 'common' })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {sessionView.projectId ? (
        <WorkingFolderSelectorDialog
          open={folderDialogOpen}
          onOpenChange={setFolderDialogOpen}
          workingFolder={sessionView.workingFolder}
          sshConnectionId={sessionView.sshConnectionId}
          onSelectLocalFolder={(folderPath) =>
            updateSessionProjectDirectory({
              workingFolder: folderPath,
              sshConnectionId: null
            })
          }
          onSelectSshFolder={(folderPath, connectionId) =>
            updateSessionProjectDirectory({
              workingFolder: folderPath,
              sshConnectionId: connectionId
            })
          }
        />
      ) : null}
      <ImageEditDialog sessionId={resolvedSessionId} />
    </div>
  )
}
