import { useEffect, useRef, useState } from 'react'
import {
  ArrowUpRight,
  CheckCircle2,
  Loader2,
  Send,
  ShieldAlert,
  ShieldCheck,
  Slash,
  Sparkles,
  Wrench,
  XCircle
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import { cn } from '@renderer/lib/utils'
import {
  useOlaAIButlerStore,
  type OlaAIButlerCardAction,
  type OlaAIButlerMessage
} from '@renderer/stores/ola-ai-butler-store'
import { useUIStore } from '@renderer/stores/ui-store'
import { OlaAIProviderDraftCard } from './OlaAIProviderDraftCard'
import { OlaAIQuickActions, useOlaAIQuickActions } from './OlaAIQuickActions'

function getSourceBadgeLabel(
  msg: OlaAIButlerMessage,
  t: (key: string, opts?: { defaultValue?: string }) => string
): string {
  if (msg.engine === 'local') {
    return t('olaAi.source.local', { defaultValue: 'Local 0.5B' })
  }
  if (msg.engine === 'cloud') {
    return t('olaAi.source.cloud', { defaultValue: 'Cloud analysis' })
  }
  return t('olaAi.source.system', { defaultValue: 'Local diagnostics' })
}

function getStatusDotClass(status: 'ok' | 'warn' | 'error'): string {
  if (status === 'ok') return 'bg-emerald-500'
  if (status === 'warn') return 'bg-amber-500'
  return 'bg-rose-500'
}

export function OlaAIChatPane(): React.JSX.Element {
  const { t } = useTranslation('layout')
  const [draft, setDraft] = useState('')
  const [commandMenuOpen, setCommandMenuOpen] = useState(false)
  const commandMenuRef = useRef<HTMLDivElement>(null)
  const scrollAnchorRef = useRef<HTMLDivElement>(null)
  const messages = useOlaAIButlerStore((s) => s.messages)
  const skills = useOlaAIButlerStore((s) => s.skills)
  const pendingConfirmation = useOlaAIButlerStore((s) => s.pendingConfirmation)
  const isBusy = useOlaAIButlerStore((s) => s.isBusy)
  const sendPrompt = useOlaAIButlerStore((s) => s.sendPrompt)
  const runPlaybook = useOlaAIButlerStore((s) => s.runPlaybook)
  const escalateMessageToCloud = useOlaAIButlerStore((s) => s.escalateMessageToCloud)
  const confirmPendingAction = useOlaAIButlerStore((s) => s.confirmPendingAction)
  const confirmButlerToolAction = useOlaAIButlerStore((s) => s.confirmButlerToolAction)
  const rejectButlerToolAction = useOlaAIButlerStore((s) => s.rejectButlerToolAction)
  const undoButlerSettingsPatch = useOlaAIButlerStore((s) => s.undoButlerSettingsPatch)
  const updateMessageConfigDraft = useOlaAIButlerStore((s) => s.updateMessageConfigDraft)
  const clearActiveDraftId = useOlaAIButlerStore((s) => s.clearActiveDraftId)
  const setActiveTab = useOlaAIButlerStore((s) => s.setActiveTab)
  const setOpen = useOlaAIButlerStore((s) => s.setOpen)

  const quickActions = useOlaAIQuickActions({
    onRunPlaybook: (id) => {
      setCommandMenuOpen(false)
      void runPlaybook(id)
    },
    onQuickPrompt: (prompt) => {
      setCommandMenuOpen(false)
      void sendPrompt(prompt)
    }
  })

  useEffect(() => {
    if (!commandMenuOpen) return
    const handleOutside = (event: MouseEvent): void => {
      if (commandMenuRef.current && !commandMenuRef.current.contains(event.target as Node)) {
        setCommandMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', handleOutside)
    return () => document.removeEventListener('mousedown', handleOutside)
  }, [commandMenuOpen])

  useEffect(() => {
    scrollAnchorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages])

  const handleCardAction = (kind: OlaAIButlerCardAction): void => {
    if (kind === 'open-models') {
      setActiveTab('models')
      return
    }
    if (kind === 'open-mcp-settings') {
      setOpen(false)
      useUIStore.getState().openSettingsPage('mcp')
      return
    }
    if (kind === 'open-provider-settings') {
      setOpen(false)
      useUIStore.getState().openSettingsPage('provider')
    }
  }

  const handleSubmit = (): void => {
    if (!draft.trim()) return
    const text = draft
    setDraft('')
    void sendPrompt(text)
  }

  const featuredExamples = (() => {
    const priority = ['app-settings-config', 'provider-setup-wizard', 'onboarding-quick-setup']
    const enabled = skills.filter((s) => s.enabled && s.examples.length > 0)
    const sorted = [...enabled].sort((a, b) => {
      const ia = priority.indexOf(a.id)
      const ib = priority.indexOf(b.id)
      if (ia !== -1 && ib !== -1) return ia - ib
      if (ia !== -1) return -1
      if (ib !== -1) return 1
      return 0
    })
    const pills: string[] = []
    for (const s of sorted) {
      for (const ex of s.examples) {
        if (!pills.includes(ex)) pills.push(ex)
        if (pills.length >= 6) return pills
      }
    }
    return pills
  })()

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        {messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-6 py-6">
            <div className="flex flex-col items-center text-center">
              <div className="mb-3 flex size-11 items-center justify-center rounded-2xl bg-primary/10 text-primary">
                <ShieldCheck className="size-6" />
              </div>
              <h2 className="text-base font-semibold text-foreground">
                {t('olaAi.chat.emptyTitle', { defaultValue: 'Ola Core Assistant' })}
              </h2>
              <p className="mt-1 max-w-md text-xs text-muted-foreground">
                {t('olaAi.chat.empty', {
                  defaultValue:
                    'Runs isolated from your main chats for environment checks, error diagnostics, MCP status, and daily briefings.'
                })}
              </p>
            </div>
            <OlaAIQuickActions
              disabled={isBusy}
              onRunPlaybook={(id) => void runPlaybook(id)}
              onQuickPrompt={(prompt) => void sendPrompt(prompt)}
            />
            {featuredExamples.length > 0 ? (
              <div className="flex max-w-xl flex-wrap items-center justify-center gap-2">
                {featuredExamples.map((example) => (
                  <button
                    key={example}
                    type="button"
                    disabled={isBusy}
                    onClick={() => void sendPrompt(example)}
                    className="rounded-full border border-border/80 bg-muted/30 px-3 py-1 text-[11px] text-foreground transition-colors hover:border-primary/60 hover:bg-primary/5 disabled:opacity-50"
                  >
                    {example}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : (
          <div className="mx-auto flex max-w-3xl flex-col gap-4">
            {messages.map((msg) => {
              if (msg.role === 'user') {
                return (
                  <div
                    key={msg.id}
                    className="ml-auto max-w-[80%] rounded-2xl bg-primary px-4 py-2.5 text-[13px] leading-relaxed text-primary-foreground whitespace-pre-wrap"
                  >
                    {msg.text}
                  </div>
                )
              }

              const skillTitleById = (id: string): string =>
                skills.find((s) => s.id === id)?.title ?? id
              const hasTrace =
                Boolean(msg.matchedSkillIds?.length) ||
                Boolean(msg.toolName) ||
                Boolean(msg.streaming)

              return (
                <div key={msg.id} className="w-full space-y-2">
                  {hasTrace ? (
                    <div
                      data-testid="butler-tool-trace"
                      className="flex flex-wrap items-center gap-1.5 text-[11px]"
                    >
                      {msg.matchedSkillIds?.map((skillId) => (
                        <span
                          key={skillId}
                          className="inline-flex items-center gap-1 rounded-md border border-primary/20 bg-primary/5 px-1.5 py-0.5 text-[10px] font-medium text-primary"
                        >
                          <Sparkles className="size-2.5 shrink-0" />
                          <span>{skillTitleById(skillId)}</span>
                        </span>
                      ))}
                      {msg.toolName ? (
                        <span
                          className={cn(
                            'inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium',
                            msg.activeToolStatus === 'error'
                              ? 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                              : msg.activeToolStatus === 'running'
                                ? 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                                : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                          )}
                        >
                          {msg.activeToolStatus === 'running' ? (
                            <Loader2 className="size-2.5 shrink-0 animate-spin" />
                          ) : msg.activeToolStatus === 'error' ? (
                            <XCircle className="size-2.5 shrink-0" />
                          ) : (
                            <CheckCircle2 className="size-2.5 shrink-0" />
                          )}
                          <Wrench className="size-2.5 shrink-0 opacity-75" />
                          <span>{msg.toolLabel ?? msg.toolName}</span>
                          <span className="font-mono text-[9px] opacity-70">({msg.toolName})</span>
                          {msg.latencyMs !== undefined && msg.activeToolStatus !== 'running' ? (
                            <span className="opacity-70">{msg.latencyMs}ms</span>
                          ) : null}
                        </span>
                      ) : msg.streaming ? (
                        <span className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-muted/40 px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          <Loader2 className="size-2.5 shrink-0 animate-spin" />
                          <span>
                            {t('olaAi.chat.thinking', { defaultValue: '小欧正在分析与生成…' })}
                          </span>
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                  {msg.card ? (
                    <div className="rounded-xl border border-border/80 bg-muted/20 p-4">
                      <div className="flex items-baseline justify-between gap-2">
                        <h3 className="text-xs font-semibold text-foreground">{msg.card.title}</h3>
                        {msg.card.summary ? (
                          <span className="text-[11px] text-muted-foreground">
                            {msg.card.summary}
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-3 divide-y divide-border/50">
                        {msg.card.items.map((item) => (
                          <div
                            key={item.id}
                            className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0"
                          >
                            <div className="flex min-w-0 items-start gap-2.5">
                              <span
                                className={cn(
                                  'mt-1.5 size-2 shrink-0 rounded-full',
                                  getStatusDotClass(item.status)
                                )}
                              />
                              <div className="min-w-0">
                                <div className="text-xs font-medium text-foreground">
                                  {item.label}
                                </div>
                                <div className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
                                  {item.detail}
                                </div>
                              </div>
                            </div>
                            {item.action ? (
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 shrink-0 px-2.5 text-[11px]"
                                onClick={() => handleCardAction(item.action!.kind)}
                              >
                                {item.action.label}
                              </Button>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="text-[13px] leading-relaxed text-foreground whitespace-pre-wrap">
                      {msg.text || (msg.streaming ? '' : null)}
                      {msg.streaming ? (
                        <span
                          aria-hidden="true"
                          className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse rounded-xs bg-primary/70 align-middle"
                        />
                      ) : null}
                    </div>
                  )}

                  {msg.pendingAction ? (
                    <div
                      data-testid={`butler-pending-action-${msg.pendingAction.actionId}`}
                      className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 font-semibold text-amber-800 dark:text-amber-300">
                          <ShieldAlert className="size-4 shrink-0" />
                          <span>{msg.pendingAction.title}</span>
                        </div>
                        <span className="rounded bg-background/80 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                          {msg.pendingActionStatus === 'confirmed'
                            ? t('olaAi.confirm.confirmed', { defaultValue: '已执行' })
                            : msg.pendingActionStatus === 'undone'
                              ? t('olaAi.confirm.undone', { defaultValue: '已撤销' })
                              : msg.pendingActionStatus === 'rejected'
                                ? t('olaAi.confirm.cancelled', { defaultValue: '已取消' })
                                : t('olaAi.confirm.awaiting', { defaultValue: '待确认' })}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] text-foreground/85">
                        {msg.pendingAction.summary}
                      </p>
                      <div className="mt-2 grid grid-cols-1 gap-1 rounded-md border border-border/60 bg-background/80 p-2 font-mono text-[10px] sm:grid-cols-2">
                        <div className="text-muted-foreground">
                          {t('olaAi.confirm.before', { defaultValue: '变更前' })}：{msg.pendingAction.beforeSummary}
                        </div>
                        <div className="text-foreground">
                          {t('olaAi.confirm.after', { defaultValue: '变更后' })}：{msg.pendingAction.afterSummary}
                        </div>
                      </div>
                      {msg.pendingActionResultText ? (
                        <p className="mt-2 text-[11px] font-medium text-foreground">
                          {msg.pendingActionResultText}
                        </p>
                      ) : null}
                      {msg.pendingActionStatus === 'pending' ? (
                        <div className="mt-2.5 flex items-center justify-end gap-2">
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={isBusy}
                            data-testid="butler-pending-action-cancel"
                            className="h-7 text-[11px]"
                            onClick={() =>
                              void rejectButlerToolAction(msg.id, msg.pendingAction!.actionId)
                            }
                          >
                            {t('olaAi.confirm.cancel', { defaultValue: '取消' })}
                          </Button>
                          <Button
                            size="sm"
                            disabled={isBusy}
                            data-testid="butler-pending-action-confirm"
                            className="h-7 text-[11px]"
                            onClick={() =>
                              void confirmButlerToolAction(msg.id, msg.pendingAction!.actionId)
                            }
                          >
                            {msg.pendingAction.riskLevel === 'low'
                              ? t('olaAi.confirm.applyNow', { defaultValue: '立即应用' })
                              : t('olaAi.confirm.execute', { defaultValue: '确认执行' })}
                          </Button>
                        </div>
                      ) : msg.pendingActionStatus === 'confirmed' && msg.pendingActionUndoPatch ? (
                        <div className="mt-2.5 flex items-center justify-end gap-2">
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={isBusy}
                            data-testid="butler-pending-action-undo"
                            className="h-7 text-[11px]"
                            onClick={() =>
                              void undoButlerSettingsPatch(msg.id, msg.pendingActionUndoPatch!)
                            }
                          >
                            {t('olaAi.confirm.undo', { defaultValue: '撤销' })}
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {msg.configDraft ? (
                    <OlaAIProviderDraftCard
                      draft={msg.configDraft}
                      onDraftUpdated={(nextDraft) => updateMessageConfigDraft(msg.id, nextDraft)}
                      onDraftClosed={(draftId) => clearActiveDraftId(draftId)}
                    />
                  ) : null}

                  {msg.strictLocalBlocked ? (
                    <div
                      data-testid="butler-strict-local-banner"
                      className="flex flex-wrap items-center gap-2 rounded-lg border border-border/70 bg-muted/30 px-3 py-2 text-[11px]"
                    >
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-6 px-2 text-[11px]"
                        onClick={() => setActiveTab('models')}
                      >
                        {t('olaAi.strictLocal.goModels', { defaultValue: '去模型管理' })}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={isBusy}
                        className="h-6 px-2 text-[11px]"
                        onClick={() => void escalateMessageToCloud(msg.id)}
                      >
                        <ArrowUpRight className="mr-1 size-3" />
                        {t('olaAi.strictLocal.useCloudOnce', {
                          defaultValue: '本次显式使用云端'
                        })}
                      </Button>
                    </div>
                  ) : null}

                  <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
                    <span className="inline-flex items-center rounded-md bg-muted/70 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                      {getSourceBadgeLabel(msg, t)}
                    </span>
                    {!msg.escalated && msg.card?.kind !== 'cloud-unconfigured' ? (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void escalateMessageToCloud(msg.id)}
                        className="inline-flex items-center gap-0.5 text-[11px] text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
                      >
                        <ArrowUpRight className="size-3" />
                        {t('olaAi.chat.escalateCloud', { defaultValue: 'Escalate to cloud' })}
                      </button>
                    ) : null}
                  </div>
                </div>
              )
            })}

            {pendingConfirmation ? (
              <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs">
                <div className="flex items-center gap-1.5 font-semibold text-amber-800 dark:text-amber-300">
                  <ShieldAlert className="size-4 shrink-0" />
                  <span>{pendingConfirmation.title}</span>
                </div>
                <p className="mt-1 text-[11px] text-foreground/85">{pendingConfirmation.summary}</p>
                <div className="mt-3 flex items-center justify-end gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-[11px]"
                    onClick={() => void confirmPendingAction(false)}
                  >
                    {t('olaAi.confirm.deny', { defaultValue: 'Deny' })}
                  </Button>
                  <Button
                    size="sm"
                    className="h-7 text-[11px]"
                    onClick={() => void confirmPendingAction(true)}
                  >
                    {t('olaAi.confirm.approve', { defaultValue: 'Approve & Continue' })}
                  </Button>
                </div>
              </div>
            ) : null}
            <div ref={scrollAnchorRef} />
          </div>
        )}
      </div>

      <div className="border-t border-border/60 bg-background/80 px-5 py-3">
        <div className="mx-auto flex max-w-3xl items-center gap-2">
          {messages.length > 0 ? (
            <div className="relative" ref={commandMenuRef}>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={isBusy}
                onClick={() => setCommandMenuOpen((open) => !open)}
                className="h-9 gap-1 px-2.5 text-xs text-muted-foreground hover:text-foreground"
              >
                <Slash className="size-3.5" />
                <span>{t('olaAi.chat.commands', { defaultValue: 'Commands' })}</span>
              </Button>
              {commandMenuOpen ? (
                <div className="absolute bottom-full left-0 z-20 mb-2 w-64 rounded-xl border border-border bg-popover p-1.5 shadow-lg">
                  {quickActions.map((action) => {
                    const Icon = action.icon
                    return (
                      <button
                        key={action.key}
                        type="button"
                        onClick={action.onClick}
                        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-muted"
                      >
                        <Icon className="size-3.5 shrink-0 text-primary" />
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-popover-foreground">
                            {action.label}
                          </div>
                          <div className="truncate text-[10px] text-muted-foreground">
                            {action.description}
                          </div>
                        </div>
                      </button>
                    )
                  })}
                </div>
              ) : null}
            </div>
          ) : null}

          <Input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                handleSubmit()
              }
            }}
            placeholder={t('olaAi.chat.placeholder', {
              defaultValue: 'Ask Ola Core…'
            })}
            className="h-9 text-xs"
          />
          <Button
            size="icon"
            className="size-9 shrink-0"
            disabled={isBusy || !draft.trim()}
            onClick={handleSubmit}
          >
            <Send className="size-3.5" />
          </Button>
        </div>
      </div>
    </div>
  )
}
