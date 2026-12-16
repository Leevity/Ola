import { Loader2 } from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@renderer/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@renderer/components/ui/dialog'
import {
  createMarkdownComponents,
  MARKDOWN_REHYPE_PLUGINS,
  MARKDOWN_REMARK_PLUGINS
} from '@renderer/lib/preview/viewers/markdown-components'

export interface AvailableUpdateInfo {
  currentVersion: string
  newVersion: string
  releaseNotes: string
}

interface AppUpdateDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  availableUpdate: AvailableUpdateInfo | null
  downloadedUpdateVersion: string | null
  downloadedUpdateChecksum: string | null
  updateDownloadPending: boolean
  updateDownloadProgress: number | null
  updateDownloadBytes: { transferred: number; total: number }
  installingUpdate: boolean
  onUpdateNow: () => void
  onInstallDownloadedUpdate: () => void
}

export function AppUpdateDialog({
  open,
  onOpenChange,
  availableUpdate,
  downloadedUpdateVersion,
  downloadedUpdateChecksum,
  updateDownloadPending,
  updateDownloadProgress,
  updateDownloadBytes,
  installingUpdate,
  onUpdateNow,
  onInstallDownloadedUpdate
}: AppUpdateDialogProps): React.JSX.Element {
  const { t } = useTranslation('common')

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="gap-0 overflow-hidden p-0 sm:max-w-2xl">
        <DialogHeader className="border-b px-6 py-5 pr-12">
          <DialogTitle>
            {downloadedUpdateVersion
              ? t('app.update.readyTitle', { version: downloadedUpdateVersion })
              : t('app.update.availableTitle', { version: availableUpdate?.newVersion ?? '' })}
          </DialogTitle>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>
              {t('app.update.currentVersion', {
                version: availableUpdate?.currentVersion ?? '-'
              })}
            </span>
            <span>→</span>
            <span>
              {t('app.update.latestVersion', {
                version: downloadedUpdateVersion ?? availableUpdate?.newVersion ?? '-'
              })}
            </span>
          </div>
        </DialogHeader>

        <div className="max-h-[min(60vh,36rem)] overflow-y-auto px-6 py-4">
          <div className="mb-3 text-xs font-medium text-muted-foreground">
            {t('app.update.releaseNotes')}
          </div>
          {availableUpdate?.releaseNotes ? (
            <div className="prose prose-sm dark:prose-invert max-w-none">
              <ReactMarkdown
                remarkPlugins={MARKDOWN_REMARK_PLUGINS}
                rehypePlugins={MARKDOWN_REHYPE_PLUGINS}
                components={createMarkdownComponents()}
              >
                {availableUpdate.releaseNotes}
              </ReactMarkdown>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{t('app.update.noReleaseNotes')}</p>
          )}
          {downloadedUpdateChecksum && (
            <div className="mt-4 rounded-md border bg-muted/40 px-3 py-2 text-xs">
              <div className="font-medium text-foreground">{t('app.update.checksumVerified')}</div>
              <div className="mt-1 break-all font-mono text-muted-foreground">
                SHA-512 {downloadedUpdateChecksum}
              </div>
            </div>
          )}
        </div>

        <DialogFooter className="border-t px-6 py-4 sm:justify-between">
          <div className="text-xs text-muted-foreground">
            {updateDownloadPending
              ? typeof updateDownloadProgress === 'number'
                ? t('app.update.downloadingProgress', {
                    progress: Math.round(updateDownloadProgress),
                    transferred: (updateDownloadBytes.transferred / 1024 / 1024).toFixed(1),
                    total: (updateDownloadBytes.total / 1024 / 1024).toFixed(1)
                  })
                : t('app.update.downloading')
              : downloadedUpdateVersion
                ? t('app.update.readyDescription')
                : t('app.update.availableDescription')}
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <Button
              variant="outline"
              onClick={() => {
                if (downloadedUpdateVersion) {
                  toast.info(t('app.update.delayed'))
                }
                onOpenChange(false)
              }}
              disabled={installingUpdate}
            >
              {downloadedUpdateVersion
                ? t('app.update.actions.updateLater')
                : t('app.update.actions.remindLater')}
            </Button>
            <Button
              onClick={() =>
                downloadedUpdateVersion ? onInstallDownloadedUpdate() : onUpdateNow()
              }
              disabled={updateDownloadPending || installingUpdate}
            >
              {(updateDownloadPending || installingUpdate) && (
                <Loader2 className="mr-2 size-4 animate-spin" />
              )}
              {downloadedUpdateVersion
                ? installingUpdate
                  ? t('app.update.installing')
                  : t('app.update.actions.restartAndInstall')
                : updateDownloadPending
                  ? typeof updateDownloadProgress === 'number'
                    ? t('app.update.downloadingProgress', {
                        progress: Math.round(updateDownloadProgress),
                        transferred: (updateDownloadBytes.transferred / 1024 / 1024).toFixed(1),
                        total: (updateDownloadBytes.total / 1024 / 1024).toFixed(1)
                      })
                    : t('app.update.downloading')
                  : t('app.update.actions.updateNow')}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
