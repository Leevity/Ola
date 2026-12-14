import { useCallback, useEffect, useMemo, useRef, type KeyboardEvent } from 'react'
import { Plus, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { localizeSessionTitle } from '@renderer/lib/session-display'
import { openSessionOrFocusDetached } from '@renderer/lib/session-window'
import { workspaceLayoutStorageKey } from '@renderer/lib/workbench/workspace-layout'
import {
  closeSessionInProjectGroup,
  getVisibleSessionTabsForProject,
  projectIdFromKey,
  projectKeyOf
} from '@renderer/lib/workbench/project-session-tabs'
import { useChatStore } from '@renderer/stores/chat-store'
import { useUIStore } from '@renderer/stores/ui-store'
import { useWorkspaceStore } from '@renderer/stores/workspace-store'

const EMPTY_SESSION_TABS: string[] = []

export function SessionTabStrip({
  focusedSessionId
}: {
  focusedSessionId?: string | null
} = {}): React.JSX.Element {
  const { t } = useTranslation('layout')
  const workspaceId = useWorkspaceStore((state) => state.activeWorkspaceId)
  const sessions = useChatStore((state) => state.sessions)
  const activeSessionId = useChatStore((state) => state.activeSessionId)
  const activeProjectId = useChatStore((state) => state.activeProjectId)
  const chatView = useUIStore((state) => state.chatView)
  const scopeKey = workspaceLayoutStorageKey(workspaceId)
  const storedIds = useUIStore(
    (state) => state.sessionTabsByWorkspace[scopeKey] ?? EMPTY_SESSION_TABS
  )
  const openTab = useUIStore((state) => state.openWorkspaceSessionTab)
  const reorderTab = useUIStore((state) => state.reorderWorkspaceSessionTab)
  const closeTab = useUIStore((state) => state.closeWorkspaceSessionTab)
  const scopedSessions = useMemo(
    () =>
      new Map(
        sessions
          .filter((session) => (session.workspaceId ?? 'local-personal') === workspaceId)
          .map((session) => [session.id, session])
      ),
    [sessions, workspaceId]
  )

  const effectiveFocusedId = focusedSessionId ?? activeSessionId
  const currentProjectKey = useMemo(() => {
    const activeSession = effectiveFocusedId ? scopedSessions.get(effectiveFocusedId) : undefined
    if (chatView === 'session' && activeSession) {
      return projectKeyOf(activeSession.projectId)
    }
    return projectKeyOf(activeProjectId)
  }, [activeProjectId, chatView, effectiveFocusedId, scopedSessions])

  const tabIds = useMemo(
    () => getVisibleSessionTabsForProject(storedIds, scopedSessions, currentProjectKey),
    [currentProjectKey, scopedSessions, storedIds]
  )
  const stripRef = useRef<HTMLDivElement | null>(null)
  const selectedTabId =
    chatView === 'session' && effectiveFocusedId && tabIds.includes(effectiveFocusedId)
      ? effectiveFocusedId
      : null

  useEffect(() => {
    if (chatView !== 'session' || !activeSessionId || !scopedSessions.has(activeSessionId)) return
    openTab(workspaceId, activeSessionId)
  }, [activeSessionId, chatView, openTab, scopedSessions, workspaceId])

  useEffect(() => {
    if (!selectedTabId) return
    const strip = stripRef.current
    const tab = strip?.querySelector<HTMLElement>(
      `[data-session-tab-id="${CSS.escape(selectedTabId)}"]`
    )
    if (!strip || !tab) return
    const stripRect = strip.getBoundingClientRect()
    const tabRect = tab.getBoundingClientRect()
    if (tabRect.left >= stripRect.left && tabRect.right <= stripRect.right) return
    const motionLevel = document.documentElement.dataset.motionLevel
    tab.scrollIntoView({
      block: 'nearest',
      inline: 'nearest',
      behavior: motionLevel === 'reduced' || motionLevel === 'off' ? 'auto' : 'smooth'
    })
  }, [selectedTabId])

  const closeSession = useCallback(
    (sessionId: string): void => {
      const { nextActiveSessionId } = closeSessionInProjectGroup(
        storedIds,
        scopedSessions,
        currentProjectKey,
        sessionId,
        activeSessionId
      )
      closeTab(workspaceId, sessionId, activeSessionId)
      if (activeSessionId !== sessionId) return
      if (nextActiveSessionId && scopedSessions.has(nextActiveSessionId)) {
        void openSessionOrFocusDetached(nextActiveSessionId)
        return
      }
      useChatStore.getState().setActiveSession(null)
      const projectId = projectIdFromKey(currentProjectKey)
      if (projectId) {
        useChatStore.getState().setActiveProject(projectId)
        useUIStore.getState().navigateToProject()
      } else {
        useChatStore.getState().setActiveProject(null)
        useUIStore.getState().navigateToHome()
      }
    },
    [activeSessionId, closeTab, currentProjectKey, scopedSessions, storedIds, workspaceId]
  )

  const handleNewConversation = useCallback((): void => {
    const projectId = projectIdFromKey(currentProjectKey)
    useChatStore.getState().setActiveSession(null)
    if (projectId) {
      useChatStore.getState().setActiveProject(projectId)
      useUIStore.getState().navigateToProject()
    } else {
      useChatStore.getState().setActiveProject(null)
      useUIStore.getState().navigateToHome()
    }
    requestAnimationFrame(() => {
      const composer = document.querySelector<HTMLElement>(
        '[data-composer-input="true"], textarea[data-chat-input="true"], textarea'
      )
      composer?.focus()
    })
  }, [currentProjectKey])

  const handleTabKeys = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    const tabs = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
    const index = tabs.indexOf(document.activeElement as HTMLButtonElement)
    if (index < 0) return
    event.preventDefault()
    const direction = event.key === 'ArrowRight' ? 1 : -1
    const next = tabs[(index + direction + tabs.length) % tabs.length]
    next.focus()
    next.click()
  }

  const handleTabReorderKeys = (
    event: KeyboardEvent<HTMLButtonElement>,
    sessionId: string
  ): void => {
    if (!event.altKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
    event.preventDefault()
    event.stopPropagation()
    const index = tabIds.indexOf(sessionId)
    const targetId = tabIds[index + (event.key === 'ArrowLeft' ? -1 : 1)]
    if (!targetId) return
    if (event.key === 'ArrowLeft') reorderTab(workspaceId, sessionId, targetId)
    else reorderTab(workspaceId, targetId, sessionId)
  }

  const tabFocusClass =
    'focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-(--workbench-focus)'

  return (
    <div
      ref={stripRef}
      role="tablist"
      aria-label={t('workspaceTabs.label', { defaultValue: 'Open conversations' })}
      onKeyDown={handleTabKeys}
      className="flex h-8 min-w-0 shrink-0 items-center gap-0.5 overflow-x-auto border-b border-(--workbench-divider) bg-(--workbench-canvas) px-2 text-[13px] leading-[20px] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {tabIds.map((id) => {
        const session = scopedSessions.get(id)!
        const selected = selectedTabId === id
        const displayTitle = localizeSessionTitle(session.title, (key: string) => t(key))
        return (
          <div
            key={id}
            data-session-tab-id={id}
            className="group relative flex min-w-0 shrink-0 items-center"
          >
            <button
              type="button"
              role="tab"
              draggable
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              onClick={() => void openSessionOrFocusDetached(id)}
              onKeyDown={(event) => handleTabReorderKeys(event, id)}
              onDragStart={(event) => event.dataTransfer.setData('text/session-tab', id)}
              onDragOver={(event) => {
                if (event.dataTransfer.types.includes('text/session-tab')) event.preventDefault()
              }}
              onDrop={(event) => {
                event.preventDefault()
                const draggedId = event.dataTransfer.getData('text/session-tab')
                if (draggedId) reorderTab(workspaceId, draggedId, id)
              }}
              title={displayTitle}
              className={`flex h-7 max-w-56 min-w-20 items-center rounded-[6px] pl-2.5 pr-7 text-left text-(--workbench-fg-muted) transition-colors hover:bg-(--workbench-hover) hover:text-(--workbench-fg) ${tabFocusClass} ${selected ? 'bg-(--workbench-selected) font-medium text-(--workbench-fg)' : ''}`}
            >
              <span className="min-w-0 truncate">{displayTitle}</span>
            </button>
            <button
              type="button"
              aria-label={t('workspaceTabs.close', {
                defaultValue: 'Close {{title}} tab',
                title: displayTitle
              })}
              onClick={() => closeSession(id)}
              className="absolute right-1.5 rounded p-0.5 text-(--workbench-fg-muted) opacity-0 transition-[opacity,color,background-color] hover:bg-(--workbench-hover) hover:text-(--workbench-fg) focus-visible:opacity-100 group-hover:opacity-100"
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          </div>
        )
      })}
      <button
        type="button"
        onClick={handleNewConversation}
        className={`flex h-7 shrink-0 items-center gap-1 rounded-[6px] px-2 text-[12px] text-(--workbench-fg-muted) transition-colors hover:bg-(--workbench-hover) hover:text-(--workbench-fg) ${tabFocusClass}`}
      >
        <Plus className="size-3.5" aria-hidden="true" />
        <span>{t('workspaceTabs.newChat', { defaultValue: 'New chat' })}</span>
      </button>
    </div>
  )
}
