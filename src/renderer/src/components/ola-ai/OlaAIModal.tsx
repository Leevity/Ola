import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { Cpu, ExternalLink, MessageSquare, ShieldCheck, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@renderer/components/ui/button'
import { cn } from '@renderer/lib/utils'
import { useOlaAIButlerStore } from '@renderer/stores/ola-ai-butler-store'
import { OlaAIChatPane } from './OlaAIChatPane'
import { OlaAIModelDrawer } from './OlaAIModelDrawer'
import { OlaAIQuickActions } from './OlaAIQuickActions'

interface OlaAIModalProps {
  standalone?: boolean
}

export function OlaAIModal({ standalone = false }: OlaAIModalProps = {}): React.JSX.Element | null {
  const { t } = useTranslation('layout')
  const isOpen = useOlaAIButlerStore((s) => s.isOpen)
  const activeTab = useOlaAIButlerStore((s) => s.activeTab)
  const status = useOlaAIButlerStore((s) => s.status)
  const error = useOlaAIButlerStore((s) => s.error)
  const isBusy = useOlaAIButlerStore((s) => s.isBusy)
  const setOpen = useOlaAIButlerStore((s) => s.setOpen)
  const toggleOpen = useOlaAIButlerStore((s) => s.toggleOpen)
  const setActiveTab = useOlaAIButlerStore((s) => s.setActiveTab)
  const clearError = useOlaAIButlerStore((s) => s.clearError)
  const initListeners = useOlaAIButlerStore((s) => s.initListeners)
  const refreshAll = useOlaAIButlerStore((s) => s.refreshAll)
  const runPlaybook = useOlaAIButlerStore((s) => s.runPlaybook)
  const sendPrompt = useOlaAIButlerStore((s) => s.sendPrompt)
  const scheduleDailyBriefingCron = useOlaAIButlerStore((s) => s.scheduleDailyBriefingCron)
  const popOutDetachedWindow = useOlaAIButlerStore((s) => s.popOutDetachedWindow)

  useEffect(() => {
    initListeners()
    if (standalone) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'o') {
        event.preventDefault()
        toggleOpen()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [initListeners, standalone, toggleOpen])

  useEffect(() => {
    if (standalone || isOpen) {
      void refreshAll()
    }
  }, [isOpen, refreshAll, standalone])

  if ((!standalone && !isOpen) || typeof document === 'undefined') return null

  const engineLabel =
    status?.engineState === 'running'
      ? (status.activeModelId ?? t('olaAi.engine.local', { defaultValue: 'Local 0.5B' }))
      : t('olaAi.engine.cloudFallback', { defaultValue: 'Cloud fallback' })

  const content = (
    <div
      role="dialog"
      aria-label={t('olaAi.title', { defaultValue: 'Ola-AI System Butler' })}
      className={cn(
        'flex flex-col overflow-hidden bg-background',
        standalone
          ? 'h-screen w-screen'
          : 'fixed bottom-4 right-4 z-50 h-[620px] w-[420px] max-w-[calc(100vw-2rem)] rounded-2xl border border-border shadow-2xl'
      )}
    >
      <header className="flex items-center justify-between gap-2 border-b border-border/70 bg-muted/30 px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <ShieldCheck className="size-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <span>{t('olaAi.title', { defaultValue: 'Ola-AI' })}</span>
              <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                {t('olaAi.badge', { defaultValue: 'System Butler' })}
              </span>
            </div>
            <div className="truncate text-[10px] text-muted-foreground">{engineLabel}</div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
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
                title={t('olaAi.close', { defaultValue: 'Close Ola-AI' })}
              >
                <X className="size-3.5" />
              </Button>
            </>
          ) : null}
        </div>
      </header>

      <div className="flex items-center gap-1 border-b border-border/60 px-3 py-1.5">
        <button
          type="button"
          onClick={() => setActiveTab('chat')}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors',
            activeTab === 'chat'
              ? 'bg-primary text-primary-foreground'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground'
          )}
        >
          <MessageSquare className="size-3" />
          {t('olaAi.tabs.chat', { defaultValue: 'Assistant' })}
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('models')}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors',
            activeTab === 'models'
              ? 'bg-primary text-primary-foreground'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground'
          )}
        >
          <Cpu className="size-3" />
          {t('olaAi.tabs.models', { defaultValue: 'Models' })}
        </button>
      </div>

      {error ? (
        <div className="flex items-center justify-between gap-2 bg-destructive/10 px-3 py-1.5 text-[11px] text-destructive">
          <span className="truncate">{error}</span>
          <button type="button" onClick={clearError} className="shrink-0 hover:underline">
            {t('olaAi.dismiss', { defaultValue: 'Dismiss' })}
          </button>
        </div>
      ) : null}

      {activeTab === 'chat' ? (
        <>
          <OlaAIQuickActions
            disabled={isBusy}
            onRunPlaybook={(id) => void runPlaybook(id)}
            onQuickPrompt={(prompt) => void sendPrompt(prompt)}
            onScheduleBriefing={() => void scheduleDailyBriefingCron()}
          />
          <OlaAIChatPane />
        </>
      ) : (
        <div className="min-h-0 flex-1 overflow-hidden">
          <OlaAIModelDrawer />
        </div>
      )}
    </div>
  )

  return standalone ? content : createPortal(content, document.body)
}
