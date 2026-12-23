import { localizeSessionTitle } from '@renderer/lib/session-display'
import {
  CONVERSATION_MODES,
  getPaletteModeBlockReason,
  isPlanAwaitingDecision,
  makeSessionModeKey,
  resolveEffectiveConversationMode,
  shouldPrioritizeCodeQuickPrompts,
  shouldShowCodeQuickPrompt,
  type ConversationMode
} from '@renderer/lib/conversation-mode'
import { applyConversationModeToSession } from '@renderer/hooks/use-chat-actions'
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import {
  Bookmark,
  CircleHelp,
  Code2,
  Cpu,
  MessageSquare,
  Pin,
  RotateCcw,
  Sparkles
} from 'lucide-react'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut
} from '@renderer/components/ui/command'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@renderer/components/ui/dialog'
import { useWorkspaceStore } from '@renderer/stores/workspace-store'
import { useChatStore } from '@renderer/stores/chat-store'
import { useAgentStore } from '@renderer/stores/agent-store'
import { usePlanStore } from '@renderer/stores/plan-store'
import { selectSessionPendingApproval } from '@renderer/lib/agent/session-scoped-agent-state'
import { isProjectSession } from '@renderer/lib/session-scope'
import { useUIStore } from '@renderer/stores/ui-store'
import { useSettingsStore } from '@renderer/stores/settings-store'
import { useChannelStore } from '@renderer/stores/channel-store'
import { isProviderAvailableForModelSelection } from '@renderer/stores/provider-store'
import { useWorkspaceModelRoute, useWorkspaceProviders } from '@renderer/hooks/use-workspace-models'
import { openSessionOrFocusDetached } from '@renderer/lib/session-window'
import {
  createHistorySearchController,
  mergeSessionAndHistoryResults,
  searchHistory,
  splitHighlightSegments,
  type HistoryHit,
  type MergedSessionSearchRow
} from '@renderer/lib/history-search'
import {
  createTargetNonce,
  publishDetachedMessageTarget,
  useMessageTargetStore
} from '@renderer/stores/message-target-store'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import { BookmarkIndex } from '@renderer/components/chat/BookmarkIndex'
import type { BookmarkRef } from '@renderer/lib/bookmark-index'
import { getWorkbenchActionsSnapshot, subscribeWorkbenchRegistry } from '@renderer/lib/workbench'

function getCurrentModeBlockReason(
  mode: ConversationMode
): ReturnType<typeof getPaletteModeBlockReason> {
  const workspaceId = useWorkspaceStore.getState().activeWorkspaceId
  const chat = useChatStore.getState()
  const ui = useUIStore.getState()
  const agent = useAgentStore.getState()
  const sessionId = chat.activeSessionId
  const session = chat.sessions.find(
    (item) => item.id === sessionId && (item.workspaceId ?? 'local-personal') === workspaceId
  )
  const planStatus = sessionId
    ? usePlanStore.getState().plansBySession[sessionId]?.status
    : undefined
  return getPaletteModeBlockReason({
    mode,
    hasActiveSession: Boolean(
      session && ui.chatView === 'session' && !ui.splitSessionByWorkspace[workspaceId]
    ),
    isRunning: Boolean(
      sessionId && (chat.streamingMessages[sessionId] || agent.runningSessions[sessionId])
    ),
    hasPendingApproval: selectSessionPendingApproval(agent, sessionId).pendingApprovalCount > 0,
    hasActivePlan: isPlanAwaitingDecision(planStatus),
    projectScoped: isProjectSession({ chatView: ui.chatView, session }),
    acpAvailable: !session?.scenarioPolicy
  })
}

function HighlightedText({ text, query }: { text: string; query: string }): React.JSX.Element {
  const segments = splitHighlightSegments(text, query)
  return (
    <>
      {segments.map((segment, index) =>
        segment.highlighted ? (
          <mark
            key={`${index}-${segment.text}`}
            className="rounded-[2px] bg-(--desk-selected) px-0.5 text-(--desk-on-selected)"
          >
            {segment.text}
          </mark>
        ) : (
          <Fragment key={`${index}-${segment.text}`}>{segment.text}</Fragment>
        )
      )}
    </>
  )
}

