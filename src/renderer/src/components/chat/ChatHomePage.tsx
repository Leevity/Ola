import * as React from 'react'
import { ChevronDown, GitBranch } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { invokeMessagePackBinary } from '@renderer/lib/ipc/messagepack-ipc-client'
import { toMessagePackChannel } from '../../../../shared/messagepack/binary-ipc'
import { toast } from 'sonner'
import { useShallow } from 'zustand/react/shallow'
import { ConversationModeMenu } from '@renderer/components/chat/ConversationModeMenu'
import { InputArea } from '@renderer/components/chat/InputArea'
import {
  SessionStatusRow,
  type SessionEnvironmentKind
} from '@renderer/components/chat/SessionStatusRow'
import { GoalFooterPill } from '@renderer/components/goal/GoalSessionControls'
import {
  mapConversationModeToSendParams,
  resolveAcpAvailability,
  type ConversationMode
} from '@renderer/lib/conversation-mode'
import { isTsRuntimeAvailable } from '@renderer/lib/ipc/ts-runtime-bridge'
import { useSshStore } from '@renderer/stores/ssh-store'
import { useUIStore } from '@renderer/stores/ui-store'
import { awaitPendingSessionCreate, useChatStore, type Project } from '@renderer/stores/chat-store'
import { useChatActions, type SendMessageOptions } from '@renderer/hooks/use-chat-actions'
import type { ImageAttachment } from '@renderer/lib/image-attachments'
import { ensureDefaultChatWorkingFolder } from '@renderer/lib/chat-working-folder'
import type { NewSessionProjectOption } from './NewSessionProjectSelector'

const ProjectTerminalDock = React.lazy(async () => {
  const mod = await import('@renderer/components/terminal/ProjectTerminalDock')
  return { default: mod.ProjectTerminalDock }
})

const WorkingFolderSelectorDialog = React.lazy(async () => {
  const mod = await import('./WorkingFolderSelectorDialog')
  return { default: mod.WorkingFolderSelectorDialog }
})

const ChatHomeInsights = React.lazy(async () => {
  const mod = await import('./ChatHomeInsights')
  return { default: mod.ChatHomeInsights }
})

const FirstSuccessPanel = React.lazy(async () => {
  const mod = await import('./FirstSuccessPanel')
  return { default: mod.FirstSuccessPanel }
})
import { useSettingsStore } from '@renderer/stores/settings-store'
import { useWorkspaceStore } from '@renderer/stores/workspace-store'
import type { TaskProfileConfig } from '@renderer/lib/task-profile'
import { getProjectTerminalDockLayout } from '@renderer/lib/workbench/project-terminal-dock-layout'
import type { ScenarioPolicy } from '../../../../shared/scenario-policy'

type HomeProjectSnapshot = NewSessionProjectOption

function toHomeProjectSnapshot(project: Project): HomeProjectSnapshot {
  return {
    id: project.id,
    name: project.name,
    pluginId: project.pluginId,
    workingFolder: project.workingFolder,
    sshConnectionId: project.sshConnectionId
  }
}

