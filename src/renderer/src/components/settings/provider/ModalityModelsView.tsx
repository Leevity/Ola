import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { Image as ImageIcon, Mic, Plus, Settings2, Video } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@renderer/components/ui/button'
import { Switch } from '@renderer/components/ui/switch'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue
} from '@renderer/components/ui/select'
import { useProviderStore } from '@renderer/stores/provider-store'
import { ModelIcon, ProviderIcon } from '../provider-icons'
import { getModalityProviderGroups, isProviderAuthReady } from './provider-catalog'

export type SecondaryModality = 'image' | 'video' | 'speech'

const MODALITY_COPY: Record<
  SecondaryModality,
  {
    titleKey: string
    defaultTitle: string
    descKey: string
    defaultDesc: string
    emptyTitle: string
    emptyDesc: string
    icon: React.ComponentType<{ className?: string }>
  }
> = {
  image: {
    titleKey: 'provider.modality.imageTitle',
    defaultTitle: '图像生成模型',
    descKey: 'provider.modality.imageDesc',
    defaultDesc: '配置对话生图与视觉创作使用的默认图像模型。',
    emptyTitle: '尚未启用支持图像生成的模型',
    emptyDesc: '可以添加 OpenAI、Google Gemini、硅基流动或火山方舟等支持图像生成的供应商。',
    icon: ImageIcon
  },
  video: {
    titleKey: 'provider.modality.videoTitle',
    defaultTitle: '视频生成模型',
    descKey: 'provider.modality.videoDesc',
    defaultDesc: '管理视频生成服务与已启用的视频模型（如火山方舟 Seedance）。',
    emptyTitle: '尚未启用支持视频生成的模型',
    emptyDesc: '可以添加火山方舟（Seedance）或支持视频模型的自定义供应商。',
    icon: Video
  },
  speech: {
    titleKey: 'provider.modality.speechTitle',
    defaultTitle: '语音识别模型',
    descKey: 'provider.modality.speechDesc',
    defaultDesc: '选择语音输入转文字（STT / Whisper）默认使用的服务商与模型。',
    emptyTitle: '尚未启用支持语音识别的模型',
    emptyDesc: '可以添加 OpenAI、硅基流动或兼容 OpenAI Audio 接口的供应商。',
    icon: Mic
  }
}