export function CommandPalette(): React.JSX.Element {
  const { t } = useTranslation('layout')
  const open = useUIStore((s) => s.commandPaletteOpen)
  const commandPaletteRequestId = useUIStore((s) => s.commandPaletteRequestId)
  const setOpen = useUIStore((s) => s.setCommandPaletteOpen)
  const providers = useWorkspaceProviders()
  const mainModelRoute = useWorkspaceModelRoute('main')
  const [query, setQuery] = useState('')
  const [viewMode, setViewMode] = useState<'all' | 'bookmarks'>('all')

  useEffect(() => {
    if (open && commandPaletteRequestId > 0) {
      setViewMode('all')
      setQuery('')
    }
  }, [open, commandPaletteRequestId])
  const [historyHits, setHistoryHits] = useState<HistoryHit[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyError, setHistoryError] = useState(false)

  const availableModels = useMemo(
    () =>
      providers
        .filter(isProviderAvailableForModelSelection)
        .flatMap((provider) =>
          provider.models
            .filter(
              (model) => model.id && model.enabled && (!model.category || model.category === 'chat')
            )
            .map((model) => ({ provider, model }))
        ),
    [providers]
  )
  const workbenchActions = useSyncExternalStore(
    subscribeWorkbenchRegistry,
    getWorkbenchActionsSnapshot,
    getWorkbenchActionsSnapshot
  )

  const allSessions = useChatStore((s) => s.sessions)
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId)
  const sessions = useMemo(
    () => allSessions.filter((s) => (s.workspaceId ?? 'local-personal') === workspaceId),
    [allSessions, workspaceId]
  )
  const activeSessionId = useChatStore((s) => s.activeSessionId)
  useChatStore((s) => (activeSessionId ? s.streamingMessages[activeSessionId] : undefined))
  useAgentStore((s) => (activeSessionId ? s.runningSessions[activeSessionId] : undefined))
  useAgentStore((s) => selectSessionPendingApproval(s, activeSessionId).pendingApprovalCount)
  usePlanStore((s) => (activeSessionId ? s.plansBySession[activeSessionId]?.status : undefined))
  useUIStore((s) => s.chatView)
  useUIStore((s) => s.splitSessionByWorkspace[workspaceId])

  const openRef = useRef(open)
  const workspaceIdRef = useRef(workspaceId)
  openRef.current = open
  workspaceIdRef.current = workspaceId

  const historyController = useMemo(
    () =>
      createHistorySearchController({
        searchFn: searchHistory,
        stillOpenIn: (targetWorkspaceId) =>
          openRef.current && workspaceIdRef.current === targetWorkspaceId,
        onLoadingChange: setHistoryLoading,
        onResults: (hits) => {
          setHistoryError(false)
          setHistoryHits(hits)
        },
        onError: () => {
          setHistoryError(true)
          setHistoryHits([])
        }
      }),
    []
  )

  useEffect(() => {
    return () => historyController.dispose()
  }, [historyController])

  useEffect(() => {
    historyController.cancel()
    setViewMode('all')
    setQuery('')
    setHistoryHits([])
    setHistoryLoading(false)
    setHistoryError(false)
  }, [historyController, open, workspaceId])

  const handleQueryChange = useCallback(
    (nextValue: string) => {
      setQuery(nextValue)
      setHistoryHits([])
      setHistoryError(false)
      if (!open || viewMode !== 'all') return
      historyController.schedule(workspaceId, nextValue)
    },
    [historyController, open, viewMode, workspaceId]
  )

  const handleEnterBookmarksView = useCallback(() => {
    historyController.cancel()
    setHistoryLoading(false)
    setHistoryError(false)
    setViewMode('bookmarks')
  }, [historyController])

  const handleEnterAllView = useCallback(() => {
    setViewMode('all')
    if (open && query.trim()) {
      historyController.schedule(workspaceId, query)
    }
  }, [historyController, open, query, workspaceId])

  const runAndClose = useCallback(
    (fn: () => void) => {
      fn()
      setOpen(false)
    },
    [setOpen]
  )

  const needle = query.trim().toLowerCase()

  const workbenchActionGroups = useMemo(() => {
    const groups = new Map<string, typeof workbenchActions>()
    for (const action of workbenchActions) {
      if (action.showInPalette === false) continue
      if (needle) {
        const haystack = [action.title, action.group ?? '', ...(action.keywords ?? [])]
          .join(' ')
          .toLowerCase()
        if (!haystack.includes(needle)) continue
      }
      const group = action.group || t('commandPalette.actions')
      groups.set(group, [...(groups.get(group) ?? []), action])
    }
    return [...groups.entries()]
  }, [needle, t, workbenchActions])

  const filteredModels = useMemo(() => {
    if (!needle) return availableModels
    return availableModels.filter(({ provider, model }) =>
      `${provider.name} ${model.name} ${model.id}`.toLowerCase().includes(needle)
    )
  }, [availableModels, needle])

  const activeSession = sessions.find((s) => s.id === activeSessionId)
  const projects = useChatStore((s) => s.projects)
  const activeProjectId = useChatStore((s) => s.activeProjectId)
  const projectId = activeSession ? activeSession.projectId : activeProjectId
  const activeProject = projects.find(
    (project) =>
      project.id === projectId && (project.workspaceId ?? 'local-personal') === workspaceId
  )
  const modeOverride = useUIStore((s) =>
    activeSessionId
      ? s.conversationModeBySession[makeSessionModeKey(workspaceId, activeSessionId)]
      : undefined
  )
  const planMode = useUIStore((s) =>
    activeSessionId ? Boolean(s.planModesBySession[activeSessionId]) : false
  )
  const defaultConversationMode = useSettingsStore((s) => s.defaultConversationMode)
  const defaultTaskProfile = useSettingsStore((s) => s.defaultTaskProfile)
  const effectiveMode = resolveEffectiveConversationMode({
    workspaceId,
    sessionId: activeSession?.id ?? null,
    hasActivePlanOrApproval: planMode,
    sessionAppMode: activeSession?.mode,
    sessionTaskProfile: activeSession?.taskProfile,
    prefs: {
      defaultConversationMode,
      nextBySession:
        activeSessionId && modeOverride
          ? { [makeSessionModeKey(workspaceId, activeSessionId)]: modeOverride }
          : {}
    },
    legacyDefaultProfile: defaultTaskProfile
  }).mode
  const prioritizeCodePrompts = shouldPrioritizeCodeQuickPrompts(
    effectiveMode,
    activeSession?.workingFolder ?? activeProject?.workingFolder
  )
  // Old work/code profile commands now resolve through the shared phase-1 mode contract.
  const filteredModes = useMemo<ConversationMode[]>(
    () =>
      CONVERSATION_MODES.filter((item) => {
        if (!needle) return true
        return t(`conversationMode.${item}.label`, { ns: 'chat' })
          .toLowerCase()
          .includes(needle.toLowerCase())
      }),
    [needle, t]
  )

  const quickPrompts = useMemo(
    () =>
      [
        {
          label: t('commandPalette.explainCode'),
          prompt: t('commandPalette.quickPromptText.explainCode')
        },
        {
          label: t('commandPalette.findBugs'),
          prompt: t('commandPalette.quickPromptText.findBugs')
        },
        {
          label: t('commandPalette.addErrorHandling'),
          prompt: t('commandPalette.quickPromptText.addErrorHandling')
        },
        {
          label: t('commandPalette.writeTests'),
          prompt: t('commandPalette.quickPromptText.writeTests')
        },
        {
          label: t('commandPalette.refactor'),
          prompt: t('commandPalette.quickPromptText.refactor')
        },
        {
          label: t('commandPalette.addTypes'),
          prompt: t('commandPalette.quickPromptText.addTypes')
        }
      ].filter((item) => shouldShowCodeQuickPrompt(item.label, needle, prioritizeCodePrompts)),
    [needle, prioritizeCodePrompts, t]
  )

  const sessionRows = useMemo(
    () =>
      mergeSessionAndHistoryResults({
        sessions,
        hits: historyHits,
        query,
        activeSessionId
      }),
    [activeSessionId, historyHits, query, sessions]
  )

  const handleSelectSessionRow = useCallback(
    async (row: MergedSessionSearchRow) => {
      setOpen(false)
      const hadHistoryHit = historyHits.some((hit) => hit.session_id === row.sessionId)
      await openSessionOrFocusDetached(row.sessionId)

      const uiState = useUIStore.getState()
      const chatState = useChatStore.getState()
      const openedLocally =
        uiState.chatView === 'session' && chatState.activeSessionId === row.sessionId

      if (!row.messageId) {
        if (hadHistoryHit) {
          toast.info(
            t('commandPalette.openedWithoutLocator', {
              defaultValue: 'Opened session (message anchor unavailable)'
            })
          )
        }
        return
      }

      const target = {
        workspaceId,
        sessionId: row.sessionId,
        messageId: row.messageId,
        ...(typeof row.sortOrder === 'number' ? { sortOrder: row.sortOrder } : {}),
        nonce: createTargetNonce()
      }

      if (openedLocally) {
        useMessageTargetStore.getState().request(target)
        return
      }

      publishDetachedMessageTarget(target, {
        onAckTimeout: () => {
          toast.info(
            t('commandPalette.detachedLocatorTimeout', {
              defaultValue: 'Focused session window; message could not be located'
            })
          )
        }
      })
    },
    [historyHits, setOpen, t, workspaceId]
  )

  const handleSelectBookmark = useCallback(
    async (ref: BookmarkRef) => {
      setOpen(false)
      await openSessionOrFocusDetached(ref.sessionId)

      const uiState = useUIStore.getState()
      const chatState = useChatStore.getState()
      const openedLocally =
        uiState.chatView === 'session' && chatState.activeSessionId === ref.sessionId

      const target = {
        workspaceId: ref.workspaceId,
        sessionId: ref.sessionId,
        messageId: ref.messageId,
        nonce: createTargetNonce()
      }

      if (openedLocally) {
        useMessageTargetStore.getState().request(target)
        return
      }

      publishDetachedMessageTarget(target, {
        onAckTimeout: () => {
          toast.info(
            t('commandPalette.detachedLocatorTimeout', {
              defaultValue: 'Focused session window; message could not be located'
            })
          )
        }
      })
    },
    [setOpen, t]
  )

  const hasAnyMatches =
    workbenchActionGroups.length > 0 ||
    filteredModels.length > 0 ||
    filteredModes.length > 0 ||
    quickPrompts.length > 0 ||
    sessionRows.length > 0 ||
    historyLoading ||
    historyError

  const quickPromptGroup = quickPrompts.length > 0 && (
    <>
      <CommandGroup heading={t('commandPalette.quickPrompts')}>
        {quickPrompts.map((p) => (
          <CommandItem
            key={p.label}
            value={`prompt:${p.label}`}
            onSelect={() =>
              runAndClose(() => {
                useUIStore.getState().setPendingInsertText(p.prompt)
              })
            }
          >
            <Sparkles className="size-4" />
            <span>{p.label}</span>
          </CommandItem>
        ))}
      </CommandGroup>
    </>
  )

  const sessionGroup = (sessionRows.length > 0 ||
    (Boolean(needle) && (historyLoading || historyError))) && (
    <>
      <CommandGroup heading={t('commandPalette.sessionsGroup')}>
        {historyLoading && needle ? (
          <div className="px-2 py-1.5 text-[12px] text-(--desk-muted)">
            {t('commandPalette.searchingHistory', {
              defaultValue: 'Searching message history…'
            })}
          </div>
        ) : null}
        {historyError && needle ? (
          <div className="flex items-center justify-between gap-2 px-2 py-1.5 text-[12px] text-(--desk-danger)">
            <span>
              {t('commandPalette.historySearchFailed', {
                defaultValue: 'Could not search message history'
              })}
            </span>
            <button
              type="button"
              onClick={() => historyController.schedule(workspaceId, query)}
              className="inline-flex items-center gap-1 rounded-[4px] border border-(--desk-line) px-2 py-0.5 text-[11px] text-(--desk-ink) hover:bg-(--desk-hover)"
            >
              <RotateCcw className="size-3" aria-hidden="true" />
              <span>{t('surfaceState.retry', { defaultValue: 'Try again' })}</span>
            </button>
          </div>
        ) : null}
        {sessionRows.map((row) => (
          <CommandItem
            key={row.sessionId}
            value={`session:${row.sessionId}`}
            onSelect={() => void handleSelectSessionRow(row)}
          >
            {row.mode === 'chat' ? (
              <MessageSquare className="size-4 shrink-0" />
            ) : row.mode === 'clarify' ? (
              <CircleHelp className="size-4 shrink-0" />
            ) : (
              <Code2 className="size-4 shrink-0" />
            )}
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="truncate">
                <HighlightedText
                  text={localizeSessionTitle(row.title, (key: string) => t(key))}
                  query={query}
                />
              </span>
              {row.snippet ? (
                <span className="truncate text-[12px] text-(--desk-muted)">
                  <HighlightedText text={row.snippet} query={query} />
                </span>
              ) : null}
            </div>
            <span className="ml-auto flex shrink-0 items-center gap-1 text-[10px] text-muted-foreground/60">
              {row.pinned && <Pin className="size-2.5" />}
              {t('commandPalette.messageCount', { count: row.messageCount })}
            </span>
          </CommandItem>
        ))}
      </CommandGroup>
    </>
  )

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogHeader className="sr-only">
        <DialogTitle>{t('commandPalette.title')}</DialogTitle>
        <DialogDescription>{t('commandPalette.description')}</DialogDescription>
      </DialogHeader>
      <DialogContent className="overflow-hidden p-0" showCloseButton={false}>
        <Command
          shouldFilter={false}
          className="[&_[cmdk-group-heading]]:text-muted-foreground **:data-[slot=command-input-wrapper]:h-12 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group]]:px-2 [&_[cmdk-group]:not([hidden])_~[cmdk-group]]:pt-0 [&_[cmdk-input-wrapper]_svg]:h-5 [&_[cmdk-input-wrapper]_svg]:w-5 [&_[cmdk-input]]:h-12 [&_[cmdk-item]]:px-2 [&_[cmdk-item]]:py-3 [&_[cmdk-item]_svg]:h-5 [&_[cmdk-item]_svg]:w-5"
        >
          <div className="flex items-center gap-1 border-b border-(--desk-line) px-3 py-1.5">
            <button
              type="button"
              onClick={handleEnterAllView}
              className={`rounded-[5px] px-2 py-1 text-[11px] font-medium transition-colors ${
                viewMode === 'all'
                  ? 'bg-(--desk-selected) text-(--desk-on-selected)'
                  : 'text-(--desk-muted) hover:bg-(--desk-hover)'
              }`}
            >
              {t('commandPalette.viewAll', { defaultValue: 'All' })}
            </button>
            <button
              type="button"
              onClick={handleEnterBookmarksView}
              className={`inline-flex items-center gap-1 rounded-[5px] px-2 py-1 text-[11px] font-medium transition-colors ${
                viewMode === 'bookmarks'
                  ? 'bg-(--desk-selected) text-(--desk-on-selected)'
                  : 'text-(--desk-muted) hover:bg-(--desk-hover)'
              }`}
            >
              <Bookmark className="size-3" aria-hidden="true" />
              <span>{t('commandPalette.viewBookmarks', { defaultValue: 'Bookmarks' })}</span>
            </button>
          </div>
          <CommandInput
            value={query}
            onValueChange={handleQueryChange}
            placeholder={
              viewMode === 'bookmarks'
                ? t('bookmarkIndex.searchPlaceholder', {
                    defaultValue: 'Filter bookmarks in this workspace…'
                  })
                : t('commandPalette.placeholder')
            }
          />
          <CommandList>
            {viewMode === 'bookmarks' ? (
              <BookmarkIndex
                workspaceId={workspaceId}
                query={query}
                onSelectBookmark={(ref) => void handleSelectBookmark(ref)}
              />
            ) : (
              <>
                {!hasAnyMatches && <CommandEmpty>{t('commandPalette.noResults')}</CommandEmpty>}
                {prioritizeCodePrompts && quickPromptGroup}
                {sessionGroup}
                {!prioritizeCodePrompts && quickPromptGroup}
                {!needle && (
                  <CommandGroup
                    heading={t('commandPalette.navigationGroup', { defaultValue: 'Views' })}
                  >
                    <CommandItem value="view:bookmarks" onSelect={handleEnterBookmarksView}>
                      <Bookmark className="size-4" aria-hidden="true" />
                      <span>
                        {t('bookmarkIndex.openCommand', {
                          defaultValue: 'Browse workspace bookmarks'
                        })}
                      </span>
                    </CommandItem>
                  </CommandGroup>
                )}

                {/* Quick Actions */}
                {workbenchActionGroups.map(([group, actions]) => (
                  <CommandGroup key={group} heading={group}>
                    {actions.map((action) => (
                      <CommandItem
                        key={action.id}
                        value={`action:${action.id}`}
                        disabled={action.enabledWhen ? !action.enabledWhen() : false}
                        onSelect={() => runAndClose(() => void action.run())}
                      >
                        <Sparkles className="size-4" />
                        <span>{action.title}</span>
                        {action.shortcut && <CommandShortcut>{action.shortcut}</CommandShortcut>}
                      </CommandItem>
                    ))}
                  </CommandGroup>
                ))}

                {/* Switch Model */}
                {(filteredModels.length > 0 || !needle) && (
                  <>
                    {workbenchActionGroups.length > 0 && <CommandSeparator />}
                    <CommandGroup heading={t('commandPalette.switchModel')}>
                      {filteredModels.length === 0 ? (
                        <CommandItem disabled>{t('commandPalette.noAvailableModels')}</CommandItem>
                      ) : (
                        filteredModels.map(({ provider, model }) => (
                          <CommandItem
                            key={`${provider.id}:${model.id}`}
                            value={`model:${provider.id}:${model.id}`}
                            disabled={
                              activeSession
                                ? activeSession.modelSelectionMode === 'manual' &&
                                  provider.id === activeSession.providerId &&
                                  model.id === activeSession.modelId
                                : provider.id === mainModelRoute.providerId &&
                                  model.id === mainModelRoute.modelId &&
                                  useSettingsStore.getState().mainModelSelectionMode === 'manual'
                            }
                            onSelect={() =>
                              runAndClose(() => {
                                if (activeSession) {
                                  useChatStore
                                    .getState()
                                    .setSessionModelManual(activeSession.id, provider.id, model.id)
                                  if (activeSession.pluginId) {
                                    void useChannelStore
                                      .getState()
                                      .updateChannel(activeSession.pluginId, {
                                        providerId: provider.id,
                                        model: model.id
                                      })
                                  }
                                } else {
                                  if (provider.id !== mainModelRoute.providerId) {
                                    mainModelRoute.setProvider(provider.id)
                                  }
                                  mainModelRoute.setModel(model.id)
                                  useSettingsStore
                                    .getState()
                                    .updateSettings({ mainModelSelectionMode: 'manual' })
                                }
                                toast.success(
                                  t('commandPalette.modelSelected', { model: model.name })
                                )
                              })
                            }
                          >
                            <Cpu className="size-4" />
                            <span>{model.name}</span>
                            <CommandShortcut>{provider.name}</CommandShortcut>
                          </CommandItem>
                        ))
                      )}
                    </CommandGroup>
                  </>
                )}

                {filteredModes.length > 0 && (
                  <>
                    <CommandSeparator />
                    <CommandGroup heading={t('commandPalette.switchProfile')}>
                      {filteredModes.map((item) => {
                        const reason = getCurrentModeBlockReason(item)
                        const reasonText =
                          reason === 'running'
                            ? t('conversationMode.lockedRunning', {
                                ns: 'chat',
                                defaultValue: 'Mode is locked while the current turn is running'
                              })
                            : reason === 'pending-approval'
                              ? t('conversationMode.lockedApproval', {
                                  ns: 'chat',
                                  defaultValue: 'Resolve pending approval before switching mode'
                                })
                              : reason === 'active-plan'
                                ? t('commandPalette.modeActivePlan', {
                                    defaultValue: 'Finish the active plan before switching mode'
                                  })
                                : reason === 'project-required'
                                  ? t('commandPalette.modeProjectRequired', {
                                      defaultValue: 'Plan mode requires a project session'
                                    })
                                  : reason === 'acp-unavailable'
                                    ? t('conversationMode.acp.unavailable', {
                                        ns: 'chat',
                                        defaultValue: 'Delegation is unavailable in this session'
                                      })
                                    : reason === 'no-session'
                                      ? t('commandPalette.modeSessionRequired', {
                                          defaultValue: 'Open a single session to switch its mode'
                                        })
                                      : undefined
                        return (
                          <CommandItem
                            key={item}
                            value={`conversation-mode:${item}`}
                            disabled={Boolean(reason)}
                            title={reasonText}
                            onSelect={() => {
                              if (
                                useChatStore.getState().activeSessionId !== activeSessionId ||
                                useWorkspaceStore.getState().activeWorkspaceId !== workspaceId ||
                                getCurrentModeBlockReason(item)
                              )
                                return
                              runAndClose(() =>
                                applyConversationModeToSession(item, activeSessionId)
                              )
                            }}
                          >
                            <MessageSquare className="size-4" />
                            <span>
                              {t(`conversationMode.${item}.label`, {
                                ns: 'chat',
                                defaultValue: item
                              })}
                            </span>
                            {reasonText && <span className="ml-auto text-xs">{reasonText}</span>}
                          </CommandItem>
                        )
                      })}
                    </CommandGroup>
                  </>
                )}
              </>
            )}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  )
}
