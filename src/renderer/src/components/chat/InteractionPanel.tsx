import { useCallback, useEffect, useMemo, useState } from 'react'
import { ChevronRight, ShieldAlert } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { useShallow } from 'zustand/react/shallow'
import { formatToolSummary, toolMeta } from '@renderer/components/cowork/PermissionDialog'
import {
  ChatDecisionButton,
  ChatDecisionCard,
  ChatDecisionFooter,
  ChatDecisionHeader,
  ChatDecisionOptionRow,
  ChatDecisionPill
} from '@renderer/components/chat/ChatDecisionCard'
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

type ApprovalOptionId = 'allow_once' | 'allow_session' | 'allow_whitelist' | 'cancel'

interface ApprovalOption {
  id: ApprovalOptionId
  title: string
  description: string
}

function stripInternalInputFields(input: Record<string, unknown>): Record<string, unknown> {
  const { approvalReason: _ignored, ...rest } = input
  return rest
}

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

  const [selectedOption, setSelectedOption] = useState<ApprovalOptionId>('allow_once')
  const [ruleEditorOpen, setRuleEditorOpen] = useState(false)
  const [rulePattern, setRulePattern] = useState('')
  const [ruleMode, setRuleMode] = useState<PermissionRuleMode>('wildcard')
  const approvalId = pendingApproval?.id ?? null

  useEffect(() => {
    if (!approvalId) return
    setSelectedOption('allow_once')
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

  const penetratesAutoApprove = pendingApproval?.penetratesAutoApprove === true
  const isShellTool = !!pendingApproval && isCommandRuleTool(pendingApproval.name)
  const shellCommand = isShellTool ? String(pendingApproval.input.command ?? '') : ''
  const ruleError = ruleEditorOpen
    ? validatePermissionRulePattern({ pattern: rulePattern, mode: ruleMode })
    : null

  const options = useMemo<ApprovalOption[]>(() => {
    const items: ApprovalOption[] = [
      {
        id: 'allow_once',
        title: t('permission.allowOnce', { defaultValue: '仅本次允许' }),
        description: t('permission.allowOnceDesc', {
          defaultValue: '仅放行这一次操作，后续同类操作仍会询问'
        })
      }
    ]
    if (!penetratesAutoApprove) {
      items.push(
        {
          id: 'allow_session',
          title: t('permission.allowSession', { defaultValue: '本次会话允许' }),
          description: t('permission.allowSessionDesc', {
            defaultValue: '本次会话内自动放行该工具，不再重复确认'
          })
        },
        {
          id: 'allow_whitelist',
          title: t('permission.allowWhitelist', { defaultValue: '允许并加入白名单' }),
          description: t('permission.allowWhitelistDesc', {
            defaultValue: '加入白名单规则，以后自动放行'
          })
        }
      )
    }
    items.push({
      id: 'cancel',
      title: t('permission.cancelOption', { defaultValue: '取消本次操作' }),
      description: t('permission.cancelOptionDesc', {
        defaultValue: '不执行此操作，告知助手你已取消'
      })
    })
    return items
  }, [penetratesAutoApprove, t])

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

  const executeOption = useCallback(
    (optionId: ApprovalOptionId) => {
      if (optionId === 'allow_once') {
        handleAllow()
      } else if (optionId === 'allow_session') {
        handleAllowForSession()
      } else if (optionId === 'allow_whitelist') {
        handleAllowAndWhitelist()
      } else {
        handleDeny()
      }
    },
    [handleAllow, handleAllowAndWhitelist, handleAllowForSession, handleDeny]
  )

  const handleConfirmSelected = useCallback(() => {
    executeOption(selectedOption)
  }, [executeOption, selectedOption])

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
      if (event.key >= '1' && event.key <= '9') {
        const index = Number(event.key) - 1
        if (index >= 0 && index < options.length) {
          event.preventDefault()
          setSelectedOption(options[index].id)
          return
        }
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const currentIndex = Math.max(
          0,
          options.findIndex((item) => item.id === selectedOption)
        )
        const delta = event.key === 'ArrowDown' ? 1 : -1
        const nextIndex = (currentIndex + delta + options.length) % options.length
        setSelectedOption(options[nextIndex].id)
        return
      }
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault()
        handleConfirmSelected()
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
  }, [
    handleAllow,
    handleConfirmSelected,
    handleDeny,
    options,
    pendingApproval,
    ruleEditorOpen,
    selectedOption
  ])

  if (!pendingApproval) return null

  const meta = toolMeta[pendingApproval.name]
  const toolLabel = t(`permission.toolLabels.${pendingApproval.name}`, {
    defaultValue: meta?.label ?? pendingApproval.name
  })
  const summary = formatToolSummary(pendingApproval.name, pendingApproval.input)
  const rawInputForDetails = stripInternalInputFields(pendingApproval.input)
  const hasRawInput = Object.keys(rawInputForDetails).length > 0
  const approvalReason =
    pendingApproval.approvalReason ??
    (typeof pendingApproval.input.approvalReason === 'string'
      ? pendingApproval.input.approvalReason
      : undefined)

  const environmentLabel = activeSession?.sshConnectionId
    ? `SSH · ${sshConnection?.name || sshConnection?.host || activeSession.sshConnectionId}`
    : t('permission.envLocal', { defaultValue: '本机' })

  const isCancelSelected = selectedOption === 'cancel'

  return (
    <div
      data-interaction-panel-session={sessionId}
      className={cn('mx-auto w-full px-4 pb-2', fullWidth ? 'max-w-none' : 'max-w-[760px]')}
      aria-live="polite"
    >
      <ChatDecisionCard tone={penetratesAutoApprove ? 'warning' : 'default'}>
        <ChatDecisionHeader
          title={t('permission.cardTitle', { defaultValue: '需要你的确认' })}
          badge={
            pendingApprovalCount > 1 ? (
              <ChatDecisionPill tone="accent" className="h-5 px-2">
                +{pendingApprovalCount - 1}
              </ChatDecisionPill>
            ) : null
          }
          right={
            <>
              <ChatDecisionPill>{environmentLabel}</ChatDecisionPill>
              <ChatDecisionPill className="text-[var(--desk-ink)]">
                <span className="inline-flex items-center [&_svg]:size-3">
                  {meta?.icon ?? <ShieldAlert className="text-[var(--desk-warning)]" />}
                </span>
                {toolLabel}
              </ChatDecisionPill>
            </>
          }
        />

        <div className="space-y-3 px-4 py-3.5">
          <div className="space-y-2">
            <p className="text-[14px] font-medium leading-snug text-[var(--desk-ink)]">
              {t('permission.promptQuestion', {
                tool: toolLabel,
                defaultValue: `是否允许执行「${toolLabel}」？`
              })}
            </p>

            {summary ? (
              <div className="rounded-xl border border-[var(--desk-line)] bg-[var(--desk-shell)] px-3.5 py-2.5">
                <p
                  className={cn(
                    'whitespace-pre-wrap break-words text-[13px] leading-relaxed text-[var(--desk-ink)]',
                    isShellTool && 'font-mono text-[12px]'
                  )}
                >
                  {summary}
                </p>
                {penetratesAutoApprove || approvalReason ? (
                  <p className="mt-1.5 text-[12px] leading-relaxed text-[var(--desk-warning)]">
                    {penetratesAutoApprove
                      ? t('permission.highRiskConfirmOnly', {
                          defaultValue: '该操作属于高风险动作，即使处于完全访问模式也必须逐次确认'
                        })
                      : approvalReason}
                  </p>
                ) : null}
              </div>
            ) : approvalReason || penetratesAutoApprove ? (
              <div className="rounded-xl border border-[color-mix(in_srgb,var(--desk-warning)_35%,var(--desk-line))] bg-[color-mix(in_srgb,var(--desk-warning)_8%,var(--desk-raised))] px-3.5 py-2.5 text-[12px] leading-relaxed text-[var(--desk-warning)]">
                {penetratesAutoApprove
                  ? t('permission.highRiskConfirmOnly', {
                      defaultValue: '该操作属于高风险动作，即使处于完全访问模式也必须逐次确认'
                    })
                  : approvalReason}
              </div>
            ) : null}

            {hasRawInput ? (
              <details className="group">
                <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-[11.5px] text-[var(--desk-muted)] transition-colors hover:text-[var(--desk-ink)]">
                  <ChevronRight className="size-3.5 transition-transform group-open:rotate-90" />
                  {t('permission.showFullInput', { defaultValue: '显示完整输入' })}
                </summary>
                <pre className="mt-1.5 max-h-36 overflow-y-auto rounded-xl border border-[var(--desk-line)] bg-[var(--desk-shell)] p-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all text-[var(--desk-muted)]">
                  {JSON.stringify(rawInputForDetails, null, 2)}
                </pre>
              </details>
            ) : null}
          </div>

          <div className="space-y-1.5" role="radiogroup" aria-label={toolLabel}>
            {options.map((option, index) => (
              <ChatDecisionOptionRow
                key={option.id}
                indexLabel={index + 1}
                title={option.title}
                description={option.description}
                selected={selectedOption === option.id}
                onClick={() => setSelectedOption(option.id)}
                onDoubleClick={() => executeOption(option.id)}
              />
            ))}
          </div>

          {ruleEditorOpen ? (
            <div className="space-y-2 rounded-xl border border-[var(--desk-line)] bg-[var(--desk-shell)] p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-medium text-[var(--desk-ink)]">
                  {t('permission.addRuleTitle', { defaultValue: '添加命令允许规则' })}
                </span>
                <div className="flex items-center gap-1">
                  {(['wildcard', 'regex'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setRuleMode(mode)}
                      className={cn(
                        'rounded-full px-2.5 py-0.5 text-[10.5px] capitalize transition-colors',
                        ruleMode === mode
                          ? 'bg-[var(--desk-action)] text-[var(--desk-on-action)]'
                          : 'text-[var(--desk-muted)] hover:bg-[var(--desk-hover)] hover:text-[var(--desk-ink)]'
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
                placeholder={t('permission.rulePlaceholder', { defaultValue: '例如 git status*' })}
                className="h-8 rounded-lg border-[var(--desk-line)] bg-[var(--desk-raised)] font-mono text-xs text-[var(--desk-ink)]"
              />
              {ruleError ? (
                <p className="text-[11px] text-[var(--desk-danger)]">{ruleError}</p>
              ) : null}
              <div className="flex justify-end gap-2">
                <ChatDecisionButton
                  variant="ghost"
                  className="h-7 px-3 text-xs"
                  onClick={() => setRuleEditorOpen(false)}
                >
                  {t('action.cancel', { ns: 'common' })}
                </ChatDecisionButton>
                <ChatDecisionButton
                  variant="primary"
                  className="h-7 px-3 text-xs"
                  disabled={!rulePattern.trim() || Boolean(ruleError)}
                  onClick={handleSaveRuleAndAllow}
                >
                  {t('permission.saveAndAllow', { defaultValue: '保存规则并允许' })}
                </ChatDecisionButton>
              </div>
            </div>
          ) : null}
        </div>

        <ChatDecisionFooter
          hint={t('permission.shortcutHint', { defaultValue: '数字键选择 · ↵ 确认 · Esc 取消' })}
          actions={
            <>
              <ChatDecisionButton variant="secondary" onClick={handleDeny}>
                {t('permission.cancelButton', { defaultValue: '取消' })}
              </ChatDecisionButton>
              <ChatDecisionButton
                variant="primary"
                data-interaction-primary="true"
                onClick={handleConfirmSelected}
              >
                {isCancelSelected
                  ? t('permission.confirmCancel', { defaultValue: '确认取消' })
                  : t('permission.confirmAction', { defaultValue: '确认执行' })}
              </ChatDecisionButton>
            </>
          }
        />
      </ChatDecisionCard>
    </div>
  )
}
