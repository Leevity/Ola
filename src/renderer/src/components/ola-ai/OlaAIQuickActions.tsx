import { Activity, FileText, PlugZap, Stethoscope, type LucideIcon } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { SystemButlerPlaybookId } from '../../../../shared/local-llm/contracts'

export interface OlaAIQuickActionItem {
  key: string
  icon: LucideIcon
  label: string
  description: string
  onClick: () => void
}

interface UseQuickActionsOptions {
  onRunPlaybook: (id: SystemButlerPlaybookId) => void
  onQuickPrompt: (prompt: string) => void
}

export function useOlaAIQuickActions({
  onRunPlaybook,
  onQuickPrompt
}: UseQuickActionsOptions): OlaAIQuickActionItem[] {
  const { t } = useTranslation('layout')

  return [
    {
      key: 'onboarding-check',
      icon: Activity,
      label: t('olaAi.quick.envCheck', { defaultValue: 'Env check' }),
      description: t('olaAi.quick.envCheckDesc', {
        defaultValue: 'Inspect hardware, local engine & MCP status'
      }),
      onClick: () => onRunPlaybook('onboarding-check')
    },
    {
      key: 'error-diagnostics',
      icon: Stethoscope,
      label: t('olaAi.quick.diagnoseErrors', { defaultValue: 'Diagnose errors' }),
      description: t('olaAi.quick.diagnoseErrorsDesc', {
        defaultValue: 'Analyze recent runtime issues & safe fixes'
      }),
      onClick: () =>
        onQuickPrompt(
          t('olaAi.quick.diagnoseErrorsPrompt', {
            defaultValue: 'Check recent runtime errors and suggest safe fixes'
          })
        )
    },
    {
      key: 'mcp-diagnostics',
      icon: PlugZap,
      label: t('olaAi.quick.mcpStatus', { defaultValue: 'MCP status' }),
      description: t('olaAi.quick.mcpStatusDesc', {
        defaultValue: 'Check connected MCP servers and health'
      }),
      onClick: () => onRunPlaybook('mcp-diagnostics')
    },
    {
      key: 'daily-briefing',
      icon: FileText,
      label: t('olaAi.quick.dailyBriefing', { defaultValue: 'Daily briefing' }),
      description: t('olaAi.quick.dailyBriefingDesc', {
        defaultValue: 'Generate today’s redacted system summary'
      }),
      onClick: () => onRunPlaybook('daily-briefing')
    }
  ]
}

interface OlaAIQuickActionsProps {
  disabled?: boolean
  onRunPlaybook: (id: SystemButlerPlaybookId) => void
  onQuickPrompt: (prompt: string) => void
}

export function OlaAIQuickActions({
  disabled,
  onRunPlaybook,
  onQuickPrompt
}: OlaAIQuickActionsProps): React.JSX.Element {
  const items = useOlaAIQuickActions({ onRunPlaybook, onQuickPrompt })

  return (
    <div className="grid w-full max-w-xl grid-cols-1 gap-3 sm:grid-cols-2">
      {items.map((item) => {
        const Icon = item.icon
        return (
          <button
            key={item.key}
            type="button"
            disabled={disabled}
            onClick={item.onClick}
            className="group flex items-start gap-3 rounded-xl border border-border/70 bg-muted/20 p-3.5 text-left transition-all hover:border-primary/40 hover:bg-muted/45 disabled:opacity-50"
          >
            <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary transition-colors group-hover:bg-primary/15">
              <Icon className="size-4" />
            </div>
            <div className="min-w-0">
              <div className="text-xs font-semibold text-foreground">{item.label}</div>
              <div className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
                {item.description}
              </div>
            </div>
          </button>
        )
      })}
    </div>
  )
}
