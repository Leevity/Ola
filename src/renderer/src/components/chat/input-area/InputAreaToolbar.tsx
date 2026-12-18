import * as React from 'react'
import { ArrowUp, FileText, FolderOpen, Globe, Square, Trash2, Wand2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@renderer/components/ui/button'
import { Spinner } from '@renderer/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger
} from '@renderer/components/ui/alert-dialog'
import { cn } from '@renderer/lib/utils'
import type { ConversationMode } from '@renderer/lib/conversation-mode'
import type { MessageRequestModelMeta } from '@renderer/lib/api/types'
import type { AppPluginId } from '@renderer/lib/app-plugin/types'
import { ConversationModeMenu } from '../ConversationModeMenu'
import { SkillsMenu } from '../SkillsMenu'
import { ModelSwitcher } from '../ModelSwitcher'
import { ContextRing } from './ContextRing'
import { ReadOnlyModelBadge } from './input-area-helpers'
import { PermissionModeDropdown, type ComposerPermissionMode } from './PermissionModeDropdown'
import { VoiceInputButton } from './VoiceInputButton'

export function InputAreaToolbar({
  bottomToolbarRef,
  composerVariant,
  hideModeSwitch,
  resolvedConversationMode,
  isStreaming,
  hasPendingApproval,
  acpAvailable,
  defaultConversationMode,
  onSelectConversationMode,
  onSetDefaultConversationMode,
  showPermissionModeControl,
  permissionMode,
  onPermissionModeChange,
  onOpenPermissionSettings,
  onSelectSkill,
  onSelectCommand,
  onSelectPlugin,
  onAttachMedia,
  disabled,
  inputDraftHydrated,
  activeProjectId,
  planMode,
  goalModeEnabled,
  projectScoped,
  workingFolder,
  isOptimizing,
  pendingImageReads,
  onPlanModeChange,
  onGoalModeChange,
  canToggleWebSearch,
  webSearchEnabled,
  onToggleWebSearch,
  onSelectFolder,
  hideWorkingFolderPicker,
  onOpenTemplates,
  readOnlyModel,
  modelRoute,
  draftSessionId,
  onCompressContext,
  isContextCompressing,
  showInlineClearConversation,
  hasMessages,
  queuedMessagesCount,
  onClearConversation,
  text,
  onOptimizePrompt,
  canSend,
  onSend,
  onStop,
  onVoiceTranscript
}: {
  bottomToolbarRef: React.RefObject<HTMLDivElement | null>
  composerVariant: 'session' | 'project'
  hideModeSwitch: boolean
  resolvedConversationMode: {
    mode: ConversationMode
    isLegacyClarify: boolean
    isLockedByRun: boolean
  }
  isStreaming: boolean
  hasPendingApproval: boolean
  acpAvailable: boolean
  defaultConversationMode?: ConversationMode
  onSelectConversationMode: (mode: ConversationMode) => void
  onSetDefaultConversationMode: (mode: ConversationMode) => void
  showPermissionModeControl: boolean
  permissionMode: ComposerPermissionMode
  onPermissionModeChange: (mode: ComposerPermissionMode) => void
  onOpenPermissionSettings: () => void
  onSelectSkill: (name: string) => void
  onSelectCommand: (name: string) => void
  onSelectPlugin: (pluginId: AppPluginId) => void
  onAttachMedia: () => void
  disabled: boolean
  inputDraftHydrated: boolean
  activeProjectId: string | null | undefined
  planMode: boolean
  goalModeEnabled: boolean
  projectScoped: boolean
  workingFolder?: string
  isOptimizing: boolean
  pendingImageReads: number
  onPlanModeChange: (enabled: boolean) => void
  onGoalModeChange: (enabled: boolean) => void
  canToggleWebSearch: boolean
  webSearchEnabled: boolean
  onToggleWebSearch: () => void
  onSelectFolder?: () => void
  hideWorkingFolderPicker: boolean
  onOpenTemplates: () => void
  readOnlyModel?: MessageRequestModelMeta | null
  modelRoute: 'main' | 'fast'
  draftSessionId: string | null | undefined
  onCompressContext?: () => void
  isContextCompressing: boolean
  showInlineClearConversation: boolean
  hasMessages: boolean
  queuedMessagesCount: number
  onClearConversation: () => Promise<void>
  text: string
  onOptimizePrompt: () => void
  canSend: boolean
  onSend: () => void
  onStop?: () => void
  onVoiceTranscript?: (text: string, autoSend: boolean) => void
}): React.JSX.Element {
  const { t } = useTranslation('chat')
  const composerIconControlClass = 'composer-control size-7 rounded-full'

  return (
    <div
      ref={bottomToolbarRef}
      className="composer-toolbar relative z-20 mt-1 flex h-11 shrink-0 items-center justify-between gap-3 px-3 pb-1"
    >
      <div className="flex w-full items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto pr-1 [scrollbar-width:none]">
          {!hideModeSwitch && (
            <ConversationModeMenu
              mode={resolvedConversationMode.mode}
              isLegacyClarify={resolvedConversationMode.isLegacyClarify}
              isRunning={resolvedConversationMode.isLockedByRun || isStreaming}
              hasPendingApproval={hasPendingApproval}
              acpAvailable={acpAvailable}
              defaultMode={defaultConversationMode}
              onSelectMode={onSelectConversationMode}
              onSetDefaultMode={onSetDefaultConversationMode}
              className="conversation-mode-trigger"
            />
          )}
          {showPermissionModeControl && (
            <PermissionModeDropdown
              permissionMode={permissionMode}
              onChangeMode={onPermissionModeChange}
              onOpenPermissionSettings={onOpenPermissionSettings}
            />
          )}
          <SkillsMenu
            onSelectSkill={onSelectSkill}
            onSelectCommand={onSelectCommand}
            onSelectPlugin={onSelectPlugin}
            onAttachMedia={onAttachMedia}
            disabled={disabled || isStreaming || !inputDraftHydrated}
            projectId={activeProjectId}
            showChannels
            triggerClassName=""
            menuClassName="composer-flyout"
            showModeToggles={!hideModeSwitch}
            planModeEnabled={planMode}
            goalModeEnabled={goalModeEnabled}
            planModeDisabled={disabled || isStreaming || (!projectScoped && !workingFolder)}
            goalModeDisabled={disabled || isStreaming || isOptimizing || pendingImageReads > 0}
            onPlanModeChange={onPlanModeChange}
            onGoalModeChange={onGoalModeChange}
          />
          <span className="flex shrink-0 items-center gap-0.5" data-composer-group="capability">
            {canToggleWebSearch && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className={composerIconControlClass}
                    data-active={webSearchEnabled ? 'true' : 'false'}
                    onClick={onToggleWebSearch}
                    disabled={disabled || isStreaming}
                  >
                    <Globe className="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  {webSearchEnabled
                    ? t('input.disableWebSearch', { defaultValue: 'Disable web search' })
                    : t('input.enableWebSearch', { defaultValue: 'Enable web search' })}
                </TooltipContent>
              </Tooltip>
            )}
            {onSelectFolder && !hideWorkingFolderPicker && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className={composerIconControlClass}
                    onClick={onSelectFolder}
                  >
                    <FolderOpen className="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{t('input.selectFolder')}</TooltipContent>
              </Tooltip>
            )}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={disabled || isOptimizing}
                  onClick={onOpenTemplates}
                  className={composerIconControlClass}
                  aria-label={t('promptTemplates.openButton', {
                    ns: 'layout',
                    defaultValue: 'Prompt templates'
                  })}
                >
                  <FileText className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {t('promptTemplates.openButton', {
                  ns: 'layout',
                  defaultValue: 'Prompt templates'
                })}
              </TooltipContent>
            </Tooltip>
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <div className="shrink-0" data-composer-group="model">
            {readOnlyModel !== undefined ? (
              <ReadOnlyModelBadge model={readOnlyModel} />
            ) : (
              <ModelSwitcher modelRoute={modelRoute} sessionId={draftSessionId} />
            )}
          </div>
          <ContextRing
            sessionId={draftSessionId}
            onCompressContext={onCompressContext}
            isCompressing={isContextCompressing}
            isStreaming={isStreaming}
          />

          {showInlineClearConversation && hasMessages && !isStreaming && (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="composer-control rounded-lg"
                  data-tone="danger"
                  aria-label={t('input.clearConversation')}
                  title={t('input.clearConversation')}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent size="sm">
                <AlertDialogHeader>
                  <AlertDialogTitle>{t('input.clearConfirmTitle')}</AlertDialogTitle>
                  <AlertDialogDescription>
                    {queuedMessagesCount > 0
                      ? t('input.clearConfirmDescWithQueue', {
                          defaultValue:
                            'This will delete all messages in this conversation and clear {{count}} pending messages in the current session. This action cannot be undone.',
                          count: queuedMessagesCount
                        })
                      : t('input.clearConfirmDesc')}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel size="sm">
                    {t('action.cancel', { ns: 'common' })}
                  </AlertDialogCancel>
                  <AlertDialogAction
                    variant="destructive"
                    size="sm"
                    onClick={() => void onClearConversation()}
                  >
                    {t('action.clear', { ns: 'common' })}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}

          {onVoiceTranscript && (
            <VoiceInputButton
              disabled={disabled || isOptimizing || !inputDraftHydrated}
              onTranscript={onVoiceTranscript}
              sessionId={draftSessionId}
            />
          )}

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                className={composerIconControlClass}
                aria-label={isOptimizing ? t('input.optimizing') : t('input.optimizePrompt')}
                onClick={onOptimizePrompt}
                disabled={!text.trim() || disabled || isOptimizing}
              >
                {isOptimizing ? <Spinner className="size-3.5" /> : <Wand2 className="size-3.5" />}
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {isOptimizing ? t('input.optimizing') : t('input.optimizePrompt')}
            </TooltipContent>
          </Tooltip>

          {isStreaming ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  size="icon-sm"
                  className="composer-send size-7 rounded-full"
                  aria-label={t('input.stopTooltip')}
                  data-composer-variant={composerVariant}
                  onClick={onStop}
                >
                  <Square className="size-3 fill-current" aria-hidden="true" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t('input.stopTooltip')}</TooltipContent>
            </Tooltip>
          ) : (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  size="icon-sm"
                  className={cn(
                    'size-7 rounded-full transition-colors',
                    canSend
                      ? 'composer-send'
                      : 'bg-muted text-muted-foreground/50 hover:bg-muted disabled:opacity-100'
                  )}
                  aria-label={t('input.sendTooltip')}
                  data-composer-variant={composerVariant}
                  onMouseDown={(event) => {
                    event.preventDefault()
                  }}
                  onClick={onSend}
                  disabled={!canSend}
                >
                  <ArrowUp className="size-3.5" strokeWidth={2.25} aria-hidden="true" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t('input.sendTooltip')}</TooltipContent>
            </Tooltip>
          )}
        </div>
      </div>
    </div>
  )
}
