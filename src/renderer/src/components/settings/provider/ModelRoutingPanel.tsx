import { useTranslation } from 'react-i18next'
import { useWorkspaceProviders, useWorkspaceModelRoute } from '@renderer/hooks/use-workspace-models'
import { useShallow } from 'zustand/react/shallow'
import { useSettingsStore } from '@renderer/stores/settings-store'
import { isProviderAvailableForModelSelection } from '@renderer/stores/provider-store'
import { normalizeAssistConsent } from '@renderer/lib/recommendation/consent'
import { Input } from '@renderer/components/ui/input'
import { Slider } from '@renderer/components/ui/slider'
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
import { ModelIcon, ProviderIcon } from '../provider-icons'

export function ModelRoutingPanel(): React.JSX.Element {
  const { t } = useTranslation('settings')
  const settings = useSettingsStore(
    useShallow((s) => ({
      assistConsent: s.assistConsent,
      mainModelSelectionMode: s.mainModelSelectionMode,
      maxTokens: s.maxTokens,
      newSessionDefaultModel: s.newSessionDefaultModel,
      promptRecommendationModels: s.promptRecommendationModels,
      temperature: s.temperature,
      updateSettings: s.updateSettings
    }))
  )
  const providers = useWorkspaceProviders()
  const mainModelSelectionMode = settings.mainModelSelectionMode
  const mainRoute = useWorkspaceModelRoute('main')
  const activeProviderId = mainRoute.providerId
  const activeModelId = mainRoute.modelId
  const fastRoute = useWorkspaceModelRoute('fast')
  const activeFastModelId = fastRoute.modelId
  const activeFastProviderId = fastRoute.providerId
  const translationRoute = useWorkspaceModelRoute('translation')
  const activeTranslationProviderId = translationRoute.providerId
  const activeTranslationModelId = translationRoute.modelId
  const speechRoute = useWorkspaceModelRoute('speech')
  const activeSpeechProviderId = speechRoute.providerId
  const activeSpeechModelId = speechRoute.modelId
  const imageRoute = useWorkspaceModelRoute('image')
  const activeImageProviderId = imageRoute.providerId
  const activeImageModelId = imageRoute.modelId
  const setActiveProvider = mainRoute.setProvider
  const setActiveModel = mainRoute.setModel
  const setActiveFastModel = fastRoute.setModel
  const setActiveFastProvider = fastRoute.setProvider
  const setActiveTranslationProvider = translationRoute.setProvider
  const setActiveTranslationModel = translationRoute.setModel
  const setActiveSpeechProvider = speechRoute.setProvider
  const setActiveSpeechModel = speechRoute.setModel
  const setActiveImageProvider = imageRoute.setProvider
  const setActiveImageModel = imageRoute.setModel

  const enabledProviders = providers.filter((p) => isProviderAvailableForModelSelection(p))
  const chatProviderGroups = enabledProviders
    .map((provider) => ({
      provider,
      models: provider.models.filter(
        (model) => model.enabled && (!model.category || model.category === 'chat')
      )
    }))
    .filter((group) => group.models.length > 0)
  const imageProviderGroups = enabledProviders
    .map((provider) => ({
      provider,
      models: provider.models.filter((model) => model.enabled && model.category === 'image')
    }))
    .filter((group) => group.models.length > 0)

  const activeProvider =
    chatProviderGroups.find(({ provider }) => provider.id === activeProviderId)?.provider ?? null
  const fastProvider =
    chatProviderGroups.find(
      ({ provider }) => provider.id === (activeFastProviderId ?? activeProviderId)
    )?.provider ?? activeProvider
  const fastProviderEnabledModels =
    fastProvider?.models.filter((m) => m.enabled && (!m.category || m.category === 'chat')) ?? []

  const hasAnyEnabledModel = chatProviderGroups.length > 0
  const hasImageModels = imageProviderGroups.length > 0
  const buildModelValue = (providerId: string, modelId: string): string =>
    `${providerId}::${modelId}`
  const parseModelValue = (value: string): { providerId: string; modelId: string } | null => {
    const [providerId, modelId] = value.split('::')
    if (!providerId || !modelId) return null
    return { providerId, modelId }
  }

  const recommendationModeDefs: Array<{
    mode: keyof typeof settings.promptRecommendationModels
    labelKey: string
    descKey: string
  }> = [
    {
      mode: 'clarify',
      labelKey: 'model.promptRecommendationModes.clarify',
      descKey: 'model.promptRecommendationModesDesc.clarify'
    },
    {
      mode: 'execute',
      labelKey: 'model.promptRecommendationModes.execute',
      descKey: 'model.promptRecommendationModesDesc.execute'
    }
  ]

  const updatePromptRecommendationModel = (
    mode: keyof typeof settings.promptRecommendationModels,
    value: string
  ): void => {
    settings.updateSettings({
      promptRecommendationModels: {
        ...settings.promptRecommendationModels,
        [mode]:
          value === '__fast__'
            ? null
            : value === '__disabled__'
              ? 'disabled'
              : parseModelValue(value)
      }
    })
  }

  const activeModelValue =
    activeProvider && activeModelId ? buildModelValue(activeProvider.id, activeModelId) : ''
  const newSessionDefaultModelValue = settings.newSessionDefaultModel
    ? settings.newSessionDefaultModel.useGlobalActiveModel
      ? '__global__'
      : buildModelValue(
          settings.newSessionDefaultModel.providerId,
          settings.newSessionDefaultModel.modelId
        )
    : '__global__'
  const translationProvider =
    chatProviderGroups.find(
      ({ provider }) => provider.id === (activeTranslationProviderId ?? activeProviderId)
    )?.provider ?? activeProvider
  const translationProviderEnabledModels =
    translationProvider?.models.filter(
      (m) => m.enabled && (!m.category || m.category === 'chat')
    ) ?? []
  const speechProvider = providers.find((p) => p.id === activeSpeechProviderId)
  const activeSpeechModelValue =
    speechProvider && activeSpeechModelId
      ? buildModelValue(speechProvider.id, activeSpeechModelId)
      : ''
  const imageProvider = providers.find((p) => p.id === activeImageProviderId)
  const activeImageModelValue =
    imageProvider && activeImageModelId ? buildModelValue(imageProvider.id, activeImageModelId) : ''

  const speechProviderGroups = enabledProviders
    .filter((provider) => provider.type === 'openai-chat' || provider.type === 'openai-responses')
    .map((provider) => ({
      provider,
      models: provider.models.filter((m) => m.enabled && m.category === 'speech')
    }))
    .filter(({ models }) => models.length > 0)
  const hasSpeechModels = speechProviderGroups.length > 0

  const noProviders = enabledProviders.length === 0
  const assistConsent = normalizeAssistConsent(settings.assistConsent)
  const resolvedFastModelId = activeFastModelId || fastProviderEnabledModels[0]?.id || ''
  const fastProviderSummary = fastProvider
    ? `${fastProvider.name}${resolvedFastModelId ? ` (${resolvedFastModelId})` : ''}`
    : t('assistConsent.noActiveProvider', {
        ns: 'layout',
        defaultValue: 'No active model provider configured'
      })

  return (
    <div className="mx-auto w-full max-w-3xl space-y-5 px-6 py-5 pb-10">
      <div>
        <h2 className="text-base font-semibold text-foreground">{t('model.title')}</h2>
        <p className="mt-0.5 text-xs text-muted-foreground">{t('model.subtitle')}</p>
      </div>

      {noProviders ? (
        <div className="rounded-2xl border border-dashed border-border/80 bg-muted/10 px-6 py-10 text-center space-y-1.5">
          <p className="text-sm font-medium text-foreground">{t('model.noProviders')}</p>
          <p className="text-xs text-muted-foreground">{t('model.noProvidersHint')}</p>
        </div>
      ) : (
        <>
          {/* Card 1: Model Routing */}
          <section className="rounded-2xl border border-border/70 bg-background p-5 space-y-5">
            <div>
              <h3 className="text-sm font-semibold text-foreground">
                {t('model.routingGroupTitle', { defaultValue: '模型路由' })}
              </h3>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {t('model.routingGroupDesc', {
                  defaultValue: '为新建会话、主对话、快速任务与多模态场景指定默认模型。'
                })}
              </p>
            </div>

            <div className="space-y-4">
              {/* New Session Default Model */}
              <div className="space-y-2">
                <div>
                  <label className="text-xs font-medium text-foreground">
                    {t('model.newSessionDefaultModel.title')}
                  </label>
                  <p className="text-[11px] text-muted-foreground">
                    {t('model.newSessionDefaultModel.desc')}
                  </p>
                </div>
                {hasAnyEnabledModel ? (
                  <Select
                    value={newSessionDefaultModelValue}
                    onValueChange={(value) => {
                      if (value === '__global__') {
                        settings.updateSettings({
                          newSessionDefaultModel: {
                            providerId: activeProviderId ?? '',
                            modelId: activeModelId ?? '',
                            useGlobalActiveModel: true
                          }
                        })
                        return
                      }
                      const parsed = parseModelValue(value)
                      if (!parsed) return
                      settings.updateSettings({
                        newSessionDefaultModel: {
                          providerId: parsed.providerId,
                          modelId: parsed.modelId,
                          useGlobalActiveModel: false
                        }
                      })
                    }}
                  >
                    <SelectTrigger className="w-full max-w-md text-xs">
                      <SelectValue placeholder={t('model.newSessionDefaultModel.placeholder')} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__global__" className="text-xs">
                        {t('model.newSessionDefaultModel.followGlobalActiveModel')}
                      </SelectItem>
                      {chatProviderGroups.map(({ provider, models }) => (
                        <SelectGroup key={`${provider.id}-new-session-default`}>
                          <SelectLabel className="text-[11px] uppercase tracking-wide">
                            {provider.name}
                          </SelectLabel>
                          {models.map((m) => (
                            <SelectItem
                              key={`${provider.id}-new-session-${m.id}`}
                              value={buildModelValue(provider.id, m.id)}
                              className="text-xs"
                            >
                              <div className="flex items-center gap-2">
                                <ModelIcon
                                  icon={m.icon}
                                  modelId={m.id}
                                  providerBuiltinId={provider.builtinId}
                                  size={15}
                                  className="text-muted-foreground/70"
                                />
                                <div className="flex flex-col text-left">
                                  <span>{m.name}</span>
                                  <span className="font-mono text-[11px] text-muted-foreground">
                                    {m.id}
                                  </span>
                                </div>
                              </div>
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <p className="text-xs text-muted-foreground">{t('model.noModelsHint')}</p>
                )}
              </div>

              {/* Main Model */}
              <div className="space-y-2 border-t border-border/50 pt-4">
                <div>
                  <label className="text-xs font-medium text-foreground">
                    {t('model.mainModel')}
                  </label>
                  <p className="text-[11px] text-muted-foreground">{t('model.mainModelDesc')}</p>
                </div>
                {hasAnyEnabledModel ? (
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Select
                        value={mainModelSelectionMode}
                        onValueChange={(value) =>
                          settings.updateSettings({
                            mainModelSelectionMode: value === 'manual' ? 'manual' : 'auto'
                          })
                        }
                      >
                        <SelectTrigger className="w-full text-xs">
                          <SelectValue placeholder={t('model.selectMainModelMode')} />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="auto" className="text-xs">
                            {t('model.autoMode')}
                          </SelectItem>
                          <SelectItem value="manual" className="text-xs">
                            {t('model.manualMode')}
                          </SelectItem>
                        </SelectContent>
                      </Select>
                      <p className="text-[11px] text-muted-foreground">
                        {mainModelSelectionMode === 'auto'
                          ? t('model.autoModeDesc')
                          : t('model.manualModeDesc')}
                      </p>
                    </div>

                    <div className="space-y-1.5">
                      <Select
                        value={activeModelValue}
                        onValueChange={(value) => {
                          const parsed = parseModelValue(value)
                          if (!parsed) return
                          if (parsed.providerId !== activeProviderId) {
                            setActiveProvider(parsed.providerId)
                          }
                          setActiveModel(parsed.modelId)
                        }}
                      >
                        <SelectTrigger className="w-full text-xs">
                          <SelectValue placeholder={t('model.selectModel')} />
                        </SelectTrigger>
                        <SelectContent>
                          {chatProviderGroups.map(({ provider, models }) => (
                            <SelectGroup key={provider.id}>
                              <SelectLabel className="text-[11px] uppercase tracking-wide">
                                {provider.name}
                              </SelectLabel>
                              {models.map((m) => (
                                <SelectItem
                                  key={`${provider.id}-${m.id}`}
                                  value={buildModelValue(provider.id, m.id)}
                                  className="text-xs"
                                >
                                  <div className="flex items-center gap-2">
                                    <ModelIcon
                                      icon={m.icon}
                                      modelId={m.id}
                                      providerBuiltinId={provider.builtinId}
                                      size={15}
                                      className="text-muted-foreground/70"
                                    />
                                    <div className="flex flex-col text-left">
                                      <span>{m.name}</span>
                                      <span className="font-mono text-[11px] text-muted-foreground">
                                        {m.id}
                                      </span>
                                    </div>
                                  </div>
                                </SelectItem>
                              ))}
                            </SelectGroup>
                          ))}
                        </SelectContent>
                      </Select>
                      <p className="text-[11px] text-muted-foreground">
                        {mainModelSelectionMode === 'auto'
                          ? t('model.autoMainCandidate')
                          : t('model.manualMainCandidate')}
                      </p>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">{t('model.noModelsHint')}</p>
                )}
              </div>

              {/* Fast Model */}
              <div className="space-y-2 border-t border-border/50 pt-4">
                <div>
                  <label className="text-xs font-medium text-foreground">
                    {t('model.fastModel')}
                  </label>
                  <p className="text-[11px] text-muted-foreground">{t('model.fastModelDesc')}</p>
                </div>
                {chatProviderGroups.length > 0 ? (
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <Select
                      value={fastProvider?.id ?? ''}
                      onValueChange={(value) => setActiveFastProvider(value)}
                    >
                      <SelectTrigger className="w-full text-xs">
                        <SelectValue placeholder={t('model.selectProvider')} />
                      </SelectTrigger>
                      <SelectContent>
                        {chatProviderGroups.map(({ provider }) => (
                          <SelectItem key={provider.id} value={provider.id} className="text-xs">
                            <span className="flex items-center gap-2">
                              <ProviderIcon builtinId={provider.builtinId} size={14} />
                              {provider.name}
                            </span>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>

                    {fastProviderEnabledModels.length > 0 ? (
                      <Select
                        value={activeFastModelId || fastProviderEnabledModels[0]?.id || ''}
                        onValueChange={(v) => setActiveFastModel(v)}
                      >
                        <SelectTrigger className="w-full text-xs">
                          <SelectValue placeholder={t('model.selectFastModel')} />
                        </SelectTrigger>
                        <SelectContent>
                          {fastProviderEnabledModels.map((m) => (
                            <SelectItem key={m.id} value={m.id} className="text-xs">
                              <div className="flex items-center gap-2">
                                <ModelIcon
                                  icon={m.icon}
                                  modelId={m.id}
                                  providerBuiltinId={fastProvider?.builtinId}
                                  size={15}
                                  className="text-muted-foreground/70"
                                />
                                <div className="flex flex-col text-left">
                                  <span>{m.name}</span>
                                  <span className="font-mono text-[11px] text-muted-foreground">
                                    {m.id}
                                  </span>
                                </div>
                              </div>
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <p className="text-xs text-muted-foreground">{t('model.noModelsHint')}</p>
                    )}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">{t('model.noModelsHint')}</p>
                )}
              </div>

              {/* Translation Model */}
              <div className="space-y-2 border-t border-border/50 pt-4">
                <div>
                  <label className="text-xs font-medium text-foreground">
                    {t('model.translationModel')}
                  </label>
                  <p className="text-[11px] text-muted-foreground">
                    {t('model.translationModelDesc')}
                  </p>
                </div>
                {chatProviderGroups.length > 0 ? (
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <Select
                      value={translationProvider?.id ?? ''}
                      onValueChange={(value) => setActiveTranslationProvider(value)}
                    >
                      <SelectTrigger className="w-full text-xs">
                        <SelectValue placeholder={t('model.selectProvider')} />
                      </SelectTrigger>
                      <SelectContent>
                        {chatProviderGroups.map(({ provider }) => (
                          <SelectItem
                            key={`${provider.id}-translation-provider`}
                            value={provider.id}
                            className="text-xs"
                          >
                            <span className="flex items-center gap-2">
                              <ProviderIcon builtinId={provider.builtinId} size={14} />
                              {provider.name}
                            </span>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>

                    {translationProviderEnabledModels.length > 0 ? (
                      <Select
                        value={
                          activeTranslationModelId || translationProviderEnabledModels[0]?.id || ''
                        }
                        onValueChange={(value) => setActiveTranslationModel(value)}
                      >
                        <SelectTrigger className="w-full text-xs">
                          <SelectValue placeholder={t('model.selectTranslationModel')} />
                        </SelectTrigger>
                        <SelectContent>
                          {translationProviderEnabledModels.map((m) => (
                            <SelectItem
                              key={`translation-model-${m.id}`}
                              value={m.id}
                              className="text-xs"
                            >
                              <div className="flex items-center gap-2">
                                <ModelIcon
                                  icon={m.icon}
                                  modelId={m.id}
                                  providerBuiltinId={translationProvider?.builtinId}
                                  size={15}
                                  className="text-muted-foreground/70"
                                />
                                <div className="flex flex-col text-left">
                                  <span>{m.name}</span>
                                  <span className="font-mono text-[11px] text-muted-foreground">
                                    {m.id}
                                  </span>
                                </div>
                              </div>
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <p className="text-xs text-muted-foreground">{t('model.noModelsHint')}</p>
                    )}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">{t('model.noModelsHint')}</p>
                )}
              </div>

              {/* Image & Speech side by side */}
              <div className="grid gap-4 border-t border-border/50 pt-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <div>
                    <label className="text-xs font-medium text-foreground">
                      {t('model.imageModel')}
                    </label>
                    <p className="text-[11px] text-muted-foreground">{t('model.imageModelDesc')}</p>
                  </div>
                  {hasImageModels ? (
                    <Select
                      value={activeImageModelValue}
                      onValueChange={(value) => {
                        const parsed = parseModelValue(value)
                        if (!parsed) return
                        setActiveImageProvider(parsed.providerId)
                        setActiveImageModel(parsed.modelId)
                      }}
                    >
                      <SelectTrigger className="w-full text-xs">
                        <SelectValue placeholder={t('model.selectImageModel')} />
                      </SelectTrigger>
                      <SelectContent>
                        {imageProviderGroups.map(({ provider, models }) => (
                          <SelectGroup key={`${provider.id}-image`}>
                            <SelectLabel className="text-[11px] uppercase tracking-wide">
                              {provider.name}
                            </SelectLabel>
                            {models.map((m) => (
                              <SelectItem
                                key={`${provider.id}-image-${m.id}`}
                                value={buildModelValue(provider.id, m.id)}
                                className="text-xs"
                              >
                                <div className="flex items-center gap-2">
                                  <ModelIcon
                                    icon={m.icon}
                                    modelId={m.id}
                                    providerBuiltinId={provider.builtinId}
                                    size={15}
                                    className="text-muted-foreground/70"
                                  />
                                  <div className="flex flex-col text-left">
                                    <span>{m.name}</span>
                                    <span className="font-mono text-[11px] text-muted-foreground">
                                      {m.id}
                                    </span>
                                  </div>
                                </div>
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <p className="text-xs text-muted-foreground">{t('model.noImageModels')}</p>
                  )}
                </div>

                <div className="space-y-2">
                  <div>
                    <label className="text-xs font-medium text-foreground">
                      {t('model.speechModel')}
                    </label>
                    <p className="text-[11px] text-muted-foreground">
                      {t('model.speechModelDesc')}
                    </p>
                  </div>
                  {hasSpeechModels ? (
                    <Select
                      value={activeSpeechModelValue}
                      onValueChange={(value) => {
                        const parsed = parseModelValue(value)
                        if (!parsed) return
                        setActiveSpeechProvider(parsed.providerId)
                        setActiveSpeechModel(parsed.modelId)
                      }}
                    >
                      <SelectTrigger className="w-full text-xs">
                        <SelectValue placeholder={t('model.selectSpeechModel')} />
                      </SelectTrigger>
                      <SelectContent>
                        {speechProviderGroups.map(({ provider, models }) => (
                          <SelectGroup key={`${provider.id}-speech`}>
                            <SelectLabel className="text-[11px] uppercase tracking-wide">
                              {provider.name}
                            </SelectLabel>
                            {models.map((m) => (
                              <SelectItem
                                key={`${provider.id}-speech-${m.id}`}
                                value={buildModelValue(provider.id, m.id)}
                                className="text-xs"
                              >
                                <div className="flex items-center gap-2">
                                  <ModelIcon
                                    icon={m.icon}
                                    modelId={m.id}
                                    providerBuiltinId={provider.builtinId}
                                    size={15}
                                    className="text-muted-foreground/70"
                                  />
                                  <div className="flex flex-col text-left">
                                    <span>{m.name}</span>
                                    <span className="font-mono text-[11px] text-muted-foreground">
                                      {m.id}
                                    </span>
                                  </div>
                                </div>
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      {t('model.speechModelNoProviders')}
                    </p>
                  )}
                </div>
              </div>
            </div>
          </section>

          {/* Card 2: Smart Assistance */}
          <section className="rounded-2xl border border-border/70 bg-background p-5 space-y-4">
            <div>
              <h3 className="text-sm font-semibold text-foreground">
                {t('model.promptRecommendationTitle')}
              </h3>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {t('model.promptRecommendationDesc')}
              </p>
            </div>

            <div className="divide-y divide-border/50 rounded-xl border border-border/60 bg-muted/15 px-3.5">
              <div className="flex items-start justify-between gap-4 py-3">
                <div className="min-w-0 space-y-0.5">
                  <p className="text-xs font-medium text-foreground">
                    {t('assistConsent.inlineTitle', {
                      ns: 'layout',
                      defaultValue: '输入行内续写'
                    })}
                  </p>
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    {t('assistConsent.inlineDesc', {
                      ns: 'layout',
                      defaultValue:
                        'Sends unsent draft text while typing to {{provider}}. May incur provider usage charges.',
                      provider: fastProviderSummary
                    })}
                  </p>
                </div>
                <Switch
                  aria-label={t('assistConsent.inlineTitle', {
                    ns: 'layout',
                    defaultValue: '输入行内续写'
                  })}
                  checked={assistConsent.inline}
                  onCheckedChange={(checked) =>
                    settings.updateSettings({
                      assistConsent: {
                        ...assistConsent,
                        inline: checked === true
                      }
                    })
                  }
                />
              </div>

              <div className="flex items-start justify-between gap-4 py-3">
                <div className="min-w-0 space-y-0.5">
                  <p className="text-xs font-medium text-foreground">
                    {t('assistConsent.nextTitle', {
                      ns: 'layout',
                      defaultValue: '下一步提问预测'
                    })}
                  </p>
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    {t('assistConsent.nextDesc', {
                      ns: 'layout',
                      defaultValue:
                        'Sends recent visible conversation text after a completed run to {{provider}}. May incur provider usage charges.',
                      provider: fastProviderSummary
                    })}
                  </p>
                </div>
                <Switch
                  aria-label={t('assistConsent.nextTitle', {
                    ns: 'layout',
                    defaultValue: '下一步提问预测'
                  })}
                  checked={assistConsent.next}
                  onCheckedChange={(checked) =>
                    settings.updateSettings({
                      assistConsent: {
                        ...assistConsent,
                        next: checked === true
                      }
                    })
                  }
                />
              </div>
            </div>

            {chatProviderGroups.length > 0 && (
              <div className="grid gap-3 sm:grid-cols-2">
                {recommendationModeDefs.map(({ mode, labelKey, descKey }) => {
                  const binding = settings.promptRecommendationModels[mode]
                  const value =
                    binding === 'disabled'
                      ? '__disabled__'
                      : binding
                        ? buildModelValue(binding.providerId, binding.modelId)
                        : '__fast__'
                  return (
                    <div
                      key={mode}
                      className="space-y-2 rounded-xl border border-border/60 bg-background p-3"
                    >
                      <div>
                        <p className="text-xs font-medium text-foreground">{t(labelKey)}</p>
                        <p className="mt-0.5 text-[11px] text-muted-foreground">{t(descKey)}</p>
                      </div>
                      <Select
                        value={value}
                        onValueChange={(nextValue) =>
                          updatePromptRecommendationModel(mode, nextValue)
                        }
                      >
                        <SelectTrigger className="w-full text-xs">
                          <SelectValue placeholder={t('model.selectRecommendationModel')} />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__fast__" className="text-xs">
                            {t('model.useFastModelRecommendation')}
                          </SelectItem>
                          <SelectItem value="__disabled__" className="text-xs">
                            {t('model.disableRecommendation')}
                          </SelectItem>
                          {chatProviderGroups.map(({ provider, models }) => (
                            <SelectGroup key={`${provider.id}-recommendation-${mode}`}>
                              <SelectLabel className="text-[11px] uppercase tracking-wide">
                                {provider.name}
                              </SelectLabel>
                              {models.map((m) => (
                                <SelectItem
                                  key={`${provider.id}-${mode}-${m.id}`}
                                  value={buildModelValue(provider.id, m.id)}
                                  className="text-xs"
                                >
                                  <div className="flex items-center gap-2">
                                    <ModelIcon
                                      icon={m.icon}
                                      modelId={m.id}
                                      providerBuiltinId={provider.builtinId}
                                      size={15}
                                      className="text-muted-foreground/70"
                                    />
                                    <div className="flex flex-col text-left">
                                      <span>{m.name}</span>
                                      <span className="font-mono text-[11px] text-muted-foreground">
                                        {m.id}
                                      </span>
                                    </div>
                                  </div>
                                </SelectItem>
                              ))}
                            </SelectGroup>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )
                })}
              </div>
            )}
          </section>
        </>
      )}

      {/* Card 3: Generation Parameters */}
      <section className="rounded-2xl border border-border/70 bg-background p-5 space-y-5">
        <div>
          <h3 className="text-sm font-semibold text-foreground">
            {t('model.generationParamsTitle', { defaultValue: '生成参数' })}
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {t('model.generationParamsDesc', {
              defaultValue: '控制模型回复的随机性与单次最大输出长度。'
            })}
          </p>
        </div>

        {/* Temperature */}
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-4">
            <div>
              <span id="settings-model-temperature-label" className="text-xs font-medium">
                {t('model.temperature')}
              </span>
              <p
                id="settings-model-temperature-description"
                className="text-[11px] text-muted-foreground"
              >
                {t('model.temperatureDesc')}
              </p>
            </div>
            <span className="rounded-md bg-muted px-2 py-0.5 font-mono text-xs text-foreground">
              {settings.temperature}
            </span>
          </div>
          <Slider
            aria-labelledby="settings-model-temperature-label"
            aria-describedby="settings-model-temperature-description"
            value={[settings.temperature]}
            onValueChange={([v]) => settings.updateSettings({ temperature: v })}
            min={0}
            max={1}
            step={0.1}
          />
          <div className="flex flex-wrap items-center gap-1.5">
            {[
              { v: 0, label: t('model.precise') },
              { v: 0.3, label: t('model.balanced') },
              { v: 0.7, label: t('model.creative') },
              { v: 1, label: t('model.random') }
            ].map(({ v, label }) => (
              <button
                key={v}
                type="button"
                aria-pressed={settings.temperature === v}
                onClick={() => settings.updateSettings({ temperature: v })}
                className={`rounded-full border px-2.5 py-1 text-xs transition-colors ${
                  settings.temperature === v
                    ? 'border-primary/40 bg-primary/10 font-medium text-primary'
                    : 'border-border/70 bg-background text-muted-foreground hover:text-foreground'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Max Tokens */}
        <div className="space-y-2.5 border-t border-border/50 pt-4">
          <div>
            <label className="text-xs font-medium text-foreground">{t('model.maxTokens')}</label>
            <p className="text-[11px] text-muted-foreground">{t('model.maxTokensDesc')}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="number"
              value={settings.maxTokens}
              onChange={(e) =>
                settings.updateSettings({ maxTokens: parseInt(e.target.value, 10) || 32000 })
              }
              className="h-8 w-36 font-mono text-xs"
            />
            <div className="flex flex-wrap items-center gap-1.5">
              {[8192, 16384, 32000, 64000, 128000].map((v) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={settings.maxTokens === v}
                  onClick={() => settings.updateSettings({ maxTokens: v })}
                  className={`rounded-full border px-2.5 py-1 text-xs transition-colors ${
                    settings.maxTokens === v
                      ? 'border-primary/40 bg-primary/10 font-medium text-primary'
                      : 'border-border/70 bg-background text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {v >= 1000 ? `${Math.round(v / 1024)}K` : v}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>
    </div>
  )
}
