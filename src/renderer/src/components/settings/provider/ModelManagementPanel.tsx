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
  RefreshCw,
  Check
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
import type { AIModelConfig, ModelCategory } from '@renderer/lib/api/types'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { ProviderIcon, ModelIcon } from '../provider-icons'
import {
  buildManagedModelProviderSourceIndex,
  toModelConfig,
  type ManagedModelProviderSource
} from './provider-helpers'
import { inferModelVendor, MODEL_VENDORS, type ModelVendorId } from './provider-catalog'
import { ModelFormDialog } from './ModelFormDialog'
import { ThinkingConfigDialog } from './ThinkingConfigDialog'
import { isSeedanceVideoModelId } from '../../../../../shared/seedance-video-endpoint'

type ModalityFilter = 'all' | ModelCategory

const MODALITY_FILTER_OPTIONS: ReadonlyArray<{
  value: ModalityFilter
  labelKey: string
  defaultLabel: string
}> = [
  { value: 'all', labelKey: 'provider.allModalities', defaultLabel: '全部类型' },
  { value: 'chat', labelKey: 'provider.tabs.text', defaultLabel: '文本对话' },
  { value: 'image', labelKey: 'provider.tabs.image', defaultLabel: '图像生成' },
  { value: 'video', labelKey: 'provider.tabs.video', defaultLabel: '视频生成' },
  { value: 'speech', labelKey: 'provider.tabs.speech', defaultLabel: '语音识别' },
  { value: 'embedding', labelKey: 'provider.modelCategoryEmbedding', defaultLabel: '向量嵌入' }
]

