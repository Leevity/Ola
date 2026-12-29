import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Loader2,
  MessageSquarePlus,
  Plug,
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
import { cn } from '@renderer/lib/utils'
import {
  useOlaAIButlerStore,
  type OlaAIButlerCard,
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
  if (msg.engine === 'cloud') {
    return msg.modelLabel
      ? `云端 · ${msg.modelLabel}`
      : t('olaAi.source.cloud', { defaultValue: '云端分析' })
  }
  if (msg.engine === 'local') {
    return msg.modelLabel
      ? `本地 · ${msg.modelLabel}`
      : t('olaAi.source.local', { defaultValue: '本地模型' })
  }
  return t('olaAi.source.system', { defaultValue: '本地诊断' })
}

function getStatusPillMeta(status: 'ok' | 'warn' | 'error'): {
  dot: string
  badge: string
  label: string
} {
  if (status === 'ok') {
    return {
      dot: 'bg-emerald-500',
      badge: 'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
      label: '正常'
    }
  }
  if (status === 'warn') {
    return {
      dot: 'bg-amber-500',
      badge: 'border-amber-500/25 bg-amber-500/10 text-amber-700 dark:text-amber-300',
      label: '待关注'
    }
  }
  return {
    dot: 'bg-rose-500',
    badge: 'border-rose-500/25 bg-rose-500/10 text-rose-700 dark:text-rose-300',
    label: '异常'
  }
}

