import * as React from 'react'
import { Wand2 } from 'lucide-react'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import { Button } from '@renderer/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@renderer/components/ui/dialog'
import { useProviderStore } from '@renderer/stores/provider-store'
import type { AppLanguage } from '@renderer/lib/i18n-language'

export interface PromptOptimizationOption {
  title: string
  focus: string
  content: string
}

export function usePromptOptimization({
  text,
  currentLanguage,
  setText,
  focusInputAtEnd
}: {
  text: string
  currentLanguage: AppLanguage
  setText: (value: string | ((prev: string) => string)) => void
  focusInputAtEnd: () => void
}) {
  const { t } = useTranslation('chat')
  const [isOptimizing, setIsOptimizing] = React.useState(false)
  const [, setOptimizingText] = React.useState('')
  const [optimizationOptions, setOptimizationOptions] = React.useState<PromptOptimizationOption[]>(
    []
  )
  const [showOptimizationDialog, setShowOptimizationDialog] = React.useState(false)
  const [selectedOptionIndex, setSelectedOptionIndex] = React.useState(0)
  const contentScrollRef = React.useRef<HTMLDivElement>(null)

  const handleOptimizePrompt = React.useCallback(async () => {
    const trimmed = text.trim()
    if (!trimmed || isOptimizing) return

    setIsOptimizing(true)
    setOptimizingText('')
    setOptimizationOptions([])

    try {
      const { optimizePrompt } = await import('@renderer/lib/prompt-optimizer/optimizer')
      const providerStore = useProviderStore.getState()
      const { providers } = providerStore

      let fastProvider = providers.find(
        (p) =>
          p.enabled &&
          p.models.some(
            (m) =>
              m.enabled &&
              (m.id.includes('haiku') || m.id.includes('4o-mini') || m.id.includes('gpt-4o-mini'))
          )
      )

      if (!fastProvider) {
        fastProvider = providers.find((p) => p.enabled && p.models.some((m) => m.enabled))
      }

      if (!fastProvider) {
        toast.error(t('input.noProvider'), { description: t('input.noProviderDescription') })
        setIsOptimizing(false)
        return
      }

      const fastModel =
        fastProvider.models.find(
          (m) =>
            m.enabled &&
            (m.id.includes('haiku') || m.id.includes('4o-mini') || m.id.includes('gpt-4o-mini'))
        ) || fastProvider.models.find((m) => m.enabled)

      if (!fastModel) {
        toast.error(t('input.noModel'), { description: t('input.noModelDescription') })
        setIsOptimizing(false)
        return
      }

      const providerConfig = {
        type: fastProvider.type,
        apiKey: fastProvider.apiKey,
        baseUrl: fastProvider.baseUrl,
        model: fastModel.id,
        providerId: fastProvider.id,
        maxTokens: 4096,
        temperature: 0.7,
        systemPrompt: ''
      }

      for await (const event of optimizePrompt(trimmed, providerConfig, currentLanguage)) {
        if (event.type === 'text') {
          setOptimizingText((prev) => prev + event.content)
        } else if (event.type === 'result' && event.options && event.options.length > 0) {
          setOptimizationOptions(event.options)
          setSelectedOptionIndex(0)
          setShowOptimizationDialog(true)
        } else if (event.type === 'result') {
          toast.error(t('input.optimizationFailed'), {
            description: t('input.optimizationFailedDescription')
          })
        }
      }
    } catch (error) {
      console.error('[Optimizer] Error:', error)
      toast.error(t('input.optimizationFailed'), {
        description: `${t('input.optimizationFailedDescription')} ${error instanceof Error ? error.message : String(error)}`
      })
    } finally {
      setIsOptimizing(false)
    }
  }, [text, isOptimizing, currentLanguage, t])

  const handleSelectOption = React.useCallback(
    (content: string) => {
      setText(content)
      setOptimizationOptions([])
      setOptimizingText('')
      setSelectedOptionIndex(0)
      setShowOptimizationDialog(false)
      requestAnimationFrame(() => {
        focusInputAtEnd()
      })
    },
    [focusInputAtEnd, setText]
  )

  const handleCancelOptimization = React.useCallback(() => {
    setOptimizationOptions([])
    setOptimizingText('')
    setSelectedOptionIndex(0)
    setShowOptimizationDialog(false)
  }, [])

  return {
    isOptimizing,
    optimizationOptions,
    showOptimizationDialog,
    setShowOptimizationDialog,
    selectedOptionIndex,
    setSelectedOptionIndex,
    contentScrollRef,
    handleOptimizePrompt,
    handleSelectOption,
    handleCancelOptimization
  }
}

