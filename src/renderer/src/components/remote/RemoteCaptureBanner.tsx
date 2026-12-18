import { useTranslation } from 'react-i18next'
import { Button } from '@renderer/components/ui/button'
import { useRemoteCaptureStore } from '@renderer/stores/remote-capture-store'

export function RemoteCaptureBanner({
  onStopScreenSharing,
  embedded = false
}: {
  onStopScreenSharing: () => Promise<void>
  embedded?: boolean
}): React.JSX.Element {
  const { t } = useTranslation('layout')
  const captureStatus = useRemoteCaptureStore((state) => state.status)
  const startCapture = useRemoteCaptureStore((state) => state.startProbe)
  const captureError = useRemoteCaptureStore((state) => state.error)
  const permissionBlocked = useRemoteCaptureStore((state) => state.permissionBlocked)
  const accessibilityGranted = useRemoteCaptureStore((state) => state.accessibilityGranted)
  const openPrivacySettings = useRemoteCaptureStore((state) => state.openPrivacySettings)

  const statusDotClass =
    captureStatus === 'capturing'
      ? 'bg-emerald-500'
      : captureStatus === 'requesting'
        ? 'animate-pulse bg-amber-500'
        : 'bg-muted-foreground/40'

  return (
    <div className={embedded ? 'mt-3 space-y-2.5 border-t pt-3' : 'space-y-2.5'}>
      <div
        className={
          embedded
            ? 'flex flex-wrap items-center gap-2'
            : 'flex flex-wrap items-center gap-2 rounded-lg border p-3'
        }
      >
        <span className={`size-2 shrink-0 rounded-full ${statusDotClass}`} />
        <span className="min-w-0 flex-1 text-xs text-muted-foreground">
          {t('remote.screenSharingStatus', {
            status:
              captureStatus === 'capturing'
                ? t('remote.screenSharingEnabled')
                : captureStatus === 'requesting'
                  ? t('remote.screenSharingRequesting')
                  : t('remote.screenSharingDisabled')
          })}
        </span>
        <Button
          size="sm"
          variant="outline"
          disabled={captureStatus === 'requesting'}
          onClick={() =>
            void (captureStatus === 'capturing' ? onStopScreenSharing() : startCapture())
          }
        >
          {captureStatus === 'capturing'
            ? t('remote.stopScreenSharing')
            : t('remote.startScreenSharing')}
        </Button>
      </div>
      {captureError && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3">
          <p className="min-w-0 flex-1 text-xs text-destructive">{captureError}</p>
          {permissionBlocked === 'screen' ? (
            <Button size="sm" variant="outline" onClick={() => void openPrivacySettings('screen')}>
              {t('remotePermissions.openScreenSettings', {
                ns: 'common',
                defaultValue: 'Open Screen Recording Settings'
              })}
            </Button>
          ) : null}
        </div>
      )}
      {captureStatus === 'capturing' && !accessibilityGranted && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3">
          <p className="min-w-0 flex-1 text-xs text-amber-800 dark:text-amber-200">
            {t('remotePermissions.accessibilityHint', {
              ns: 'common',
              defaultValue:
                'Accessibility permission is disabled. Remote viewers can view the screen, but mouse and keyboard control require Accessibility permission.'
            })}
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void openPrivacySettings('accessibility')}
          >
            {t('remotePermissions.openAccessibilitySettings', {
              ns: 'common',
              defaultValue: 'Open Accessibility Settings'
            })}
          </Button>
        </div>
      )}
    </div>
  )
}
