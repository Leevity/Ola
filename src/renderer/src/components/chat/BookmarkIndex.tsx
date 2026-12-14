import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Bookmark, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { CommandEmpty, CommandGroup, CommandItem } from '@renderer/components/ui/command'
import {
  type BookmarkRef,
  type BookmarkSessionGroup,
  filterBookmarkGroups,
  loadWorkspaceBookmarkIndex,
  subscribeWorkspaceBookmarkInvalidation
} from '@renderer/lib/bookmark-index'
import { removeConversationBookmark } from '@renderer/lib/conversation-bookmarks'
import { LOCAL_PERSONAL_WORKSPACE_ID } from '@renderer/lib/workspace-context'
import { useChatStore } from '@renderer/stores/chat-store'
import { useWorkspaceStore } from '@renderer/stores/workspace-store'

interface BookmarkIndexProps {
  workspaceId: string
  query: string
  onSelectBookmark: (ref: BookmarkRef) => void
}

export function BookmarkIndex({
  workspaceId,
  query,
  onSelectBookmark
}: BookmarkIndexProps): React.JSX.Element {
  const { t } = useTranslation('layout')
  const sessions = useChatStore((s) => s.sessions)
  const olaWorkspaces = useWorkspaceStore((s) => s.olaWorkspaces)

  const [groups, setGroups] = useState<BookmarkSessionGroup[]>([])
  const [loading, setLoading] = useState(true)
  const [malformedCount, setMalformedCount] = useState(0)
  const [reloadTick, setReloadTick] = useState(0)
  const [confirmRemoveRef, setConfirmRemoveRef] = useState<BookmarkRef | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  const workspaceSessions = useMemo(
    () =>
      sessions.filter(
        (session) => (session.workspaceId ?? LOCAL_PERSONAL_WORKSPACE_ID) === workspaceId
      ),
    [sessions, workspaceId]
  )

  const sessionIdSet = useMemo(
    () => new Set(workspaceSessions.map((session) => session.id)),
    [workspaceSessions]
  )

  const accessibleWorkspaceIds = useMemo(
    () => [LOCAL_PERSONAL_WORKSPACE_ID, ...olaWorkspaces.map((item) => item.id)],
    [olaWorkspaces]
  )

  const getLoadedCompleteMessageIds = useCallback((session: { id: string }) => {
    const state = useChatStore.getState()
    const sessionMeta = state.sessions.find((item) => item.id === session.id)
    if (!sessionMeta || !sessionMeta.messagesLoaded || sessionMeta.loadedRangeStart > 0) {
      return null
    }
    const loadedMessages = state.getSessionMessages(session.id)
    if (loadedMessages.length < sessionMeta.messageCount) {
      return null
    }
    return new Set(loadedMessages.map((msg) => msg.id))
  }, [])

  useEffect(() => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setLoading(true)
    setConfirmRemoveRef(null)

    void loadWorkspaceBookmarkIndex({
      workspaceId,
      sessions: workspaceSessions,
      accessibleWorkspaceIds,
      signal: controller.signal,
      getLoadedCompleteMessageIds
    }).then((result) => {
      if (controller.signal.aborted || result.aborted) return
      setGroups(result.groups)
      setMalformedCount(result.malformedSessionIds.length)
      setLoading(false)
    })

    return () => {
      controller.abort()
    }
  }, [
    accessibleWorkspaceIds,
    getLoadedCompleteMessageIds,
    reloadTick,
    workspaceId,
    workspaceSessions
  ])

  useEffect(() => {
    return subscribeWorkspaceBookmarkInvalidation({
      sessionIds: sessionIdSet,
      onInvalidate: () => setReloadTick((tick) => tick + 1)
    })
  }, [sessionIdSet])

  const filteredGroups = useMemo(() => filterBookmarkGroups(groups, query), [groups, query])

  const handleConfirmRemove = useCallback(() => {
    if (!confirmRemoveRef) return
    removeConversationBookmark(confirmRemoveRef.sessionId, confirmRemoveRef.messageId)
    setConfirmRemoveRef(null)
    setReloadTick((tick) => tick + 1)
  }, [confirmRemoveRef])

  return (
    <>
      {malformedCount > 0 && (
        <div className="px-3 py-1.5 text-[11px] text-(--desk-warning)">
          {t('bookmarkIndex.malformedWarning', {
            count: malformedCount,
            defaultValue: 'Skipped unreadable bookmark data in {{count}} session(s).'
          })}
        </div>
      )}

      {confirmRemoveRef && (
        <div className="mx-2 my-1 flex items-center justify-between gap-2 rounded-[6px] border border-(--desk-line) bg-(--desk-panel-muted) px-2.5 py-1.5 text-[12px]">
          <span className="truncate text-(--desk-ink)">
            {t('bookmarkIndex.confirmRemoveText', {
              title: confirmRemoveRef.title,
              defaultValue: 'Remove missing bookmark from "{{title}}"?'
            })}
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setConfirmRemoveRef(null)}
              className="rounded-[4px] border border-(--desk-line) px-2 py-0.5 text-[11px] text-(--desk-muted) hover:bg-(--desk-hover)"
            >
              {t('bookmarkIndex.cancel', { defaultValue: 'Cancel' })}
            </button>
            <button
              type="button"
              onClick={handleConfirmRemove}
              className="rounded-[4px] bg-(--desk-danger) px-2 py-0.5 text-[11px] text-white hover:opacity-90"
            >
              {t('bookmarkIndex.confirmRemove', { defaultValue: 'Remove' })}
            </button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="px-3 py-6 text-center text-[12px] text-(--desk-muted)">
          {t('bookmarkIndex.loading', { defaultValue: 'Loading workspace bookmarks…' })}
        </div>
      ) : filteredGroups.length === 0 ? (
        <CommandEmpty>
          {t('bookmarkIndex.empty', { defaultValue: 'No bookmarks in this workspace yet.' })}
        </CommandEmpty>
      ) : (
        filteredGroups.map((group) => (
          <CommandGroup key={group.sessionId} heading={`${group.title} (${group.entries.length})`}>
            {group.entries.map((entry) => (
              <CommandItem
                key={`${entry.ref.sessionId}:${entry.ref.messageId}`}
                value={`bookmark:${entry.ref.sessionId}:${entry.ref.messageId}:${entry.ref.title}:${entry.order}`}
                onSelect={() => onSelectBookmark(entry.ref)}
              >
                <Bookmark className="size-4 shrink-0 text-(--desk-accent)" aria-hidden="true" />
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <span className="truncate">{entry.ref.title}</span>
                  <span className="shrink-0 rounded-[4px] border border-(--desk-line) px-1.5 py-0.5 text-[10px] text-(--desk-muted)">
                    #{entry.order}
                  </span>
                  {entry.possiblyStale && (
                    <span className="shrink-0 text-[11px] text-(--desk-warning)">
                      {t('bookmarkIndex.staleTag', { defaultValue: 'Missing' })}
                    </span>
                  )}
                </div>
                {entry.possiblyStale && (
                  <button
                    type="button"
                    aria-label={t('bookmarkIndex.removeStaleAria', {
                      defaultValue: 'Remove invalid bookmark'
                    })}
                    onClick={(event) => {
                      event.stopPropagation()
                      setConfirmRemoveRef(entry.ref)
                    }}
                    className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-[4px] border border-(--desk-line) px-1.5 py-0.5 text-[11px] text-(--desk-muted) hover:bg-(--desk-hover) hover:text-(--desk-danger)"
                  >
                    <Trash2 className="size-3" aria-hidden="true" />
                    <span>{t('bookmarkIndex.remove', { defaultValue: 'Remove' })}</span>
                  </button>
                )}
              </CommandItem>
            ))}
          </CommandGroup>
        ))
      )}
    </>
  )
}
