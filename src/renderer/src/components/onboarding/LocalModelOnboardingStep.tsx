import { useEffect } from 'react'
import { Cpu, Download, HardDrive, Loader2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@renderer/components/ui/button'
import { useOlaAIButlerStore } from '@renderer/stores/ola-ai-butler-store'

export function LocalModelOnboardingStep(): React.JSX.Element {
  const { t } = useTranslation('common')
  const hardware = useOlaAIButlerStore((s) => s.hardware)
  const downloadProgress = useOlaAIButlerStore((s) => s.downloadProgress)
  const initListeners = useOlaAIButlerStore((s) => s.initListeners)
  const refreshAll = useOlaAIButlerStore((s) => s.refreshAll)
  const downloadModel = useOlaAIButlerStore((s) => s.downloadModel)
  const cancelDownload = useOlaAIButlerStore((s) => s.cancelDownload)

  useEffect(() => {
    initListeners()
    void refreshAll()
  }, [initListeners, refreshAll])

  const isDownloading =
    downloadProgress?.phase === 'queued' ||
    downloadProgress?.phase === 'downloading' ||
    downloadProgress?.phase === 'verifying' ||
    downloadProgress?.phase === 'installing'

  return (
    <div className="space-y-5">
      <div className="flex size-12 items-center justify-center rounded-lg border bg-background shadow-sm">
        <Cpu className="size-6 text-primary" />
      </div>
      <div className="space-y-2">
        <h1 className="text-3xl font-semibold">
          {t('onboarding.localModel.title', { defaultValue: 'Set up Ola-AI local model' })}
        </h1>
        <p className="text-sm text-muted-foreground">
          {t('onboarding.localModel.subtitle', {
            defaultValue:
              'Run Ola-AI privately on your device for fast diagnostics and routing. You can finish setup later anytime.'
          })}
        </p>
      </div>

      <div className="rounded-xl border bg-muted/25 p-4 text-sm">
        {hardware ? (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <Cpu className="size-3.5" />
                {t('onboarding.localModel.ram', { defaultValue: 'RAM' })}: {hardware.totalRamGB} GB
              </span>
              <span className="inline-flex items-center gap-1.5">
                <HardDrive className="size-3.5" />
                {t('onboarding.localModel.disk', { defaultValue: 'Free Disk' })}:{' '}
                {hardware.availableDiskGB} GB
              </span>
            </div>
            <div className="font-medium text-foreground">
              {t('onboarding.localModel.recommended', {
                defaultValue: 'Recommended tier: {{tier}} ({{modelId}})',
                tier: hardware.recommendedTier.toUpperCase(),
                modelId: hardware.recommendedModelId
              })}
            </div>
            <p className="text-xs text-muted-foreground">{hardware.reason}</p>

            {isDownloading && downloadProgress ? (
              <div className="mt-3 space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span>
                    {t('onboarding.localModel.downloadingBackground', {
                      defaultValue: 'Downloading in background ({{percent}}%)',
                      percent: downloadProgress.percent
                    })}
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 px-2 text-xs"
                    onClick={() => void cancelDownload()}
                  >
                    {t('onboarding.localModel.cancel', { defaultValue: 'Cancel' })}
                  </Button>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full bg-primary transition-all"
                    style={{ width: `${downloadProgress.percent}%` }}
                  />
                </div>
              </div>
            ) : (
              <div className="pt-2">
                <Button
                  type="button"
                  onClick={() => void downloadModel(hardware.recommendedModelId)}
                >
                  <Download className="mr-1.5 size-4" />
                  {t('onboarding.localModel.installRecommended', {
                    defaultValue: 'Install recommended model'
                  })}
                </Button>
              </div>
            )}
          </div>
        ) : (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            {t('onboarding.localModel.probing', { defaultValue: 'Detecting hardware…' })}
          </div>
        )}
      </div>

      <p className="text-xs text-muted-foreground">
        {t('onboarding.localModel.backgroundHint', {
          defaultValue:
            'Downloads continue in the background so you can proceed into Ola immediately.'
        })}
      </p>
    </div>
  )
}
