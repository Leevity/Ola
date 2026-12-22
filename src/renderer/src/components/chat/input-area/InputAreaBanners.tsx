import * as React from 'react'
import { AlertTriangle, ClipboardList, FolderOpen, Target } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@renderer/components/ui/button'
import { cn } from '@renderer/lib/utils'
import type { AppMode } from '@renderer/stores/ui-store'

export function InputAreaBanners({
  composerWidthClass,
  hasApiKey,
  isSignedIn = false,
  needsWorkingFolder,
  mode,
  planMode,
  projectScoped,
  workingFolder,
  hideWorkingFolderIndicator,
  hasPendingGoalMode,
  onOpenProviderSettings,
  onOpenAccountLogin,
  onSelectFolder,
  onExitPlanMode
}: {
  composerWidthClass: string
  hasApiKey: boolean
  isSignedIn?: boolean
  needsWorkingFolder: boolean
  mode: AppMode
  planMode: boolean
  projectScoped: boolean
  workingFolder?: string
  hideWorkingFolderIndicator: boolean
  hasPendingGoalMode: boolean
  onOpenProviderSettings: () => void
  onOpenAccountLogin?: () => void
  onSelectFolder?: () => void
  onExitPlanMode: () => void
}): React.JSX.Element {
  const { t } = useTranslation('chat')

  return (
    <>
      {!hasApiKey &&
        (!isSignedIn && onOpenAccountLogin ? (
          <div
            className={cn(
              composerWidthClass,
              'mb-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-left text-xs text-amber-700 dark:text-amber-400'
            )}
          >
            <div className="flex min-w-0 items-center gap-2">
              <AlertTriangle className="size-3.5 shrink-0" />
              <span>
                {t('input.noApiKeyLoginHint', {
                  defaultValue:
                    '未配置 API Key，登录 Ola 账号即可使用免费模型额度，或前往设置配置。'
                })}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                className="h-6 rounded-md px-2.5 text-[11px]"
                onClick={onOpenAccountLogin}
              >
                {t('input.loginForFreeQuota', { defaultValue: '登录使用免费额度' })}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 rounded-md px-2 text-[11px] text-amber-700 hover:bg-amber-500/10 hover:text-amber-800 dark:text-amber-300"
                onClick={onOpenProviderSettings}
              >
                {t('input.openProviderSettingsShort', { defaultValue: '配置 API Key' })}
              </Button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            className={cn(
              composerWidthClass,
              'mb-2 flex items-center gap-2 rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-left text-xs text-amber-600 transition-colors hover:bg-amber-500/10 dark:text-amber-400'
            )}
            onClick={onOpenProviderSettings}
          >
            <AlertTriangle className="size-3.5 shrink-0" />
            <span>{t('input.noApiKey')}</span>
          </button>
        ))}

      {needsWorkingFolder && onSelectFolder && (
        <button
          type="button"
          className={cn(
            composerWidthClass,
            'mb-2 flex items-center gap-2 rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-left text-xs text-amber-600 transition-colors hover:bg-amber-500/10 dark:text-amber-400'
          )}
          onClick={onSelectFolder}
        >
          <FolderOpen className="size-3.5 shrink-0" />
          <span>{t('input.noWorkingFolder', { mode })}</span>
        </button>
      )}

      {planMode && projectScoped && (
        <div
          className={cn(
            composerWidthClass,
            'mb-2 flex items-center justify-between gap-2 rounded-md border border-violet-500/30 bg-violet-500/5 px-3 py-1.5'
          )}
        >
          <div className="flex items-center gap-1.5 text-xs text-violet-600 dark:text-violet-400">
            <ClipboardList className="size-3.5 shrink-0" />
            <span>
              {t('input.planModeActive', {
                defaultValue: 'Plan Mode — exploring codebase, no file changes'
              })}
            </span>
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="h-5 px-1.5 text-[10px] text-violet-600 dark:text-violet-400 hover:bg-violet-500/10"
            onClick={onExitPlanMode}
          >
            {t('input.exitPlanMode', { defaultValue: 'Exit Plan Mode' })}
          </Button>
        </div>
      )}

      {workingFolder && !hideWorkingFolderIndicator && (
        <div className="mb-2 flex items-center gap-1.5 text-xs text-muted-foreground">
          <FolderOpen className="size-3" />
          <span className="truncate">{workingFolder}</span>
        </div>
      )}

      {hasPendingGoalMode && (
        <div
          className={cn(
            composerWidthClass,
            'mb-2 flex items-center gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/5 px-3 py-1.5 text-xs text-emerald-700 dark:text-emerald-300'
          )}
        >
          <Target className="size-3.5 shrink-0" />
          <span>
            {t('input.pendingGoalBanner', {
              defaultValue:
                'Goal pursuit is ready. Your next text message will be used as the goal and sent normally.'
            })}
          </span>
        </div>
      )}
    </>
  )
}