function sanitizeProjectName(rawName: string, fallbackName: string): string {
  const cleaned = rawName
    .replace(/[<>:"/\\|?*]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned || fallbackName
}

function deriveProjectNameFromFolder(folderPath: string, fallbackName: string): string {
  const normalized = folderPath.trim().replace(/[\\/]+$/, '')
  const parts = normalized.split(/[\\/]/).filter(Boolean)
  const name = parts[parts.length - 1]
  return name ? sanitizeProjectName(name, fallbackName) : fallbackName
}

function applySuggestedPrompt(prompt: string): void {
  const composer = document.querySelector('[data-tour="composer"]')
  const textarea = composer?.querySelector('textarea')
  if (textarea instanceof window.HTMLTextAreaElement) {
    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      'value'
    )?.set
    nativeInputValueSetter?.call(textarea, prompt)
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    textarea.focus()
    return
  }

  const editor = composer?.querySelector('[role="textbox"][contenteditable="true"]')
  if (editor instanceof HTMLDivElement) {
    editor.replaceChildren(document.createTextNode(prompt))
    editor.dispatchEvent(new Event('input', { bubbles: true }))
    editor.focus()
  }
}

export function ChatHomePage(): React.JSX.Element {
  const { t } = useTranslation('chat')
  const [showExploreExtras, setShowExploreExtras] = React.useState(false)
  const defaultTaskProfile = useSettingsStore((s) => s.defaultTaskProfile)
  const defaultConversationMode = useSettingsStore((s) => s.defaultConversationMode)
  const workProfileConfig = useSettingsStore((s) => s.workProfileConfig)
  const codeProfileConfig = useSettingsStore((s) => s.codeProfileConfig)
  const [selectedConversationMode, setSelectedConversationMode] =
    React.useState<ConversationMode | null>(null)
  const [pendingGoalObjective, setPendingGoalObjective] = React.useState('')
  const homeConversationMode: ConversationMode =
    selectedConversationMode ??
    defaultConversationMode ??
    (defaultTaskProfile === 'code' ? 'code' : 'execute')
  const taskProfile = defaultTaskProfile
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId)
  const { activeProjectId, allProjects } = useChatStore(
    useShallow((s) => ({ activeProjectId: s.activeProjectId, allProjects: s.projects }))
  )
  const projects = React.useMemo(
    () =>
      allProjects.filter((item) => (item.workspaceId ?? 'local-personal') === activeWorkspaceId),
    [activeWorkspaceId, allProjects]
  )
  const activeProjectRecord = React.useMemo(
    () =>
      activeProjectId ? (projects.find((project) => project.id === activeProjectId) ?? null) : null,
    [activeProjectId, projects]
  )
  const activeProjectHomeId = activeProjectRecord?.id ?? null
  const activeProjectName = activeProjectRecord?.name ?? null
  const workingFolder = activeProjectRecord?.workingFolder
  const sshConnectionId = activeProjectRecord?.sshConnectionId ?? null
  const selectableProjects = React.useMemo(
    () =>
      projects
        .filter((project) => !project.pluginId)
        .map((project) => toHomeProjectSnapshot(project)),
    [projects]
  )
  const activeProject = React.useMemo<HomeProjectSnapshot | null>(
    () =>
      activeProjectHomeId
        ? {
            id: activeProjectHomeId,
            name: activeProjectName ?? '',
            workingFolder,
            sshConnectionId: sshConnectionId ?? undefined
          }
        : null,
    [activeProjectHomeId, activeProjectName, sshConnectionId, workingFolder]
  )
  const defaultSelectedProjectId =
    activeProjectId && selectableProjects.some((project) => project.id === activeProjectId)
      ? activeProjectId
      : null
  const [selectedProjectId, setSelectedProjectId] = React.useState<string | null>(null)
  const [pendingScenarioPolicy, setPendingScenarioPolicy] = React.useState<ScenarioPolicy | null>(
    null
  )
  const selectedProject =
    selectableProjects.find((project) => project.id === selectedProjectId) ?? null
  const selectedSendProjectId =
    selectedProjectId && allProjects.some((project) => project.id === selectedProjectId)
      ? selectedProjectId
      : null
  const homeProject = selectedProject ?? activeProject
  const homeWorkingFolder =
    selectedProject?.workingFolder ?? activeProject?.workingFolder ?? workingFolder
  const homeSshConnectionId =
    selectedProject?.sshConnectionId ?? activeProject?.sshConnectionId ?? sshConnectionId
  const terminalProjectId = homeProject?.id ?? null
  const terminalDockOpen = useUIStore((s) =>
    terminalProjectId ? Boolean(s.bottomTerminalDockOpenByProjectId[terminalProjectId]) : false
  )
  const { sendMessage } = useChatActions()
  const [folderDialogOpen, setFolderDialogOpen] = React.useState(false)
  const [createProjectDialogOpen, setCreateProjectDialogOpen] = React.useState(false)
  const [defaultOlaFolder, setDefaultOlaFolder] = React.useState<string | null>(null)
  const [homeGitSummary, setHomeGitSummary] = React.useState<{
    branch: string
    changedCount: number
  } | null>(null)
  const [terminalLayoutWidth, setTerminalLayoutWidth] = React.useState(0)

  React.useEffect(() => {
    if (homeWorkingFolder || homeSshConnectionId) return
    let cancelled = false
    void ensureDefaultChatWorkingFolder().then((folder) => {
      if (!cancelled && folder) setDefaultOlaFolder(folder)
    })
    return () => {
      cancelled = true
    }
  }, [homeWorkingFolder, homeSshConnectionId])

  React.useEffect(() => {
    if (!homeWorkingFolder) {
      setHomeGitSummary(null)
      return
    }
    let cancelled = false
    setHomeGitSummary(null)
    void invokeMessagePackBinary<{
      success?: boolean
      status?: { branch?: string; files?: unknown[] }
    }>(toMessagePackChannel('git:get-status-detailed'), {
      cwd: homeWorkingFolder,
      ...(homeSshConnectionId ? { sshConnectionId: homeSshConnectionId } : {})
    })
      .then((result) => {
        if (cancelled || !result?.success || !result.status?.branch) return
        const branch = result.status.branch.trim()
        if (!branch || branch === 'HEAD') return
        const changedCount = Array.isArray(result.status.files) ? result.status.files.length : 0
        setHomeGitSummary({ branch, changedCount })
      })
      .catch(() => {
        if (!cancelled) setHomeGitSummary(null)
      })
    return () => {
      cancelled = true
    }
  }, [homeWorkingFolder, homeSshConnectionId])
  const homeRootRef = React.useRef<HTMLDivElement | null>(null)
  const preferredTerminalDockArea = useUIStore((s) =>
    terminalProjectId ? (s.terminalDockAreaByProjectId[terminalProjectId] ?? 'bottom') : 'bottom'
  )
  const terminalDockLayout = getProjectTerminalDockLayout({
    workspaceWidth: terminalLayoutWidth,
    leftWidth: 0,
    terminalOpen: terminalDockOpen,
    preferredArea: preferredTerminalDockArea
  })

  React.useEffect(() => {
    const root = homeRootRef.current
    if (!root) return
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width
      if (typeof width === 'number') setTerminalLayoutWidth(width)
    })
    observer.observe(root)
    return () => observer.disconnect()
  }, [])

  React.useEffect(() => {
    setSelectedProjectId(defaultSelectedProjectId)
  }, [defaultSelectedProjectId])

  React.useEffect(() => {
    if (!selectedProjectId) return
    if (selectableProjects.some((project) => project.id === selectedProjectId)) return
    setSelectedProjectId(null)
  }, [selectableProjects, selectedProjectId])

  const handleCreateProjectWithDirectory = React.useCallback(
    async (folderPath: string, connectionId: string | null): Promise<void> => {
      const chatStore = useChatStore.getState()
      try {
        const projectId = await chatStore.createProject({
          name: deriveProjectNameFromFolder(
            folderPath,
            t('input.newProject', { defaultValue: 'New project' })
          ),
          workingFolder: folderPath,
          sshConnectionId: connectionId ?? undefined
        })
        setSelectedProjectId(projectId)
        chatStore.setActiveProjectHome(projectId)
        setCreateProjectDialogOpen(false)
      } catch {
        toast.error(t('sidebar_toast.projectCreateFailed', { ns: 'layout' }))
      }
    },
    [t]
  )

  const handleSend = React.useCallback(
    async (
      text: string,
      images?: ImageAttachment[],
      options?: SendMessageOptions
    ): Promise<void> => {
      const chatStore = useChatStore.getState()
      const projectIdForSession =
        selectedProjectId && chatStore.projects.some((project) => project.id === selectedProjectId)
          ? selectedProjectId
          : null
      const targetProject = chatStore.projects.find((project) => project.id === projectIdForSession)
      if (
        pendingScenarioPolicy &&
        pendingScenarioPolicy !== 'materials-no-tools' &&
        (!targetProject ||
          !targetProject.workingFolder ||
          (pendingScenarioPolicy === 'project-read-only' && targetProject.sshConnectionId) ||
          (pendingScenarioPolicy === 'ssh-read-only' && !targetProject.sshConnectionId))
      ) {
        throw new Error('SCENARIO_PROJECT_REQUIRED')
      }
      const resolvedProjectId = projectIdForSession ?? activeProject?.id ?? null
      const chatWorkingFolder =
        !resolvedProjectId && pendingScenarioPolicy !== 'materials-no-tools'
          ? await ensureDefaultChatWorkingFolder()
          : undefined
      const modeParams = mapConversationModeToSendParams(homeConversationMode)
      const effectiveTaskProfile = modeParams.taskProfile ?? taskProfile
      const effectiveProfileConfig =
        effectiveTaskProfile === 'code' ? codeProfileConfig : workProfileConfig
      const sessionId = !resolvedProjectId
        ? chatStore.createSession(modeParams.appMode, null, {
            preserveProjectless: true,
            workingFolder: chatWorkingFolder,
            taskProfile: effectiveTaskProfile,
            profileConfigSnapshot: effectiveProfileConfig as TaskProfileConfig,
            scenarioPolicy: pendingScenarioPolicy ?? undefined
          })
        : chatStore.createSession(modeParams.appMode, resolvedProjectId, {
            taskProfile: effectiveTaskProfile,
            profileConfigSnapshot: effectiveProfileConfig as TaskProfileConfig,
            scenarioPolicy: pendingScenarioPolicy ?? undefined
          })
      try {
        await awaitPendingSessionCreate(sessionId)
      } catch (error) {
        // A failed create may still have committed before its IPC response failed.
        // Use the normal persisted delete path to reconcile both outcomes.
        await chatStore.deleteSession(sessionId).catch((cleanupError) => {
          console.warn('[ChatHomePage] Failed to clean up an unsent session', cleanupError)
        })
        throw error
      }
      const uiStore = useUIStore.getState()
      uiStore.setMode(modeParams.appMode)
      uiStore.setSessionConversationMode(activeWorkspaceId, sessionId, homeConversationMode)
      if (modeParams.enablePlanMode) {
        uiStore.enterPlanMode(sessionId)
      }
      const resolvedGoalObjective = pendingGoalObjective.trim() || options?.goalObjective
      setPendingScenarioPolicy(null)
      setPendingGoalObjective('')
      uiStore.navigateToSession(sessionId)
      await sendMessage(text, images, undefined, sessionId, undefined, undefined, {
        ...options,
        conversationMode: homeConversationMode,
        enablePlanMode: modeParams.enablePlanMode || options?.enablePlanMode,
        ...(resolvedGoalObjective ? { goalObjective: resolvedGoalObjective } : {}),
        clearCompletedTasksOnTurnStart: true
      })
    },
    [
      activeProject?.id,
      activeWorkspaceId,
      codeProfileConfig,
      homeConversationMode,
      pendingGoalObjective,
      pendingScenarioPolicy,
      selectedProjectId,
      sendMessage,
      taskProfile,
      workProfileConfig
    ]
  )

  const updateHomeProjectDirectory = React.useCallback(
    async (patch: { workingFolder: string; sshConnectionId: string | null }): Promise<void> => {
      const chatStore = useChatStore.getState()
      const projectId: string | null =
        selectedProject?.id ?? activeProject?.id ?? activeProjectId ?? null
      if (!projectId) {
        await handleCreateProjectWithDirectory(patch.workingFolder, patch.sshConnectionId)
        return
      }
      chatStore.setActiveProjectHome(projectId)
      setSelectedProjectId(projectId)
      await chatStore.updateProjectDirectory(projectId, patch)
    },
    [activeProject?.id, activeProjectId, handleCreateProjectWithDirectory, selectedProject?.id]
  )

  const title = homeWorkingFolder
    ? t('messageList.homeTitleBuildQuestion', {
        name: homeProject?.name ?? t('messageList.thisWorkspace')
      })
    : t('messageList.homeTitleChatQuestion')

  const description = homeWorkingFolder
    ? t('messageList.startCodingDesc')
    : t('messageList.startConversationDesc')

  const openTasksPage = useUIStore((s) => s.openTasksPage)
  const homeSshAlias = useSshStore((state) =>
    homeSshConnectionId
      ? (state.connections.find((item) => item.id === homeSshConnectionId)?.name ?? null)
      : null
  )
  const environmentKind: SessionEnvironmentKind = homeSshConnectionId
    ? 'ssh'
    : homeWorkingFolder
      ? 'local'
      : 'default'
  const environmentLabel = homeSshConnectionId
    ? (homeSshAlias ?? t('sessionStatus.ssh'))
    : homeWorkingFolder
      ? t('sessionStatus.local')
      : t('sessionStatus.defaultSpace')
  const [tsRuntimeAvailable, setTsRuntimeAvailable] = React.useState(true)
  React.useEffect(() => {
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
  const acpAvailability = React.useMemo(
    () =>
      resolveAcpAvailability({
        scenarioPolicy: pendingScenarioPolicy,
        tsRuntimeAvailable
      }),
    [pendingScenarioPolicy, tsRuntimeAvailable]
  )
  const acpAvailable = acpAvailability.available
  const acpUnavailableReason =
    acpAvailability.reason === 'runtime-unavailable'
      ? t('conversationMode.acp.unavailableRuntime', {
          defaultValue: 'TS Runtime is unavailable; ACP delegation cannot be enabled'
        })
      : acpAvailability.reason === 'scenario-policy'
        ? t('conversationMode.acp.unavailableScenario', {
            defaultValue: 'The active scenario policy disables sub-agent delegation'
          })
        : t('conversationMode.acp.unavailable', {
            defaultValue: 'Delegation is unavailable in this session'
          })
  const homeModeLabel =
    homeConversationMode === 'acp'
      ? t('conversationMode.acp.label', { defaultValue: 'ACP (Delegate)' })
      : homeConversationMode === 'chat'
        ? t('sessionStatus.modeChat')
        : t('sessionStatus.modeExecute')
  const handleSelectHomeMode = React.useCallback(
    (nextMode: ConversationMode): void => {
      if (nextMode === 'acp' && !acpAvailable) {
        toast.error(acpUnavailableReason)
        return
      }
      if (nextMode === 'plan' && !homeWorkingFolder) {
        toast.error(
          t('input.planModeUnavailable', {
            defaultValue: 'Plan Mode needs a project working folder.'
          })
        )
        return
      }
      setSelectedConversationMode(nextMode)
    },
    [acpAvailable, acpUnavailableReason, homeWorkingFolder, t]
  )
  const handleSetDefaultConversationMode = React.useCallback((nextMode: ConversationMode): void => {
    useSettingsStore.getState().updateSettings({ defaultConversationMode: nextMode })
  }, [])

  return (
    <div
      ref={homeRootRef}
      className={`flex min-h-0 min-w-0 flex-1 overflow-hidden ${terminalDockLayout.effectiveArea === 'right' ? 'flex-row' : 'flex-col'}`}
    >
      <div
        className={`flex min-h-0 min-w-0 flex-1 flex-col overflow-auto px-6 pb-14 pt-8 sm:pt-10 ${terminalDockLayout.effectiveArea === 'right' ? 'min-w-[220px]' : ''}`}
      >
        <div className="flex flex-1 items-start justify-center pt-8 lg:items-center lg:pt-0">
          <div className="w-full max-w-[760px]">
            <div className="mb-6 flex flex-col items-center gap-3 text-center sm:mb-7">
              <p className="max-w-[760px] text-[30px] font-semibold tracking-tight text-foreground/92 sm:text-[42px]">
                {title}
              </p>
              <p className="max-w-[560px] text-sm leading-6 text-muted-foreground/72">
                {description}
              </p>

              {homeProject ? (
                <div className="flex flex-wrap items-center justify-center gap-2">
                  {/* The absolute working folder is available on hover (and in the project
                      selector below); showing it under the hero title broke the layout. */}
                  <span
                    className="truncate text-foreground/88"
                    title={homeWorkingFolder ?? undefined}
                  >
                    {homeProject.name}
                  </span>
                  {homeSshConnectionId ? (
                    <span className="rounded-md border border-border/60 bg-background/70 px-2 py-0.5 text-[11px] text-muted-foreground">
                      SSH
                    </span>
                  ) : null}
                  {homeGitSummary ? (
                    <span className="inline-flex items-center gap-1 rounded-full border border-border/60 bg-muted/40 px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
                      <GitBranch className="size-3 shrink-0" />
                      <span className="max-w-[140px] truncate">{homeGitSummary.branch}</span>
                      {homeGitSummary.changedCount > 0 ? (
                        <span className="text-amber-600 dark:text-amber-400">
                          ±{homeGitSummary.changedCount}
                        </span>
                      ) : null}
                    </span>
                  ) : null}
                </div>
              ) : null}
            </div>

            <InputArea
              sessionId={null}
              modeProjectId={
                taskProfile === 'work' && !selectedSendProjectId
                  ? null
                  : (selectedSendProjectId ?? activeProject?.id ?? null)
              }
              onSend={handleSend}
              onSelectFolder={taskProfile === 'code' ? () => setFolderDialogOpen(true) : undefined}
              workingFolder={homeWorkingFolder}
              hideWorkingFolderIndicator
              hideModeSwitch
              isStreaming={false}
            />
            <div className="mt-1 px-1">
              <SessionStatusRow
                environmentKind={environmentKind}
                environmentLabel={environmentLabel}
                environmentTooltip={
                  homeWorkingFolder ?? defaultOlaFolder ?? t('sessionStatus.defaultSpaceHint')
                }
                onEnvironmentClick={
                  !homeWorkingFolder && !homeSshConnectionId
                    ? () => setCreateProjectDialogOpen(true)
                    : undefined
                }
                modeLabel={homeModeLabel}
                modeControl={
                  <ConversationModeMenu
                    mode={homeConversationMode}
                    acpAvailable={acpAvailable}
                    acpUnavailableReason={acpUnavailableReason}
                    defaultMode={defaultConversationMode}
                    onSelectMode={handleSelectHomeMode}
                    onSetDefaultMode={handleSetDefaultConversationMode}
                    className="conversation-mode-trigger h-6 bg-transparent px-2 text-[11px] leading-[16px] text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                  />
                }
                goalControl={
                  <GoalFooterPill
                    sessionId={null}
                    pendingObjective={pendingGoalObjective}
                    onPendingObjectiveChange={setPendingGoalObjective}
                  />
                }
                planActive={homeConversationMode === 'plan'}
                goalActive={Boolean(pendingGoalObjective.trim())}
                summary={null}
                loading={false}
              />
            </div>

            <div className="flex flex-col items-center gap-4 pt-2">
              <button
                type="button"
                aria-expanded={showExploreExtras}
                data-testid="home-templates-disclosure"
                onClick={() => setShowExploreExtras((prev) => !prev)}
                className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
              >
                <span>
                  {showExploreExtras
                    ? t('home.hideTemplatesAndRecent', {
                        defaultValue: 'Hide templates & recent activity'
                      })
                    : t('home.showTemplatesAndRecent', {
                        defaultValue: 'Templates & recent activity'
                      })}
                </span>
                <ChevronDown
                  className={`size-3.5 transition-transform duration-150 ${showExploreExtras ? 'rotate-180' : ''}`}
                />
              </button>

              {showExploreExtras ? (
                <React.Suspense fallback={null}>
                  <div className="flex w-full flex-col gap-4">
                    <FirstSuccessPanel
                      hasLocalProject={Boolean(homeWorkingFolder && !homeSshConnectionId)}
                      hasRemoteProject={Boolean(homeSshConnectionId && homeWorkingFolder)}
                      sshConnectionId={homeSshConnectionId}
                      workingFolder={homeWorkingFolder}
                      onUsePrompt={(prompt, scenarioId) => {
                        setPendingScenarioPolicy(
                          scenarioId === 'project-review'
                            ? 'project-read-only'
                            : scenarioId === 'ssh-review'
                              ? 'ssh-read-only'
                              : 'materials-no-tools'
                        )
                        applySuggestedPrompt(prompt)
                      }}
                      onOpenTasks={openTasksPage}
                      onOpenModelSettings={() => useUIStore.getState().openSettingsPage('model')}
                      onChooseProject={() => setCreateProjectDialogOpen(true)}
                      onOpenSshConnections={() => {
                        useUIStore.getState().setRemoteWorkspaceSection('ssh')
                        useUIStore.getState().setActiveNavItem('remote')
                      }}
                    />

                    <ChatHomeInsights />
                  </div>
                </React.Suspense>
              ) : null}
            </div>
          </div>
        </div>
      </div>

      {homeProject?.id && terminalDockOpen && (homeWorkingFolder || homeSshConnectionId) && (
        <div
          data-terminal-dock-area={terminalDockLayout.effectiveArea}
          className={
            terminalDockLayout.effectiveArea === 'right'
              ? 'w-[38%] min-w-[180px] max-w-[520px] shrink-0 border-l border-border/50'
              : 'shrink-0 border-t border-border/50'
          }
        >
          <React.Suspense fallback={null}>
            <ProjectTerminalDock
              projectId={homeProject.id}
              projectName={homeProject.name}
              workingFolder={homeWorkingFolder ?? null}
              sshConnectionId={homeSshConnectionId}
              dockArea={terminalDockLayout.effectiveArea}
              canMove
              moveDisabledReason={
                !terminalDockLayout.canMoveRight
                  ? t('layout:terminalDock.rightDockNeedsSpace', {
                      defaultValue: 'Expand the workspace to move the terminal to the right.'
                    })
                  : undefined
              }
            />
          </React.Suspense>
        </div>
      )}

      {taskProfile === 'code' && folderDialogOpen ? (
        <React.Suspense fallback={null}>
          <WorkingFolderSelectorDialog
            open={folderDialogOpen}
            onOpenChange={setFolderDialogOpen}
            workingFolder={homeWorkingFolder}
            sshConnectionId={homeSshConnectionId}
            onSelectLocalFolder={(folderPath) =>
              updateHomeProjectDirectory({
                workingFolder: folderPath,
                sshConnectionId: null
              })
            }
            onSelectSshFolder={(folderPath, connectionId) =>
              updateHomeProjectDirectory({
                workingFolder: folderPath,
                sshConnectionId: connectionId
              })
            }
          />
        </React.Suspense>
      ) : null}

      {createProjectDialogOpen ? (
        <React.Suspense fallback={null}>
          <WorkingFolderSelectorDialog
            open={createProjectDialogOpen}
            onOpenChange={setCreateProjectDialogOpen}
            createMode
            projectName={t('input.newProject', { defaultValue: 'New project' })}
            onSelectLocalFolder={(folderPath) => handleCreateProjectWithDirectory(folderPath, null)}
            onSelectSshFolder={(folderPath, connectionId) =>
              handleCreateProjectWithDirectory(folderPath, connectionId)
            }
          />
        </React.Suspense>
      ) : null}
    </div>
  )
}
