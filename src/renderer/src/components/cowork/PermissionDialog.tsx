import { useEffect, useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Badge } from '@renderer/components/ui/badge'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import { useSettingsStore } from '@renderer/stores/settings-store'
import { useSshStore } from '@renderer/stores/ssh-store'
import {
  createPermissionRuleId,
  isCommandRuleTool,
  suggestBashRulePattern,
  validatePermissionRulePattern,
  type PermissionRuleMode
} from '../../../../shared/permission-policy'
import {
  ShieldAlert,
  FileEdit,
  Terminal,
  FolderOpen,
  Trash2,
  FileSearch,
  Search,
  ListChecks,
  Eye,
  MessageCircle,
  AtSign,
  Bell,
  Table
} from 'lucide-react'
import { useAgentStore } from '@renderer/stores/agent-store'
import { useChatStore } from '@renderer/stores/chat-store'
import { approvalRememberKey } from '@renderer/hooks/use-runtime-approval'
import type { ToolCallState } from '@renderer/lib/agent/types'

export const toolMeta: Record<
  string,
  { icon: React.ReactNode; label: string; risk: 'low' | 'medium' | 'high' }
> = {
  Read: { icon: <Eye className="size-4 text-muted-foreground" />, label: 'Read File', risk: 'low' },
  Write: {
    icon: <FileEdit className="size-4 text-blue-500" />,
    label: 'Write File',
    risk: 'medium'
  },
  Edit: {
    icon: <FileEdit className="size-4 text-amber-500" />,
    label: 'Edit File',
    risk: 'medium'
  },
  Bash: {
    icon: <Terminal className="size-4 text-red-500" />,
    label: 'Shell Command',
    risk: 'high'
  },
  PowerShell: {
    icon: <Terminal className="size-4 text-red-500" />,
    label: 'PowerShell Command',
    risk: 'high'
  },
  LS: {
    icon: <FolderOpen className="size-4 text-muted-foreground" />,
    label: 'List Directory',
    risk: 'low'
  },
  Glob: {
    icon: <FileSearch className="size-4 text-muted-foreground" />,
    label: 'Find Files',
    risk: 'low'
  },
  Grep: {
    icon: <Search className="size-4 text-muted-foreground" />,
    label: 'Search in Files',
    risk: 'low'
  },
  TaskCreate: {
    icon: <ListChecks className="size-4 text-blue-500" />,
    label: 'Create Task',
    risk: 'low'
  },
  TaskGet: {
    icon: <ListChecks className="size-4 text-muted-foreground" />,
    label: 'Get Task',
    risk: 'low'
  },
  TaskUpdate: {
    icon: <ListChecks className="size-4 text-blue-500" />,
    label: 'Update Task',
    risk: 'low'
  },
  TaskList: {
    icon: <ListChecks className="size-4 text-muted-foreground" />,
    label: 'List Tasks',
    risk: 'low'
  },
  Delete: { icon: <Trash2 className="size-4 text-destructive" />, label: 'Delete', risk: 'high' },
  PluginSendMessage: {
    icon: <MessageCircle className="size-4 text-amber-500" />,
    label: 'Send Plugin Message',
    risk: 'medium'
  },
  PluginReplyMessage: {
    icon: <MessageCircle className="size-4 text-amber-500" />,
    label: 'Reply via Plugin',
    risk: 'medium'
  },
  PluginGetGroupMessages: {
    icon: <MessageCircle className="size-4 text-muted-foreground" />,
    label: 'Read Group Messages',
    risk: 'low'
  },
  PluginGetCurrentChatMessages: {
    icon: <MessageCircle className="size-4 text-muted-foreground" />,
    label: 'Read Current Chat',
    risk: 'low'
  },
  FeishuSendImage: {
    icon: <MessageCircle className="size-4 text-amber-500" />,
    label: 'Send Feishu Image',
    risk: 'medium'
  },
  FeishuSendFile: {
    icon: <MessageCircle className="size-4 text-amber-500" />,
    label: 'Send Feishu File',
    risk: 'medium'
  },
  FeishuListChatMembers: {
    icon: <MessageCircle className="size-4 text-muted-foreground" />,
    label: 'List Feishu Members',
    risk: 'low'
  },
  FeishuAtMember: {
    icon: <AtSign className="size-4 text-amber-500" />,
    label: 'Mention Feishu Member',
    risk: 'medium'
  },
  FeishuSendUrgent: {
    icon: <Bell className="size-4 text-red-500" />,
    label: 'Send Urgent Push',
    risk: 'high'
  },
  FeishuBitableListApps: {
    icon: <Table className="size-4 text-muted-foreground" />,
    label: 'List Bitable Apps',
    risk: 'low'
  },
  FeishuBitableListTables: {
    icon: <Table className="size-4 text-muted-foreground" />,
    label: 'List Bitable Tables',
    risk: 'low'
  },
  FeishuBitableListFields: {
    icon: <Table className="size-4 text-muted-foreground" />,
    label: 'List Bitable Fields',
    risk: 'low'
  },
  FeishuBitableGetRecords: {
    icon: <Table className="size-4 text-muted-foreground" />,
    label: 'Get Bitable Records',
    risk: 'low'
  },
  FeishuBitableCreateRecords: {
    icon: <Table className="size-4 text-amber-500" />,
    label: 'Create Bitable Records',
    risk: 'medium'
  },
  FeishuBitableUpdateRecords: {
    icon: <Table className="size-4 text-amber-500" />,
    label: 'Update Bitable Records',
    risk: 'medium'
  },
  FeishuBitableDeleteRecords: {
    icon: <Table className="size-4 text-red-500" />,
    label: 'Delete Bitable Records',
    risk: 'high'
  },
  desktop_act: {
    icon: <ShieldAlert className="size-4 text-amber-500" />,
    label: '桌面操作',
    risk: 'high'
  },
  desktop_open: {
    icon: <FolderOpen className="size-4 text-amber-500" />,
    label: '打开应用或链接',
    risk: 'medium'
  },
  desktop_observe: {
    icon: <Eye className="size-4 text-muted-foreground" />,
    label: '观测桌面',
    risk: 'low'
  },
  desktop_guide: {
    icon: <Eye className="size-4 text-muted-foreground" />,
    label: '屏幕引导',
    risk: 'low'
  },
  desktop_stop: {
    icon: <ShieldAlert className="size-4 text-red-500" />,
    label: '桌面急停',
    risk: 'medium'
  }
}

