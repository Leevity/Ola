import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { confirm } from '@renderer/components/ui/confirm-dialog'
import {
  Plus,
  Search,
  Eye,
  Trash2,
  Brain,
  Pencil,
  Code2,
  Image as ImageIcon,
  Mic,
  Shapes,
  Video,
  Sparkles,
  MonitorSmartphone,
  Layers
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import { Switch } from '@renderer/components/ui/switch'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@renderer/components/ui/select'
import {
  useProviderStore,
  modelSupportsComputerUse,
  modelSupportsVision,
  normalizeModelKey,
  type ManagedModelConfig
} from '@renderer/stores/provider-store'
import type { AIModelConfig } from '@renderer/lib/api/types'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { ProviderIcon, ModelIcon } from '../provider-icons'
import {
  ALL_PROVIDER_FILTER,
  buildManagedModelProviderSourceIndex,
  sortManagedModelProviderSources,
  toModelConfig,
  type ManagedModelProviderSource
} from './provider-helpers'
import { ModelFormDialog } from './ModelFormDialog'
import { ThinkingConfigDialog } from './ThinkingConfigDialog'

export function ModelManagementPanel(): React.JSX.Element {
  const { t } = useTranslation('settings')
  const managedModels = useProviderStore((s) => s.managedModels)
  const providers = useProviderStore((s) => s.providers)
  const addManagedModel = useProviderStore((s) => s.addManagedModel)
  const updateManagedModel = useProviderStore((s) => s.updateManagedModel)
  const removeManagedModel = useProviderStore((s) => s.removeManagedModel)

  const [modelSearch, setModelSearch] = useState('')
  const [providerFilter, setProviderFilter] = useState(ALL_PROVIDER_FILTER)
  const [addModelOpen, setAddModelOpen] = useState(false)
  const [editingModel, setEditingModel] = useState<ManagedModelConfig | null>(null)
  const [editingThinkingModel, setEditingThinkingModel] = useState<ManagedModelConfig | null>(null)

  const providerSourceIndex = useMemo(
    () => buildManagedModelProviderSourceIndex(providers),
    [providers]
  )
  const providerFilterOptions = useMemo(() => {
    const optionsByKey = new Map<string, ManagedModelProviderSource>()
    for (const model of managedModels) {
      const sources = providerSourceIndex.get(model.normalizedKey) ?? []
      for (const source of sources) {
        optionsByKey.set(source.key, source)
      }
    }
    return sortManagedModelProviderSources(Array.from(optionsByKey.values()))
  }, [managedModels, providerSourceIndex])

  const resolvedProviderFilter =
    providerFilter === ALL_PROVIDER_FILTER ||
    providerFilterOptions.some((option) => option.key === providerFilter)
      ? providerFilter
      : ALL_PROVIDER_FILTER

  const enabledModelCount = managedModels.filter((model) => model.enabled).length
  const configuredProviderSourceCount = providerFilterOptions.filter(
    (source) => source.configured
  ).length
  const presetProviderSourceCount = providerFilterOptions.length - configuredProviderSourceCount
  const filteredModels = useMemo(() => {
    const query = modelSearch.toLowerCase()
    return managedModels.filter((model) => {
      const sources = providerSourceIndex.get(model.normalizedKey) ?? []
      const matchesProvider =
        resolvedProviderFilter === ALL_PROVIDER_FILTER ||
        sources.some((source) => source.key === resolvedProviderFilter)
      if (!matchesProvider) return false
      if (!query) return true
      return (
        model.name.toLowerCase().includes(query) ||
        model.id.toLowerCase().includes(query) ||
        sources.some(
          (source) =>
            source.name.toLowerCase().includes(query) ||
            source.type.toLowerCase().includes(query) ||
            source.builtinId?.toLowerCase().includes(query)
        )
      )
    })
  }, [managedModels, modelSearch, resolvedProviderFilter, providerSourceIndex])

  const handleSaveManagedModel = (model: AIModelConfig, currentKey?: string): boolean => {
    const nextKey = normalizeModelKey(model.id)
    const duplicate = managedModels.find(
      (item) => item.normalizedKey === nextKey && item.normalizedKey !== currentKey
    )
    if (duplicate) {
      toast.error(t('provider.modelManagementDuplicate', { id: duplicate.id }))
      return false
    }

    if (currentKey) {
      updateManagedModel(currentKey, model)
    } else {
      addManagedModel(model)
    }
    return true
  }

  return (
    <div className="flex h-full flex-col overflow-hidden rounded-2xl bg-background shadow-sm">
      <div className="shrink-0 border-b bg-muted/10 px-5 py-4">
        <div className="flex flex-col gap-4">
          <div className="flex items-start justify-between gap-4">
            <div className="flex min-w-0 items-start gap-3">
              <div className="flex size-10 shrink-0 items-center justify-center rounded-xl border bg-background text-primary shadow-xs">
                <Layers className="size-4" />
              </div>
              <div className="min-w-0">
                <h3 className="truncate text-base font-semibold">
                  {t('provider.modelManagement')}
                </h3>
                <p className="mt-0.5 max-w-2xl text-xs leading-5 text-muted-foreground">
                  {t('provider.modelManagementDesc')}
                </p>
              </div>
            </div>
            <Button
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 rounded-lg px-3 text-xs"
              onClick={() => setAddModelOpen(true)}
            >
              <Plus className="size-3.5" />
              {t('provider.addModel')}
            </Button>
          </div>

          <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            {[
              {
                label: t('provider.modelManagementStatTotal'),
                value: managedModels.length.toLocaleString()
              },
              {
                label: t('provider.modelManagementStatEnabled'),
                value: enabledModelCount.toLocaleString()
              },
              {
                label: t('provider.modelManagementStatProviders'),
                value: providerFilterOptions.length.toLocaleString()
              },
              {
                label: t('provider.modelManagementStatMatches'),
                value: filteredModels.length.toLocaleString()
              }
            ].map((item) => (
              <div key={item.label} className="rounded-xl border bg-background px-3 py-2">
                <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground/70">
                  {item.label}
                </div>
                <div className="mt-1 text-lg font-semibold leading-none">{item.value}</div>
              </div>
            ))}
          </div>

          <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
            <div className="min-w-0 text-xs text-muted-foreground">
              {t('provider.modelManagementCount', {
                total: managedModels.length,
                enabled: enabledModelCount
              })}
              <span className="mx-2 text-muted-foreground/40">/</span>
              {t('provider.modelManagementSourceSummary', {
                configured: configuredProviderSourceCount,
                preset: presetProviderSourceCount
              })}
            </div>
            <div className="flex flex-col gap-2 sm:flex-row lg:justify-end">
              <Select value={resolvedProviderFilter} onValueChange={setProviderFilter}>
                <SelectTrigger className="h-8 w-full bg-background text-xs sm:w-52">
                  <SelectValue placeholder={t('provider.allModelProviders')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_PROVIDER_FILTER} className="text-xs">
                    <span className="flex items-center gap-2">
                      <Layers className="size-3.5" />
                      {t('provider.allModelProviders')}
                    </span>
                  </SelectItem>
                  {providerFilterOptions.map((source) => (
                    <SelectItem key={source.key} value={source.key} className="text-xs">
                      <span className="flex min-w-0 items-center gap-2">
                        <ProviderIcon builtinId={source.builtinId} size={14} />
                        <span className="truncate">{source.name}</span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/60" />
                <Input
                  placeholder={t('provider.searchManagedModels')}
                  value={modelSearch}
                  onChange={(e) => setModelSearch(e.target.value)}
                  className="h-8 w-full bg-background pl-8 text-xs sm:w-64"
                />
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex items-center justify-between gap-3 border-b bg-background/95 px-5 py-2">
          <div className="truncate text-xs font-medium">{t('provider.modelManagementList')}</div>
          <div className="shrink-0 text-xs text-muted-foreground">
            {t('provider.modelManagementShowing', {
              shown: filteredModels.length,
              total: managedModels.length
            })}
          </div>
        </div>

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {filteredModels.length === 0 ? (
            <div className="flex flex-1 items-center justify-center p-6 text-center text-xs text-muted-foreground">
              {managedModels.length === 0
                ? t('provider.noManagedModels')
                : t('provider.noMatchResults')}
            </div>
          ) : (
            <div className="flex-1 overflow-y-auto">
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
                if (modelSupportsVision(model, model.type)) {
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
                if (modelSupportsComputerUse(model, model.type)) {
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
                const providerSources = providerSourceIndex.get(model.normalizedKey) ?? []
                const primaryProviderSource = providerSources[0]
                const visibleProviderSources = providerSources.slice(0, 4)
                const hiddenProviderCount = Math.max(0, providerSources.length - 4)

                return (
                  <div
                    key={model.normalizedKey}
                    className={`group flex items-center gap-3 border-b border-border/60 px-5 py-3 transition-colors last:border-b-0 hover:bg-muted/25 ${
                      model.enabled ? '' : 'bg-muted/10 opacity-75'
                    }`}
                  >
                    <div className="relative flex size-10 shrink-0 items-center justify-center rounded-xl bg-muted/45 ring-1 ring-border/60">
                      <ModelIcon
                        icon={model.icon}
                        modelId={model.id}
                        providerBuiltinId={primaryProviderSource?.builtinId}
                        size={20}
                        className="shrink-0 opacity-80"
                      />
                      {primaryProviderSource && (
                        <span className="absolute -bottom-1 -right-1 flex size-5 items-center justify-center rounded-full border border-background bg-background shadow-sm">
                          <ProviderIcon builtinId={primaryProviderSource.builtinId} size={13} />
                        </span>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 items-center gap-2">
                        <p className="truncate text-sm font-medium">{model.name}</p>
                        {!model.enabled && (
                          <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                            {t('provider.disabled')}
                          </span>
                        )}
                        <span className="truncate font-mono text-xs text-muted-foreground/50">
                          {model.id}
                        </span>
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground/60">
                        {providerSources.length > 0 ? (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <span className="inline-flex max-w-full items-center gap-1.5 rounded-lg border bg-muted/20 px-2 py-1 text-muted-foreground/80">
                                <span className="flex -space-x-1.5">
                                  {visibleProviderSources.map((source) => (
                                    <span
                                      key={source.key}
                                      className={`flex size-5 items-center justify-center rounded-full border border-background bg-background shadow-xs ${
                                        source.configured && source.enabled === false
                                          ? 'opacity-45'
                                          : ''
                                      }`}
                                    >
                                      <ProviderIcon builtinId={source.builtinId} size={13} />
                                    </span>
                                  ))}
                                </span>
                                <span className="truncate">
                                  {t('provider.modelManagementSourceCount', {
                                    count: providerSources.length
                                  })}
                                </span>
                                {hiddenProviderCount > 0 && (
                                  <span className="shrink-0">+{hiddenProviderCount}</span>
                                )}
                              </span>
                            </TooltipTrigger>
                            <TooltipContent side="top" className="text-xs">
                              <div className="flex max-w-64 flex-col gap-1">
                                {providerSources.map((source) => (
                                  <div key={source.key} className="flex items-center gap-1.5">
                                    <ProviderIcon builtinId={source.builtinId} size={12} />
                                    <span className="min-w-0 flex-1 truncate">{source.name}</span>
                                    <span className="text-muted-foreground/70">
                                      {source.configured
                                        ? source.enabled
                                          ? t('provider.enabled')
                                          : t('provider.disabled')
                                        : t('provider.modelManagementPresetProvider')}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </TooltipContent>
                          </Tooltip>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 rounded-lg border bg-muted/20 px-2 py-1 text-muted-foreground/80">
                            <ProviderIcon size={13} />
                            {t('provider.modelManagementNoSource')}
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
                        {(model.premiumRequestMultiplier != null ||
                          model.availablePlans?.length) && (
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
                              <Tooltip key={`${model.normalizedKey}-${key}`}>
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
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          className="flex size-7 items-center justify-center rounded-lg text-muted-foreground/45 opacity-100 transition-colors hover:bg-muted hover:text-foreground lg:opacity-0 lg:group-hover:opacity-100"
                          onClick={() => setEditingModel(model)}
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
                          className={`flex size-7 items-center justify-center rounded-lg opacity-100 transition-colors hover:bg-muted lg:opacity-0 lg:group-hover:opacity-100 ${
                            model.supportsThinking
                              ? 'text-violet-500'
                              : 'text-muted-foreground/45 hover:text-foreground'
                          }`}
                          onClick={() => setEditingThinkingModel(model)}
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
                      className="h-7 w-7 p-0 text-muted-foreground/45 opacity-100 transition-all hover:text-destructive lg:opacity-0 lg:group-hover:opacity-100"
                      onClick={async () => {
                        const ok = await confirm({
                          title: t('provider.modelManagementDeleteConfirm', { name: model.name }),
                          variant: 'destructive'
                        })
                        if (!ok) return
                        removeManagedModel(model.id)
                      }}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                    <div className="rounded-full border bg-background px-1 py-0.5">
                      <Switch
                        checked={model.enabled}
                        onCheckedChange={() => {
                          updateManagedModel(model.id, {
                            ...toModelConfig(model),
                            enabled: !model.enabled
                          })
                        }}
                      />
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>

      <ModelFormDialog
        open={addModelOpen}
        onOpenChange={setAddModelOpen}
        providerType={null}
        onSave={(model) => handleSaveManagedModel(model)}
      />

      {editingModel && (
        <ModelFormDialog
          open={!!editingModel}
          onOpenChange={(value) => {
            if (!value) setEditingModel(null)
          }}
          providerType={null}
          initial={editingModel}
          allowIdEditing
          onSave={(model) => {
            const saved = handleSaveManagedModel(model, editingModel.normalizedKey)
            if (saved) {
              setEditingModel(null)
            }
            return saved
          }}
        />
      )}

      {editingThinkingModel && (
        <ThinkingConfigDialog
          model={editingThinkingModel}
          open={!!editingThinkingModel}
          onOpenChange={(value) => {
            if (!value) setEditingThinkingModel(null)
          }}
          onSave={(supportsThinking, thinkingConfig) => {
            updateManagedModel(editingThinkingModel.id, {
              ...toModelConfig(editingThinkingModel),
              supportsThinking,
              thinkingConfig: supportsThinking ? thinkingConfig : undefined
            })
            setEditingThinkingModel(null)
          }}
        />
      )}
    </div>
  )
}

