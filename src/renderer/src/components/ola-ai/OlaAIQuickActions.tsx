import { Activity, Clock, FileText, PlugZap, Stethoscope } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { SystemButlerPlaybookId } from '../../../../shared/local-llm/contracts'

interface OlaAIQuickActionsProps {
  disabled?: boolean
  onRunPlaybook: (id: SystemButlerPlaybookId) => void
  onQuickPrompt: (prompt: string) => void
  onScheduleBriefing: () => void
}

export function OlaAIQuickActions({
  disabled,
  onRunPlaybook,
  onQuickPrompt,
  onScheduleBriefing
}: OlaAIQuickActionsProps): React.JSX.Element {
  const { t } = useTranslation('layout')

  const pills = [
    {
      key: 'onboarding-check',
      icon: Activity,
      label: t('olaAi.quick.envCheck', { defaultValue: 'Env check' }),
      onClick: () => onRunPlaybook('onboarding-check')
    },
    {
      key: 'error-diagnostics',
      icon: Stethoscope,
      label: t('olaAi.quick.diagnoseErrors', { defaultValue: 'Diagnose errors' }),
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
      onClick: () => onRunPlaybook('mcp-diagnostics')
    },
    {
      key: 'daily-briefing',
      icon: FileText,
      label: t('olaAi.quick.dailyBriefing', { defaultValue: 'Daily briefing' }),
      onClick: () => onRunPlaybook('daily-briefing')
    },
    {
      key: 'cron',
      icon: Clock,
      label: t('olaAi.quick.scheduleBriefing', { defaultValue: 'Schedule 18:00' }),
      onClick: onScheduleBriefing
    }
  ]

  return (
    <div className="flex flex-wrap gap-1.5 border-b border-border/60 px-3 py-2">
      {pills.map((pill) => {
        const Icon = pill.icon
        return (
          <button
            key={pill.key}
            type="button"
            disabled={disabled}
            onClick={pill.onClick}
            className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-muted/40 px-2.5 py-1 text-[11px] font-medium text-foreground/85 transition-colors hover:bg-muted disabled:opacity-50"
          >
            <Icon className="size-3 shrink-0" />
            <span>{pill.label}</span>
          </button>
        )
      })}
    </div>
  )
}
