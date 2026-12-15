import * as React from 'react'
import { Check, ChevronDown, Settings2, ShieldAlert, ShieldCheck } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@renderer/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { cn } from '@renderer/lib/utils'

export type ComposerPermissionMode = 'default' | 'whitelist' | 'full-access'

export function PermissionModeDropdown({
  permissionMode,
  onChangeMode,
  onOpenPermissionSettings
}: {
  permissionMode: ComposerPermissionMode
  onChangeMode: (nextMode: ComposerPermissionMode) => void
  onOpenPermissionSettings: () => void
}): React.JSX.Element {
  const { t } = useTranslation('chat')

  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className={cn(
                'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors',
                permissionMode === 'full-access'
                  ? 'bg-amber-500/12 text-amber-700 hover:bg-amber-500/18 dark:text-amber-300'
                  : permissionMode === 'whitelist'
                    ? 'bg-primary/10 text-primary hover:bg-primary/15'
                    : 'bg-muted/65 text-foreground/80 hover:bg-muted hover:text-foreground'
              )}
              data-composer-group="permission"
              aria-label={t('permission.mode.label')}
            >
              {permissionMode === 'full-access' ? (
                <ShieldAlert className="size-3.5 shrink-0" />
              ) : (
                <ShieldCheck className="size-3.5 shrink-0" />
              )}
              <span className="max-w-20 truncate">
                {permissionMode === 'full-access'
                  ? t('permission.mode.fullAccess')
                  : permissionMode === 'whitelist'
                    ? t('permission.mode.whitelist')
                    : t('permission.mode.defaultShort', {
                        defaultValue: t('permission.mode.default')
                      })}
              </span>
              <ChevronDown className="size-3 shrink-0 opacity-65" />
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>
          {permissionMode === 'full-access'
            ? t('permission.mode.fullAccess')
            : permissionMode === 'whitelist'
              ? t('permission.mode.whitelist')
              : t('permission.mode.default')}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align="start"
        className="w-[276px] rounded-2xl border-border/60 p-1.5 shadow-lg"
      >
        <DropdownMenuLabel className="px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
          {t('permission.mode.label', { defaultValue: '权限模式' })}
        </DropdownMenuLabel>
        {(
          [
            {
              value: 'default',
              title: t('permission.mode.default'),
              desc: t('permission.mode.defaultDesc', {
                defaultValue: '修改文件或执行命令前先征求确认'
              })
            },
            {
              value: 'whitelist',
              title: t('permission.mode.whitelist'),
              desc: t('permission.mode.whitelistDesc', {
                defaultValue: '命中的安全规则自动放行，其余询问'
              })
            },
            {
              value: 'full-access',
              title: t('permission.mode.fullAccess'),
              desc: t('permission.mode.fullAccessDesc', {
                defaultValue: '自动批准所有工具与终端命令执行'
              })
            }
          ] as const
        ).map((option) => {
          const selected = permissionMode === option.value
          return (
            <DropdownMenuItem
              key={option.value}
              onSelect={() => onChangeMode(option.value)}
              className={cn(
                'flex items-start gap-2.5 rounded-xl px-2.5 py-2',
                selected && 'bg-primary/8'
              )}
            >
              {option.value === 'full-access' ? (
                <ShieldAlert className="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
              ) : (
                <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
              )}
              <div className="min-w-0 flex-1">
                <div className="text-xs font-medium text-foreground">{option.title}</div>
                <div className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
                  {option.desc}
                </div>
              </div>
              {selected && <Check className="mt-0.5 size-3.5 shrink-0 text-primary" />}
            </DropdownMenuItem>
          )
        })}
        <DropdownMenuSeparator className="my-1" />
        <DropdownMenuItem
          onSelect={onOpenPermissionSettings}
          className="flex items-center gap-2 rounded-xl px-2.5 py-2 text-xs text-muted-foreground hover:text-foreground"
        >
          <Settings2 className="size-3.5 shrink-0" />
          <span>{t('permission.mode.manageWhitelist')}</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
