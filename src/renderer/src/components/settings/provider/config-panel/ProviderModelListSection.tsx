import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Brain,
  Code2,
  Eye,
  Image as ImageIcon,
  Mic,
  MonitorSmartphone,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Shapes,
  Sparkles,
  Trash2,
  Video
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import { Switch } from '@renderer/components/ui/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import {
  modelSupportsComputerUse,
  modelSupportsVision,
  useProviderStore
} from '@renderer/stores/provider-store'
import type { AIModelConfig, AIProvider } from '@renderer/lib/api/types'
import { ModelIcon } from '../../provider-icons'

export function ProviderModelListSection({
  provider,
  onOpenImportModels,
  onOpenAddModel,
  onEditModel,
  onEditThinkingModel
}: {
  provider: AIProvider
  onOpenImportModels: () => void
  onOpenAddModel: () => void
  onEditModel: (model: AIModelConfig) => void
  onEditThinkingModel: (model: AIModelConfig) => void
}): React.JSX.Element {
  const { t } = useTranslation('settings')
  const toggleProviderEnabled = useProviderStore((s) => s.toggleProviderEnabled)
  const removeModel = useProviderStore((s) => s.removeModel)
  const toggleModelEnabled = useProviderStore((s) => s.toggleModelEnabled)
  const activeProviderId = useProviderStore((s) => s.activeProviderId)
  const activeModelId = useProviderStore((s) => s.activeModelId)
  const activeFastProviderId = useProviderStore((s) => s.activeFastProviderId)
  const activeFastModelId = useProviderStore((s) => s.activeFastModelId)
  const setActiveProvider = useProviderStore((s) => s.setActiveProvider)
  const setActiveModel = useProviderStore((s) => s.setActiveModel)
  const setActiveFastProvider = useProviderStore((s) => s.setActiveFastProvider)
  const setActiveFastModel = useProviderStore((s) => s.setActiveFastModel)

  const [modelSearch, setModelSearch] = useState('')
  const [showDisabledModels, setShowDisabledModels] = useState(false)

  const enabledModelCount = provider.models.filter((model) => model.enabled).length
  const hasDisabledModels = enabledModelCount < provider.models.length

  const filteredModels = useMemo(() => {
    const q = modelSearch.trim().toLowerCase()
    if (q) {
      return provider.models.filter(
        (m) => m.name.toLowerCase().includes(q) || m.id.toLowerCase().includes(q)
      )
    }
    if (!showDisabledModels && enabledModelCount > 0) {
      return provider.models.filter((model) => model.enabled)
    }
    return provider.models
  }, [provider.models, modelSearch, showDisabledModels, enabledModelCount])

  return (
    <section className="flex flex-col space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-baseline gap-2">
          <label className="text-sm font-medium">{t('provider.modelList')}</label>
          <span className="text-xs tabular-nums text-muted-foreground">
            {enabledModelCount} / {provider.models.length}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {provider.models.length > 0 &&
            hasDisabledModels &&
            enabledModelCount > 0 &&
            !modelSearch.trim() && (
              <Button
                variant={showDisabledModels ? 'secondary' : 'outline'}
                size="sm"
                className="h-7 rounded-full px-2.5 text-xs"
                onClick={() => setShowDisabledModels((prev) => !prev)}
              >
                {showDisabledModels
                  ? t('provider.hideDisabledModels', { defaultValue: '隐藏已禁用' })
                  : t('provider.showDisabledModels', {
                      count: provider.models.length - enabledModelCount,
                      defaultValue: '显示已禁用 ({{count}})'
                    })}
              </Button>
            )}
          <Button
            variant="outline"
            size="sm"
            className="h-7 gap-1 rounded-full px-2.5 text-xs"
            onClick={onOpenImportModels}
          >
            <RefreshCw className="size-3" />
            {t('provider.fetchModels')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="h-7 w-7 rounded-full p-0"
            onClick={onOpenAddModel}
          >
            <Plus className="size-3.5" />
          </Button>
        </div>
      </div>

      {provider.models.length > 3 && (
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder={t('provider.searchModels')}
            value={modelSearch}
            onChange={(e) => setModelSearch(e.target.value)}
            className="h-8 bg-muted/20 pl-8 text-xs"
          />
        </div>
      )}

      <div className="rounded-xl border bg-background">
        {filteredModels.length === 0 ? (
          <div className="flex flex-1 items-center justify-center p-6 text-center text-xs text-muted-foreground">
            {provider.models.length === 0 ? t('provider.noModels') : t('provider.noMatchResults')}
          </div>
        ) : (
          <div>
            {filteredModels.map((model) => {
              const capabilityIndicators: Array<{
                key: string
                icon: React.ComponentType<{ className?: string }>
                label: string
              }> = []
              if (model.category === 'image') {
                capabilityIndicators.push({
                  key: 'category-image',
                  icon: ImageIcon,
                  label: t('provider.modelCategoryImage')
                })
              } else if (model.category === 'video') {
                capabilityIndicators.push({
                  key: 'category-video',
                  icon: Video,
                  label: t('provider.modelCategoryVideo')
                })
              } else if (model.category === 'speech') {
                capabilityIndicators.push({
                  key: 'category-speech',
                  icon: Mic,
                  label: t('provider.modelCategorySpeech')
                })
              } else if (model.category === 'embedding') {
                capabilityIndicators.push({
                  key: 'category-embedding',
                  icon: Shapes,
                  label: t('provider.modelCategoryEmbedding')
                })
              }
              if (modelSupportsVision(model, provider.type)) {
                capabilityIndicators.push({
                  key: 'vision',
                  icon: Eye,
                  label: t('provider.supportsVision')
                })
              }
              if (model.supportsFunctionCall !== false) {
                capabilityIndicators.push({
                  key: 'function',
                  icon: Code2,
                  label: t('provider.supportsFunctionCall')
                })
              }
              if (modelSupportsComputerUse(model, provider.type)) {
                capabilityIndicators.push({
                  key: 'computer-use',
                  icon: MonitorSmartphone,
                  label: model.enableComputerUse
                    ? t('provider.computerUseEnabled')
                    : t('provider.supportsComputerUse')
                })
              }
              if (model.supportsThinking) {
                capabilityIndicators.push({
                  key: 'thinking',
                  icon: Sparkles,
                  label: t('provider.supportsThinking')
                })
              }

              return (
                <div
                  key={model.id}
                  data-provider-model-row
                  className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-2 border-b border-border/60 px-3 py-3 transition-colors last:border-b-0 hover:bg-muted/30"
                >
                  <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted/50 ring-1 ring-border/50">
                    <ModelIcon
                      icon={model.icon}
                      modelId={model.id}
                      providerBuiltinId={provider.builtinId}
                      size={18}
                      className="shrink-0 opacity-70"
                    />
                  </div>
                  <div className="min-w-0 space-y-1">
                    <p className="text-sm font-medium [overflow-wrap:anywhere]">{model.name}</p>
                    {model.name !== model.id && (
                      <p className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">
                        {model.id}
                      </p>
                    )}
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground/70">
                      {model.type && model.type !== provider.type && (
                        <span className="rounded-full bg-sky-500/10 px-2 py-0.5 text-sky-600 dark:text-sky-400">
                          {model.type === 'openai-responses'
                            ? 'Responses API'
                            : model.type === 'openai-chat'
                              ? 'Chat Completions'
                              : model.type === 'anthropic'
                                ? 'Anthropic'
                                : model.type}
                        </span>
                      )}
                      {model.contextLength && (
                        <span className="rounded-full bg-muted/45 px-2 py-0.5">
                          {t('provider.modelMetaContext', {
                            count: Math.round(model.contextLength / 1024)
                          })}
                        </span>
                      )}
                      {model.maxOutputTokens && (
                        <span className="rounded-full bg-muted/45 px-2 py-0.5">
                          {t('provider.modelMetaOutput', {
                            count: Math.round(model.maxOutputTokens / 1024)
                          })}
                        </span>
                      )}
                      {(model.inputPrice != null || model.outputPrice != null) && (
                        <span className="rounded-full bg-muted/45 px-2 py-0.5">
                          {t('provider.modelMetaPricing', {
                            input: model.inputPrice ?? '?',
                            output: model.outputPrice ?? '?'
                          })}
                        </span>
                      )}
                      {(model.cacheCreationPrice != null || model.cacheHitPrice != null) && (
                        <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-emerald-600 dark:text-emerald-400">
                          {model.cacheCreationPrice != null && model.cacheHitPrice != null
                            ? t('provider.modelMetaCachePair', {
                                write: model.cacheCreationPrice,
                                read: model.cacheHitPrice
                              })
                            : model.cacheCreationPrice != null
                              ? t('provider.modelMetaCacheWrite', {
                                  write: model.cacheCreationPrice
                                })
                              : t('provider.modelMetaCacheRead', {
                                  read: model.cacheHitPrice
                                })}
                        </span>
                      )}
                      {(model.premiumRequestMultiplier != null || model.availablePlans?.length) && (
                        <span className="rounded-full bg-sky-500/10 px-2 py-0.5 text-sky-600 dark:text-sky-400">
                          {model.premiumRequestMultiplier != null
                            ? t('provider.modelMetaPremium', {
                                multiplier: model.premiumRequestMultiplier
                              })
                            : t('provider.availablePlans')}
                          {model.availablePlans?.length
                            ? ` · ${model.availablePlans.join('/')}`
                            : ''}
                        </span>
                      )}
                      {capabilityIndicators.length > 0 && (
                        <span className="flex items-center gap-1 text-muted-foreground/60">
                          {capabilityIndicators.map(({ key, icon: Icon, label }) => (
                            <Tooltip key={`${model.id}-${key}`}>
                              <TooltipTrigger asChild>
                                <span className="inline-flex size-5 items-center justify-center rounded-full bg-muted/60 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
                                  <Icon className="size-3" />
                                </span>
                              </TooltipTrigger>
                              <TooltipContent side="top" className="text-xs">
                                {label}
                              </TooltipContent>
                            </Tooltip>
                          ))}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="col-span-2 flex flex-wrap items-center justify-end gap-1.5">
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          className="flex size-7 items-center justify-center rounded-full border border-transparent text-muted-foreground/40 transition-all hover:border-border hover:bg-background hover:text-foreground"
                          onClick={() => onEditModel(model)}
                        >
                          <Pencil className="size-3.5" />
                        </button>
                      </TooltipTrigger>
                      <TooltipContent side="top" className="text-xs">
                        {t('provider.editModel')}
                      </TooltipContent>
                    </Tooltip>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          className={`flex size-7 items-center justify-center rounded-full border border-transparent transition-all hover:border-border hover:bg-background ${
                            model.supportsThinking
                              ? 'text-violet-500 hover:text-violet-500'
                              : 'text-muted-foreground/40 hover:text-foreground'
                          }`}
                          onClick={() => onEditThinkingModel(model)}
                        >
                          <Brain className="size-3.5" />
                        </button>
                      </TooltipTrigger>
                      <TooltipContent side="top" className="text-xs">
                        {model.supportsThinking
                          ? t('provider.editThinkConfig')
                          : t('provider.configThinkSupport')}
                      </TooltipContent>
                    </Tooltip>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 w-7 rounded-full p-0 text-muted-foreground/40 transition-all hover:bg-background hover:text-destructive"
                      onClick={() => removeModel(provider.id, model.id)}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                    <div className="flex items-center gap-1">
                      {model.enabled && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              if (!provider.enabled) toggleProviderEnabled(provider.id)
                              setActiveProvider(provider.id)
                              setActiveModel(model.id)
                              toast.success(
                                t('provider.setAsMainModelDone', {
                                  defaultValue: 'Set {{model}} as default main model',
                                  model: model.name || model.id
                                })
                              )
                            }}
                            className={`rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                              activeProviderId === provider.id && activeModelId === model.id
                                ? 'border-primary/40 bg-primary/15 text-primary'
                                : 'border-border/60 bg-background text-muted-foreground hover:border-foreground/30 hover:text-foreground'
                            }`}
                          >
                            {activeProviderId === provider.id && activeModelId === model.id
                              ? t('provider.currentMainModel', { defaultValue: 'Main' })
                              : t('provider.setAsMainModel', { defaultValue: 'Set Main' })}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (!provider.enabled) toggleProviderEnabled(provider.id)
                              setActiveFastProvider(provider.id)
                              setActiveFastModel(model.id)
                              toast.success(
                                t('provider.setAsFastModelDone', {
                                  defaultValue: 'Set {{model}} as fast model',
                                  model: model.name || model.id
                                })
                              )
                            }}
                            className={`rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                              activeFastProviderId === provider.id && activeFastModelId === model.id
                                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                                : 'border-border/60 bg-background text-muted-foreground hover:border-foreground/30 hover:text-foreground'
                            }`}
                          >
                            {activeFastProviderId === provider.id && activeFastModelId === model.id
                              ? t('provider.currentFastModel', { defaultValue: 'Fast' })
                              : t('provider.setAsFastModel', { defaultValue: 'Set Fast' })}
                          </button>
                        </>
                      )}
                    </div>
                    <div className="rounded-full border bg-background px-1.5 py-1">
                      <Switch
                        checked={model.enabled}
                        onCheckedChange={() => toggleModelEnabled(provider.id, model.id)}
                      />
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </section>
  )
}
