import React from 'react'

export interface ChannelMainSessionToggleProps {
  pluginId: string
  pluginName?: string
  mergeIntoMainSession: boolean
  allowGroupMerge?: boolean
  disabled?: boolean
  onChange: (next: { mergeIntoMainSession: boolean; allowGroupMerge: boolean }) => void
}

/**
 * WP-3.2 Channel settings toggle: "并入主会话" (default OFF).
 * Group chats remain separate unless explicitly opted in.
 */
export const ChannelMainSessionToggle: React.FC<ChannelMainSessionToggleProps> = ({
  pluginId,
  pluginName,
  mergeIntoMainSession,
  allowGroupMerge = false,
  disabled = false,
  onChange
}) => {
  return (
    <div
      className="rounded-lg border border-border/60 bg-card/50 p-3 space-y-2"
      data-testid={`channel-main-session-toggle-${pluginId}`}
    >
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="text-xs font-medium text-foreground">
            并入主会话{pluginName ? ` · ${pluginName}` : ''}
          </div>
          <div className="text-[11px] text-muted-foreground">
            开启后，该频道的私聊消息将路由到统一主会话；默认关闭，仍按频道/会话隔离。
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={mergeIntoMainSession}
          disabled={disabled}
          onClick={() =>
            onChange({
              mergeIntoMainSession: !mergeIntoMainSession,
              allowGroupMerge: !mergeIntoMainSession ? allowGroupMerge : false
            })
          }
          className={`inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
            mergeIntoMainSession ? 'bg-primary' : 'bg-muted'
          } ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
        >
          <span
            className={`inline-block h-3.5 w-3.5 rounded-full bg-background shadow transition-transform ${
              mergeIntoMainSession ? 'translate-x-4' : 'translate-x-1'
            }`}
          />
        </button>
      </div>

      {mergeIntoMainSession && (
        <label className="flex items-center gap-2 text-[11px] text-muted-foreground">
          <input
            type="checkbox"
            checked={allowGroupMerge}
            disabled={disabled}
            onChange={(e) =>
              onChange({
                mergeIntoMainSession,
                allowGroupMerge: e.target.checked
              })
            }
          />
          <span>同时允许群聊并入主会话（默认关闭，建议保持关闭以避免上下文混杂）</span>
        </label>
      )}
    </div>
  )
}