export function ModelManagementPanel({
  onSyncRemoteCatalog,
  syncingRemoteCatalog = false,
  catalogVersion = ''
}: {
  onSyncRemoteCatalog?: () => void
  syncingRemoteCatalog?: boolean
  catalogVersion?: string
} = {}): React.JSX.Element {
  const { t } = useTranslation('settings')
  const managedModels = useProviderStore((s) => s.managedModels)
  const providers = useProviderStore((s) => s.providers)
  const addManagedModel = useProviderStore((s) => s.addManagedModel)
  const updateManagedModel = useProviderStore((s) => s.updateManagedModel)
  const removeManagedModel = useProviderStore((s) => s.removeManagedModel)

  const [modelSearch, setModelSearch] = useState('')
  const [selectedVendor, setSelectedVendor] = useState<ModelVendorId>('all')
  const [modalityFilter, setModalityFilter] = useState<ModalityFilter>('all')
  const [onlyConnected, setOnlyConnected] = useState(false)
  const [addModelOpen, setAddModelOpen] = useState(false)
  const [editingModel, setEditingModel] = useState<ManagedModelConfig | null>(null)
  const [editingThinkingModel, setEditingThinkingModel] = useState<ManagedModelConfig | null>(null)

  const providerSourceIndex = useMemo(
    () => buildManagedModelProviderSourceIndex(providers),
    [providers]
  )

  const enrichedModels = useMemo(() => {
    return managedModels.map((model) => {
      const sources = providerSourceIndex.get(model.normalizedKey) ?? []
      const vendor = inferModelVendor(
        model.id,
        model.name,
        sources.map((s) => s.builtinId)
      )
      const hasConfiguredSource = sources.some((s) => s.configured && s.enabled !== false)
      const category: ModelCategory =
        model.category && model.category !== 'chat'
          ? model.category
          : isSeedanceVideoModelId(model.id)
            ? 'video'
            : (model.category ?? 'chat')
      return {
        model,
        sources,
        vendor,
        hasConfiguredSource,
        category
      }
    })
  }, [managedModels, providerSourceIndex])

  // Models matching search + modality + onlyConnected (before vendor filter) so sidebar counts stay accurate
  const preVendorFiltered = useMemo(() => {
    const query = modelSearch.trim().toLowerCase()
    return enrichedModels.filter((entry) => {
      if (onlyConnected && !entry.hasConfiguredSource) return false
      if (modalityFilter !== 'all' && entry.category !== modalityFilter) return false
      if (!query) return true
      return (
        entry.model.name.toLowerCase().includes(query) ||
        entry.model.id.toLowerCase().includes(query) ||
        entry.sources.some(
          (source) =>
            source.name.toLowerCase().includes(query) ||
            source.type.toLowerCase().includes(query) ||
            source.builtinId?.toLowerCase().includes(query)
        )
      )
    })
  }, [enrichedModels, modelSearch, modalityFilter, onlyConnected])

  const vendorCounts = useMemo(() => {
    const counts = new Map<ModelVendorId, number>()
    counts.set('all', preVendorFiltered.length)
    for (const entry of preVendorFiltered) {
      counts.set(entry.vendor, (counts.get(entry.vendor) ?? 0) + 1)
    }
    return counts
  }, [preVendorFiltered])

  const visibleVendors = useMemo(
    () =>
      MODEL_VENDORS.filter(
        (v) => v.id === 'all' || (vendorCounts.get(v.id) ?? 0) > 0 || v.id === selectedVendor
      ),
    [vendorCounts, selectedVendor]
  )

  const filteredEntries = useMemo(() => {
    if (selectedVendor === 'all') return preVendorFiltered
    return preVendorFiltered.filter((entry) => entry.vendor === selectedVendor)
  }, [preVendorFiltered, selectedVendor])

  const activeVendorLabel = MODEL_VENDORS.find((v) => v.id === selectedVendor)?.label ?? '全部模型'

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
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background">
      {/* Compact single-row toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/50 px-5 py-3">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <div className="relative min-w-[180px] flex-1 max-w-xs">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/70" />
            <Input
              placeholder={t('provider.searchManagedModels', {
                defaultValue: '搜索模型 ID、名称或服务商…'
              })}
              value={modelSearch}
              onChange={(e) => setModelSearch(e.target.value)}
              className="h-8 bg-muted/20 pl-8 text-xs"
            />
          </div>

          <Select
            value={modalityFilter}
            onValueChange={(value) => setModalityFilter(value as ModalityFilter)}
          >
            <SelectTrigger className="h-8 w-[112px] bg-background text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {MODALITY_FILTER_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value} className="text-xs">
                  {t(opt.labelKey, { defaultValue: opt.defaultLabel })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <button
            type="button"
            aria-pressed={onlyConnected}
            onClick={() => setOnlyConnected((prev) => !prev)}
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs transition-colors ${
              onlyConnected
                ? 'border-primary/40 bg-primary/10 font-medium text-primary'
                : 'border-border/70 bg-background text-muted-foreground hover:text-foreground'
            }`}
          >
            {onlyConnected && <Check className="size-3" />}
            <span>{t('provider.onlyConnectedModels', { defaultValue: '仅看已接入' })}</span>
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {onSyncRemoteCatalog && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 gap-1.5 rounded-lg px-2.5 text-xs"
                  disabled={syncingRemoteCatalog}
                  onClick={onSyncRemoteCatalog}
                >
                  <RefreshCw className={`size-3.5 ${syncingRemoteCatalog ? 'animate-spin' : ''}`} />
                  <span>{t('provider.syncLatestCatalog', { defaultValue: '同步最新目录' })}</span>
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom" className="text-xs">
                {catalogVersion
                  ? t('provider.catalogVersionTooltip', {
                      version: catalogVersion,
                      defaultValue: '从服务端拉取最新模型适配（当前目录 v{{version}}）'
                    })
                  : t('provider.syncCatalogTooltip', {
                      defaultValue: '从服务端拉取最新模型协议、上下文与能力适配'
                    })}
              </TooltipContent>
            </Tooltip>
          )}
          <Button
            variant="outline"
            size="sm"
            className="h-8 gap-1.5 rounded-lg px-2.5 text-xs"
            onClick={() => setAddModelOpen(true)}
          >
            <Plus className="size-3.5" />
            {t('provider.addModel')}
          </Button>
        </div>
      </div>

      {/* Main two-column area: Vendor sidebar + Clean model list */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left vendor filter rail */}
        <aside className="hidden w-[172px] shrink-0 overflow-y-auto border-r border-border/50 bg-muted/10 px-2.5 py-3 sm:block">
          <p className="mb-1.5 px-2 text-[11px] font-medium text-muted-foreground/75">
            {t('provider.vendorFilterHeading', { defaultValue: '按厂商筛选' })}
          </p>
          <ul className="space-y-0.5">
            {visibleVendors.map((vendor) => {
              const count = vendorCounts.get(vendor.id) ?? 0
              const active = selectedVendor === vendor.id
              return (
                <li key={vendor.id}>
                  <button
                    type="button"
                    onClick={() => setSelectedVendor(vendor.id)}
                    aria-current={active ? 'true' : undefined}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
                      active
                        ? 'bg-muted font-medium text-foreground'
                        : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground'
                    }`}
                  >
                    <span className="truncate">{vendor.label}</span>
                    <span className="shrink-0 tabular-nums text-[11px] text-muted-foreground/75">
                      {count}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        </aside>

        {/* Right model list */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border/50 bg-background px-4 py-2 text-xs">
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate font-medium text-foreground">{activeVendorLabel}</span>
              {catalogVersion && (
                <span className="shrink-0 rounded bg-muted/60 px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground">
                  v{catalogVersion}
                </span>
              )}
            </div>
            <span className="shrink-0 tabular-nums text-muted-foreground">
              {t('provider.modelManagementShowing', {
                shown: filteredEntries.length,
                total: managedModels.length
              })}
            </span>
          </div>

          {filteredEntries.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-xs text-muted-foreground">
              <p>
                {managedModels.length === 0
                  ? t('provider.noManagedModels')
                  : t('provider.noMatchResults')}
              </p>
              {(modelSearch ||
                modalityFilter !== 'all' ||
                onlyConnected ||
                selectedVendor !== 'all') && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs"
                  onClick={() => {
                    setModelSearch('')
                    setModalityFilter('all')
                    setOnlyConnected(false)
                    setSelectedVendor('all')
                  }}
                >
                  {t('provider.clearFilters', { defaultValue: '清除筛选条件' })}
                </Button>
              )}
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto">
              {filteredEntries.map(({ model, sources }) => (
                <ManagedModelRow
                  key={model.normalizedKey}
                  model={model}
                  sources={sources}
                  onEdit={() => setEditingModel(model)}
                  onEditThinking={() => setEditingThinkingModel(model)}
                  onDelete={async () => {
                    const ok = await confirm({
                      title: t('provider.modelManagementDeleteConfirm', { name: model.name }),
                      variant: 'destructive'
                    })
                    if (!ok) return
                    removeManagedModel(model.id)
                  }}
                  onToggleEnabled={() => {
                    updateManagedModel(model.id, {
                      ...toModelConfig(model),
                      enabled: !model.enabled
                    })
                  }}
                />
              ))}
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

function ManagedModelRow({
  model,
  sources,
  onEdit,
  onEditThinking,
  onDelete,
  onToggleEnabled
}: {
  model: ManagedModelConfig
  sources: ManagedModelProviderSource[]
  onEdit: () => void
  onEditThinking: () => void
  onDelete: () => Promise<void>
  onToggleEnabled: () => void
}): React.JSX.Element {
  const { t } = useTranslation('settings')
  const primaryProviderSource = sources[0]
  const configuredCount = sources.filter((s) => s.configured && s.enabled !== false).length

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

  // Concise spec text without rainbow pill clutter
  const specParts: string[] = []
  if (model.contextLength) {
    specParts.push(`${Math.round(model.contextLength / 1024)}K 上下文`)
  }
  if (model.maxOutputTokens) {
    specParts.push(`${Math.round(model.maxOutputTokens / 1024)}K 输出`)
  }
  if (model.inputPrice != null || model.outputPrice != null) {
    specParts.push(`$${model.inputPrice ?? '?'} / $${model.outputPrice ?? '?'}`)
  }

  return (
    <div
      className={`group flex items-center gap-3 border-b border-border/50 px-4 py-2.5 transition-colors last:border-b-0 hover:bg-muted/25 ${
        model.enabled ? '' : 'opacity-60'
      }`}
    >
      <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted/40 ring-1 ring-border/50">
        <ModelIcon
          icon={model.icon}
          modelId={model.id}
          providerBuiltinId={primaryProviderSource?.builtinId}
          size={17}
          className="shrink-0 opacity-85"
        />
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[13px] font-medium text-foreground">{model.name}</span>
          {model.name !== model.id && (
            <span className="truncate font-mono text-[11px] text-muted-foreground/70">
              {model.id}
            </span>
          )}
          {model.type && (
            <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
              {model.type === 'openai-responses'
                ? 'Responses'
                : model.type === 'anthropic'
                  ? 'Anthropic'
                  : model.type === 'gemini'
                    ? 'Gemini'
                    : model.type === 'openai-chat'
                      ? 'Chat'
                      : model.type}
            </span>
          )}
        </div>

        <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-muted-foreground">
          {sources.length > 0 && (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="inline-flex items-center gap-1 text-muted-foreground/85">
                  <ProviderIcon builtinId={primaryProviderSource?.builtinId} size={12} />
                  <span>
                    {configuredCount > 0
                      ? t('provider.sourceConnectedCount', {
                          count: configuredCount,
                          defaultValue: '{{count}} 个已接入'
                        })
                      : t('provider.modelManagementSourceCount', {
                          count: sources.length
                        })}
                  </span>
                </span>
              </TooltipTrigger>
              <TooltipContent side="top" className="text-xs">
                <div className="flex max-w-64 flex-col gap-1">
                  {sources.map((source) => (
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
          )}

          {specParts.length > 0 && (
            <span className="tabular-nums text-muted-foreground/75">{specParts.join(' · ')}</span>
          )}

          {capabilityIndicators.length > 0 && (
            <span className="inline-flex items-center gap-1 text-muted-foreground/70">
              {capabilityIndicators.map(({ key, icon: Icon, label }) => (
                <Tooltip key={`${model.normalizedKey}-${key}`}>
                  <TooltipTrigger asChild>
                    <span className="inline-flex size-4 items-center justify-center rounded text-muted-foreground/80 hover:text-foreground">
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

      <div className="flex shrink-0 items-center gap-1">
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              className="flex size-7 items-center justify-center rounded-lg text-muted-foreground/50 opacity-100 transition-colors hover:bg-muted hover:text-foreground lg:opacity-0 lg:group-hover:opacity-100"
              onClick={onEdit}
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
                  : 'text-muted-foreground/50 hover:text-foreground'
              }`}
              onClick={onEditThinking}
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
          className="h-7 w-7 p-0 text-muted-foreground/50 opacity-100 transition-all hover:text-destructive lg:opacity-0 lg:group-hover:opacity-100"
          onClick={() => void onDelete()}
        >
          <Trash2 className="size-3.5" />
        </Button>

        <Switch checked={model.enabled} onCheckedChange={onToggleEnabled} />
      </div>
    </div>
  )
}
