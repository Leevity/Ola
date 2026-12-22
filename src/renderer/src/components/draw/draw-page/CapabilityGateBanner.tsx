import { Settings, Sparkles, Video, Wand2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@renderer/components/ui/button'
import { cn } from '@renderer/lib/utils'
import { useSettingsStore } from '@renderer/stores/settings-store'
import { useUIStore } from '@renderer/stores/ui-store'

export type CapabilityGateKind = 'video' | 'advancedDraw' | 'imageModel' | 'videoModel'

export interface CapabilityGateBannerProps {
  kind: CapabilityGateKind
  compact?: boolean
  className?: string
  onEnabled?: () => void
}

export function CapabilityGateBanner({
  kind,
  compact = false,
  className,
  onEnabled
}: CapabilityGateBannerProps): React.JSX.Element {
  const { t } = useTranslation('layout')
  const openSettingsPage = useUIStore((state) => state.openSettingsPage)

  const handleAction = (): void => {
    if (kind === 'video') {
      useSettingsStore.getState().updateSettings({ videoGenerationEnabled: true })
      onEnabled?.()
      return
    }
    if (kind === 'advancedDraw') {
      useSettingsStore.getState().updateSettings({ advancedDrawEnabled: true })
      onEnabled?.()
      return
    }
    openSettingsPage('provider')
  }

  const icon =
    kind === 'video' || kind === 'videoModel' ? (
      <Video className="size-4 shrink-0 text-primary" />
    ) : kind === 'advancedDraw' ? (
      <Wand2 className="size-4 shrink-0 text-primary" />
    ) : (
      <Sparkles className="size-4 shrink-0 text-primary" />
    )

  const titleKey =
    kind === 'video'
      ? 'drawPage.gate.videoDisabledTitle'
      : kind === 'advancedDraw'
        ? 'drawPage.gate.advancedDrawDisabledTitle'
        : kind === 'videoModel'
          ? 'drawPage.gate.videoModelMissingTitle'
          : 'drawPage.gate.imageModelMissingTitle'

  const descKey =
    kind === 'video'
      ? 'drawPage.gate.videoDisabledDesc'
      : kind === 'advancedDraw'
        ? 'drawPage.gate.advancedDrawDisabledDesc'
        : kind === 'videoModel'
          ? 'drawPage.gate.videoModelMissingDesc'
          : 'drawPage.gate.imageModelMissingDesc'

  const actionKey =
    kind === 'video' || kind === 'advancedDraw'
      ? 'drawPage.gate.enableNow'
      : 'drawPage.gate.configureModel'

  if (compact) {
    return (
      <div
        className={cn(
          'flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/25 bg-primary/5 px-3 py-2 text-xs',
          className
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {icon}
          <div className="min-w-0">
            <p className="font-medium text-foreground">{t(titleKey)}</p>
            <p className="text-[11px] text-muted-foreground">{t(descKey)}</p>
          </div>
        </div>
        <Button
          size="sm"
          variant="default"
          className="h-7 shrink-0 gap-1.5 text-xs"
          onClick={handleAction}
        >
          {kind === 'imageModel' || kind === 'videoModel' ? (
            <Settings className="size-3.5" />
          ) : (
            <Sparkles className="size-3.5" />
          )}
          {t(actionKey)}
        </Button>
      </div>
    )
  }

  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center rounded-2xl border border-dashed border-primary/30 bg-primary/5 p-5 text-center',
        className
      )}
    >
      <div className="flex size-10 items-center justify-center rounded-xl bg-primary/10">
        {icon}
      </div>
      <h3 className="mt-3 text-sm font-semibold text-foreground">{t(titleKey)}</h3>
      <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-muted-foreground">{t(descKey)}</p>
      <Button size="sm" className="mt-4 gap-1.5" onClick={handleAction}>
        {kind === 'imageModel' || kind === 'videoModel' ? (
          <Settings className="size-3.5" />
        ) : (
          <Sparkles className="size-3.5" />
        )}
        {t(actionKey)}
      </Button>
    </div>
  )
}