const KEY_SYMBOL_MAP: Record<string, string> = {
  CMD: '⌘',
  COMMAND: '⌘',
  META: '⌘',
  SUPER: '⌘',
  CTRL: '⌃',
  CONTROL: '⌃',
  ALT: '⌥',
  OPTION: '⌥',
  SHIFT: '⇧',
  ENTER: '↵',
  RETURN: '↵',
  ESC: 'Esc',
  ESCAPE: 'Esc',
  TAB: 'Tab',
  SPACE: 'Space',
  BACKSPACE: '⌫',
  DELETE: '⌦'
}

function formatKeyCombo(keys: unknown): string {
  if (!Array.isArray(keys)) return ''
  return keys
    .filter((key): key is string => typeof key === 'string' && key.trim().length > 0)
    .map((key) => KEY_SYMBOL_MAP[key.trim().toUpperCase()] ?? key.trim().toUpperCase())
    .join('')
}

function formatDesktopStep(step: Record<string, unknown>): string {
  const kind = typeof step.kind === 'string' ? step.kind : ''
  if (kind === 'press_key') {
    const combo = formatKeyCombo(step.keys)
    return combo ? `按下快捷键 ${combo}` : '按下键盘快捷键'
  }
  if (kind === 'type_text' || kind === 'type_element') {
    const text = typeof step.text === 'string' ? step.text : ''
    const preview = text.length > 60 ? `${text.slice(0, 60)}…` : text
    const target = typeof step.elementId === 'number' ? `（元素 #${step.elementId}）` : ''
    return `输入文本${target}：${preview}`
  }
  if (kind === 'click_element') {
    return typeof step.elementId === 'number' ? `点击元素 #${step.elementId}` : '点击界面元素'
  }
  if (kind === 'double_click_element') {
    return typeof step.elementId === 'number' ? `双击元素 #${step.elementId}` : '双击界面元素'
  }
  if (kind === 'right_click_element') {
    return typeof step.elementId === 'number' ? `右键元素 #${step.elementId}` : '右键界面元素'
  }
  if (kind === 'click_point') {
    const x = typeof step.x === 'number' ? Math.round(step.x) : '?'
    const y = typeof step.y === 'number' ? Math.round(step.y) : '?'
    return `点击坐标 (${x}, ${y})`
  }
  if (kind === 'scroll') return '滚动窗口内容'
  if (kind === 'wait') {
    const ms = typeof step.ms === 'number' ? step.ms : undefined
    return ms ? `等待 ${ms}ms` : '短暂等待'
  }
  return kind || '执行桌面动作'
}

