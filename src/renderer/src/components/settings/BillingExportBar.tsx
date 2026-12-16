import { useMemo, useState } from 'react'
import { Download, FileSpreadsheet, FileText, FolderOpen, Loader2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import { IPC } from '@renderer/lib/ipc/channels'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { useWorkspaceStore } from '@renderer/stores/workspace-store'
import type { BillingStatement } from '../../../../shared/billing/usage-export-types'

interface BillingExportResult {
  canceled?: boolean
  filePath?: string
}

function formatDateInput(date: Date): string {
  return date.toISOString().slice(0, 10)
}

function defaultRange(days: number): { from: string; to: string } {
  const end = new Date()
  const start = new Date(end)
  start.setUTCDate(start.getUTCDate() - (days - 1))
  return { from: formatDateInput(start), to: formatDateInput(end) }
}

function monthRange(offsetMonths: 0 | -1): { from: string; to: string } {
  const now = new Date()
  const year = now.getUTCFullYear()
  const month = now.getUTCMonth() + offsetMonths
  const firstDay = new Date(Date.UTC(year, month, 1))
  const lastDay = offsetMonths === 0 ? now : new Date(Date.UTC(year, month + 1, 0))
  return { from: formatDateInput(firstDay), to: formatDateInput(lastDay) }
}

export function BillingExportBar(): React.JSX.Element {
  const { t } = useTranslation()
  const activeWorkspaceId = useWorkspaceStore((state) => state.activeWorkspaceId)
  const [range, setRange] = useState(() => defaultRange(30))
  const [busyAction, setBusyAction] = useState<'preview' | 'csv' | 'html' | null>(null)
  const [statement, setStatement] = useState<BillingStatement | null>(null)

  const topProjects = useMemo(() => {
    if (!statement) return []
    const nameByProjectId = new Map<string, string>()
    for (const item of statement.items) {
      if (!nameByProjectId.has(item.projectId)) {
        nameByProjectId.set(item.projectId, item.projectName)
      }
    }
    return Object.entries(statement.byProject)
      .map(([projectId, metrics]) => ({
        projectId,
        projectName: nameByProjectId.get(projectId) ?? projectId,
        ...metrics
      }))
      .sort((a, b) => b.costUsd - a.costUsd)
      .slice(0, 6)
  }, [statement])

  const topModels = useMemo(() => {
    if (!statement) return []
    const nameByModelId = new Map<string, string>()
    for (const item of statement.items) {
      if (!nameByModelId.has(item.modelId)) {
        nameByModelId.set(item.modelId, item.modelName)
      }
    }
    return Object.entries(statement.byModel)
      .map(([modelId, metrics]) => ({
        modelId,
        modelName: nameByModelId.get(modelId) ?? modelId,
        ...metrics
      }))
      .sort((a, b) => b.costUsd - a.costUsd)
      .slice(0, 6)
  }, [statement])

  const handlePreview = async (): Promise<void> => {
    setBusyAction('preview')
    try {
      const result = await ipcClient.invokeMessagePack<BillingStatement>(IPC.BILLING_PREVIEW, {
        from: range.from,
        to: range.to,
        workspaceId: activeWorkspaceId
      })
      setStatement(result)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setBusyAction(null)
    }
  }

  const handleExport = async (format: 'csv' | 'html'): Promise<void> => {
    setBusyAction(format)
    try {
      const channel = format === 'csv' ? IPC.BILLING_EXPORT_CSV : IPC.BILLING_EXPORT_HTML
      const result = await ipcClient.invokeMessagePack<BillingExportResult>(channel, {
        from: range.from,
        to: range.to,
        workspaceId: activeWorkspaceId
      })
      if (!result.canceled && result.filePath) {
        const exportedPath = result.filePath
        toast.success(
          t('billing.exported', {
            path: exportedPath,
            defaultValue: 'Saved billing report to {{path}}'
          }),
          {
            action: {
              label: t('billing.showInFolder', { defaultValue: 'Show in folder' }),
              onClick: () => {
                void ipcClient.invoke(IPC.SHELL_SHOW_ITEM_IN_FOLDER, exportedPath)
              }
            }
          }
        )
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setBusyAction(null)
    }
  }

  const busy = busyAction !== null

  return (
    <section className="mb-6 rounded-xl border bg-card p-4 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <Download className="size-4 text-muted-foreground" />
          <span>{t('billing.title', { defaultValue: 'Billing Export' })}</span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 px-2.5 text-xs"
            disabled={busy}
            onClick={() => setRange(defaultRange(7))}
          >
            {t('billing.last7Days', { defaultValue: '7d' })}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 px-2.5 text-xs"
            disabled={busy}
            onClick={() => setRange(defaultRange(30))}
          >
            {t('billing.last30Days', { defaultValue: '30d' })}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 px-2.5 text-xs"
            disabled={busy}
            onClick={() => setRange(monthRange(0))}
          >
            {t('billing.thisMonth', { defaultValue: 'This month' })}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 px-2.5 text-xs"
            disabled={busy}
            onClick={() => setRange(monthRange(-1))}
          >
            {t('billing.lastMonth', { defaultValue: 'Last month' })}
          </Button>
          <Input
            type="date"
            aria-label={t('billing.from', { defaultValue: 'From' })}
            value={range.from}
            onChange={(event) => setRange((prev) => ({ ...prev, from: event.target.value }))}
            className="h-8 w-[138px] text-xs"
          />
          <span className="text-xs text-muted-foreground">–</span>
          <Input
            type="date"
            aria-label={t('billing.to', { defaultValue: 'To' })}
            value={range.to}
            onChange={(event) => setRange((prev) => ({ ...prev, to: event.target.value }))}
            className="h-8 w-[138px] text-xs"
          />

          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 text-xs"
            disabled={busy}
            onClick={() => void handlePreview()}
          >
            {busyAction === 'preview' ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : null}
            {t('billing.preview', { defaultValue: 'Preview' })}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 text-xs"
            disabled={busy}
            onClick={() => void handleExport('csv')}
          >
            {busyAction === 'csv' ? (
              <Loader2 className="mr-1.5 size-3.5 animate-spin" />
            ) : (
              <FileSpreadsheet className="mr-1.5 size-3.5" />
            )}
            {t('billing.exportCsv', { defaultValue: 'Export CSV' })}
          </Button>
          <Button
            type="button"
            size="sm"
            className="h-8 text-xs"
            disabled={busy}
            onClick={() => void handleExport('html')}
          >
            {busyAction === 'html' ? (
              <Loader2 className="mr-1.5 size-3.5 animate-spin" />
            ) : (
              <FileText className="mr-1.5 size-3.5" />
            )}
            {t('billing.exportHtml', { defaultValue: 'Export HTML' })}
          </Button>
        </div>
      </div>

      {statement ? (
        <div className="mt-3 space-y-3 border-t pt-3">
          <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
            <span>
              {t('billing.summary', {
                cost: `$${statement.totalCostUsd.toFixed(4)}`,
                requests: statement.totalRequests,
                projects: Object.keys(statement.byProject).length,
                defaultValue: 'Total {{cost}} across {{requests}} requests ({{projects}} projects)'
              })}
            </span>
            {statement.unpricedRequests > 0 ? (
              <span className="rounded bg-amber-500/10 px-1.5 py-0.5 text-amber-600 dark:text-amber-400">
                {t('billing.unpriced', {
                  count: statement.unpricedRequests,
                  defaultValue: '{{count}} unpriced'
                })}
              </span>
            ) : null}
          </div>

          {topProjects.length > 0 || topModels.length > 0 ? (
            <div className="grid gap-3 md:grid-cols-2">
              <div className="rounded-lg border bg-muted/20 p-2.5">
                <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  <FolderOpen className="size-3.5" />
                  <span>{t('billing.byProject', { defaultValue: 'By Project' })}</span>
                </div>
                <div className="space-y-1 text-xs">
                  {topProjects.map((entry) => (
                    <div key={entry.projectId} className="flex items-center justify-between gap-2">
                      <span className="truncate">{entry.projectName}</span>
                      <span className="shrink-0 font-mono text-muted-foreground">
                        ${entry.costUsd.toFixed(4)} · {entry.requests}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="rounded-lg border bg-muted/20 p-2.5">
                <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  {t('billing.byModel', { defaultValue: 'By Model' })}
                </div>
                <div className="space-y-1 text-xs">
                  {topModels.map((entry) => (
                    <div key={entry.modelId} className="flex items-center justify-between gap-2">
                      <span className="truncate">{entry.modelName}</span>
                      <span className="shrink-0 font-mono text-muted-foreground">
                        ${entry.costUsd.toFixed(4)} · {entry.requests}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