function getCardHeaderMeta(card: OlaAIButlerCard): {
  icon: typeof Activity
  accent: string
} {
  if (card.kind === 'mcp-diagnostics') {
    return { icon: Plug, accent: 'bg-sky-500/10 text-sky-600 dark:text-sky-400' }
  }
  if (card.kind === 'cloud-unconfigured') {
    return { icon: AlertTriangle, accent: 'bg-amber-500/10 text-amber-600 dark:text-amber-400' }
  }
  return { icon: Activity, accent: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' }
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
  const startNewConversation = useOlaAIButlerStore((s) => s.startNewConversation)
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

  // Count active turns in the current context segment (after the latest session divider)
  const activeContextTurns = useMemo(() => {
    let lastDivider = -1
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].kind === 'session-divider') {
        lastDivider = i
        break
      }
    }
    const segment = lastDivider >= 0 ? messages.slice(lastDivider + 1) : messages
    return segment.filter((m) => m.role === 'user').length
  }, [messages])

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
                {t('olaAi.chat.emptyTitle', { defaultValue: '小欧助理' })}
              </h2>
              <p className="mt-1 max-w-md text-xs text-muted-foreground">
                {t('olaAi.chat.empty', {
                  defaultValue:
                    '独立于主会话运行，随时帮你体检系统环境、诊断 MCP、配置模型服务商与修改应用设置。'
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
              if (msg.kind === 'session-divider') {
                return (
                  <div
                    key={msg.id}
                    data-testid="butler-session-divider"
                    className="my-2 flex items-center gap-3 text-[11px] text-muted-foreground"
                  >
                    <div className="h-px flex-1 bg-border/80" />
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-muted/50 px-3 py-0.5 text-[10px] font-medium text-muted-foreground">
                      <MessageSquarePlus className="size-3 text-primary/70" />
                      <span>{msg.text}</span>
                    </span>
                    <div className="h-px flex-1 bg-border/80" />
                  </div>
                )
              }

              if (msg.role === 'user') {
                const isSlashCommand = msg.text.startsWith('/')
                return (
                  <div
                    key={msg.id}
                    className={cn(
                      'ml-auto max-w-[80%] rounded-2xl px-4 py-2.5 text-[13px] leading-relaxed whitespace-pre-wrap',
                      isSlashCommand
                        ? 'inline-flex items-center gap-1.5 border border-primary/30 bg-primary/10 font-medium text-primary'
                        : 'bg-primary text-primary-foreground'
                    )}
                  >
                    {isSlashCommand ? <Slash className="size-3.5 shrink-0 opacity-80" /> : null}
                    <span>{isSlashCommand ? msg.text.slice(1) : msg.text}</span>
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
                    (() => {
                      const headerMeta = getCardHeaderMeta(msg.card)
                      const HeaderIcon = headerMeta.icon
                      const okCount = msg.card.items.filter((i) => i.status === 'ok').length
                      return (
                        <div className="overflow-hidden rounded-2xl border border-border/80 bg-card shadow-xs">
                          <div className="flex items-center justify-between gap-3 border-b border-border/60 bg-muted/30 px-4 py-3">
                            <div className="flex items-center gap-2.5">
                              <div
                                className={cn(
                                  'flex size-7 shrink-0 items-center justify-center rounded-lg',
                                  headerMeta.accent
                                )}
                              >
                                <HeaderIcon className="size-4" />
                              </div>
                              <div>
                                <h3 className="text-xs font-semibold text-foreground">
                                  {msg.card.title}
                                </h3>
                                {msg.card.summary ? (
                                  <p className="text-[11px] text-muted-foreground">
                                    {msg.card.summary}
                                  </p>
                                ) : null}
                              </div>
                            </div>
                            <span className="rounded-full border border-border/70 bg-background px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                              {okCount}/{msg.card.items.length} 正常
                            </span>
                          </div>
                          <div className="space-y-2 p-3">
                            {msg.card.items.map((item) => {
                              const pill = getStatusPillMeta(item.status)
                              return (
                                <div
                                  key={item.id}
                                  className="flex items-center justify-between gap-3 rounded-xl border border-border/60 bg-muted/15 px-3.5 py-2.5"
                                >
                                  <div className="flex min-w-0 items-start gap-2.5">
                                    <span
                                      className={cn(
                                        'mt-1.5 size-2 shrink-0 rounded-full',
                                        pill.dot
                                      )}
                                    />
                                    <div className="min-w-0">
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <span className="text-xs font-medium text-foreground">
                                          {item.label}
                                        </span>
                                        <span
                                          className={cn(
                                            'rounded-full border px-1.5 py-0 text-[9px] font-medium',
                                            pill.badge
                                          )}
                                        >
                                          {pill.label}
                                        </span>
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
                                      className="h-7 shrink-0 rounded-lg px-2.5 text-[11px]"
                                      onClick={() => handleCardAction(item.action!.kind)}
                                    >
                                      {item.action.label}
                                    </Button>
                                  ) : null}
                                </div>
                              )
                            })}
                          </div>
                        </div>
                      )
                    })()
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
                          {t('olaAi.confirm.before', { defaultValue: '变更前' })}：
                          {msg.pendingAction.beforeSummary}
                        </div>
                        <div className="text-foreground">
                          {t('olaAi.confirm.after', { defaultValue: '变更后' })}：
                          {msg.pendingAction.afterSummary}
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
                    {msg.engine !== 'cloud' &&
                    !msg.escalated &&
                    msg.card?.kind !== 'cloud-unconfigured' ? (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void escalateMessageToCloud(msg.id)}
                        className="inline-flex items-center gap-0.5 text-[11px] text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
                      >
                        <ArrowUpRight className="size-3" />
                        {t('olaAi.chat.escalateCloud', { defaultValue: '转交云端深度分析' })}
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
                    {t('olaAi.confirm.deny', { defaultValue: '取消' })}
                  </Button>
                  <Button
                    size="sm"
                    className="h-7 text-[11px]"
                    onClick={() => void confirmPendingAction(true)}
                  >
                    {t('olaAi.confirm.approve', { defaultValue: '确认执行' })}
                  </Button>
                </div>
              </div>
            ) : null}
            <div ref={scrollAnchorRef} />
          </div>
        )}
      </div>

      <div className="border-t border-border/60 bg-background/90 px-5 py-3">
        <div className="mx-auto max-w-3xl space-y-1.5">
          {activeContextTurns > 0 ? (
            <div className="flex items-center justify-between px-1 text-[10px] text-muted-foreground">
              <span>
                当前对话上下文：{activeContextTurns} 轮
                {activeContextTurns > 4 ? '（已启用自动摘要压缩）' : '（超长将自动压缩）'}
              </span>
              <button
                type="button"
                disabled={isBusy}
                data-testid="butler-new-conversation"
                onClick={startNewConversation}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
              >
                <MessageSquarePlus className="size-3" />
                <span>开启新对话</span>
              </button>
            </div>
          ) : null}

          <div className="flex items-center gap-1.5 rounded-2xl border border-border/80 bg-card p-1.5 shadow-xs transition-colors focus-within:border-primary/60">
            <div className="relative" ref={commandMenuRef}>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={isBusy}
                onClick={() => setCommandMenuOpen((open) => !open)}
                className="h-8 gap-1 rounded-xl px-2.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <Slash className="size-3.5" />
                <span>{t('olaAi.chat.commands', { defaultValue: '指令' })}</span>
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

            <input
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  handleSubmit()
                }
              }}
              placeholder={t('olaAi.chat.placeholder', {
                defaultValue: '向小欧助理提问，或点击左侧「/ 指令」执行诊断…'
              })}
              className="h-8 flex-1 bg-transparent px-1.5 text-xs text-foreground outline-none placeholder:text-muted-foreground"
            />
            <Button
              size="icon"
              className="size-8 shrink-0 rounded-xl"
              disabled={isBusy || !draft.trim()}
              onClick={handleSubmit}
            >
              <Send className="size-3.5" />
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
