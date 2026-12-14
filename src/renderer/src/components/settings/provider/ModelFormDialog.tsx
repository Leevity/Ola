import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown } from 'lucide-react'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import { Switch } from '@renderer/components/ui/switch'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@renderer/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@renderer/components/ui/select'
import type { ManagedModelConfig } from '@renderer/stores/provider-store'
import type {
  ProviderType,
  AIModelConfig,
  ModelCategory,
  ResponsesImageGenerationAction,
  ResponsesImageGenerationBackground,
  ResponsesImageGenerationInputFidelity,
  ResponsesImageGenerationModeration,
  ResponsesImageGenerationOutputFormat,
  ResponsesImageGenerationQuality,
  ResponsesImageGenerationSize
} from '@renderer/lib/api/types'
import {
  RESPONSES_IMAGE_GENERATION_ACTIONS,
  RESPONSES_IMAGE_GENERATION_BACKGROUNDS,
  RESPONSES_IMAGE_GENERATION_DEFAULT_OPTION,
  RESPONSES_IMAGE_GENERATION_DEFAULT_PARTIAL_IMAGES,
  RESPONSES_IMAGE_GENERATION_INPUT_FIDELITIES,
  RESPONSES_IMAGE_GENERATION_MODERATIONS,
  RESPONSES_IMAGE_GENERATION_OUTPUT_FORMATS,
  RESPONSES_IMAGE_GENERATION_QUALITIES,
  RESPONSES_IMAGE_GENERATION_SIZES,
  normalizeResponsesImageGenerationOutputCompression,
  normalizeResponsesImageGenerationPartialImages
} from '@renderer/lib/api/responses-image-generation'
import { ModelIcon } from '../provider-icons'
import {
  clampCompressionThreshold,
  DEFAULT_CONTEXT_COMPRESSION_THRESHOLD,
  MAX_CONTEXT_COMPRESSION_THRESHOLD,
  MIN_CONTEXT_COMPRESSION_THRESHOLD
} from '@renderer/lib/agent/context-compression'
import { MODEL_ICON_OPTIONS, toModelConfig, toOptionalSelectValue } from './provider-helpers'

