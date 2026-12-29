import { useMemo, useState } from 'react'
import { FolderOpen, Play, RefreshCw, Search, Sparkles } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import { cn } from '@renderer/lib/utils'
import { useOlaAIButlerStore } from '@renderer/stores/ola-ai-butler-store'
import type {
  ButlerSkillCategory,
  ButlerSkillRisk
} from '../../../../shared/local-llm/butler-skill-contracts'

type CategoryFilter = 'all' | ButlerSkillCategory

const CATEGORY_ORDER: CategoryFilter[] = [
  'all',
  'system-config',
  'provider-setup',
  'onboarding',
  'automation',
  'diagnostics'
]

function getRiskBadgeClass(risk: ButlerSkillRisk): string {
  if (risk === 'high') return 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
  if (risk === 'medium') return 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
  return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
}

export function OlaAISkillsDrawer(): React.JSX.Element {
  const { t } = useTranslation('layout')
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<CategoryFilter>('all')
  const [reloading, setReloading] = useState(false)

  const skills = useOlaAIButlerStore((s) => s.skills)
  const toggleSkill = useOlaAIButlerStore((s) => s.toggleSkill)
  const reloadSkills = useOlaAIButlerStore((s) => s.reloadSkills)
  const openSkillsDir = useOlaAIButlerStore((s) => s.openSkillsDir)
  const setActiveTab = useOlaAIButlerStore((s) => s.setActiveTab)
  const sendPrompt = useOlaAIButlerStore((s) => s.sendPrompt)

  const filteredSkills = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return skills.filter((skill) => {
      if (category !== 'all' && skill.category !== category) return false
      if (!needle) return true
      return (
        skill.title.toLowerCase().includes(needle) ||
        skill.description.toLowerCase().includes(needle) ||
        skill.id.toLowerCase().includes(needle) ||
        skill.examples.some((e) => e.toLowerCase().includes(needle))
      )
    })
  }, [category, query, skills])

  const getCategoryLabel = (value: CategoryFilter): string => {
    const fallbacks: Record<CategoryFilter, string> = {
      all: '全部',
      'system-config': '系统配置',
      'provider-setup': '模型服务商',
      onboarding: '上手向导',
      automation: '自动化',
      diagnostics: '诊断'
    }
    return t(`olaAi.skills.categories.${value}`, { defaultValue: fallbacks[value] })
  }

  const getRiskLabel = (risk: ButlerSkillRisk): string => {
    const fallbacks: Record<ButlerSkillRisk, string> = {
      low: '低风险',
      medium: '需确认',
      high: '高风险'
    }
    return t(`olaAi.skills.risk.${risk}`, { defaultValue: fallbacks[risk] })
  }

  const getToolLabel = (toolName: string): string => {
    const fallbacks: Record<string, string> = {
      file_list: '列出目录',
      file_read: '读取文件',
      settings_get: '读取设置',
      settings_update: '修改设置',
      provider_list: '查看服务商',
      provider_diagnose: '诊断服务商',
      provider_prepare_config: '服务商配置卡',
      mcp_list: '查看 MCP',
      mcp_toggle: '启停 MCP',
      sync_status: '同步状态',
      sync_toggle: '开关同步',
      cron_list: '定时任务列表',
      cron_toggle: '启停定时任务'
    }
    return t(`olaAi.skills.tools.${toolName}`, {
      defaultValue: fallbacks[toolName] ?? toolName
    })
  }

  const handleReload = async (): Promise<void> => {
    setReloading(true)
    try {
      await reloadSkills()
    } finally {
      setReloading(false)
    }
  }

  const handleTryExample = (example: string): void => {
    setActiveTab('chat')
    void sendPrompt(example)
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="space-y-3 border-b border-border/60 bg-muted/15 px-5 py-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('olaAi.skills.searchPlaceholder', {
                defaultValue: '搜索能力、示例或 Skill ID…'
              })}
              className="h-8 pl-8 text-xs"
            />
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={reloading}
            className="h-8 gap-1.5 text-xs"
            onClick={() => void handleReload()}
          >
            <RefreshCw className={cn('size-3.5', reloading && 'animate-spin')} />
            {t('olaAi.skills.reload', { defaultValue: '重新加载' })}
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-8 gap-1.5 text-xs"
            onClick={() => void openSkillsDir()}
          >
            <FolderOpen className="size-3.5" />
            {t('olaAi.skills.openDir', { defaultValue: '自定义目录' })}
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {CATEGORY_ORDER.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategory(cat)}
              className={cn(
                'rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors',
                category === cat
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-border/80 bg-background text-muted-foreground hover:text-foreground'
              )}
            >
              {getCategoryLabel(cat)}
            </button>
          ))}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {filteredSkills.length === 0 ? (
          <div className="flex h-48 flex-col items-center justify-center gap-2 text-center text-xs text-muted-foreground">
            <Sparkles className="size-5 opacity-60" />
            <p>
              {t('olaAi.skills.empty', {
                defaultValue: '未找到匹配的 Skill，尝试切换分类或清空搜索关键词。'
              })}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {filteredSkills.map((skill) => (
              <div
                key={skill.id}
                data-testid={`butler-skill-card-${skill.id}`}
                className={cn(
                  'flex flex-col justify-between gap-3 rounded-xl border p-4 transition-colors',
                  skill.enabled
                    ? 'border-border/80 bg-card'
                    : 'border-border/50 bg-muted/20 opacity-75'
                )}
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <h3 className="text-xs font-semibold text-foreground">{skill.title}</h3>
                        <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          {skill.source === 'builtin'
                            ? t('olaAi.skills.sourceBuiltin', { defaultValue: '内置' })
                            : t('olaAi.skills.sourceUser', { defaultValue: '自定义' })}
                        </span>
                        <span
                          className={cn(
                            'rounded px-1.5 py-0.5 text-[10px] font-medium',
                            getRiskBadgeClass(skill.risk)
                          )}
                        >
                          {getRiskLabel(skill.risk)}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                        {skill.description}
                      </p>
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={skill.enabled}
                      data-testid={`butler-skill-toggle-${skill.id}`}
                      onClick={() => void toggleSkill(skill.id, !skill.enabled)}
                      className={cn(
                        'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors',
                        skill.enabled ? 'bg-primary' : 'bg-muted-foreground/30'
                      )}
                    >
                      <span
                        className={cn(
                          'inline-block size-3.5 rounded-full bg-white shadow-xs transition-transform',
                          skill.enabled ? 'translate-x-4.5' : 'translate-x-1'
                        )}
                      />
                    </button>
                  </div>

                  {skill.allowedTools.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1">
                      {skill.allowedTools.map((tool) => (
                        <span
                          key={tool}
                          title={tool}
                          className="rounded border border-border/60 bg-muted/40 px-1.5 py-0.5 text-[10px] text-muted-foreground"
                        >
                          {getToolLabel(tool)}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>

                {skill.examples.length > 0 ? (
                  <div className="space-y-1.5 border-t border-border/50 pt-2.5">
                    <div className="text-[10px] font-medium text-muted-foreground">
                      {t('olaAi.skills.tryExamples', { defaultValue: '试一试' })}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {skill.examples.map((example) => (
                        <button
                          key={example}
                          type="button"
                          disabled={!skill.enabled}
                          onClick={() => handleTryExample(example)}
                          className="inline-flex items-center gap-1 rounded-full border border-border/80 bg-background px-2 py-0.5 text-[11px] text-foreground transition-colors hover:border-primary/60 hover:bg-primary/5 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <Play className="size-2.5 text-primary" />
                          <span>{example}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
