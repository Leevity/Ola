import { ArrowLeft, Settings, Sparkles, Workflow } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Badge } from '@renderer/components/ui/badge'
import { Button } from '@renderer/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'

export interface DrawStudioHeaderProps {
  pageMode: 'generate' | 'graph'
  imageModelCount: number
  onPageModeChange: (mode: 'generate' | 'graph') => void
  onClose: () => void
  onOpenSettings: () => void
}

export function DrawStudioHeader({
  pageMode,
  imageModelCount,
  onPageModeChange,
  onClose,
  onOpenSettings
}: DrawStudioHeaderProps): React.JSX.Element {
  const { t } = useTranslation('layout')

  return (
    <div className="flex items-center gap-3 border-b px-4 py-2.5 shrink-0">
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={onClose}
            className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            aria-label={t('drawPage.back')}
          >
            <ArrowLeft className="size-4" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="right">{t('drawPage.back')}</TooltipContent>
      </Tooltip>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <h1 className="truncate text-sm font-semibold">{t('drawPage.title')}</h1>
          <Badge variant="secondary" className="shrink-0 text-[10px]">
            {t('drawPage.modelsLoaded', { count: imageModelCount })}
          </Badge>
        </div>
        <p className="truncate text-xs text-muted-foreground">{t('drawPage.subtitle')}</p>
      </div>

      <div className="flex items-center rounded-lg border bg-muted/30 p-0.5">
        <Button
          variant={pageMode === 'generate' ? 'secondary' : 'ghost'}
          size="sm"
          className="h-7 gap-1.5 px-2.5 text-xs"
          onClick={() => onPageModeChange('generate')}
        >
          <Sparkles className="size-3.5" />
          {t('drawPage.studio.singleGenerate')}
        </Button>
        <Button
          variant={pageMode === 'graph' ? 'secondary' : 'ghost'}
          size="sm"
          className="h-7 gap-1.5 px-2.5 text-xs"
          onClick={() => onPageModeChange('graph')}
        >
          <Workflow className="size-3.5" />
          {t('drawPage.graph.open')}
        </Button>
      </div>

      <Button variant="outline" size="sm" className="h-8 gap-1.5 text-xs" onClick={onOpenSettings}>
        <Settings className="size-3.5" />
        {t('drawPage.openProviderSettings')}
      </Button>
    </div>
  )
}
