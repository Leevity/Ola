import React from 'react'

export interface AccountSyncSettingsCardProps {
  enabled: boolean
  lastSyncAt?: number | null
  lastCursor?: number
  disabled?: boolean
  onToggle: (enabled: boolean) => void | Promise<void>
  onSyncNow?: () => void | Promise<void>
}

/**
 * Account-level E2EE sync toggle card (default OFF).
 * Independent of WebDAV sync; disabling leaves local data untouched.
 */
export const AccountSyncSettingsCard: React.FC<AccountSyncSettingsCardProps> = ({
  enabled,
  lastSyncAt,
  lastCursor = 0,
  disabled = false,
  onToggle,
  onSyncNow
}) => {
  return (
    <div className="rounded-lg border border-border bg-card p-4 space-y-3">
      <div className="flex items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="text-sm font-medium text-foreground">账号同步（端到端加密）</div>
          <p className="text-xs text-muted-foreground">
            在登录同一 Ola 账号的桌面与移动设备间以 E2EE
            密文增量同步会话、任务、定时任务、简报与记忆。服务端仅保存密文，默认关闭。
          </p>
        </div>
        <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer select-none">
          <input
            type="checkbox"
            checked={enabled}
            disabled={disabled}
            onChange={(e) => {
              void onToggle(e.target.checked)
            }}
            aria-label="开启账号同步"
          />
          <span>{enabled ? '已开启' : '未开启'}</span>
        </label>
      </div>
      {enabled && (
        <div className="flex items-center justify-between pt-2 border-t border-border text-xs text-muted-foreground">
          <span>
            游标 #{lastCursor}
            {lastSyncAt ? ` · 上次同步 ${new Date(lastSyncAt).toLocaleString()}` : ''}
          </span>
          {onSyncNow && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                void onSyncNow()
              }}
              className="px-2.5 py-1 rounded border border-border text-foreground hover:bg-accent disabled:opacity-50"
            >
              立即同步
            </button>
          )}
        </div>
      )}
    </div>
  )
}
