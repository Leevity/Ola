import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { RunTraceRecordView } from './RunTracePanel'

const LazyRunTracePanel = lazy(() => import('./RunTracePanel'))

export default function RunTraceDiagnosticsSection(): React.JSX.Element {
  const { t } = useTranslation('settings')
  const [open, setOpen] = useState(false)
  const [runs, setRuns] = useState<RunTraceRecordView[]>([])

  const refresh = useCallback(() => {
    void window.ola?.runTrace
      ?.list({ limit: 50 })
      .then((items) => setRuns((items ?? []) as RunTraceRecordView[]))
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    if (open) refresh()
  }, [open, refresh])

  return (
    <section className="rounded-xl border border-border/60 bg-muted/15 p-4">
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-sm font-medium">
            {t('runTrace.title', { defaultValue: 'Run Trace Diagnostics' })}
          </p>
          <p className="text-xs text-muted-foreground">
            {t('runTrace.sectionDesc', {
              defaultValue:
                'Inspect redacted runtime turn and remote RPC spans linked by runId/requestId.'
            })}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setOpen((prev) => !prev)}
          className="rounded border px-2.5 py-1 text-xs"
        >
          {open
            ? t('runTrace.hide', { defaultValue: 'Hide' })
            : t('runTrace.open', { defaultValue: 'Open' })}
        </button>
      </div>
      {open && (
        <div className="mt-3">
          <Suspense
            fallback={
              <div className="p-4 text-xs opacity-60">
                {t('runTrace.loading', { defaultValue: 'Loading traces...' })}
              </div>
            }
          >
            <LazyRunTracePanel
              runs={runs}
              onRefresh={refresh}
              onExportJson={(runId) => {
                void window.ola?.runTrace
                  ?.export(runId ? { runId } : {})
                  .then((res) => {
                    if (res?.json && navigator.clipboard) {
                      void navigator.clipboard.writeText(res.json)
                    }
                  })
                  .catch(() => undefined)
              }}
              onClear={() => {
                void window.ola?.runTrace
                  ?.clear()
                  .then(() => setRuns([]))
                  .catch(() => undefined)
              }}
            />
          </Suspense>
        </div>
      )}
    </section>
  )
}
