import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, ArrowRightLeft, Check, Loader2, RefreshCw, Search } from 'lucide-react'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@renderer/components/ui/dialog'
import type { AIModelConfig, AIProvider } from '@renderer/lib/api/types'
import type { ManagedModelConfig } from '@renderer/stores/provider-store'
import { fetchModelsFromProvider } from './provider-helpers'
import {
  applySelectedImportModels,
  buildImportModelRows,
  extractSuggestedBaseUrlFromError,
  filterImportRows,
  initialImportSelection,
  toggleAllImportRows,
  toggleImportRow,
  type ImportModelRow
} from './import-models'

export function ImportModelsDialog({
  open,
  onOpenChange,
  provider,
  ensureAuth,
  resolveManagedModel,
  onSwitchBaseUrl,
  onApply
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  provider: AIProvider
  ensureAuth: () => Promise<AIProvider | null>
  resolveManagedModel: (modelId: string) => ManagedModelConfig | null
  onSwitchBaseUrl?: (nextBaseUrl: string) => void
  onApply: (models: AIModelConfig[]) => void
}): React.JSX.Element {
  const { t } = useTranslation('settings')
  const [rows, setRows] = useState<ImportModelRow[] | null>(null)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [query, setQuery] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!open) return
    let alive = true
    setRows(null)
    setError(null)
    setQuery('')

    void (async () => {
      try {
        const activeProvider = await ensureAuth()
        if (!alive) return
        if (!activeProvider) {
          setError(t('provider.noApiKey', { defaultValue: 'Please configure credentials first.' }))
          return
        }
        const fetched = await fetchModelsFromProvider(
          activeProvider.type,
          activeProvider.baseUrl,
          activeProvider.apiKey,
          activeProvider.builtinId,
          activeProvider.useSystemProxy,
          activeProvider.userAgent,
          activeProvider.oauth
        )
        if (!alive) return
        const nextRows = buildImportModelRows(fetched, activeProvider.models)
        setRows(nextRows)
        setSelected(initialImportSelection(nextRows))
      } catch (err) {
        if (!alive) return
        setError(err instanceof Error ? err.message : String(err))
      }
    })()

    return () => {
      alive = false
    }
    // Intentionally keyed on open, provider.id, and retry attempt so editing selection isn't reset
    // by background store updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, provider.id, attempt])

  const visibleRows = useMemo(() => filterImportRows(rows ?? [], query), [rows, query])
  const allVisibleChecked =
    visibleRows.length > 0 && visibleRows.every((row) => selected.has(row.key))
  const upstreamCount = useMemo(
    () => (rows ?? []).filter((row) => row.fromUpstream).length,
    [rows]
  )
  const localOnlyCount = (rows?.length ?? 0) - upstreamCount
  const suggestedBaseUrl = useMemo(
    () => (error ? extractSuggestedBaseUrlFromError(error) : null),
    [error]
  )

  const handleConfirm = (): void => {
    if (!rows) return
    const nextModels = applySelectedImportModels(rows, selected, resolveManagedModel)
    onApply(nextModels)
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="settings-dialog max-w-lg overflow-x-hidden">
        <DialogHeader>
          <DialogTitle>
            {t('provider.importModelsTitle', { defaultValue: '从服务商拉取模型列表' })}
          </DialogTitle>
          <DialogDescription>
            {rows === null
              ? t('provider.importModelsFetching', {
                  provider: provider.name,
                  defaultValue: '正在从 {{provider}} 拉取可用模型…'
                })
              : t('provider.importModelsHint', {
                  count: upstreamCount,
                  defaultValue:
                    '已从服务端获取 {{count}} 个模型。仅勾选需要的模型；取消勾选将从当前列表移除。'
                })}
          </DialogDescription>
        </DialogHeader>

        {error && (
          <div className="min-w-0 space-y-2.5 rounded-xl border border-destructive/35 bg-destructive/5 p-3 text-xs text-destructive">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <div className="max-h-36 min-w-0 flex-1 overflow-y-auto whitespace-pre-wrap break-all leading-relaxed">
                {error}
              </div>
            </div>
            {rows === null && (
              <div className="flex flex-wrap items-center justify-end gap-2 pt-0.5">
                {suggestedBaseUrl && onSwitchBaseUrl && (
                  <Button
                    type="button"
                    size="sm"
                    className="h-7 max-w-full gap-1.5 px-2.5 text-xs"
                    onClick={() => {
                      onSwitchBaseUrl(suggestedBaseUrl)
                      setAttempt((n) => n + 1)
                    }}
                  >
                    <ArrowRightLeft className="size-3 shrink-0" />
                    <span className="truncate">
                      {t('provider.switchBaseUrlAndRetry', {
                        url: suggestedBaseUrl,
                        defaultValue: '切换为 {{url}} 并重试'
                      })}
                    </span>
                  </Button>
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 shrink-0 gap-1 px-2.5 text-xs text-foreground"
                  onClick={() => setAttempt((n) => n + 1)}
                >
                  <RefreshCw className="size-3" />
                  {t('action.retry', { ns: 'common', defaultValue: '重试' })}
                </Button>
              </div>
            )}
          </div>
        )}

        {rows === null ? (
          !error && (
            <div className="flex flex-col items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
              <Loader2 className="size-5 animate-spin" />
              <span>
                {t('provider.importModelsLoading', { defaultValue: '正在获取模型列表…' })}
              </span>
            </div>
          )
        ) : (
          <div className="min-w-0 space-y-2.5">
            <div className="flex items-center gap-2">
              <div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t('provider.importModelsSearch', {
                    defaultValue: '搜索模型 ID 或名称…'
                  })}
                  className="h-8 pl-8 text-xs"
                />
              </div>
              <span className="shrink-0 text-xs text-muted-foreground">
                {t('provider.importModelsSelected', {
                  count: selected.size,
                  defaultValue: '已选 {{count}}'
                })}
              </span>
              <button
                type="button"
                onClick={() => setSelected((prev) => toggleAllImportRows(prev, visibleRows))}
                className="shrink-0 text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
              >
                {allVisibleChecked
                  ? t('provider.importModelsClearVisible', { defaultValue: '取消全选' })
                  : t('provider.importModelsSelectVisible', { defaultValue: '全选当前' })}
              </button>
            </div>

            {visibleRows.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-md border py-10 text-xs text-muted-foreground">
                {t('provider.noMatchResults', { defaultValue: '没有匹配的模型' })}
              </div>
            ) : (
              <ul className="max-h-[46vh] overflow-y-auto rounded-md border divide-y divide-border/60">
                {visibleRows.map((row) => {
                  const checked = selected.has(row.key)
                  const managed = resolveManagedModel(row.id)
                  const catalogProtocol = row.existingModel?.type ?? managed?.type
                  return (
                    <li key={row.key}>
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={checked}
                        onClick={() => setSelected((prev) => toggleImportRow(prev, row.key))}
                        className="flex w-full items-center gap-2.5 px-3 py-2 text-left transition-colors hover:bg-muted/40"
                      >
                        <span
                          className={`flex size-4 shrink-0 items-center justify-center rounded border transition-colors ${
                            checked
                              ? 'border-primary bg-primary text-primary-foreground'
                              : 'border-border bg-background'
                          }`}
                          aria-hidden
                        >
                          {checked && <Check className="size-3" strokeWidth={3} />}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-mono text-xs text-foreground">
                            {row.id}
                          </span>
                          {row.name !== row.id && (
                            <span className="block truncate text-[11px] text-muted-foreground">
                              {row.name}
                            </span>
                          )}
                        </span>
                        {catalogProtocol && catalogProtocol !== provider.type && (
                          <span className="shrink-0 rounded bg-sky-500/10 px-1.5 py-0.5 text-[10px] text-sky-600 dark:text-sky-400">
                            {catalogProtocol === 'openai-responses'
                              ? 'Responses'
                              : catalogProtocol === 'anthropic'
                                ? 'Anthropic'
                                : catalogProtocol}
                          </span>
                        )}
                        {!row.fromUpstream ? (
                          <span className="shrink-0 rounded bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-600 dark:text-amber-400">
                            {t('provider.importModelLocalTag', { defaultValue: '本地' })}
                          </span>
                        ) : row.added ? (
                          <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                            {t('provider.importModelAddedTag', { defaultValue: '已添加' })}
                          </span>
                        ) : null}
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}

            {localOnlyCount > 0 && (
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                {t('provider.importModelsLocalOnlyHint', {
                  count: localOnlyCount,
                  defaultValue:
                    '末尾 {{count}} 个标着「本地」的模型本次上游未返回，默认保留勾选；取消勾选将从列表删除。'
                })}
              </p>
            )}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            {t('action.cancel', { ns: 'common', defaultValue: '取消' })}
          </Button>
          <Button size="sm" disabled={rows === null} onClick={handleConfirm}>
            {t('provider.importModelsUpdateList', {
              count: selected.size,
              defaultValue: '更新列表 ({{count}})'
            })}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
