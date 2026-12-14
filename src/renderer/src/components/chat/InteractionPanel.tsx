import { useCallback, useEffect, useState } from 'react'
import { ShieldAlert, ShieldCheck } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { useShallow } from 'zustand/react/shallow'
import { formatToolSummary, toolMeta } from '@renderer/components/cowork/PermissionDialog'
import { Badge } from '@renderer/components/ui/badge'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import { approvalRememberKey } from '@renderer/hooks/use-runtime-approval'
import { selectSessionPendingApproval } from '@renderer/lib/agent/session-scoped-agent-state'
import { cn } from '@renderer/lib/utils'
import { useAgentStore } from '@renderer/stores/agent-store'
import { useChatStore } from '@renderer/stores/chat-store'
import { useSettingsStore } from '@renderer/stores/settings-store'
import { useSshStore } from '@renderer/stores/ssh-store'
import {
  createPermissionRuleId,
  isCommandRuleTool,
  suggestBashRulePattern,
  validatePermissionRulePattern,
  type PermissionRuleMode
} from '../../../../shared/permission-policy'

export function InteractionPanel({
  sessionId,
  fullWidth = false
}: {
  sessionId: string
  fullWidth?: boolean
}): React.JSX.Element | null {
  const { t } = useTranslation('chat')
  const { pendingApproval, pendingApprovalCount } = useAgentStore(
    useShallow((state) => selectSessionPendingApproval(state, sessionId))
  )
  const resolveApproval = useAgentStore((state) => state.resolveApproval)
  const permissionPolicy = useSettingsStore((state) => state.permissionPolicy)
  const updateSettings = useSettingsStore((state) => state.updateSettings)

  const [ruleEditorOpen, setRuleEditorOpen] = useState(false)
  const [rulePattern, setRulePattern] = useState('')
  const [ruleMode, setRuleMode] = useState<PermissionRuleMode>('wildcard')
  const approvalId = pendingApproval?.id ?? null

  useEffect(() => {
    if (!approvalId) return
    setRuleEditorOpen(false)
    setRulePattern('')
    setRuleMode('wildcard')
  }, [approvalId])

  const activeSession = useChatStore((state) =>
    state.sessions.find((item) => item.id === (pendingApproval?.sessionId ?? sessionId))
  )
  const sshConnection = useSshStore((state) =>
    activeSession?.sshConnectionId
      ? state.connections.find((conn) => conn.id === activeSession.sshConnectionId)
      : undefined
  )

  const handleAllow = useCallback(() => {
    if (!pendingApproval) return
    resolveApproval(pendingApproval.id, true)
  }, [pendingApproval, resolveApproval])

  const handleDeny = useCallback(() => {
    if (!pendingApproval) return
    resolveApproval(pendingApproval.id, false)
  }, [pendingApproval, resolveApproval])

  const handleAllowForSession = useCallback(() => {
    if (!pendingApproval) return
    useAgentStore.getState().addApprovedTool(approvalRememberKey(pendingApproval))
    resolveApproval(pendingApproval.id, true)
  }, [pendingApproval, resolveApproval])

  const isShellTool = !!pendingApproval && isCommandRuleTool(pendingApproval.name)
  const shellCommand = isShellTool ? String(pendingApproval.input.command ?? '') : ''
  const ruleError = ruleEditorOpen
    ? validatePermissionRulePattern({ pattern: rulePattern, mode: ruleMode })
    : null

  const handleAllowAndWhitelist = useCallback(() => {
    if (!pendingApproval) return
    if (isShellTool) {
      setRulePattern(suggestBashRulePattern(shellCommand))
      setRuleMode('wildcard')
      setRuleEditorOpen(true)
      return
    }
    if (!permissionPolicy.whitelistedTools.includes(pendingApproval.name)) {
      updateSettings({
        permissionPolicy: {
          ...permissionPolicy,
          whitelistedTools: [...permissionPolicy.whitelistedTools, pendingApproval.name]
        }
      })
    }
    toast.success(t('permission.whitelistAddedTool', { tool: pendingApproval.name }))
    resolveApproval(pendingApproval.id, true)
  }, [
    isShellTool,
    pendingApproval,
    permissionPolicy,
    resolveApproval,
    shellCommand,
    t,
    updateSettings
  ])

  const handleSaveRuleAndAllow = useCallback(() => {
    if (!pendingApproval) return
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
    resolveApproval(pendingApproval.id, true)
  }, [
    pendingApproval,
    permissionPolicy,
    resolveApproval,
    ruleError,
    ruleMode,
    rulePattern,
    t,
    updateSettings
  ])

  useEffect(() => {
    if (!pendingApproval) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return
      const target = event.target
      if (target instanceof HTMLElement) {
        const tag = target.tagName.toLowerCase()
        if (tag === 'textarea' || tag === 'input' || target.isContentEditable) return
      }
      if (ruleEditorOpen) {
        if (event.key === 'Escape') {
          event.preventDefault()
          setRuleEditorOpen(false)
        }
        return
      }
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault()
        handleAllow()
        return
      }
      if (event.key === 'y' || event.key === 'Y') {
        event.preventDefault()
        handleAllow()
        return
      }
      if (event.key === 'n' || event.key === 'N' || event.key === 'Escape') {
        event.preventDefault()
        handleDeny()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [handleAllow, handleDeny, pendingApproval, ruleEditorOpen])

  if (!pendingApproval) return null

  const meta = toolMeta[pendingApproval.name]
  const summary = formatToolSummary(pendingApproval.name, pendingApproval.input)
  const riskColor =
    meta?.risk === 'high'
      ? 'text-red-500'
      : meta?.risk === 'medium'
        ? 'text-amber-500'
        : 'text-muted-foreground'
  const environmentLabel = activeSession?.sshConnectionId
    ? `SSH · ${sshConnection?.name || sshConnection?.host || activeSession.sshConnectionId}`
    : t('permission.envLocal', { defaultValue: 'Local' })

  return (
    <div
      data-interaction-panel-session={sessionId}
      className={cn('mx-auto w-full px-4 pb-2', fullWidth ? 'max-w-none' : 'max-w-[820px]')}
      aria-live="polite"
    >
      <div className="overflow-hidden rounded-xl border border-border/70 bg-popover/95 shadow-md backdrop-blur-md">
        <div className="flex items-center justify-between gap-2 border-b border-border/50 px-3.5 py-2">
          <div className="flex min-w-0 items-center gap-2 text-xs font-semibold text-foreground">
            <ShieldAlert className={cn('size-4 shrink-0', riskColor)} />
            <span className="truncate">{meta?.label ?? pendingApproval.name}</span>
            {pendingApprovalCount > 1 ? (
              <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
                +{pendingApprovalCount - 1}
              </Badge>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Badge variant="outline" className="h-5 px-1.5 text-[10px] font-normal">
              {environmentLabel}
            </Badge>
            <Badge variant="secondary" className="h-5 px-1.5 font-mono text-[10px] font-normal">
              {pendingApproval.name}
            </Badge>
          </div>
        </div>

        <div className="max-h-[192px] overflow-y-auto px-3.5 py-2.5 text-xs">
          {summary ? (
            <pre className="whitespace-pre-wrap break-all font-mono text-[11.5px] leading-relaxed text-foreground/90">
              {summary}
            </pre>
          ) : (
            <pre className="whitespace-pre-wrap break-all font-mono text-[11px] leading-relaxed text-muted-foreground">
              {JSON.stringify(pendingApproval.input, null, 2)}
            </pre>
          )}

          {ruleEditorOpen ? (
            <div className="mt-3 space-y-2 rounded-lg border border-border/60 bg-muted/30 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-foreground">
                  {t('permission.addRuleTitle', { defaultValue: 'Add command allow rule' })}
                </span>
                <div className="flex items-center gap-1">
                  {(['wildcard', 'regex'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setRuleMode(mode)}
                      className={cn(
                        'rounded px-1.5 py-0.5 text-[10px] capitalize transition-colors',
                        ruleMode === mode
                          ? 'bg-primary text-primary-foreground'
                          : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                      )}
                    >
                      {mode}
                    </button>
                  ))}
                </div>
              </div>
              <Input
                value={rulePattern}
                onChange={(e) => setRulePattern(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    handleSaveRuleAndAllow()
                  }
                }}
                placeholder={t('permission.rulePlaceholder', { defaultValue: 'e.g. git status*' })}
                className="h-8 font-mono text-xs"
              />
              {ruleError ? <p className="text-[11px] text-destructive">{ruleError}</p> : null}
              <div className="flex justify-end gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 text-xs"
                  onClick={() => setRuleEditorOpen(false)}
                >
                  {t('action.cancel', { ns: 'common' })}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  className="h-7 text-xs"
                  disabled={!rulePattern.trim() || Boolean(ruleError)}
                  onClick={handleSaveRuleAndAllow}
                >
                  {t('permission.saveAndAllow', { defaultValue: 'Save rule & Allow' })}
                </Button>
              </div>
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 bg-muted/20 px-3.5 py-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleDeny}
            className="h-7 text-xs text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
          >
            {t('permission.deny', { defaultValue: 'Deny' })}
            <kbd className="ml-1.5 text-[10px] opacity-60">N</kbd>
          </Button>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleAllowForSession}
              className="h-7 text-xs"
            >
              {t('permission.allowSession', { defaultValue: 'Allow for session' })}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleAllowAndWhitelist}
              className="h-7 text-xs"
            >
              <ShieldCheck className="mr-1 size-3.5" />
              {t('permission.allowWhitelist', { defaultValue: 'Always allow' })}
            </Button>
            <Button
              type="button"
              size="sm"
              data-interaction-primary="true"
              onClick={handleAllow}
              className="h-7 text-xs"
            >
              {t('permission.allowOnce', { defaultValue: 'Allow' })}
              <kbd className="ml-1.5 text-[10px] opacity-75">Y</kbd>
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