export function ModalityModelsView({
  modality,
  onConfigureProvider,
  onOpenCatalog
}: {
  modality: SecondaryModality
  onConfigureProvider: (providerId: string) => void
  onOpenCatalog: () => void
}): React.JSX.Element {
  const { t } = useTranslation('settings')
  const providers = useProviderStore((s) => s.providers)
  const toggleModelEnabled = useProviderStore((s) => s.toggleModelEnabled)
  const activeImageProviderId = useProviderStore((s) => s.activeImageProviderId)
  const activeImageModelId = useProviderStore((s) => s.activeImageModelId)
  const setActiveImageProvider = useProviderStore((s) => s.setActiveImageProvider)
  const setActiveImageModel = useProviderStore((s) => s.setActiveImageModel)
  const activeSpeechProviderId = useProviderStore((s) => s.activeSpeechProviderId)
  const activeSpeechModelId = useProviderStore((s) => s.activeSpeechModelId)
  const setActiveSpeechProvider = useProviderStore((s) => s.setActiveSpeechProvider)
  const setActiveSpeechModel = useProviderStore((s) => s.setActiveSpeechModel)

  const copy = MODALITY_COPY[modality]
  const ModalityIcon = copy.icon

  const groups = useMemo(
    () => getModalityProviderGroups(providers, modality),
    [providers, modality]
  )

  const enabledGroups = useMemo(() => groups.filter((g) => g.enabledModels.length > 0), [groups])

  const activeDefaultProviderId =
    modality === 'image'
      ? activeImageProviderId
      : modality === 'speech'
        ? activeSpeechProviderId
        : null
  const activeDefaultModelId =
    modality === 'image' ? activeImageModelId : modality === 'speech' ? activeSpeechModelId : ''

  const activeDefaultValue =
    activeDefaultProviderId && activeDefaultModelId
      ? `${activeDefaultProviderId}::${activeDefaultModelId}`
      : ''

  const handleSelectDefault = (providerId: string, modelId: string): void => {
    if (modality === 'image') {
      setActiveImageProvider(providerId)
      setActiveImageModel(modelId)
    } else if (modality === 'speech') {
      setActiveSpeechProvider(providerId)
      setActiveSpeechModel(modelId)
    }
    toast.success(
      t('provider.modalityDefaultUpdated', {
        model: modelId,
        defaultValue: '已将 {{model}} 设为默认模型'
      })
    )
  }

  return (
    <div className="space-y-4 px-5 py-4">
      {/* Default routing card for image / speech */}
      <div className="rounded-2xl border border-border/70 bg-background p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted/60 text-foreground">
              <ModalityIcon className="size-4" />
            </span>
            <div>
              <h3 className="text-sm font-semibold text-foreground">
                {t(copy.titleKey, { defaultValue: copy.defaultTitle })}
              </h3>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {t(copy.descKey, { defaultValue: copy.defaultDesc })}
              </p>
            </div>
          </div>
          <Button
            size="sm"
            variant="outline"
            className="h-8 gap-1.5 text-xs"
            onClick={onOpenCatalog}
          >
            <Plus className="size-3.5" />
            {t('provider.addProviderCatalogTitle', { defaultValue: '添加供应商' })}
          </Button>
        </div>

        {(modality === 'image' || modality === 'speech') && (
          <div className="mt-4 flex flex-col gap-2 border-t border-border/60 pt-3 sm:flex-row sm:items-center sm:justify-between">
            <span className="text-xs font-medium text-muted-foreground">
              {modality === 'image'
                ? t('model.imageModel', { defaultValue: '默认生图模型' })
                : t('model.speechModel', { defaultValue: '默认语音识别模型' })}
            </span>
            {enabledGroups.length > 0 ? (
              <Select
                value={activeDefaultValue}
                onValueChange={(value) => {
                  const [pid, mid] = value.split('::')
                  if (pid && mid) handleSelectDefault(pid, mid)
                }}
              >
                <SelectTrigger className="h-8 w-full text-xs sm:w-72">
                  <SelectValue
                    placeholder={t('provider.simpleSelectModelPlaceholder', {
                      defaultValue: '选择默认模型…'
                    })}
                  />
                </SelectTrigger>
                <SelectContent>
                  {enabledGroups.map(({ provider, enabledModels }) => (
                    <SelectGroup key={`${modality}-${provider.id}`}>
                      <SelectLabel className="text-[11px]">{provider.name}</SelectLabel>
                      {enabledModels.map((m) => (
                        <SelectItem
                          key={`${provider.id}::${m.id}`}
                          value={`${provider.id}::${m.id}`}
                          className="text-xs"
                        >
                          {m.name || m.id}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <span className="text-xs text-muted-foreground">
                {t('provider.noEnabledModalityModels', { defaultValue: '暂无已启用的模型' })}
              </span>
            )}
          </div>
        )}
      </div>

      {/* Grouped providers */}
      {groups.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border/80 bg-muted/10 px-6 py-12 text-center">
          <div className="mx-auto flex size-10 items-center justify-center rounded-xl bg-muted/60 text-muted-foreground">
            <ModalityIcon className="size-5" />
          </div>
          <p className="mt-3 text-sm font-medium text-foreground">{copy.emptyTitle}</p>
          <p className="mx-auto mt-1 max-w-md text-xs text-muted-foreground">{copy.emptyDesc}</p>
          <Button size="sm" className="mt-4 gap-1.5 text-xs" onClick={onOpenCatalog}>
            <Plus className="size-3.5" />
            {t('provider.browseProvidersAction', { defaultValue: '浏览并添加供应商' })}
          </Button>
        </div>
      ) : (
        <div className="space-y-3">
          {groups.map(({ provider, models }) => {
            const authReady = isProviderAuthReady(provider)
            return (
              <div
                key={provider.id}
                className="overflow-hidden rounded-2xl border border-border/70 bg-background"
              >
                <div className="flex items-center justify-between gap-3 border-b border-border/60 bg-muted/15 px-4 py-2.5">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-background ring-1 ring-border/60">
                      <ProviderIcon builtinId={provider.builtinId} size={16} />
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-xs font-semibold text-foreground">
                          {provider.name}
                        </span>
                        <span
                          className={`inline-block size-1.5 rounded-full ${
                            authReady ? 'bg-emerald-500' : 'bg-amber-500'
                          }`}
                        />
                        <span className="text-[11px] text-muted-foreground">
                          {authReady
                            ? t('provider.simpleConnected', { defaultValue: '已配置' })
                            : t('provider.needsApiKey', { defaultValue: '待填密钥' })}
                        </span>
                      </div>
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
                    onClick={() => onConfigureProvider(provider.id)}
                  >
                    <Settings2 className="size-3.5" />
                    {t('provider.simpleConfigure', { defaultValue: '配置' })}
                  </Button>
                </div>

                <div className="divide-y divide-border/50">
                  {models.map((model) => {
                    const isDefault =
                      (modality === 'image' || modality === 'speech') &&
                      activeDefaultProviderId === provider.id &&
                      activeDefaultModelId === model.id
                    return (
                      <div
                        key={model.id}
                        className="flex items-center justify-between gap-3 px-4 py-2.5 transition-colors hover:bg-muted/20"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <ModelIcon
                            icon={model.icon}
                            modelId={model.id}
                            providerBuiltinId={provider.builtinId}
                            size={16}
                            className="shrink-0 opacity-75"
                          />
                          <div className="min-w-0">
                            <p className="truncate text-xs font-medium text-foreground">
                              {model.name || model.id}
                            </p>
                            {model.name && model.name !== model.id && (
                              <p className="truncate font-mono text-[11px] text-muted-foreground">
                                {model.id}
                              </p>
                            )}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          {(modality === 'image' || modality === 'speech') && model.enabled && (
                            <button
                              type="button"
                              onClick={() => handleSelectDefault(provider.id, model.id)}
                              className={`rounded-full border px-2 py-0.5 text-[11px] transition-colors ${
                                isDefault
                                  ? 'border-primary/40 bg-primary/10 font-medium text-primary'
                                  : 'border-border/70 text-muted-foreground hover:border-foreground/30 hover:text-foreground'
                              }`}
                            >
                              {isDefault
                                ? t('provider.currentDefault', { defaultValue: '默认' })
                                : t('provider.setAsDefault', { defaultValue: '设为默认' })}
                            </button>
                          )}
                          <Switch
                            checked={model.enabled}
                            onCheckedChange={() => toggleModelEnabled(provider.id, model.id)}
                          />
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