export function ModelFormDialog({
  open,
  onOpenChange,
  providerType,
  initial,
  onSave,
  resolveManagedModel,
  allowIdEditing = false
}: {
  open: boolean
  onOpenChange: (v: boolean) => void
  providerType?: ProviderType | null
  initial?: AIModelConfig
  onSave: (model: AIModelConfig) => void | boolean
  resolveManagedModel?: (modelId: string) => ManagedModelConfig | null
  allowIdEditing?: boolean
}): React.JSX.Element {
  const { t } = useTranslation('settings')
  const isEdit = !!initial

  const [id, setId] = useState(initial?.id ?? '')
  const [name, setName] = useState(initial?.name ?? '')
  const [typeOverride, setTypeOverride] = useState<ProviderType | 'none'>(initial?.type ?? 'none')
  const [category, setCategory] = useState<ModelCategory>(initial?.category ?? 'chat')
  const [contextLength, setContextLength] = useState(initial?.contextLength?.toString() ?? '')
  const [maxOutputTokens, setMaxOutputTokens] = useState(initial?.maxOutputTokens?.toString() ?? '')
  const [requestTimeoutSeconds, setRequestTimeoutSeconds] = useState(
    initial?.requestTimeoutSeconds?.toString() ?? '100'
  )
  const [contextCompressionThreshold, setContextCompressionThreshold] = useState(
    Math.round(
      clampCompressionThreshold(
        initial?.contextCompressionThreshold ?? DEFAULT_CONTEXT_COMPRESSION_THRESHOLD
      ) * 100
    ).toString()
  )
  const [inputPrice, setInputPrice] = useState(initial?.inputPrice?.toString() ?? '')
  const [outputPrice, setOutputPrice] = useState(initial?.outputPrice?.toString() ?? '')
  const [cacheCreationPrice, setCacheCreationPrice] = useState(
    initial?.cacheCreationPrice?.toString() ?? ''
  )
  const [cacheHitPrice, setCacheHitPrice] = useState(initial?.cacheHitPrice?.toString() ?? '')
  const [premiumRequestMultiplier, setPremiumRequestMultiplier] = useState(
    initial?.premiumRequestMultiplier?.toString() ?? ''
  )
  const [availablePlans, setAvailablePlans] = useState(initial?.availablePlans?.join(', ') ?? '')
  const [supportsVision, setSupportsVision] = useState(initial?.supportsVision ?? false)
  const [supportsFunctionCall, setSupportsFunctionCall] = useState(
    initial?.supportsFunctionCall ?? true
  )
  const [supportsComputerUse, setSupportsComputerUse] = useState(
    initial?.supportsComputerUse ?? false
  )
  const [enableComputerUse, setEnableComputerUse] = useState(initial?.enableComputerUse ?? false)
  const [icon, setIcon] = useState(initial?.icon ?? '')
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [responseSummary, setResponseSummary] = useState<'auto' | 'concise' | 'detailed' | 'none'>(
    initial?.responseSummary ?? 'none'
  )
  const [websocketMode, setWebsocketMode] = useState<'auto' | 'disabled'>(
    initial?.websocketMode ?? 'auto'
  )
  const [enableSystemPromptCache, setEnableSystemPromptCache] = useState(
    initial?.enableSystemPromptCache ?? true
  )
  const [cacheTtl, setCacheTtl] = useState<'5m' | '1h'>(initial?.cacheTtl ?? '5m')
  const [responsesImageGenerationEnabled, setResponsesImageGenerationEnabled] = useState(
    initial?.responsesImageGeneration?.enabled ?? true
  )
  const [responsesImageGenerationAction, setResponsesImageGenerationAction] = useState<
    ResponsesImageGenerationAction | typeof RESPONSES_IMAGE_GENERATION_DEFAULT_OPTION
  >(toOptionalSelectValue(initial?.responsesImageGeneration?.action))
  const [responsesImageGenerationBackground, setResponsesImageGenerationBackground] = useState<
    ResponsesImageGenerationBackground | typeof RESPONSES_IMAGE_GENERATION_DEFAULT_OPTION
  >(toOptionalSelectValue(initial?.responsesImageGeneration?.background))
  const [responsesImageGenerationInputFidelity, setResponsesImageGenerationInputFidelity] =
    useState<
      ResponsesImageGenerationInputFidelity | typeof RESPONSES_IMAGE_GENERATION_DEFAULT_OPTION
    >(toOptionalSelectValue(initial?.responsesImageGeneration?.inputFidelity))
  const [responsesImageGenerationModeration, setResponsesImageGenerationModeration] = useState<
    ResponsesImageGenerationModeration | typeof RESPONSES_IMAGE_GENERATION_DEFAULT_OPTION
  >(toOptionalSelectValue(initial?.responsesImageGeneration?.moderation))
  const [responsesImageGenerationOutputFormat, setResponsesImageGenerationOutputFormat] = useState<
    ResponsesImageGenerationOutputFormat | typeof RESPONSES_IMAGE_GENERATION_DEFAULT_OPTION
  >(toOptionalSelectValue(initial?.responsesImageGeneration?.outputFormat))
  const [responsesImageGenerationQuality, setResponsesImageGenerationQuality] = useState<
    ResponsesImageGenerationQuality | typeof RESPONSES_IMAGE_GENERATION_DEFAULT_OPTION
  >(toOptionalSelectValue(initial?.responsesImageGeneration?.quality))
  const [responsesImageGenerationSize, setResponsesImageGenerationSize] = useState<
    ResponsesImageGenerationSize | typeof RESPONSES_IMAGE_GENERATION_DEFAULT_OPTION
  >(toOptionalSelectValue(initial?.responsesImageGeneration?.size))
  const [responsesImageGenerationOutputCompression, setResponsesImageGenerationOutputCompression] =
    useState(initial?.responsesImageGeneration?.outputCompression?.toString() ?? '')
  const [responsesImageGenerationPartialImages, setResponsesImageGenerationPartialImages] =
    useState(initial?.responsesImageGeneration?.partialImages?.toString() ?? '')
  const reusableManagedModel =
    !isEdit && id.trim() ? (resolveManagedModel?.(id.trim()) ?? null) : null

  const applyReusableModelDefaults = (model: AIModelConfig): void => {
    setName(model.name)
    setTypeOverride(model.type ?? 'none')
    setCategory(model.category ?? 'chat')
    setContextLength(model.contextLength?.toString() ?? '')
    setMaxOutputTokens(model.maxOutputTokens?.toString() ?? '')
    setRequestTimeoutSeconds(model.requestTimeoutSeconds?.toString() ?? '100')
    setContextCompressionThreshold(
      Math.round(
        clampCompressionThreshold(
          model.contextCompressionThreshold ?? DEFAULT_CONTEXT_COMPRESSION_THRESHOLD
        ) * 100
      ).toString()
    )
    setInputPrice(model.inputPrice?.toString() ?? '')
    setOutputPrice(model.outputPrice?.toString() ?? '')
    setCacheCreationPrice(model.cacheCreationPrice?.toString() ?? '')
    setCacheHitPrice(model.cacheHitPrice?.toString() ?? '')
    setPremiumRequestMultiplier(model.premiumRequestMultiplier?.toString() ?? '')
    setAvailablePlans(model.availablePlans?.join(', ') ?? '')
    setSupportsVision(model.supportsVision ?? false)
    setSupportsFunctionCall(model.supportsFunctionCall ?? true)
    setSupportsComputerUse(model.supportsComputerUse ?? false)
    setEnableComputerUse(model.enableComputerUse ?? false)
    setIcon(model.icon ?? '')
    setResponseSummary(model.responseSummary ?? 'none')
    setWebsocketMode(model.websocketMode ?? 'auto')
    setEnableSystemPromptCache(model.enableSystemPromptCache ?? true)
    setCacheTtl(model.cacheTtl ?? '5m')
    setResponsesImageGenerationEnabled(model.responsesImageGeneration?.enabled ?? true)
    setResponsesImageGenerationAction(toOptionalSelectValue(model.responsesImageGeneration?.action))
    setResponsesImageGenerationBackground(
      toOptionalSelectValue(model.responsesImageGeneration?.background)
    )
    setResponsesImageGenerationInputFidelity(
      toOptionalSelectValue(model.responsesImageGeneration?.inputFidelity)
    )
    setResponsesImageGenerationModeration(
      toOptionalSelectValue(model.responsesImageGeneration?.moderation)
    )
    setResponsesImageGenerationOutputFormat(
      toOptionalSelectValue(model.responsesImageGeneration?.outputFormat)
    )
    setResponsesImageGenerationQuality(
      toOptionalSelectValue(model.responsesImageGeneration?.quality)
    )
    setResponsesImageGenerationSize(toOptionalSelectValue(model.responsesImageGeneration?.size))
    setResponsesImageGenerationOutputCompression(
      model.responsesImageGeneration?.outputCompression?.toString() ?? ''
    )
    setResponsesImageGenerationPartialImages(
      model.responsesImageGeneration?.partialImages?.toString() ?? ''
    )
  }

  const handleModelIdChange = (value: string): void => {
    setId(value)
    if (isEdit) return
    const reusableModel = value.trim() ? resolveManagedModel?.(value.trim()) : null
    if (reusableModel) {
      applyReusableModelDefaults(toModelConfig(reusableModel))
    }
  }

  const requestType = typeOverride === 'none' ? providerType : typeOverride
  const isResponsesModel = requestType === 'openai-responses'
  const isAnthropicModel = requestType === 'anthropic'
  const handleSave = (): void => {
    const modelId = id.trim()
    if (!modelId) return
    const managedDefaults = !isEdit ? resolveManagedModel?.(modelId) : null
    const model: AIModelConfig = managedDefaults
      ? toModelConfig(managedDefaults)
      : {
          id: modelId,
          name: name.trim() || modelId,
          enabled: initial?.enabled ?? true
        }
    model.id = modelId
    model.name = name.trim() || modelId
    model.enabled = initial?.enabled ?? true
    model.category = category
    if (typeOverride && typeOverride !== 'none') model.type = typeOverride
    else delete model.type
    if (contextLength.trim()) {
      const v = parseInt(contextLength)
      if (!isNaN(v)) model.contextLength = v
    } else {
      delete model.contextLength
    }
    if (maxOutputTokens.trim()) {
      const v = parseInt(maxOutputTokens)
      if (!isNaN(v)) model.maxOutputTokens = v
    } else {
      delete model.maxOutputTokens
    }
    if (requestTimeoutSeconds.trim()) {
      const v = parseInt(requestTimeoutSeconds)
      if (!isNaN(v) && v >= 0) model.requestTimeoutSeconds = v
    } else {
      delete model.requestTimeoutSeconds
    }
    if (contextCompressionThreshold.trim()) {
      const v = parseFloat(contextCompressionThreshold)
      if (!isNaN(v)) {
        model.contextCompressionThreshold = clampCompressionThreshold(v / 100)
      }
    } else {
      delete model.contextCompressionThreshold
    }
    if (inputPrice.trim()) {
      const v = parseFloat(inputPrice)
      if (!isNaN(v)) model.inputPrice = v
    } else {
      delete model.inputPrice
    }
    if (outputPrice.trim()) {
      const v = parseFloat(outputPrice)
      if (!isNaN(v)) model.outputPrice = v
    } else {
      delete model.outputPrice
    }
    if (cacheCreationPrice.trim()) {
      const v = parseFloat(cacheCreationPrice)
      if (!isNaN(v)) model.cacheCreationPrice = v
    } else {
      delete model.cacheCreationPrice
    }
    if (cacheHitPrice.trim()) {
      const v = parseFloat(cacheHitPrice)
      if (!isNaN(v)) model.cacheHitPrice = v
    } else {
      delete model.cacheHitPrice
    }
    if (premiumRequestMultiplier.trim()) {
      const v = parseFloat(premiumRequestMultiplier)
      if (!isNaN(v)) model.premiumRequestMultiplier = v
    } else {
      delete model.premiumRequestMultiplier
    }
    const parsedPlans = availablePlans
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
    if (parsedPlans.length > 0) model.availablePlans = parsedPlans
    else delete model.availablePlans
    model.supportsVision = supportsVision
    model.supportsFunctionCall = supportsFunctionCall
    model.supportsComputerUse = supportsComputerUse
    model.enableComputerUse = supportsComputerUse && enableComputerUse
    if (icon.trim()) model.icon = icon.trim()
    else delete model.icon
    if (responseSummary && responseSummary !== 'none') model.responseSummary = responseSummary
    else delete model.responseSummary
    model.enableSystemPromptCache = enableSystemPromptCache
    model.cacheTtl = cacheTtl
    if (isResponsesModel) {
      model.websocketMode = websocketMode
      const outputCompression = responsesImageGenerationOutputCompression.trim()
        ? normalizeResponsesImageGenerationOutputCompression(
            Number(responsesImageGenerationOutputCompression)
          )
        : undefined
      const partialImages = responsesImageGenerationPartialImages.trim()
        ? normalizeResponsesImageGenerationPartialImages(
            Number(responsesImageGenerationPartialImages)
          )
        : undefined
      model.responsesImageGeneration = {
        enabled: responsesImageGenerationEnabled,
        ...(responsesImageGenerationAction !== RESPONSES_IMAGE_GENERATION_DEFAULT_OPTION
          ? { action: responsesImageGenerationAction }
          : {}),
        ...(responsesImageGenerationBackground !== RESPONSES_IMAGE_GENERATION_DEFAULT_OPTION
          ? { background: responsesImageGenerationBackground }
          : {}),
        ...(responsesImageGenerationInputFidelity !== RESPONSES_IMAGE_GENERATION_DEFAULT_OPTION
          ? { inputFidelity: responsesImageGenerationInputFidelity }
          : {}),
        ...(responsesImageGenerationModeration !== RESPONSES_IMAGE_GENERATION_DEFAULT_OPTION
          ? { moderation: responsesImageGenerationModeration }
          : {}),
        ...(responsesImageGenerationOutputFormat !== RESPONSES_IMAGE_GENERATION_DEFAULT_OPTION
          ? { outputFormat: responsesImageGenerationOutputFormat }
          : {}),
        ...(responsesImageGenerationQuality !== RESPONSES_IMAGE_GENERATION_DEFAULT_OPTION
          ? { quality: responsesImageGenerationQuality }
          : {}),
        ...(responsesImageGenerationSize !== RESPONSES_IMAGE_GENERATION_DEFAULT_OPTION
          ? { size: responsesImageGenerationSize }
          : {}),
        ...(outputCompression !== undefined ? { outputCompression } : {}),
        ...(partialImages !== undefined ? { partialImages } : {})
      }
    } else {
      delete model.responsesImageGeneration
      delete model.websocketMode
    }
    // preserve thinking config if editing
    if (initial?.supportsThinking) model.supportsThinking = initial.supportsThinking
    if (initial?.thinkingConfig) model.thinkingConfig = initial.thinkingConfig
    const result = onSave(model)
    if (result !== false) {
      onOpenChange(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="settings-dialog max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {isEdit ? t('provider.editModel') : t('provider.addModelTitle')}
          </DialogTitle>
          <DialogDescription>
            {isEdit
              ? t('provider.editModelDesc', { name: initial?.name })
              : t('provider.addModelDesc')}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 pt-2">
          {/* ID + Name */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-medium">{t('provider.modelId')} *</label>
              <Input
                placeholder={t('provider.modelIdPlaceholder')}
                value={id}
                onChange={(e) => handleModelIdChange(e.target.value)}
                disabled={isEdit && !allowIdEditing}
                autoFocus={!isEdit}
                className="text-xs"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium">{t('provider.modelName')}</label>
              <Input
                placeholder={t('provider.modelNamePlaceholder')}
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoFocus={isEdit}
                className="text-xs"
              />
            </div>
          </div>
          {reusableManagedModel && (
            <p className="text-xs text-emerald-600 dark:text-emerald-400">
              {t('provider.modelManagementDefaultsApplied', {
                name: reusableManagedModel.name
              })}
            </p>
          )}

          {/* Protocol type override */}
          <div className="space-y-1.5">
            <label className="text-xs font-medium">{t('provider.modelTypeOverride')}</label>
            <p className="text-xs text-muted-foreground">
              {providerType
                ? t('provider.modelTypeOverrideHint', { type: providerType })
                : t('provider.modelTypeOverrideGlobalHint')}
            </p>
            <Select
              value={typeOverride}
              onValueChange={(v) => setTypeOverride(v as ProviderType | 'none')}
            >
              <SelectTrigger className="text-xs">
                <SelectValue placeholder={t('provider.modelTypeOverridePlaceholder')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none" className="text-xs">
                  {t('provider.modelTypeOverridePlaceholder')}
                </SelectItem>
                <SelectItem value="openai-chat" className="text-xs">
                  {t('provider.openaiChatCompat')}
                </SelectItem>
                <SelectItem value="openai-responses" className="text-xs">
                  {t('provider.openaiResponses')}
                </SelectItem>
                <SelectItem value="anthropic" className="text-xs">
                  Anthropic
                </SelectItem>
                <SelectItem value="gemini" className="text-xs">
                  Gemini
                </SelectItem>
                <SelectItem value="seedance-video" className="text-xs">
                  {t('provider.seedanceVideo')}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Model category */}
          <div className="space-y-1.5">
            <label className="text-xs font-medium">{t('provider.modelCategory')}</label>
            <p className="text-xs text-muted-foreground">{t('provider.modelCategoryHint')}</p>
            <Select value={category} onValueChange={(v) => setCategory(v as ModelCategory)}>
              <SelectTrigger className="text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="chat" className="text-xs">
                  {t('provider.modelCategoryChat')}
                </SelectItem>
                <SelectItem value="speech" className="text-xs">
                  {t('provider.modelCategorySpeech')}
                </SelectItem>
                <SelectItem value="embedding" className="text-xs">
                  {t('provider.modelCategoryEmbedding')}
                </SelectItem>
                <SelectItem value="image" className="text-xs">
                  {t('provider.modelCategoryImage')}
                </SelectItem>
                <SelectItem value="video" className="text-xs">
                  {t('provider.modelCategoryVideo')}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Context + Max output */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-medium">{t('provider.contextLength')}</label>
              <Input
                type="number"
                placeholder="128000"
                value={contextLength}
                onChange={(e) => setContextLength(e.target.value)}
                className="text-xs"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium">{t('provider.maxOutputTokens')}</label>
              <Input
                type="number"
                placeholder="4096"
                value={maxOutputTokens}
                onChange={(e) => setMaxOutputTokens(e.target.value)}
                className="text-xs"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium">
              {t('provider.contextCompressionThreshold')}
            </label>
            <p className="text-xs text-muted-foreground">
              {t('provider.contextCompressionThresholdDesc', {
                min: Math.round(MIN_CONTEXT_COMPRESSION_THRESHOLD * 100),
                max: Math.round(MAX_CONTEXT_COMPRESSION_THRESHOLD * 100)
              })}
            </p>
            <Input
              type="number"
              min={Math.round(MIN_CONTEXT_COMPRESSION_THRESHOLD * 100)}
              max={Math.round(MAX_CONTEXT_COMPRESSION_THRESHOLD * 100)}
              placeholder="80"
              value={contextCompressionThreshold}
              onChange={(e) => setContextCompressionThreshold(e.target.value)}
              className="text-xs"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium">{t('provider.requestTimeoutSeconds')}</label>
            <p className="text-xs text-muted-foreground">
              {t('provider.requestTimeoutSecondsDesc')}
            </p>
            <Input
              type="number"
              min={0}
              placeholder="100"
              value={requestTimeoutSeconds}
              onChange={(e) => setRequestTimeoutSeconds(e.target.value)}
              className="text-xs"
            />
          </div>

          {/* Progressive disclosure for secondary model settings */}
          <button
            type="button"
            aria-expanded={showAdvanced}
            onClick={() => setShowAdvanced((prev) => !prev)}
            className="flex w-full items-center justify-between rounded-md border border-border/60 bg-muted/20 px-3 py-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground"
          >
            <span>
              {t('provider.advancedSettings', {
                defaultValue: 'Advanced settings (pricing, icon, capabilities)'
              })}
            </span>
            <ChevronDown
              className={`size-3.5 transition-transform duration-150 ${showAdvanced ? 'rotate-180' : ''}`}
            />
          </button>

          {showAdvanced && (
            <div className="space-y-4 border-l border-border/60 pl-3">
              {/* Pricing */}
              <div className="space-y-1.5">
                <label className="text-xs font-medium">
                  {t('provider.pricing')}{' '}
                  <span className="text-muted-foreground font-normal">
                    ({t('provider.pricingUnit')})
                  </span>
                </label>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <p className="text-xs text-muted-foreground">{t('provider.inputPrice')}</p>
                    <Input
                      type="number"
                      step="0.01"
                      placeholder="0.00"
                      value={inputPrice}
                      onChange={(e) => setInputPrice(e.target.value)}
                      className="text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <p className="text-xs text-muted-foreground">{t('provider.outputPrice')}</p>
                    <Input
                      type="number"
                      step="0.01"
                      placeholder="0.00"
                      value={outputPrice}
                      onChange={(e) => setOutputPrice(e.target.value)}
                      className="text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <p className="text-xs text-muted-foreground">
                      {t('provider.cacheCreationPrice')}
                    </p>
                    <Input
                      type="number"
                      step="0.01"
                      placeholder="0.00"
                      value={cacheCreationPrice}
                      onChange={(e) => setCacheCreationPrice(e.target.value)}
                      className="text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <p className="text-xs text-muted-foreground">{t('provider.cacheHitPrice')}</p>
                    <Input
                      type="number"
                      step="0.01"
                      placeholder="0.00"
                      value={cacheHitPrice}
                      onChange={(e) => setCacheHitPrice(e.target.value)}
                      className="text-xs"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3 pt-2">
                  <div className="space-y-1">
                    <p className="text-xs text-muted-foreground">
                      {t('provider.premiumRequestMultiplier')}
                    </p>
                    <Input
                      type="number"
                      step="0.01"
                      placeholder="1"
                      value={premiumRequestMultiplier}
                      onChange={(e) => setPremiumRequestMultiplier(e.target.value)}
                      className="text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <p className="text-xs text-muted-foreground">{t('provider.availablePlans')}</p>
                    <Input
                      placeholder="pro, pro+, business"
                      value={availablePlans}
                      onChange={(e) => setAvailablePlans(e.target.value)}
                      className="text-xs"
                    />
                  </div>
                </div>
              </div>

              {/* Icon */}
              <div className="space-y-1.5">
                <label className="text-xs font-medium">{t('provider.modelIcon')}</label>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setIcon('')}
                    className={`size-7 flex items-center justify-center rounded border transition-colors ${
                      icon === ''
                        ? 'border-primary bg-primary/10'
                        : 'border-border hover:border-muted-foreground/50 hover:bg-muted/40'
                    }`}
                    title={t('provider.modelIconAuto')}
                  >
                    <span className="text-xs text-muted-foreground">auto</span>
                  </button>
                  {MODEL_ICON_OPTIONS.map((key) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setIcon(key)}
                      className={`size-7 flex items-center justify-center rounded border transition-colors ${
                        icon === key
                          ? 'border-primary bg-primary/10'
                          : 'border-border hover:border-muted-foreground/50 hover:bg-muted/40'
                      }`}
                      title={key}
                    >
                      <ModelIcon icon={key} size={16} />
                    </button>
                  ))}
                </div>
                {icon && (
                  <p className="text-xs text-muted-foreground">
                    {t('provider.modelIconSelected', { icon })}
                  </p>
                )}
              </div>

              {/* Responses config */}
              <div className="space-y-2">
                <label className="text-xs font-medium">{t('provider.responsesConfig')}</label>
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-muted-foreground">
                      {t('provider.responsesSummary')}
                    </span>
                    <Select
                      value={responseSummary}
                      onValueChange={(v) =>
                        setResponseSummary(v as 'auto' | 'concise' | 'detailed' | 'none')
                      }
                    >
                      <SelectTrigger className="h-7 w-36 text-xs">
                        <SelectValue placeholder={t('provider.responsesSummaryAuto')} />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none" className="text-xs">
                          {t('provider.responsesSummaryNone')}
                        </SelectItem>
                        <SelectItem value="auto" className="text-xs">
                          {t('provider.responsesSummaryAuto')}
                        </SelectItem>
                        <SelectItem value="concise" className="text-xs">
                          {t('provider.responsesSummaryConcise')}
                        </SelectItem>
                        <SelectItem value="detailed" className="text-xs">
                          {t('provider.responsesSummaryDetailed')}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  {isResponsesModel && (
                    <>
                      <div className="flex items-center justify-between">
                        <span className="text-xs text-muted-foreground">
                          {t('provider.responsesWebsocket')}
                        </span>
                        <Switch
                          checked={websocketMode === 'auto'}
                          onCheckedChange={(v) => setWebsocketMode(v ? 'auto' : 'disabled')}
                        />
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-xs text-muted-foreground">
                          {t('provider.responsesImageGeneration')}
                        </span>
                        <Switch
                          checked={responsesImageGenerationEnabled}
                          onCheckedChange={setResponsesImageGenerationEnabled}
                        />
                      </div>
                      {responsesImageGenerationEnabled && (
                        <div className="space-y-2 rounded-md border border-border/60 p-2">
                          <div className="grid grid-cols-2 gap-2">
                            <div className="space-y-1">
                              <span className="text-xs text-muted-foreground">
                                {t('provider.responsesImageGenerationAction')}
                              </span>
                              <Select
                                value={responsesImageGenerationAction}
                                onValueChange={(value) =>
                                  setResponsesImageGenerationAction(
                                    value as
                                      | ResponsesImageGenerationAction
                                      | typeof RESPONSES_IMAGE_GENERATION_DEFAULT_OPTION
                                  )
                                }
                              >
                                <SelectTrigger className="h-7 text-xs">
                                  <SelectValue
                                    placeholder={t('provider.responsesImageGenerationDefault')}
                                  />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem
                                    value={RESPONSES_IMAGE_GENERATION_DEFAULT_OPTION}
                                    className="text-xs"
                                  >
                                    {t('provider.responsesImageGenerationDefault')}
                                  </SelectItem>
                                  {RESPONSES_IMAGE_GENERATION_ACTIONS.map((value) => (
                                    <SelectItem key={value} value={value} className="text-xs">
                                      {t(`provider.responsesImageGenerationOption.${value}`)}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </div>
                            <div className="space-y-1">
                              <span className="text-xs text-muted-foreground">
                                {t('provider.responsesImageGenerationBackground')}
                              </span>
                              <Select
                                value={responsesImageGenerationBackground}
                                onValueChange={(value) =>
                                  setResponsesImageGenerationBackground(
                                    value as
                                      | ResponsesImageGenerationBackground
                                      | typeof RESPONSES_IMAGE_GENERATION_DEFAULT_OPTION
                                  )
                                }
                              >
                                <SelectTrigger className="h-7 text-xs">
                                  <SelectValue
                                    placeholder={t('provider.responsesImageGenerationDefault')}
                                  />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem
                                    value={RESPONSES_IMAGE_GENERATION_DEFAULT_OPTION}
                                    className="text-xs"
                                  >
                                    {t('provider.responsesImageGenerationDefault')}
                                  </SelectItem>
                                  {RESPONSES_IMAGE_GENERATION_BACKGROUNDS.map((value) => (
                                    <SelectItem key={value} value={value} className="text-xs">
                                      {t(`provider.responsesImageGenerationOption.${value}`)}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </div>
                          </div>
                          <div className="grid grid-cols-2 gap-2">
                            <div className="space-y-1">
                              <span className="text-xs text-muted-foreground">
                                {t('provider.responsesImageGenerationQuality')}
                              </span>
                              <Select
                                value={responsesImageGenerationQuality}
                                onValueChange={(value) =>
                                  setResponsesImageGenerationQuality(
                                    value as
                                      | ResponsesImageGenerationQuality
                                      | typeof RESPONSES_IMAGE_GENERATION_DEFAULT_OPTION
                                  )
                                }
                              >
                                <SelectTrigger className="h-7 text-xs">
                                  <SelectValue
                                    placeholder={t('provider.responsesImageGenerationDefault')}
                                  />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem
                                    value={RESPONSES_IMAGE_GENERATION_DEFAULT_OPTION}
                                    className="text-xs"
                                  >
                                    {t('provider.responsesImageGenerationDefault')}
                                  </SelectItem>
                                  {RESPONSES_IMAGE_GENERATION_QUALITIES.map((value) => (
                                    <SelectItem key={value} value={value} className="text-xs">
                                      {t(`provider.responsesImageGenerationOption.${value}`)}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </div>
                            <div className="space-y-1">
                              <span className="text-xs text-muted-foreground">
                                {t('provider.responsesImageGenerationSize')}
                              </span>
                              <Select
                                value={responsesImageGenerationSize}
                                onValueChange={(value) =>
                                  setResponsesImageGenerationSize(
                                    value as
                                      | ResponsesImageGenerationSize
                                      | typeof RESPONSES_IMAGE_GENERATION_DEFAULT_OPTION
                                  )
                                }
                              >
                                <SelectTrigger className="h-7 text-xs">
                                  <SelectValue
                                    placeholder={t('provider.responsesImageGenerationDefault')}
                                  />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem
                                    value={RESPONSES_IMAGE_GENERATION_DEFAULT_OPTION}
                                    className="text-xs"
                                  >
                                    {t('provider.responsesImageGenerationDefault')}
                                  </SelectItem>
                                  {RESPONSES_IMAGE_GENERATION_SIZES.map((value) => (
                                    <SelectItem key={value} value={value} className="text-xs">
                                      {t(`provider.responsesImageGenerationOption.${value}`)}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </div>
                          </div>
                          <div className="grid grid-cols-2 gap-2">
                            <div className="space-y-1">
                              <span className="text-xs text-muted-foreground">
                                {t('provider.responsesImageGenerationOutputFormat')}
                              </span>
                              <Select
                                value={responsesImageGenerationOutputFormat}
                                onValueChange={(value) =>
                                  setResponsesImageGenerationOutputFormat(
                                    value as
                                      | ResponsesImageGenerationOutputFormat
                                      | typeof RESPONSES_IMAGE_GENERATION_DEFAULT_OPTION
                                  )
                                }
                              >
                                <SelectTrigger className="h-7 text-xs">
                                  <SelectValue
                                    placeholder={t('provider.responsesImageGenerationDefault')}
                                  />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem
                                    value={RESPONSES_IMAGE_GENERATION_DEFAULT_OPTION}
                                    className="text-xs"
                                  >
                                    {t('provider.responsesImageGenerationDefault')}
                                  </SelectItem>
                                  {RESPONSES_IMAGE_GENERATION_OUTPUT_FORMATS.map((value) => (
                                    <SelectItem key={value} value={value} className="text-xs">
                                      {t(`provider.responsesImageGenerationOption.${value}`)}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </div>
                            <div className="space-y-1">
                              <span className="text-xs text-muted-foreground">
                                {t('provider.responsesImageGenerationModeration')}
                              </span>
                              <Select
                                value={responsesImageGenerationModeration}
                                onValueChange={(value) =>
                                  setResponsesImageGenerationModeration(
                                    value as
                                      | ResponsesImageGenerationModeration
                                      | typeof RESPONSES_IMAGE_GENERATION_DEFAULT_OPTION
                                  )
                                }
                              >
                                <SelectTrigger className="h-7 text-xs">
                                  <SelectValue
                                    placeholder={t('provider.responsesImageGenerationDefault')}
                                  />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem
                                    value={RESPONSES_IMAGE_GENERATION_DEFAULT_OPTION}
                                    className="text-xs"
                                  >
                                    {t('provider.responsesImageGenerationDefault')}
                                  </SelectItem>
                                  {RESPONSES_IMAGE_GENERATION_MODERATIONS.map((value) => (
                                    <SelectItem key={value} value={value} className="text-xs">
                                      {t(`provider.responsesImageGenerationOption.${value}`)}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </div>
                          </div>
                          <div className="grid grid-cols-2 gap-2">
                            <div className="space-y-1">
                              <span className="text-xs text-muted-foreground">
                                {t('provider.responsesImageGenerationInputFidelity')}
                              </span>
                              <Select
                                value={responsesImageGenerationInputFidelity}
                                onValueChange={(value) =>
                                  setResponsesImageGenerationInputFidelity(
                                    value as
                                      | ResponsesImageGenerationInputFidelity
                                      | typeof RESPONSES_IMAGE_GENERATION_DEFAULT_OPTION
                                  )
                                }
                              >
                                <SelectTrigger className="h-7 text-xs">
                                  <SelectValue
                                    placeholder={t('provider.responsesImageGenerationDefault')}
                                  />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem
                                    value={RESPONSES_IMAGE_GENERATION_DEFAULT_OPTION}
                                    className="text-xs"
                                  >
                                    {t('provider.responsesImageGenerationDefault')}
                                  </SelectItem>
                                  {RESPONSES_IMAGE_GENERATION_INPUT_FIDELITIES.map((value) => (
                                    <SelectItem key={value} value={value} className="text-xs">
                                      {t(`provider.responsesImageGenerationOption.${value}`)}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </div>
                            <div className="space-y-1">
                              <span className="text-xs text-muted-foreground">
                                {t('provider.responsesImageGenerationOutputCompression')}
                              </span>
                              <Input
                                type="number"
                                min={0}
                                max={100}
                                placeholder="0-100"
                                value={responsesImageGenerationOutputCompression}
                                onChange={(e) =>
                                  setResponsesImageGenerationOutputCompression(e.target.value)
                                }
                                className="h-7 text-xs"
                              />
                            </div>
                          </div>
                          <div className="grid grid-cols-2 gap-2">
                            <div className="space-y-1">
                              <span className="text-xs text-muted-foreground">
                                {t('provider.responsesImageGenerationPartialImages')}
                              </span>
                              <Input
                                type="number"
                                min={0}
                                placeholder={RESPONSES_IMAGE_GENERATION_DEFAULT_PARTIAL_IMAGES.toString()}
                                value={responsesImageGenerationPartialImages}
                                onChange={(e) =>
                                  setResponsesImageGenerationPartialImages(e.target.value)
                                }
                                className="h-7 text-xs"
                              />
                            </div>
                          </div>
                        </div>
                      )}
                    </>
                  )}
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-muted-foreground">
                      {t('provider.systemPromptCache')}
                    </span>
                    <Switch
                      checked={enableSystemPromptCache}
                      onCheckedChange={setEnableSystemPromptCache}
                    />
                  </div>
                  {isAnthropicModel && (
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-muted-foreground">
                        {t('provider.cacheTtl')}
                      </span>
                      <Select value={cacheTtl} onValueChange={(v) => setCacheTtl(v as '5m' | '1h')}>
                        <SelectTrigger className="w-20 h-7 text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="5m">5m</SelectItem>
                          <SelectItem value="1h">1h</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                </div>
              </div>

              {/* Capabilities */}
              <div className="space-y-2">
                <label className="text-xs font-medium">{t('provider.capabilities')}</label>
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-muted-foreground">
                      {t('provider.supportsVision')}
                    </span>
                    <Switch checked={supportsVision} onCheckedChange={setSupportsVision} />
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-muted-foreground">
                      {t('provider.supportsFunctionCall')}
                    </span>
                    <Switch
                      checked={supportsFunctionCall}
                      onCheckedChange={setSupportsFunctionCall}
                    />
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-muted-foreground">
                      {t('provider.supportsComputerUse')}
                    </span>
                    <Switch
                      checked={supportsComputerUse}
                      onCheckedChange={setSupportsComputerUse}
                    />
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-muted-foreground">
                      {t('provider.enableComputerUse')}
                    </span>
                    <Switch
                      checked={supportsComputerUse && enableComputerUse}
                      disabled={!supportsComputerUse}
                      onCheckedChange={setEnableComputerUse}
                    />
                  </div>
                </div>
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
              {t('action.cancel', { ns: 'common' })}
            </Button>
            <Button size="sm" disabled={!id.trim()} onClick={handleSave}>
              {t('action.save', { ns: 'common' })}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