export function formatToolSummary(name: string, input: Record<string, unknown>): string | null {
  if (name === 'Bash' || name === 'Shell' || name === 'PowerShell')
    return String(input.command ?? '')
  if (name === 'Write') return `Create/overwrite: ${input.file_path ?? input.path ?? ''}`
  if (name === 'Edit') return `Edit: ${input.file_path ?? input.path ?? ''}`
  if (name === 'Read') return `Read: ${input.file_path ?? input.path ?? ''}`
  if (name === 'Glob') return `Pattern: ${input.pattern ?? ''} in ${input.path ?? '.'}`
  if (name === 'Grep') return `Search: "${input.pattern ?? ''}" in ${input.path ?? '.'}`
  if (name === 'LS') return `List: ${input.path ?? '.'}`
  if (name === 'Delete') return `Delete: ${input.file_path ?? input.path ?? ''}`
  if (name === 'TaskCreate') return `Create task: ${input.title ?? input.subject ?? ''}`
  if (name === 'TaskGet') return `Get task: #${input.taskId ?? ''}`
  if (name === 'TaskUpdate')
    return `Update task: #${input.taskId ?? ''}${input.status ? ` → ${input.status}` : ''}`
  if (name === 'TaskList') return `List all tasks`
  if (name === 'Task') return `[${input.subagent_type ?? '?'}] ${input.description ?? ''}`
  if (name === 'desktop_act') {
    const steps = Array.isArray(input.steps) ? input.steps : []
    const lines = steps
      .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object')
      .map(formatDesktopStep)
    return lines.length > 0 ? lines.join(' → ') : null
  }
  if (name === 'desktop_open') {
    if (typeof input.app === 'string' && input.app.trim()) return `打开应用「${input.app.trim()}」`
    if (typeof input.url === 'string' && input.url.trim()) return `打开链接 ${input.url.trim()}`
    return null
  }
  return null
}

interface PermissionDialogProps {
  toolCall: ToolCallState | null
  onAllow: () => void
  onDeny: () => void
}

