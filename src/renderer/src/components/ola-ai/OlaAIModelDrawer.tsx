import {
  Check,
  Cloud,
  Cpu,
  Download,
  ExternalLink,
  FolderOpen,
  Play,
  RefreshCw,
  Square,
  Trash2,
  X
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@renderer/components/ui/button'
import { cn } from '@renderer/lib/utils'
import { useOlaAIButlerStore } from '@renderer/stores/ola-ai-butler-store'
import { useUIStore } from '@renderer/stores/ui-store'
import { formatOlaAiError } from './format-error'
import {
  resolveLocalModelCategory,
  resolveLocalModelProfile,
  type LocalModelListItem
} from '../../../../shared/local-llm/contracts'

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B'
  const gb = bytes / 1024 ** 3
  if (gb >= 1) return `${gb.toFixed(2)} GB`
  return `${Math.round(bytes / 1024 ** 2)} MB`
}

export function OlaAIModelDrawer(): React.JSX.Element {
  const { t } = useTranslation('layout')
  const hardware = useOlaAIButlerStore((s) => s.hardware)
  const models = useOlaAIButlerStore((s) => s.models)
  const cloudModels = useOlaAIButlerStore((s) => s.cloudModels)
  const status = useOlaAIButlerStore((s) => s.status)
  const runtimeConfig = useOlaAIButlerStore((s) => s.runtimeConfig)
  const downloadProgress = useOlaAIButlerStore((s) => s.downloadProgress)
  const isBusy = useOlaAIButlerStore((s) => s.isBusy)
  const error = useOlaAIButlerStore((s) => s.error)
  const clearError = useOlaAIButlerStore((s) => s.clearError)
  const downloadModel = useOlaAIButlerStore((s) => s.downloadModel)
  const cancelDownload = useOlaAIButlerStore((s) => s.cancelDownload)
  const selectButlerModel = useOlaAIButlerStore((s) => s.selectButlerModel)
  const importGguf = useOlaAIButlerStore((s) => s.importGguf)
  const deleteModel = useOlaAIButlerStore((s) => s.deleteModel)
  const stopEngine = useOlaAIButlerStore((s) => s.stopEngine)
  const toggleCloudModel = useOlaAIButlerStore((s) => s.toggleCloudModel)
  const loadCloudModels = useOlaAIButlerStore((s) => s.loadCloudModels)
  const setOpen = useOlaAIButlerStore((s) => s.setOpen)

  const isDownloading =
    downloadProgress?.phase === 'queued' ||
    downloadProgress?.phase === 'downloading' ||
    downloadProgress?.phase === 'verifying' ||
    downloadProgress?.phase === 'installing'

  const visibleError = error ? formatOlaAiError(error, t) : null
  const engineStateKey = status?.engineState ?? 'stopped'
  const engineStateLabel = t(`olaAi.engine.states.${engineStateKey}`, {
    defaultValue: engineStateKey
  })

  // Local Models: Ola native recommended models + any user-imported .gguf models
  const localModels = models.filter(
    (m) => resolveLocalModelCategory(m) === 'ola-native' || m.source === 'imported'
  )

  const enabledCloudRefs = runtimeConfig?.enabledCloudModels ?? []
  const activeButlerModel = runtimeConfig?.activeButlerModel
  const isCloudChecked = (providerId: string, modelId: string): boolean =>
    enabledCloudRefs.some((ref) => ref.providerId === providerId && ref.modelId === modelId)

  const openProviderSettings = (): void => {
    setOpen(false)
    useUIStore.getState().openSettingsPage('provider')
  }

  const renderLocalModelCard = (model: LocalModelListItem): React.JSX.Element => {
    const isRec = hardware?.recommendedModelId === model.id
    const hasUpdate = Boolean(model.installed && model.updateAvailable)
    const isIncompatible = model.compatible === false
    const isCurrentLocal =
      activeButlerModel?.kind !== 'cloud' && (model.active || model.id === status?.activeModelId)
    const profile = resolveLocalModelProfile(model)
    return (
      <div
        key={model.id}
        data-testid={`local-model-card-${model.id}`}
        className={cn(
          'rounded-xl border p-3 transition-colors',
          isCurrentLocal ? 'border-primary/60 bg-primary/5' : 'border-border/70 bg-background'
        )}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
              <span className="truncate">{model.displayName}</span>
              <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                {model.source === 'imported'
                  ? t('olaAi.models.sourceImported', { defaultValue: '本地导入' })
                  : profile === 'ola-router'
                    ? t('olaAi.models.profileRouter', { defaultValue: 'Ola 推荐' })
                    : t('olaAi.models.profileGeneral', { defaultValue: '本地模型' })}
              </span>
              {isRec ? (
                <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                  {t('olaAi.models.recommendedBadge', { defaultValue: '推荐' })}
                </span>
              ) : null}
              {hasUpdate ? (
                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                  {t('olaAi.models.updateBadge', { defaultValue: '有更新' })}
                </span>
              ) : null}
              {isIncompatible ? (
                <span className="rounded bg-destructive/15 px-1.5 py-0.5 text-[10px] font-medium text-destructive">
                  {t('olaAi.models.incompatibleBadge', { defaultValue: '不兼容' })}
                </span>
              ) : null}
            </div>
            <div className="mt-0.5 text-[10px] text-muted-foreground">
              {model.quant} · {formatBytes(model.installedSizeBytes ?? model.sizeBytes)} ·{' '}
              {t('olaAi.models.minRam', { defaultValue: '最低内存' })} {model.minRamGB} GB · ctx{' '}
              {model.contextLength}
            </div>
            {model.description ? (
              <p className="mt-1 text-[10px] leading-relaxed text-muted-foreground">
                {model.description}
              </p>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {model.installed ? (
              <>
                {hasUpdate ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={isBusy || isDownloading}
                    className="h-7 border-amber-500/40 px-2 text-[11px] text-amber-700 hover:bg-amber-500/10 dark:text-amber-300"
                    onClick={() => void downloadModel(model.id)}
                  >
                    <RefreshCw className="mr-1 size-3" />
                    {t('olaAi.models.update', { defaultValue: '更新' })}
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant={isCurrentLocal ? 'secondary' : 'default'}
                  disabled={isBusy || isIncompatible}
                  className="h-7 px-2.5 text-[11px]"
                  onClick={() =>
                    void selectButlerModel({
                      kind: 'local',
                      modelId: model.id,
                      label: model.displayName
                    })
                  }
                >
                  <Play className="mr-1 size-3" />
                  {isCurrentLocal
                    ? t('olaAi.models.active', { defaultValue: '使用中' })
                    : t('olaAi.models.use', { defaultValue: '启用' })}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
                  onClick={() => void deleteModel(model.id)}
                  title={t('olaAi.models.delete', { defaultValue: '卸载模型' })}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </>
            ) : (
              <Button
                size="sm"
                variant="outline"
                disabled={isDownloading}
                className="h-7 px-2.5 text-[11px]"
                onClick={() => void downloadModel(model.id)}
              >
                <Download className="mr-1 size-3" />
                {t('olaAi.models.download', { defaultValue: '安装' })}
              </Button>
            )}
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col gap-5 overflow-y-auto px-5 py-4 text-xs">
      {visibleError ? (
        <div className="flex items-start justify-between gap-2 rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-[11px] text-destructive">
          <span className="break-all">{visibleError}</span>
          <button
            type="button"
            onClick={clearError}
            className="shrink-0 opacity-75 hover:opacity-100"
            title={t('olaAi.models.dismissError', { defaultValue: '关闭' })}
          >
            <X className="size-3.5" />
          </button>
        </div>
      ) : null}

      {/* Module 1: Local Models (Hardware & Engine + Recommended / Imported GGUF) */}
      <section className="space-y-3" data-testid="ola-ai-local-models-section">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-semibold text-foreground">
            <Cpu className="size-4 text-primary" />
            <span>{t('olaAi.models.localSectionTitle', { defaultValue: '本地模型' })}</span>
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={isBusy}
            className="h-7 gap-1.5 px-2.5 text-[11px]"
            onClick={() => void importGguf()}
          >
            <FolderOpen className="size-3.5" />
            {t('olaAi.models.import', { defaultValue: '导入 .gguf' })}
          </Button>
        </div>

        <div className="rounded-xl border border-border/70 bg-muted/25 p-3">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-foreground">
              {t('olaAi.models.hardwareTitle', { defaultValue: '硬件与推理引擎' })}
            </span>
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-muted-foreground">
                {t('olaAi.models.engineState', { defaultValue: '状态' })}：
                <strong
                  className={cn(
                    engineStateKey === 'error'
                      ? 'text-destructive'
                      : engineStateKey === 'running'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-foreground'
                  )}
                >
                  {engineStateLabel}
                </strong>
              </span>
              {status?.engineState === 'running' ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={isBusy}
                  className="h-6 px-2 text-[11px]"
                  onClick={() => void stopEngine()}
                >
                  <Square className="mr-1 size-3" />
                  {t('olaAi.models.stop', { defaultValue: '停止' })}
                </Button>
              ) : null}
            </div>
          </div>

          {hardware ? (
            <div className="grid grid-cols-2 gap-1.5 text-[11px] text-muted-foreground">
              <span>
                {t('olaAi.models.ram', { defaultValue: '内存' })}：{hardware.totalRamGB} GB
              </span>
              <span>
                {t('olaAi.models.disk', { defaultValue: '可用磁盘' })}：{hardware.availableDiskGB}{' '}
                GB
              </span>
              <span className="col-span-2 text-foreground/80">
                {t('olaAi.models.recommended', { defaultValue: '推荐规格' })}：
                <strong className="uppercase">{hardware.recommendedTier}</strong> (
                {hardware.recommendedModelId})
              </span>
            </div>
          ) : (
            <p className="text-[11px] text-muted-foreground">
              {t('olaAi.models.probing', { defaultValue: '正在检测本机硬件…' })}
            </p>
          )}

          {status?.binaryAvailable === false ? (
            <div className="mt-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-[11px] leading-relaxed text-foreground/90">
              <p className="font-medium">未检测到本地推理内核 llama-server，本地模型暂无法启动。</p>
              <p className="mt-0.5 text-muted-foreground">
                可将 llama-server 放置于 <code>~/.ola/bin/</code>{' '}
                后重启，或直接在下方勾选云端模型使用小欧助理。
              </p>
            </div>
          ) : null}
        </div>

        {isDownloading && downloadProgress ? (
          <div className="rounded-xl border border-blue-500/30 bg-blue-500/5 p-3">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-medium text-foreground">
                {downloadProgress.modelId} ({downloadProgress.phase})
              </span>
              <button
                type="button"
                onClick={() => void cancelDownload()}
                className="text-muted-foreground hover:text-foreground"
                title={t('olaAi.models.cancel', { defaultValue: '取消下载' })}
              >
                <X className="size-3.5" />
              </button>
            </div>
            <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-muted">
              <div
                className="h-full bg-blue-500 transition-all"
                style={{ width: `${downloadProgress.percent}%` }}
              />
            </div>
            <div className="mt-1 flex justify-between text-[10px] text-muted-foreground">
              <span>{downloadProgress.percent}%</span>
              <span>
                {formatBytes(downloadProgress.bytesDownloaded)} /{' '}
                {formatBytes(downloadProgress.totalBytes)}
              </span>
            </div>
          </div>
        ) : null}

        <div className="space-y-2" data-testid="local-models-list">
          {localModels.length > 0 ? (
            localModels.map(renderLocalModelCard)
          ) : (
            <div className="rounded-xl border border-dashed border-border/80 bg-muted/15 px-4 py-6 text-center text-[11px] text-muted-foreground">
              暂无本地模型，点击右上角「导入 .gguf」添加本地模型文件。
            </div>
          )}
        </div>
      </section>

      {/* Module 2: Cloud Models (Multi-select from configured providers) */}
      <section
        className="space-y-3 border-t border-border/60 pt-4"
        data-testid="ola-ai-cloud-models-section"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Cloud className="size-4 text-sky-500" />
            <span className="font-semibold text-foreground">
              {t('olaAi.models.cloudSectionTitle', { defaultValue: '云端模型' })}
            </span>
            <span className="rounded-full bg-sky-500/10 px-2 py-0.5 text-[10px] font-medium text-sky-600 dark:text-sky-400">
              已选 {enabledCloudRefs.length} 个
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              variant="ghost"
              disabled={isBusy}
              className="h-7 gap-1 px-2 text-[11px] text-muted-foreground"
              onClick={() => void loadCloudModels()}
            >
              <RefreshCw className="size-3" />
              刷新
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="h-7 gap-1 px-2.5 text-[11px]"
              onClick={openProviderSettings}
            >
              <ExternalLink className="size-3" />
              配置服务商
            </Button>
          </div>
        </div>

        <p className="text-[11px] text-muted-foreground">
          勾选后台「模型服务商」中已启用的云端模型（可多选），勾选后即可在智能对话顶部的模型切换器中直接切换使用。
        </p>

        {cloudModels.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border/80 bg-muted/15 px-4 py-6 text-center">
            <Cloud className="size-5 text-muted-foreground/60" />
            <p className="text-[11px] text-muted-foreground">
              尚未检测到已启用的云端模型服务商，请先前往「设置 → 模型服务商」添加并启用。
            </p>
            <Button
              size="sm"
              variant="outline"
              className="h-7 text-[11px]"
              onClick={openProviderSettings}
            >
              前往模型服务商设置
            </Button>
          </div>
        ) : (
          <div className="space-y-1.5">
            {cloudModels.map((cm) => {
              const checked = isCloudChecked(cm.providerId, cm.modelId)
              const isCurrent =
                activeButlerModel?.kind === 'cloud' &&
                activeButlerModel.providerId === cm.providerId &&
                activeButlerModel.modelId === cm.modelId
              return (
                <div
                  key={`${cm.providerId}::${cm.modelId}`}
                  data-testid={`cloud-model-row-${cm.providerId}-${cm.modelId}`}
                  onClick={() => void toggleCloudModel(cm.providerId, cm.modelId)}
                  className={cn(
                    'flex cursor-pointer items-center justify-between gap-3 rounded-xl border px-3 py-2.5 transition-colors',
                    checked
                      ? 'border-sky-500/50 bg-sky-500/5'
                      : 'border-border/70 bg-background hover:border-border hover:bg-muted/20'
                  )}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      role="checkbox"
                      aria-checked={checked}
                      className={cn(
                        'flex size-4 shrink-0 items-center justify-center rounded border transition-colors',
                        checked
                          ? 'border-sky-500 bg-sky-500 text-white'
                          : 'border-muted-foreground/40 bg-background'
                      )}
                    >
                      {checked ? <Check className="size-3" /> : null}
                    </span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate font-medium text-foreground">{cm.modelId}</span>
                        <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          {cm.providerName}
                        </span>
                        <span className="rounded border border-border/60 px-1.5 py-0.5 text-[9px] text-muted-foreground">
                          {cm.protocol}
                        </span>
                        {!cm.hasSecret ? (
                          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-700 dark:text-amber-300">
                            未填 Key
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </div>

                  {checked ? (
                    <Button
                      size="sm"
                      variant={isCurrent ? 'secondary' : 'outline'}
                      disabled={isBusy}
                      className="h-6 shrink-0 px-2 text-[11px]"
                      onClick={(e) => {
                        e.stopPropagation()
                        void selectButlerModel({
                          kind: 'cloud',
                          providerId: cm.providerId,
                          modelId: cm.modelId,
                          label: `${cm.providerName} / ${cm.modelId}`
                        })
                      }}
                    >
                      {isCurrent ? '使用中' : '立即使用'}
                    </Button>
                  ) : null}
                </div>
              )
            })}
          </div>
        )}
      </section>
    </div>
  )
}
