import { Loader2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Badge } from '@renderer/components/ui/badge'
import { Button } from '@renderer/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@renderer/components/ui/dialog'
import { Input } from '@renderer/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@renderer/components/ui/select'
import { ModelIcon, ProviderIcon } from '@renderer/components/settings/provider-icons'
import { cn } from '@renderer/lib/utils'
import {
  DRAW_PROMPT_STYLE_OPTIONS,
  formatElapsedSeconds,
  toOptionValue,
  type DrawPromptStyleId,
  type ProviderModelGroup
} from './draw-page-helpers'

export interface DrawOptimizationDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  prompt: string
  promptCoreSuggestion: string
  onPromptCoreSuggestionChange: (value: string) => void
  selectedPromptStyleIds: DrawPromptStyleId[]
  onTogglePromptStyle: (styleId: DrawPromptStyleId) => void
  optimizedPrompt: string
  isOptimizingPrompt: boolean
  optimizationElapsedMs: number | null
  onOptimizePrompt: () => void
  onUseOptimizedPrompt: () => void
}

export function DrawOptimizationDialog({
  open,
  onOpenChange,
  prompt,
  promptCoreSuggestion,
  onPromptCoreSuggestionChange,
  selectedPromptStyleIds,
  onTogglePromptStyle,
  optimizedPrompt,
  isOptimizingPrompt,
  optimizationElapsedMs,
  onOptimizePrompt,
  onUseOptimizedPrompt
}: DrawOptimizationDialogProps): React.JSX.Element {
  const { t } = useTranslation('layout')

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="text-sm">{t('drawPage.optimizePrompt')}</DialogTitle>
          <DialogDescription className="text-xs">
            {t('drawPage.optimizePromptDesc')}
          </DialogDescription>
          {optimizationElapsedMs !== null && (
            <div className="mt-2 flex items-center gap-2">
              <Badge variant="secondary" className="gap-1 text-[10px] font-normal">
                {isOptimizingPrompt && <Loader2 className="size-3 animate-spin" />}
                {t(
                  isOptimizingPrompt
                    ? 'drawPage.optimizeElapsedRunning'
                    : 'drawPage.optimizeElapsed',
                  { seconds: formatElapsedSeconds(optimizationElapsedMs) }
                )}
              </Badge>
            </div>
          )}
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <p className="mb-1 text-xs font-medium text-foreground">
              {t('drawPage.promptCoreSuggestionLabel')}
            </p>
            <Input
              value={promptCoreSuggestion}
              onChange={(event) => onPromptCoreSuggestionChange(event.target.value)}
              placeholder={t('drawPage.promptCoreSuggestionPlaceholder')}
              disabled={isOptimizingPrompt}
            />
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              {t('drawPage.promptCoreSuggestionHint')}
            </p>
          </div>
          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <p className="text-xs font-medium text-foreground">
                {t('drawPage.promptStyleLabel')}
              </p>
              <Badge variant="secondary" className="text-[10px] font-normal">
                {t('drawPage.promptStyleSelectedCount', {
                  count: selectedPromptStyleIds.length
                })}
              </Badge>
            </div>
            <div className="flex flex-wrap gap-2">
              {DRAW_PROMPT_STYLE_OPTIONS.map((style) => {
                const selected = selectedPromptStyleIds.includes(style.id)
                return (
                  <Button
                    key={style.id}
                    type="button"
                    variant={selected ? 'default' : 'outline'}
                    size="sm"
                    className="h-7 px-2 text-xs"
                    onClick={() => onTogglePromptStyle(style.id)}
                    disabled={isOptimizingPrompt}
                  >
                    {t(`drawPage.promptStyleOptions.${style.id}`)}
                  </Button>
                )
              })}
            </div>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              {t('drawPage.promptStyleHint')}
            </p>
          </div>
          {optimizedPrompt.trim() ? (
            <div className="max-h-[42vh] overflow-y-auto rounded-lg border bg-muted/30 p-3 text-sm leading-6 whitespace-pre-wrap">
              {optimizedPrompt}
            </div>
          ) : (
            <div className="rounded-lg border border-dashed bg-muted/20 p-3 text-xs leading-relaxed text-muted-foreground">
              {t('drawPage.optimizeDialogHint')}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('drawPage.cancelOptimize')}
          </Button>
          <Button
            variant={optimizedPrompt.trim() ? 'outline' : 'default'}
            onClick={onOptimizePrompt}
            disabled={isOptimizingPrompt || !prompt.trim()}
          >
            {isOptimizingPrompt && <Loader2 className="size-4 animate-spin" />}
            {optimizedPrompt.trim()
              ? t('drawPage.reOptimizePrompt')
              : t('drawPage.startOptimizePrompt')}
          </Button>
          {optimizedPrompt.trim() && (
            <Button onClick={onUseOptimizedPrompt} disabled={isOptimizingPrompt}>
              {t('drawPage.useOptimizedPrompt')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export interface DrawModelPickerDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  imageModelCount: number
  providerModelGroups: ProviderModelGroup[]
  dialogGroup: ProviderModelGroup | null
  selectedOptionValue: string | undefined
  onDialogProviderChange: (providerId: string) => void
  onSelectModel: (optionValue: string) => void
}

export function DrawModelPickerDialog({
  open,
  onOpenChange,
  imageModelCount,
  providerModelGroups,
  dialogGroup,
  selectedOptionValue,
  onDialogProviderChange,
  onSelectModel
}: DrawModelPickerDialogProps): React.JSX.Element {
  const { t } = useTranslation('layout')

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="h-[min(85vh,720px)] max-h-[85vh] grid-rows-[auto,minmax(0,1fr)] overflow-hidden p-4 sm:max-w-2xl">
        <DialogHeader className="pr-8">
          <div className="flex items-center justify-between gap-3">
            <div>
              <DialogTitle className="text-sm">{t('drawPage.modelSection')}</DialogTitle>
              <DialogDescription className="mt-1 text-xs">
                {t('drawPage.modelSectionDesc')}
              </DialogDescription>
            </div>
            <Badge variant="secondary" className="text-[10px]">
              {t('drawPage.modelsLoaded', { count: imageModelCount })}
            </Badge>
          </div>
        </DialogHeader>

        <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border bg-background/50 p-3">
          <div className="shrink-0 border-b pb-3">
            <div className="mb-2 text-xs font-medium text-muted-foreground">
              {t('drawPage.providerSection')}
            </div>
            <div className="flex items-center gap-2">
              {dialogGroup && <ProviderIcon builtinId={dialogGroup.provider.builtinId} size={16} />}
              <Select value={dialogGroup?.provider.id ?? ''} onValueChange={onDialogProviderChange}>
                <SelectTrigger className="w-full min-w-0 text-sm">
                  <SelectValue placeholder={t('drawPage.selectProvider')} />
                </SelectTrigger>
                <SelectContent align="start" className="max-h-80">
                  {providerModelGroups.map((group) => (
                    <SelectItem key={group.provider.id} value={group.provider.id}>
                      <span className="flex min-w-0 items-center gap-2">
                        <ProviderIcon builtinId={group.provider.builtinId} size={16} />
                        <span className="truncate">{group.provider.name}</span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="mt-3 flex items-center gap-2">
              <Badge
                variant={dialogGroup?.provider.enabled ? 'secondary' : 'outline'}
                className="text-[10px]"
              >
                {dialogGroup?.provider.enabled
                  ? t('drawPage.providerEnabled')
                  : t('drawPage.providerDisabledBadge')}
              </Badge>
              <Badge variant="outline" className="text-[10px]">
                {dialogGroup?.models.length ?? 0}
              </Badge>
            </div>
          </div>

          <div className="mt-3 flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="mb-2 flex items-center justify-between gap-3">
              <div className="text-xs font-medium text-muted-foreground">
                {t('drawPage.selectModel')}
              </div>
              <span className="text-xs text-muted-foreground">{dialogGroup?.provider.name}</span>
            </div>

            <div className="flex-1 min-h-0 space-y-2 overflow-y-auto pr-1">
              {dialogGroup?.models.map((model) => {
                const optionValue = toOptionValue(dialogGroup.provider.id, model.id)
                const isSelected = optionValue === selectedOptionValue

                return (
                  <button
                    key={optionValue}
                    type="button"
                    onClick={() => onSelectModel(optionValue)}
                    className={cn(
                      'flex w-full items-center justify-between gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors',
                      isSelected
                        ? 'border-primary bg-primary/5'
                        : 'border-transparent hover:border-border hover:bg-muted/50'
                    )}
                  >
                    <div className="min-w-0 flex items-center gap-2">
                      <ModelIcon icon={model.icon} size={16} />
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium">{model.name}</div>
                        <div className="text-xs text-muted-foreground">
                          {model.type || dialogGroup.provider.type}
                        </div>
                      </div>
                    </div>
                    <Badge
                      variant={model.enabled ? 'secondary' : 'outline'}
                      className="text-[10px]"
                    >
                      {model.enabled
                        ? t('drawPage.modelEnabled')
                        : t('drawPage.modelDisabledBadge')}
                    </Badge>
                  </button>
                )
              })}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