export function PermissionDialog({
  toolCall,
  onAllow,
  onDeny
}: PermissionDialogProps): React.JSX.Element {
  const { t } = useTranslation('chat')
  const permissionPolicy = useSettingsStore((s) => s.permissionPolicy)
  const updateSettings = useSettingsStore((s) => s.updateSettings)
  const [ruleEditorOpen, setRuleEditorOpen] = useState(false)
  const [rulePattern, setRulePattern] = useState('')
  const [ruleMode, setRuleMode] = useState<PermissionRuleMode>('wildcard')

  useEffect(() => {
    setRuleEditorOpen(false)
    setRulePattern('')
    setRuleMode('wildcard')
  }, [toolCall?.id])

  const isShellTool = !!toolCall && isCommandRuleTool(toolCall.name)
  const shellCommand = isShellTool ? String(toolCall.input.command ?? '') : ''
  const ruleError = ruleEditorOpen
    ? validatePermissionRulePattern({ pattern: rulePattern, mode: ruleMode })
    : null

  const handleAllowForSession = (): void => {
    if (!toolCall) return
    useAgentStore.getState().addApprovedTool(approvalRememberKey(toolCall))
    onAllow()
  }

  const handleAllowAndWhitelist = (): void => {
    if (!toolCall) return
    if (isShellTool) {
      setRulePattern(suggestBashRulePattern(shellCommand))
      setRuleMode('wildcard')
      setRuleEditorOpen(true)
      return
    }
    if (!permissionPolicy.whitelistedTools.includes(toolCall.name)) {
      updateSettings({
        permissionPolicy: {
          ...permissionPolicy,
          whitelistedTools: [...permissionPolicy.whitelistedTools, toolCall.name]
        }
      })
    }
    toast.success(t('permission.whitelistAddedTool', { tool: toolCall.name }))
    onAllow()
  }

  const handleSaveRuleAndAllow = (): void => {
    const pattern = rulePattern.trim()
    if (!pattern || ruleError) return
    const exists = permissionPolicy.bashAllowRules.some(
      (rule) => rule.pattern === pattern && rule.mode === ruleMode
    )
    if (!exists) {
      updateSettings({
        permissionPolicy: {
          ...permissionPolicy,
          bashAllowRules: [
            ...permissionPolicy.bashAllowRules,
            { id: createPermissionRuleId(), pattern, mode: ruleMode, enabled: true }
          ]
        }
      })
    }
    toast.success(t('permission.whitelistAddedRule', { pattern }))
    onAllow()
  }

  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (!toolCall) return
      // Ignore IME composition keystrokes (keyCode 229 covers the first keydown
      // of a composition, before isComposing turns true) and keys typed into
      // editable fields, so y/n shortcuts cannot hijack normal typing.
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return
      const target = e.target
      if (target instanceof HTMLElement) {
        const tagName = target.tagName.toLowerCase()
        if (tagName === 'textarea' || tagName === 'input' || target.isContentEditable) return
      }
      // While the whitelist rule editor is open, Y/N must not resolve the dialog.
      if (ruleEditorOpen) {
        if (e.key === 'Escape') {
          e.preventDefault()
          setRuleEditorOpen(false)
        }
        return
      }
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault()
        onAllow()
        return
      }
      if (e.key === 'y' || e.key === 'Y') {
        e.preventDefault()
        onAllow()
      }
      if (e.key === 'n' || e.key === 'N' || e.key === 'Escape') {
        e.preventDefault()
        onDeny()
      }
    },
    [toolCall, onAllow, onDeny, ruleEditorOpen]
  )

  useEffect(() => {
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [handleKeyDown])

  const meta = toolCall ? toolMeta[toolCall.name] : null
  const summary = toolCall ? formatToolSummary(toolCall.name, toolCall.input) : null
  const riskColor =
    meta?.risk === 'high'
      ? 'text-red-500'
      : meta?.risk === 'medium'
        ? 'text-amber-500'
        : 'text-muted-foreground'
  const activeSession = useChatStore((s) => {
    const id = toolCall?.sessionId ?? s.activeSessionId
    return id ? s.sessions.find((sess) => sess.id === id) : undefined
  })
  const workingFolder = activeSession?.workingFolder
  const sshConnection = useSshStore((s) =>
    activeSession?.sshConnectionId
      ? s.connections.find((conn) => conn.id === activeSession.sshConnectionId)
      : undefined
  )
  const environmentLabel = activeSession?.sshConnectionId
    ? `SSH · ${sshConnection?.name || sshConnection?.host || activeSession.sshConnectionId}`
    : t('permission.envLocal', { defaultValue: 'Local' })

  if (!toolCall) return <></>

  return (
    <div
      role="dialog"
      aria-modal="false"
      aria-label={t('permission.title')}
      className="fixed bottom-24 left-1/2 z-50 w-[min(480px,calc(100vw-2rem))] -translate-x-1/2 rounded-xl border border-border bg-background/95 p-4 shadow-2xl ring-1 ring-black/5 backdrop-blur-md dark:ring-white/10"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2 text-sm font-semibold text-foreground">
          <ShieldAlert className={`size-4 shrink-0 ${riskColor}`} />
          <span className="truncate">{t('permission.title')}</span>
        </div>
        <Badge
          variant={activeSession?.sshConnectionId ? 'destructive' : 'secondary'}
          className="shrink-0 font-mono text-[10px]"
        >
          {environmentLabel}
        </Badge>
      </div>

      <div className="mt-3 space-y-2.5 text-sm text-muted-foreground">
        <div className="flex flex-wrap items-center gap-2">
          {meta?.icon ?? <ShieldAlert className="size-4 text-muted-foreground" />}
          <span className="text-sm text-foreground">{meta?.label ?? toolCall.name}</span>
          <Badge variant="outline" className="font-mono text-[10px]">
            {toolCall.name}
          </Badge>
          {meta && (
            <Badge
              variant={meta.risk === 'high' ? 'destructive' : 'secondary'}
              className="px-1.5 text-[9px]"
            >
              {meta.risk === 'high'
                ? t('permission.dangerous')
                : meta.risk === 'medium'
                  ? t('permission.caution')
                  : t('permission.safe')}
            </Badge>
          )}
        </div>
        {summary && (
          <pre className="max-h-40 overflow-y-auto overflow-x-hidden rounded-md bg-muted px-3 py-2 font-mono text-xs text-foreground whitespace-pre-wrap break-words">
            {summary}
          </pre>
        )}
        {ruleEditorOpen && isShellTool && (
          <div className="space-y-2 rounded-md border p-3">
            <p className="text-xs font-medium text-foreground">
              {t('permission.whitelistEditorTitle')}
            </p>
            <Input
              value={rulePattern}
              autoFocus
              className={`font-mono text-xs ${
                ruleError ? 'border-red-500 focus-visible:ring-red-500' : ''
              }`}
              onChange={(event) => setRulePattern(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') handleSaveRuleAndAllow()
              }}
            />
            <div className="flex items-center gap-1">
              <Button
                variant={ruleMode === 'wildcard' ? 'secondary' : 'ghost'}
                size="sm"
                className="h-6 px-2 text-xs"
                onClick={() => setRuleMode('wildcard')}
              >
                {t('permission.whitelistModeWildcard')}
              </Button>
              <Button
                variant={ruleMode === 'regex' ? 'secondary' : 'ghost'}
                size="sm"
                className="h-6 px-2 text-xs"
                onClick={() => setRuleMode('regex')}
              >
                {t('permission.whitelistModeRegex')}
              </Button>
            </div>
            {ruleError && (
              <p className="text-xs text-red-600 dark:text-red-400">
                {t('permission.whitelistInvalidPattern', { error: ruleError })}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => setRuleEditorOpen(false)}>
                {t('action.cancel', { ns: 'common' })}
              </Button>
              <Button
                size="sm"
                disabled={!rulePattern.trim() || !!ruleError}
                onClick={handleSaveRuleAndAllow}
              >
                {t('permission.whitelistSave')}
              </Button>
            </div>
          </div>
        )}
        {workingFolder &&
          ['Bash', 'Shell', 'PowerShell', 'Write', 'Edit', 'Delete', 'LS', 'Glob', 'Grep'].includes(
            toolCall.name
          ) && (
            <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground/70">
              <FolderOpen className="size-3 shrink-0" />
              <span className="truncate">{workingFolder}</span>
            </div>
          )}
        <details className="group">
          <summary className="cursor-pointer text-xs text-muted-foreground transition-colors hover:text-foreground">
            {t('permission.showFullInput')}
          </summary>
          <pre className="mt-1 max-h-36 max-w-full overflow-x-auto overflow-y-auto rounded-md bg-muted p-2.5 text-[11px] leading-relaxed whitespace-pre-wrap break-words">
            {JSON.stringify(toolCall.input, null, 2)}
          </pre>
        </details>
      </div>

      <div className="mt-3.5 border-t border-border/60 pt-3">
        <p className="mb-2 text-center text-[10px] text-muted-foreground/60">
          {t('permission.rememberTool')} ·{' '}
          <kbd className="rounded border bg-muted px-1 text-[9px]">Ctrl+Shift+A</kbd>{' '}
          {t('permission.autoApproveAll')}
        </p>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button variant="outline" size="sm" onClick={onDeny}>
            {t('action.deny', { ns: 'common' })}{' '}
            <kbd className="ml-1.5 rounded border bg-muted px-1 text-[10px]">Esc</kbd>
          </Button>
          {permissionPolicy.enabled && !ruleEditorOpen && (
            <Button variant="outline" size="sm" onClick={handleAllowAndWhitelist}>
              {t('permission.allowWhitelist')}
            </Button>
          )}
          <Button variant="secondary" size="sm" onClick={handleAllowForSession}>
            {t('permission.allowForSession', { defaultValue: 'Allow for session' })}
          </Button>
          <Button size="sm" onClick={onAllow}>
            {t('permission.allowOnce', { defaultValue: 'Allow once' })}{' '}
            <kbd className="ml-1.5 rounded border bg-primary-foreground/20 px-1 text-[10px]">
              Ctrl+↵
            </kbd>
          </Button>
        </div>
      </div>
    </div>
  )
}
