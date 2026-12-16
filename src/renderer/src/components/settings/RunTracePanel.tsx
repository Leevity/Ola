import * as React from 'react'
import { useTranslation } from 'react-i18next'

export interface RunTraceSpanView {
  spanId: string
  runId: string
  requestId?: string
  kind: 'turn' | 'llm' | 'tool' | 'approval' | 'remote_rpc'
  name: string
  status: 'running' | 'ok' | 'error' | 'cancelled'
  startedAt: string
  endedAt?: string
  durationMs?: number
  metadata?: Record<string, string | number | boolean>
}

export interface RunTraceRecordView {
  runId: string
  sessionId?: string
  requestId?: string
  status: 'running' | 'ok' | 'error' | 'cancelled'
  startedAt: string
  endedAt?: string
  durationMs?: number
  spans: RunTraceSpanView[]
}

export interface RunTracePanelProps {
  runs: RunTraceRecordView[]
  onRefresh?: () => void
  onExportJson?: (runId?: string) => void
  onClear?: () => void
}

/**
 * A18 — Lazy-loaded Run Trace diagnostic viewer panel.
 * Designed to be mounted via React.lazy(() => import('./RunTracePanel')) so it
 * adds zero bytes to the first-paint renderer bundle.
 */
export const RunTracePanel: React.FC<RunTracePanelProps> = ({
  runs,
  onRefresh,
  onExportJson,
  onClear
}) => {
  const { t } = useTranslation('settings')
  const [selectedRunId, setSelectedRunId] = React.useState<string | null>(runs[0]?.runId ?? null)
  const selected = runs.find((r) => r.runId === selectedRunId) ?? runs[0] ?? null

  return (
    <div className="flex flex-col gap-3 p-4 text-sm">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="font-semibold text-base">
            {t('runTrace.title', { defaultValue: 'Run Trace Diagnostics' })}
          </h3>
          <p className="text-xs opacity-70">
            {t('runTrace.panelDesc', {
              defaultValue: 'Redacted Runtime execution timeline linked by runId and requestId.'
            })}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              className="px-2.5 py-1 rounded border text-xs"
            >
              {t('runTrace.refresh', { defaultValue: 'Refresh' })}
            </button>
          )}
          {onExportJson && (
            <button
              type="button"
              onClick={() => onExportJson(selected?.runId)}
              className="px-2.5 py-1 rounded border text-xs"
            >
              {t('runTrace.exportJson', { defaultValue: 'Export JSON' })}
            </button>
          )}
          {onClear && (
            <button type="button" onClick={onClear} className="px-2.5 py-1 rounded border text-xs">
              {t('runTrace.clear', { defaultValue: 'Clear' })}
            </button>
          )}
        </div>
      </div>

      {runs.length === 0 ? (
        <div className="p-6 text-center opacity-60 border rounded">
          {t('runTrace.empty', { defaultValue: 'No run traces recorded in this session yet.' })}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="border rounded divide-y max-h-96 overflow-y-auto">
            {runs.map((run) => (
              <button
                key={run.runId}
                type="button"
                onClick={() => setSelectedRunId(run.runId)}
                className={`w-full text-left px-3 py-2 flex flex-col gap-0.5 ${
                  selected?.runId === run.runId ? 'bg-black/10 dark:bg-white/10' : ''
                }`}
              >
                <div className="flex items-center justify-between font-mono text-xs">
                  <span className="truncate">{run.runId}</span>
                  <span>{run.status}</span>
                </div>
                <div className="text-[11px] opacity-70">
                  {t('runTrace.spansSummary', {
                    count: run.spans.length,
                    duration: run.durationMs ?? 0,
                    defaultValue: '{{count}} spans • {{duration}}ms'
                  })}
                  {run.requestId ? ` • req:${run.requestId}` : ''}
                </div>
              </button>
            ))}
          </div>

          <div className="md:col-span-2 border rounded p-3 max-h-96 overflow-y-auto">
            {selected ? (
              <div className="flex flex-col gap-2">
                <div className="text-xs font-mono opacity-80">
                  {t('runTrace.runHeader', {
                    runId: selected.runId,
                    status: selected.status,
                    duration: selected.durationMs ?? 0,
                    defaultValue: 'Run {{runId}} ({{status}}) — {{duration}}ms'
                  })}
                </div>
                {selected.spans.map((span) => (
                  <div key={span.spanId} className="border rounded px-2.5 py-1.5 text-xs">
                    <div className="flex items-center justify-between font-mono">
                      <span>
                        [{span.kind}] {span.name}
                      </span>
                      <span>
                        {span.status} • {span.durationMs ?? 0}ms
                      </span>
                    </div>
                    {span.metadata && (
                      <div className="mt-1 text-[11px] opacity-75 font-mono break-all">
                        {JSON.stringify(span.metadata)}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  )
}

export default RunTracePanel