export function PromptOptimizationDialog({
  open,
  onOpenChange,
  options,
  selectedOptionIndex,
  onSelectOptionIndex,
  contentScrollRef,
  onCancel,
  onConfirm
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  options: PromptOptimizationOption[]
  selectedOptionIndex: number
  onSelectOptionIndex: (index: number) => void
  contentScrollRef: React.RefObject<HTMLDivElement | null>
  onCancel: () => void
  onConfirm: (content: string) => void
}): React.JSX.Element {
  const { t } = useTranslation('chat')

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-7xl max-h-[90vh] overflow-hidden flex flex-col gap-4">
        <DialogHeader className="space-y-2">
          <DialogTitle className="text-xl flex items-center gap-2">
            <Wand2 className="size-5 text-primary" />
            {t('input.optimizationResults', { defaultValue: 'Optimized Prompt Options' })}
          </DialogTitle>
          <DialogDescription className="text-sm">
            {t('input.optimizationResultsDesc', {
              defaultValue: 'Select one of the optimized versions below to use in your prompt.'
            })}
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 flex flex-col overflow-hidden gap-4">
          <div className="flex gap-2 border-b border-border pb-2">
            {options.map((option, idx) => (
              <button
                key={idx}
                type="button"
                className={`flex-1 px-4 py-3 rounded-t-lg border-2 border-b-0 transition-all ${
                  selectedOptionIndex === idx
                    ? 'border-primary bg-primary/5 -mb-[2px] border-b-2 border-b-background'
                    : 'border-transparent hover:bg-muted/30'
                }`}
                onClick={() => {
                  onSelectOptionIndex(idx)
                  if (contentScrollRef.current) {
                    contentScrollRef.current.scrollTop = 0
                  }
                }}
              >
                <div className="flex items-center justify-center gap-2">
                  <span
                    className={`inline-flex items-center justify-center size-6 rounded-full text-xs font-bold ${
                      selectedOptionIndex === idx
                        ? 'bg-primary text-primary-foreground'
                        : 'bg-muted text-muted-foreground'
                    }`}
                  >
                    {idx + 1}
                  </span>
                  <div className="text-left">
                    <p className="text-sm font-semibold text-foreground">{option.title}</p>
                    <p className="text-xs text-muted-foreground truncate max-w-[200px]">
                      {option.focus}
                    </p>
                  </div>
                </div>
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-hidden rounded-lg border border-border bg-background">
            <div ref={contentScrollRef} className="h-full overflow-y-auto px-6 py-4">
              <div className="prose prose-sm dark:prose-invert max-w-none">
                <div className="text-sm text-foreground/90 whitespace-pre-wrap leading-relaxed font-sans">
                  {options[selectedOptionIndex]?.content}
                </div>
              </div>
            </div>
          </div>
        </div>

        <DialogFooter className="flex items-center justify-between">
          <Button variant="outline" onClick={onCancel}>
            {t('action.cancel', { ns: 'common' })}
          </Button>
          <Button onClick={() => onConfirm(options[selectedOptionIndex]?.content)}>
            {t('input.useThisOption', { defaultValue: 'Use This' })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
