import type * as React from 'react'
import { Briefcase, CircleHelp, Code2, MessageSquare } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Skeleton } from '@renderer/components/ui/skeleton'
import {
  applySuggestedPromptToComposer,
  getMessageColumnClass,
  getMessageColumnCompactClass
} from './message-list-helpers'

export const modeHints = {
  chat: {
    icon: <MessageSquare className="size-12 text-muted-foreground/20" />,
    titleKey: 'messageList.startConversation',
    descKey: 'messageList.startConversationDesc'
  },
  clarify: {
    icon: <CircleHelp className="size-12 text-muted-foreground/20" />,
    titleKey: 'messageList.startClarify',
    descKey: 'messageList.startClarifyDesc'
  },
  cowork: {
    icon: <Briefcase className="size-12 text-muted-foreground/20" />,
    titleKey: 'messageList.startCowork',
    descKey: 'messageList.startCoworkDesc'
  },
  execute: {
    icon: <Briefcase className="size-12 text-muted-foreground/20" />,
    titleKey: 'messageList.startCowork',
    descKey: 'messageList.startCoworkDesc'
  },
  code: {
    icon: <Code2 className="size-12 text-muted-foreground/20" />,
    titleKey: 'messageList.startCoding',
    descKey: 'messageList.startCodingDesc'
  }
}

export type MessageListMode = keyof typeof modeHints

export function MessageListLoadingSkeleton({
  fullWidth
}: {
  fullWidth: boolean
}): React.JSX.Element {
  return (
    <div className="flex flex-1 flex-col gap-4 overflow-hidden px-4 pt-6">
      {[0, 1, 2].map((index) => (
        <div
          key={index}
          className={`${getMessageColumnClass(fullWidth)} space-y-2 ${
            index % 2 === 0 ? 'self-start' : 'self-end'
          }`}
        >
          <Skeleton className="h-3 w-3/5 bg-muted/50" />
          <Skeleton className="h-3 w-4/5 bg-muted/40" />
          <Skeleton className="h-3 w-1/2 bg-muted/30" />
        </div>
      ))}
    </div>
  )
}

export function MessageListEmptyState({
  mode,
  fullWidth,
  activeProjectId,
  activeProjectName,
  activeWorkingFolder
}: {
  mode: MessageListMode
  fullWidth: boolean
  activeProjectId?: string
  activeProjectName: string | null
  activeWorkingFolder?: string
}): React.JSX.Element {
  const { t } = useTranslation('chat')
  const hint = modeHints[mode]
  const projectScoped = Boolean(activeProjectId)
  const emptyTitle = projectScoped
    ? t('messageList.homeTitleBuildQuestion', {
        name: activeProjectName ?? t('messageList.thisWorkspace')
      })
    : mode === 'chat'
      ? t('messageList.homeTitleChatQuestion')
      : t(hint.titleKey)

  const suggestedPrompts =
    mode === 'chat'
      ? [
          t('messageList.analyzeSituation'),
          t('messageList.summarizeMeeting'),
          t('messageList.createPptOutline')
        ]
      : activeWorkingFolder
        ? [
            t('messageList.summarizeProject'),
            t('messageList.findBugs'),
            t('messageList.addErrorHandling')
          ]
        : [
            t('messageList.reviewCodebase'),
            t('messageList.addTests'),
            t('messageList.refactorError')
          ]

  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-6 text-center">
      <div
        className={`flex flex-col items-center gap-3 ${getMessageColumnCompactClass(fullWidth)}`}
      >
        <div>
          <p className="text-[18px] font-semibold tracking-tight text-foreground/92 sm:text-[19px]">
            {emptyTitle}
          </p>
          <p className="mt-2 text-sm leading-6 text-muted-foreground/70 sm:text-[14px]">
            {projectScoped ? t('messageList.startCodingDesc') : t(hint.descKey)}
          </p>
        </div>
      </div>

      <div className="mt-6 flex max-w-[520px] flex-wrap justify-center gap-2">
        {suggestedPrompts.map((prompt) => (
          <button
            key={prompt}
            type="button"
            className="rounded-md border border-border/60 bg-background/50 px-3 py-1.5 text-[11px] text-muted-foreground/70 transition-colors hover:bg-muted/50 hover:text-foreground"
            onClick={() => applySuggestedPromptToComposer(prompt)}
          >
            {prompt}
          </button>
        ))}
      </div>
    </div>
  )
}
