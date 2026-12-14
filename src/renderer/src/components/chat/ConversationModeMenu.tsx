import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { Check, ChevronDown, Code2, Compass, MessageSquare, Network, Zap } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@renderer/components/ui/dropdown-menu'
import { cn } from '@renderer/lib/utils'
import {
  canSwitchConversationMode,
  CONVERSATION_MODES,
  type ConversationMode
} from '@renderer/lib/conversation-mode'

interface ConversationModeMenuProps {
  mode: ConversationMode
  isLegacyClarify?: boolean
  isRunning?: boolean
  hasPendingApproval?: boolean
  acpAvailable?: boolean
  acpUnavailableReason?: string
  defaultMode?: ConversationMode
  onSelectMode: (mode: ConversationMode) => void
  onSetDefaultMode?: (mode: ConversationMode) => void
  className?: string
}

function renderModeIcon(mode: ConversationMode): React.JSX.Element {
  const cls = 'size-3.5 shrink-0'
  switch (mode) {
    case 'chat':
      return <MessageSquare className={cls} />
    case 'execute':
      return <Zap className={cls} />
    case 'code':
      return <Code2 className={cls} />
    case 'plan':
      return <Compass className={cls} />
    case 'acp':
      return <Network className={cls} />
  }
}

export function ConversationModeMenu({
  mode,
  isLegacyClarify = false,
  isRunning = false,
  hasPendingApproval = false,
  acpAvailable = true,
  acpUnavailableReason,
  defaultMode,
  onSelectMode,
  onSetDefaultMode,
  className
}: ConversationModeMenuProps): React.JSX.Element {
  const { t } = useTranslation('chat')
  const switchState = canSwitchConversationMode({ isRunning, hasPendingApproval })

  const getModeLabel = (m: ConversationMode): string => {
    switch (m) {
      case 'chat':
        return t('conversationMode.chat.label', { defaultValue: 'Q&A' })
      case 'execute':
        return t('conversationMode.execute.label', { defaultValue: 'Execute' })
      case 'code':
        return t('conversationMode.code.label', { defaultValue: 'Code' })
      case 'plan':
        return t('conversationMode.plan.label', { defaultValue: 'Plan' })
      case 'acp':
        return t('conversationMode.acp.label', { defaultValue: 'ACP (Delegate)' })
    }
  }

  const getModeDescription = (m: ConversationMode): string => {
    switch (m) {
      case 'chat':
        return t('conversationMode.chat.description', {
          defaultValue: 'Answer and explain without automatic writes or commands'
        })
      case 'execute':
        return t('conversationMode.execute.description', {
          defaultValue: 'General tasks, research, documents, and workflows'
        })
      case 'code':
        return t('conversationMode.code.description', {
          defaultValue: 'Code edits, diffs, verification, and Git workflow'
        })
      case 'plan':
        return t('conversationMode.plan.description', {
          defaultValue: 'Investigate, clarify, and produce a reviewable plan first'
        })
      case 'acp':
        return t('conversationMode.acp.description', {
          defaultValue: 'Coordinator reads only and delegates edits and verification to sub-agents'
        })
    }
  }

  const acpDisabledText =
    acpUnavailableReason ??
    t('conversationMode.acp.unavailable', {
      defaultValue: 'Delegation is unavailable in this session'
    })

  const disabledReason = !switchState.allowed
    ? switchState.reason === 'running'
      ? t('conversationMode.lockedRunning', {
          defaultValue: 'Mode is locked while the current turn is running'
        })
      : t('conversationMode.lockedApproval', {
          defaultValue: 'Resolve pending approval before switching mode'
        })
    : undefined

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={!switchState.allowed}>
        <button
          type="button"
          data-testid="conversation-mode-trigger"
          title={disabledReason}
          className={cn(
            'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-accent/70 px-3 text-xs leading-[18px] font-medium text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-60',
            className
          )}
        >
          {renderModeIcon(mode)}
          <span className="truncate">
            {isLegacyClarify
              ? t('conversationMode.legacyClarify', { defaultValue: 'Clarify (Legacy)' })
              : getModeLabel(mode)}
          </span>
          <ChevronDown className="size-3.5 shrink-0 opacity-70" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        side="top"
        sideOffset={6}
        className="w-[272px] rounded-[10px] p-1.5"
      >
        {CONVERSATION_MODES.map((item) => {
          const selected = item === mode && !isLegacyClarify
          const itemDisabled = item === 'acp' && !acpAvailable
          return (
            <DropdownMenuItem
              key={item}
              disabled={itemDisabled}
              title={itemDisabled ? acpDisabledText : undefined}
              onSelect={() => {
                if (itemDisabled) return
                onSelectMode(item)
              }}
              className="flex items-start gap-2.5 rounded-[6px] px-2 py-2"
            >
              <span className="mt-0.5 text-muted-foreground">{renderModeIcon(item)}</span>
              <span className="min-w-0 flex-1">
                <span className="block text-[13px] leading-[18px] font-medium text-foreground">
                  {getModeLabel(item)}
                </span>
                <span className="block text-[11px] leading-[16px] text-muted-foreground">
                  {getModeDescription(item)}
                </span>
                {itemDisabled && (
                  <span className="mt-0.5 block text-[11px] leading-[15px] text-amber-600 dark:text-amber-400">
                    {acpDisabledText}
                  </span>
                )}
              </span>
              {selected && <Check className="mt-0.5 size-3.5 shrink-0 text-primary" />}
            </DropdownMenuItem>
          )
        })}
        {onSetDefaultMode && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={mode === 'acp' && !acpAvailable}
              onSelect={() => onSetDefaultMode(mode)}
              className="flex items-center justify-between rounded-[6px] px-2 py-1.5 text-[12px] text-muted-foreground"
            >
              <span>
                {t('conversationMode.setAsDefault', {
                  defaultValue: 'Set as default for new conversations'
                })}
              </span>
              {defaultMode === mode && <Check className="size-3.5 shrink-0 text-primary" />}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
