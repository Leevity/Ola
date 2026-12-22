import { useState } from 'react'
import { ArrowUpRight, Send, ShieldAlert } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import { cn } from '@renderer/lib/utils'
import { useOlaAIButlerStore } from '@renderer/stores/ola-ai-butler-store'

export function OlaAIChatPane(): React.JSX.Element {
  const { t } = useTranslation('layout')
  const [draft, setDraft] = useState('')
  const messages = useOlaAIButlerStore((s) => s.messages)
  const pendingConfirmation = useOlaAIButlerStore((s) => s.pendingConfirmation)
  const isBusy = useOlaAIButlerStore((s) => s.isBusy)
  const sendPrompt = useOlaAIButlerStore((s) => s.sendPrompt)
  const escalateMessageToCloud = useOlaAIButlerStore((s) => s.escalateMessageToCloud)
  const confirmPendingAction = useOlaAIButlerStore((s) => s.confirmPendingAction)

  const handleSubmit = (): void => {
    if (!draft.trim()) return
    const text = draft
    setDraft('')
    void sendPrompt(text)
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-3 py-3">
        {messages.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border/80 bg-muted/20 p-4 text-center text-xs text-muted-foreground">
            {t('olaAi.chat.empty', {
              defaultValue:
                'Ola-AI runs isolated from your main chats. Ask for an environment check, MCP diagnostics, or a daily briefing.'
            })}
          </div>
        ) : (
          messages.map((msg) => (
            <div
              key={msg.id}
              className={cn(
                'max-w-[92%] rounded-xl px-3 py-2 text-xs leading-relaxed whitespace-pre-wrap',
                msg.role === 'user'
                  ? 'ml-auto bg-primary text-primary-foreground'
                  : 'border border-border/70 bg-muted/40 text-foreground'
              )}
            >
              <div>{msg.text}</div>
              {msg.role === 'assistant' ? (
                <div className="mt-1.5 flex items-center justify-between gap-2 border-t border-border/40 pt-1 text-[10px] text-muted-foreground">
                  <span>{msg.engine}</span>
                  {!msg.escalated ? (
                    <button
                      type="button"
                      onClick={() => void escalateMessageToCloud(msg.id)}
                      className="inline-flex items-center gap-0.5 hover:text-foreground"
                    >
                      <ArrowUpRight className="size-3" />
                      {t('olaAi.chat.escalateCloud', { defaultValue: 'Escalate to cloud' })}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          ))
        )}

        {pendingConfirmation ? (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs">
            <div className="flex items-center gap-1.5 font-semibold text-amber-800 dark:text-amber-300">
              <ShieldAlert className="size-4 shrink-0" />
              <span>{pendingConfirmation.title}</span>
            </div>
            <p className="mt-1 text-[11px] text-foreground/85">{pendingConfirmation.summary}</p>
            <div className="mt-2.5 flex items-center justify-end gap-2">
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
      </div>

      <div className="flex items-center gap-2 border-t border-border/60 p-2.5">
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
            defaultValue: 'Ask System Butler…'
          })}
          className="h-8 text-xs"
        />
        <Button
          size="icon"
          className="size-8 shrink-0"
          disabled={isBusy || !draft.trim()}
          onClick={handleSubmit}
        >
          <Send className="size-3.5" />
        </Button>
      </div>
    </div>
  )
}
