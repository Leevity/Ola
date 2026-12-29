import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Clock, Cpu, ExternalLink, FileText, MessageSquare, ShieldCheck, Sparkles, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@renderer/components/ui/button'
import { StatusBadge } from '@renderer/components/ui/StatusBadge'
import { cn } from '@renderer/lib/utils'
import { useOlaAIButlerStore } from '@renderer/stores/ola-ai-butler-store'
import { formatOlaAiError } from './format-error'
import { OlaAIChatPane } from './OlaAIChatPane'
import { OlaAIModelDrawer } from './OlaAIModelDrawer'
import { OlaAISkillsDrawer } from './OlaAISkillsDrawer'

interface OlaAIModalProps {
  standalone?: boolean
}

export function OlaAIModal({ standalone = false }: OlaAIModalProps = {}): React.JSX.Element | null {
  const { t } = useTranslation('layout')
  const [scheduleMenuOpen, setScheduleMenuOpen] = useState(false)
  const scheduleMenuRef = useRef<HTMLDivElement>(null)
  const isOpen = useOlaAIButlerStore((s) => s.isOpen)
  const activeTab = useOlaAIButlerStore((s) => s.activeTab)
  const skills = useOlaAIButlerStore((s) => s.skills)
  const status = useOlaAIButlerStore((s) => s.status)
  const runtimeConfig = useOlaAIButlerStore((s) => s.runtimeConfig)
  const error = useOlaAIButlerStore((s) => s.error)
  const isBusy = useOlaAIButlerStore((s) => s.isBusy)
  const setOpen = useOlaAIButlerStore((s) => s.setOpen)
  const toggleOpen = useOlaAIButlerStore((s) => s.toggleOpen)
  const setActiveTab = useOlaAIButlerStore((s) => s.setActiveTab)
  const clearError = useOlaAIButlerStore((s) => s.clearError)
  const initListeners = useOlaAIButlerStore((s) => s.initListeners)
  const refreshAll = useOlaAIButlerStore((s) => s.refreshAll)
  const runPlaybook = useOlaAIButlerStore((s) => s.runPlaybook)
  const scheduleDailyBriefingCron = useOlaAIButlerStore((s) => s.scheduleDailyBriefingCron)
  const popOutDetachedWindow = useOlaAIButlerStore((s) => s.popOutDetachedWindow)

  useEffect(() => {
    initListeners()
    if (standalone) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'o') {
        event.preventDefault()
        toggleOpen()
        return
      }
      if (event.key === 'Escape' && useOlaAIButlerStore.getState().isOpen) {
        event.preventDefault()
        setOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [initListeners, setOpen, standalone, toggleOpen])

  useEffect(() => {
    if (standalone || isOpen) {
      void refreshAll()
    }
  }, [isOpen, refreshAll, standalone])

  useEffect(() => {
    if (!scheduleMenuOpen) return
    const handleClickOutside = (event: MouseEvent): void => {
      if (scheduleMenuRef.current && !scheduleMenuRef.current.contains(event.target as Node)) {
        setScheduleMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [scheduleMenuOpen])

  if ((!standalone && !isOpen) || typeof document === 'undefined') return null

  const strictLocalOnly = runtimeConfig?.strictLocalOnly ?? true
  const enabledSkillCount = skills.filter((skill) => skill.enabled).length

  const engineStatusKind: 'local' | 'cloud' | 'unconfigured' =
    status?.engineState === 'running'
      ? 'local'
      : !strictLocalOnly && (status?.binaryAvailable || status?.activeModelId)
        ? 'cloud'
        : 'unconfigured'

  const engineLabel =
    engineStatusKind === 'local'
      ? t('olaAi.engine.localRunning', { defaultValue: '本地运行中' })
      : strictLocalOnly
        ? t('olaAi.engine.strictLocalStopped', { defaultValue: '严格本地·未启动' })
        : engineStatusKind === 'cloud'
          ? t('olaAi.engine.cloudFallback', { defaultValue: '云端回退' })
          : t('olaAi.engine.unconfigured', { defaultValue: '未配置' })

  const engineBadgeKind =
    engineStatusKind === 'local'
      ? 'running'
      : engineStatusKind === 'cloud'
        ? 'pending-approval'
        : 'offline'

  const dialog = (
    <div
      role="dialog"
      aria-modal={!standalone}
      aria-label={t('olaAi.title', { defaultValue: 'Ola Core' })}
      onClick={(e) => e.stopPropagation()}
      className={cn(
        'flex flex-col overflow-hidden bg-background text-foreground',
        standalone
          ? 'h-screen w-screen'
          : 'h-[min(700px,84vh)] w-[min(860px,90vw)] rounded-2xl border border-border/80 shadow-2xl'
      )}
    >
      <header className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 border-b border-border/70 bg-muted/25 px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <ShieldCheck className="size-4" />
          </div>
          <span className="truncate text-sm font-semibold text-foreground">
            {t('olaAi.title', { defaultValue: 'Ola Core' })}
          </span>
          <StatusBadge
            kind={engineBadgeKind}
            label={engineLabel}
            title={t('olaAi.engine.switchToModels', { defaultValue: 'Manage local models' })}
            onClick={() => setActiveTab('models')}
            data-testid="ola-ai-engine-status-badge"
          />
          {engineStatusKind === 'local' ? (
            <StatusBadge
              kind="local-model"
              label={t('olaAi.source.local', { defaultValue: '本地 0.5B' })}
              onClick={() => setActiveTab('models')}
              data-testid="ola-ai-local-model-badge"
            />
          ) : null}
        </div>

        <div className="inline-flex items-center rounded-lg border border-border/70 bg-muted/60 p-0.5">
          <button
            type="button"
            onClick={() => setActiveTab('chat')}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors',
              activeTab === 'chat'
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            )}
          >
            <MessageSquare className="size-3.5" />
            {t('olaAi.tabs.chat', { defaultValue: '智能对话' })}
          </button>
          <button
            type="button"
            data-testid="ola-ai-tab-skills"
            onClick={() => setActiveTab('skills')}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors',
              activeTab === 'skills'
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            )}
          >
            <Sparkles className="size-3.5" />
            <span>{t('olaAi.tabs.skills', { defaultValue: '能力中心' })}</span>
            {skills.length > 0 ? (
              <span className="rounded-full bg-primary/10 px-1.5 py-0 text-[10px] font-semibold text-primary">
                {enabledSkillCount}
              </span>
            ) : null}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('models')}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors',
              activeTab === 'models'
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            )}
          >
            <Cpu className="size-3.5" />
            {t('olaAi.tabs.models', { defaultValue: '模型管理' })}
          </button>
        </div>

        <div className="flex items-center justify-end gap-1">
          <div className="relative" ref={scheduleMenuRef}>
            <Button
              size="icon"
              variant="ghost"
              className="size-7"
              disabled={isBusy}
              onClick={() => setScheduleMenuOpen((open) => !open)}
              title={t('olaAi.quick.scheduleMenuTitle', {
                defaultValue: 'Daily briefing schedule'
              })}
            >
              <Clock className="size-3.5" />
            </Button>
            {scheduleMenuOpen ? (
              <div className="absolute right-0 top-full z-20 mt-1.5 w-48 rounded-xl border border-border bg-popover p-1 shadow-lg">
                <button
                  type="button"
                  onClick={() => {
                    setScheduleMenuOpen(false)
                    setActiveTab('chat')
                    void scheduleDailyBriefingCron('0 18 * * *')
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-popover-foreground transition-colors hover:bg-muted"
                >
                  <Clock className="size-3.5 text-muted-foreground" />
                  <span>
                    {t('olaAi.quick.scheduleBriefing', { defaultValue: 'Schedule 18:00 daily' })}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setScheduleMenuOpen(false)
                    setActiveTab('chat')
                    void runPlaybook('daily-briefing')
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-popover-foreground transition-colors hover:bg-muted"
                >
                  <FileText className="size-3.5 text-muted-foreground" />
                  <span>{t('olaAi.quick.dailyBriefing', { defaultValue: 'Daily briefing' })}</span>
                </button>
              </div>
            ) : null}
          </div>

          {!standalone ? (
            <>
              <Button
                size="icon"
                variant="ghost"
                className="size-7"
                onClick={popOutDetachedWindow}
                title={t('olaAi.popOut', { defaultValue: 'Open in detached window' })}
              >
                <ExternalLink className="size-3.5" />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                className="size-7"
                onClick={() => setOpen(false)}
                title={t('olaAi.close', { defaultValue: 'Close' })}
              >
                <X className="size-3.5" />
              </Button>
            </>
          ) : null}
        </div>
      </header>

      {error && activeTab !== 'models' ? (
        <div className="flex items-center justify-between gap-2 bg-destructive/10 px-4 py-1.5 text-xs text-destructive">
          <span className="truncate">{formatOlaAiError(error, t)}</span>
          <button type="button" onClick={clearError} className="shrink-0 hover:underline">
            {t('olaAi.dismiss', { defaultValue: 'Dismiss' })}
          </button>
        </div>
      ) : null}

      {activeTab === 'chat' ? (
        <OlaAIChatPane />
      ) : activeTab === 'skills' ? (
        <div className="min-h-0 flex-1 overflow-hidden">
          <OlaAISkillsDrawer />
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-hidden">
          <OlaAIModelDrawer />
        </div>
      )}
    </div>
  )

  if (standalone) return dialog

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-xs"
      onClick={() => setOpen(false)}
    >
      {dialog}
    </div>,
    document.body
  )
}
