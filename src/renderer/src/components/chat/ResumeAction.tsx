import { useCallback, useEffect, useState } from 'react'
import { BookmarkCheck, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import {
  clearResumePoint,
  getResumePoint,
  isResumePointDefinitivelyDeleted,
  type ResumePoint,
  setResumePoint,
  subscribeResumePoint,
  undoResumePointOverwrite
} from '@renderer/lib/resume-point'
import { cn } from '@renderer/lib/utils'
import { LOCAL_PERSONAL_WORKSPACE_ID } from '@renderer/lib/workspace-context'
import { useChatStore } from '@renderer/stores/chat-store'
import { createTargetNonce, useMessageTargetStore } from '@renderer/stores/message-target-store'
import { useWorkspaceStore } from '@renderer/stores/workspace-store'

export function useMessageResumePoint(
  sessionId: string | null | undefined,
  messageId: string | null | undefined
): { isResumePoint: boolean; toggleResumePoint: () => void } {
  const { t } = useTranslation('layout')
  const sessionWorkspaceId = useChatStore((state) =>
    sessionId ? state.sessions.find((item) => item.id === sessionId)?.workspaceId : undefined
  )
  const activeWorkspaceId = useWorkspaceStore((state) => state.activeWorkspaceId)
  const workspaceId = sessionWorkspaceId ?? activeWorkspaceId ?? LOCAL_PERSONAL_WORKSPACE_ID

  const [resumePoint, setResumePointState] = useState<ResumePoint | null>(() =>
    getResumePoint(workspaceId, sessionId)
  )

  useEffect(() => {
    setResumePointState(getResumePoint(workspaceId, sessionId))
    if (!workspaceId || !sessionId) return
    return subscribeResumePoint(workspaceId, sessionId, setResumePointState)
  }, [sessionId, workspaceId])

  const isResumePoint = Boolean(messageId && resumePoint?.messageId === messageId)

  const toggleResumePoint = useCallback(() => {
    if (!workspaceId || !sessionId || !messageId) return

    if (isResumePoint) {
      const cleared = clearResumePoint(workspaceId, sessionId)
      if (!cleared.ok) {
        toast.error(
          t('resumePoint.storageFailed', {
            defaultValue: 'Could not update local resume point.'
          })
        )
      }
      return
    }

    const saved = setResumePoint(workspaceId, sessionId, messageId)
    if (!saved.ok) {
      toast.error(
        t('resumePoint.storageFailed', {
          defaultValue: 'Could not save resume point locally.'
        })
      )
      return
    }

    const previous = saved.previous
    if (previous && previous.messageId !== messageId) {
      toast(
        t('resumePoint.replacedToast', {
          defaultValue: 'Updated resume point'
        }),
        {
          action: {
            label: t('resumePoint.undo', { defaultValue: 'Undo' }),
            onClick: () => {
              const restored = undoResumePointOverwrite({
                workspaceId,
                sessionId,
                expectedUpdatedAt: saved.point.updatedAt,
                expectedMessageId: saved.point.messageId,
                previous
              })
              if (!restored.ok) {
                toast.info(
                  t('resumePoint.undoStale', {
                    defaultValue: 'Resume point was updated elsewhere and cannot be undone.'
                  })
                )
              }
            }
          }
        }
      )
      return
    }

    toast.success(
      t('resumePoint.setToast', {
        defaultValue: 'Marked as resume point'
      })
    )
  }, [isResumePoint, messageId, sessionId, t, workspaceId])

  return { isResumePoint, toggleResumePoint }
}

interface ResumeActionProps {
  workspaceId: string
  sessionId: string
  fullWidth?: boolean
}

export function ResumeAction({
  workspaceId,
  sessionId,
  fullWidth = false
}: ResumeActionProps): React.JSX.Element | null {
  const { t } = useTranslation('layout')
  const [resumePoint, setResumePoint] = useState<ResumePoint | null>(() =>
    getResumePoint(workspaceId, sessionId)
  )

  useEffect(() => {
    setResumePoint(getResumePoint(workspaceId, sessionId))
    return subscribeResumePoint(workspaceId, sessionId, setResumePoint)
  }, [sessionId, workspaceId])

  const handleResume = useCallback(() => {
    if (!resumePoint) return

    const chatState = useChatStore.getState()
    const session = chatState.sessions.find((item) => item.id === sessionId)
    const loadedMessages = chatState.getSessionMessages(sessionId)

    if (
      session &&
      isResumePointDefinitivelyDeleted({
        messageId: resumePoint.messageId,
        sessionLoaded: session.messagesLoaded,
        loadedRangeStart: session.loadedRangeStart,
        loadedMessageIds: new Set(loadedMessages.map((m) => m.id)),
        totalMessageCount: session.messageCount
      })
    ) {
      const cleared = clearResumePoint(workspaceId, sessionId)
      if (!cleared.ok) {
        toast.error(
          t('resumePoint.storageFailed', {
            defaultValue: 'Could not update local resume point.'
          })
        )
        return
      }
      toast.info(
        t('resumePoint.deletedCleared', {
          defaultValue: 'Original message was deleted; resume point cleared.'
        })
      )
      return
    }

    useMessageTargetStore.getState().request({
      workspaceId,
      sessionId,
      messageId: resumePoint.messageId,
      nonce: createTargetNonce()
    })
  }, [resumePoint, sessionId, t, workspaceId])

  const handleClear = useCallback(() => {
    const res = clearResumePoint(workspaceId, sessionId)
    if (!res.ok) {
      toast.error(
        t('resumePoint.storageFailed', {
          defaultValue: 'Could not update local resume point.'
        })
      )
    }
  }, [sessionId, t, workspaceId])

  if (!resumePoint) return null

  return (
    <div className="shrink-0 px-4 pt-1.5">
      <div
        className={cn(
          'mx-auto flex items-center justify-between gap-2 rounded-[8px] border border-(--desk-line) bg-(--desk-panel-muted) px-3 py-1.5 text-[12px] text-(--desk-ink)',
          fullWidth ? 'max-w-none' : 'max-w-[820px]'
        )}
      >
        <button
          type="button"
          onClick={handleResume}
          className="inline-flex min-w-0 items-center gap-1.5 font-medium text-(--desk-ink) hover:text-(--desk-accent)"
        >
          <BookmarkCheck className="size-3.5 shrink-0 text-(--desk-accent)" aria-hidden="true" />
          <span className="truncate">
            {t('resumePoint.resumeLastPosition', { defaultValue: 'Resume last position' })}
          </span>
        </button>
        <button
          type="button"
          onClick={handleClear}
          className="inline-flex shrink-0 items-center gap-1 rounded-[4px] px-1.5 py-0.5 text-[11px] text-(--desk-muted) hover:bg-(--desk-hover) hover:text-(--desk-ink)"
        >
          <X className="size-3" aria-hidden="true" />
          <span>{t('resumePoint.clear', { defaultValue: 'Clear' })}</span>
        </button>
      </div>
    </div>
  )
}
