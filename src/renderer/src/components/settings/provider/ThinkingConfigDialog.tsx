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
import type {
  AIModelConfig,
  ThinkingConfig,
  ReasoningEffortLevel
} from '@renderer/lib/api/types'
import { REASONING_EFFORT_OPTIONS } from './provider-helpers'

export function ThinkingConfigDialog({
  model,
  open,
  onOpenChange,
  onSave
}: {
  model: AIModelConfig
  open: boolean
  onOpenChange: (v: boolean) => void
  onSave: (supportsThinking: boolean, thinkingConfig?: ThinkingConfig) => void
}): React.JSX.Element {
  const { t } = useTranslation('settings')
  const [enabled, setEnabled] = useState(model.supportsThinking ?? false)
  const [bodyParamsJson, setBodyParamsJson] = useState(
    model.thinkingConfig?.bodyParams
      ? JSON.stringify(model.thinkingConfig.bodyParams, null, 2)
      : '{\n  \n}'
  )
  const [forceTemp, setForceTemp] = useState(
    model.thinkingConfig?.forceTemperature?.toString() ?? ''
  )
  const [disabledBodyParamsJson, setDisabledBodyParamsJson] = useState(
    model.thinkingConfig?.disabledBodyParams
      ? JSON.stringify(model.thinkingConfig.disabledBodyParams, null, 2)
      : ''
  )
  const [reasoningEffortLevels, setReasoningEffortLevels] = useState<ReasoningEffortLevel[]>(
    model.thinkingConfig?.reasoningEffortLevels ?? []
  )
  const [defaultReasoningEffort, setDefaultReasoningEffort] = useState<ReasoningEffortLevel>(
    model.thinkingConfig?.defaultReasoningEffort ??
      model.thinkingConfig?.reasoningEffortLevels?.[0] ??
      'medium'
  )
  const [jsonError, setJsonError] = useState('')
  const [showAdvancedJson, setShowAdvancedJson] = useState(false)

  const toggleReasoningEffortLevel = (level: ReasoningEffortLevel): void => {
    const nextLevels = reasoningEffortLevels.includes(level)
      ? REASONING_EFFORT_OPTIONS.filter(
          (option) => option !== level && reasoningEffortLevels.includes(option)
        )
      : REASONING_EFFORT_OPTIONS.filter(
          (option) => option === level || reasoningEffortLevels.includes(option)
        )

    setReasoningEffortLevels(nextLevels)

    if (nextLevels.length === 0) {
      setDefaultReasoningEffort('medium')
      return
    }

    if (!nextLevels.includes(defaultReasoningEffort)) {
      setDefaultReasoningEffort(nextLevels[0])
    }
  }

  const handleSave = (): void => {
    if (!enabled) {
      onSave(false)
      return
    }
    try {
      const parsed = JSON.parse(bodyParamsJson)
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        setJsonError(t('provider.thinkJsonObjError'))
        return
      }
      const config: ThinkingConfig = { bodyParams: parsed }
      if (disabledBodyParamsJson.trim()) {
        try {
          const disabledParsed = JSON.parse(disabledBodyParamsJson)
          if (
            typeof disabledParsed === 'object' &&
            disabledParsed !== null &&
            !Array.isArray(disabledParsed)
          ) {
            config.disabledBodyParams = disabledParsed
          } else {
            setJsonError(t('provider.thinkJsonObjError'))
            return
          }
        } catch {
          setJsonError(t('provider.thinkJsonInvalid'))
          return
        }
      }
      if (reasoningEffortLevels.length > 0) {
        config.reasoningEffortLevels = reasoningEffortLevels
        config.defaultReasoningEffort = reasoningEffortLevels.includes(defaultReasoningEffort)
          ? defaultReasoningEffort
          : reasoningEffortLevels[0]
      }
      if (forceTemp.trim()) {
        const temp = parseFloat(forceTemp)
        if (!isNaN(temp)) config.forceTemperature = temp
      }
      onSave(true, config)
    } catch {
      setJsonError(t('provider.thinkJsonInvalid'))
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="settings-dialog max-w-md">
        <DialogHeader>
          <DialogTitle>{t('provider.configThinkSupport')}</DialogTitle>
          <DialogDescription>
            {t('provider.thinkConfigDesc', { model: model.name })}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 pt-2">
          <div className="flex items-center justify-between">
            <label className="text-sm font-medium">{t('provider.enableThink')}</label>
            <Switch checked={enabled} onCheckedChange={setEnabled} />
          </div>

          {enabled && (
            <>
              <div className="space-y-2">
                <button
                  type="button"
                  aria-expanded={showAdvancedJson}
                  onClick={() => setShowAdvancedJson((prev) => !prev)}
                  className="flex w-full items-center justify-between rounded-md border border-border/60 bg-muted/20 px-3 py-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground"
                >
                  <span>
                    {t('provider.advancedBodyParams', {
                      defaultValue: 'Advanced request JSON parameters'
                    })}
                  </span>
                  <ChevronDown
                    className={`size-3.5 transition-transform duration-150 ${showAdvancedJson ? 'rotate-180' : ''}`}
                  />
                </button>
                {jsonError && !showAdvancedJson && (
                  <p className="text-xs text-destructive">{jsonError}</p>
                )}
              </div>
              {showAdvancedJson && (
                <>
                  <div className="space-y-2">
                    <label className="text-sm font-medium">{t('provider.thinkBodyParams')}</label>
                    <p className="text-xs text-muted-foreground">
                      {t('provider.thinkBodyParamsHint')}
                    </p>
                    <textarea
                      value={bodyParamsJson}
                      onChange={(e) => {
                        setBodyParamsJson(e.target.value)
                        setJsonError('')
                      }}
                      className="w-full h-24 rounded-md border bg-muted/30 px-3 py-2 font-mono text-xs resize-none focus:outline-none focus:ring-1 focus:ring-ring"
                      spellCheck={false}
                    />
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm font-medium">
                      {t('provider.thinkDisabledBodyParams')}
                    </label>
                    <p className="text-xs text-muted-foreground">
                      {t('provider.thinkDisabledBodyParamsHint')}
                    </p>
                    <textarea
                      value={disabledBodyParamsJson}
                      onChange={(e) => {
                        setDisabledBodyParamsJson(e.target.value)
                        setJsonError('')
                      }}
                      className="w-full h-24 rounded-md border bg-muted/30 px-3 py-2 font-mono text-xs resize-none focus:outline-none focus:ring-1 focus:ring-ring"
                      spellCheck={false}
                      placeholder={t('provider.leaveEmpty')}
                    />
                    {jsonError && <p className="text-xs text-destructive">{jsonError}</p>}
                  </div>
                </>
              )}
              <div className="space-y-2">
                <label className="text-sm font-medium">{t('provider.reasoningEffortLevels')}</label>
                <p className="text-xs text-muted-foreground">
                  {t('provider.reasoningEffortLevelsHint')}
                </p>
                <div className="flex flex-wrap gap-2">
                  {REASONING_EFFORT_OPTIONS.map((level) => {
                    const selected = reasoningEffortLevels.includes(level)
                    return (
                      <button
                        key={level}
                        type="button"
                        onClick={() => toggleReasoningEffortLevel(level)}
                        className={`rounded-md border px-2 py-1 text-xs transition-colors ${
                          selected
                            ? 'border-violet-500 bg-violet-500/10 text-violet-600 dark:text-violet-400'
                            : 'border-border bg-background hover:bg-muted/50'
                        }`}
                      >
                        {level}
                      </button>
                    )
                  })}
                </div>
              </div>
              {reasoningEffortLevels.length > 0 && (
                <div className="space-y-2">
                  <label className="text-sm font-medium">
                    {t('provider.defaultReasoningEffort')}
                  </label>
                  <p className="text-xs text-muted-foreground">
                    {t('provider.defaultReasoningEffortHint')}
                  </p>
                  <Select
                    value={defaultReasoningEffort}
                    onValueChange={(value) =>
                      setDefaultReasoningEffort(value as ReasoningEffortLevel)
                    }
                  >
                    <SelectTrigger className="w-40 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {reasoningEffortLevels.map((level) => (
                        <SelectItem key={level} value={level} className="text-xs">
                          {level}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
              <div className="space-y-2">
                <label className="text-sm font-medium">{t('provider.forceTemperature')}</label>
                <p className="text-xs text-muted-foreground">
                  {t('provider.forceTemperatureHint')}
                </p>
                <Input
                  type="number"
                  step="0.1"
                  min="0"
                  max="2"
                  placeholder={t('provider.leaveEmpty')}
                  value={forceTemp}
                  onChange={(e) => setForceTemp(e.target.value)}
                  className="w-32 text-xs"
                />
              </div>
            </>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
              {t('action.cancel', { ns: 'common' })}
            </Button>
            <Button size="sm" onClick={handleSave}>
              {t('action.save', { ns: 'common' })}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

