import { useState } from 'react'
import {
  Cpu,
  Download,
  FileJson,
  FolderOpen,
  Globe,
  Link2Off,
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
import { formatOlaAiError } from './format-error'
import { OlaAIModelDebugPanel } from './OlaAIModelDebugPanel'
import {
  resolveLocalModelCategory,
  resolveLocalModelProfile,
  type LocalLlmHubBindManifest,
  type LocalModelListItem
} from '../../../../shared/local-llm/contracts'

const REMOTE_PLACEHOLDER = ['http:', '//', '192.168.1.50:8089/v1'].join('')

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
  const status = useOlaAIButlerStore((s) => s.status)
  const downloadProgress = useOlaAIButlerStore((s) => s.downloadProgress)
  const isBusy = useOlaAIButlerStore((s) => s.isBusy)
  const error = useOlaAIButlerStore((s) => s.error)
  const clearError = useOlaAIButlerStore((s) => s.clearError)
  const downloadModel = useOlaAIButlerStore((s) => s.downloadModel)
  const cancelDownload = useOlaAIButlerStore((s) => s.cancelDownload)
  const switchModel = useOlaAIButlerStore((s) => s.switchModel)
  const importGguf = useOlaAIButlerStore((s) => s.importGguf)
  const bindRemoteEndpoint = useOlaAIButlerStore((s) => s.bindRemoteEndpoint)
  const clearRemoteEndpoint = useOlaAIButlerStore((s) => s.clearRemoteEndpoint)
  const bindHubManifest = useOlaAIButlerStore((s) => s.bindHubManifest)
  const deleteModel = useOlaAIButlerStore((s) => s.deleteModel)
  const stopEngine = useOlaAIButlerStore((s) => s.stopEngine)

  const [connectMode, setConnectMode] = useState<'none' | 'remote' | 'manifest'>('none')
  const [remoteUrl, setRemoteUrl] = useState('')
  const [remoteModelId, setRemoteModelId] = useState('')
  const [remoteDisplayName, setRemoteDisplayName] = useState('')
  const [remoteToken, setRemoteToken] = useState('')
  const [remoteCtx, setRemoteCtx] = useState('8192')
  const [manifestText, setManifestText] = useState('')
  const [manifestAutoStart, setManifestAutoStart] = useState(true)
  const [localError, setLocalError] = useState<string | null>(null)

  const isDownloading =
    downloadProgress?.phase === 'queued' ||
    downloadProgress?.phase === 'downloading' ||
    downloadProgress?.phase === 'verifying' ||
    downloadProgress?.phase === 'installing'

  const isRemoteActive = status?.endpointSource === 'remote' && Boolean(status.remoteEndpoint)
  const rawVisibleError = localError || error
  const visibleError = rawVisibleError ? formatOlaAiError(rawVisibleError, t) : null
  const engineStateKey = status?.engineState ?? 'stopped'
  const engineStateLabel = t(`olaAi.engine.states.${engineStateKey}`, {
    defaultValue: engineStateKey
  })

  const olaNativeModels = models.filter((m) => resolveLocalModelCategory(m) === 'ola-native')
  const generalEdgeModels = models.filter((m) => resolveLocalModelCategory(m) === 'general-edge')

  const renderModelCard = (model: LocalModelListItem): React.JSX.Element => {
    const isRec = hardware?.recommendedModelId === model.id
    const hasUpdate = Boolean(model.installed && model.updateAvailable)
    const isIncompatible = model.compatible === false
    const profile = resolveLocalModelProfile(model)
    return (
      <div
        key={model.id}
        data-testid={`local-model-card-${model.id}`}
        className={cn(
          'rounded-lg border p-2.5',
          model.active && !isRemoteActive
            ? 'border-primary/60 bg-primary/5'
            : 'border-border/70 bg-background'
        )}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
              <span className="truncate">{model.displayName}</span>
              <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                {profile === 'ola-router'
                  ? t('olaAi.models.profileRouter', { defaultValue: 'Ola Router' })
                  : t('olaAi.models.profileGeneral', { defaultValue: 'General' })}
              </span>
              {model.toolContractVersion ? (
                <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                  {model.toolContractVersion}
                </span>
              ) : null}
              {isRec ? (
                <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                  {t('olaAi.models.recommendedBadge', { defaultValue: 'Recommended' })}
                </span>
              ) : null}
              {hasUpdate ? (
                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                  {t('olaAi.models.updateBadge', { defaultValue: 'Update available' })}
                </span>
              ) : null}
              {isIncompatible ? (
                <span className="rounded bg-destructive/15 px-1.5 py-0.5 text-[10px] font-medium text-destructive">
                  {t('olaAi.models.incompatibleBadge', { defaultValue: 'Incompatible' })}
                </span>
              ) : null}
            </div>
            <div className="mt-0.5 text-[10px] text-muted-foreground">
              {model.quant} · {formatBytes(model.installedSizeBytes ?? model.sizeBytes)} ·{' '}
              {t('olaAi.models.minRam', { defaultValue: 'Min RAM' })} {model.minRamGB} GB · ctx{' '}
              {model.contextLength}
            </div>
            {model.description ? (
              <p className="mt-1 text-[10px] leading-relaxed text-muted-foreground">
                {model.description}
              </p>
            ) : null}
            {model.capabilities && model.capabilities.length > 0 ? (
              <div className="mt-1 flex flex-wrap gap-1">
                {model.capabilities.map((cap) => (
                  <span
                    key={cap}
                    className="rounded border border-border/60 bg-muted/40 px-1.5 py-0.5 text-[9px] text-muted-foreground"
                  >
                    {cap}
                  </span>
                ))}
              </div>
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
                    className="h-6 border-amber-500/40 px-2 text-[11px] text-amber-700 hover:bg-amber-500/10 dark:text-amber-300"
                    onClick={() => void downloadModel(model.id)}
                    title={t('olaAi.models.updateTitle', {
                      defaultValue: 'Download latest verified weights and replace atomically'
                    })}
                  >
                    <RefreshCw className="mr-1 size-3" />
                    {t('olaAi.models.update', { defaultValue: 'Update' })}
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant={model.active && !isRemoteActive ? 'secondary' : 'default'}
                  disabled={isBusy || isIncompatible}
                  className="h-6 px-2 text-[11px]"
                  onClick={() => void switchModel(model.id, true)}
                >
                  <Play className="mr-1 size-3" />
                  {model.active && !isRemoteActive
                    ? t('olaAi.models.active', { defaultValue: 'Active' })
                    : t('olaAi.models.use', { defaultValue: 'Use' })}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 w-6 p-0 text-muted-foreground hover:text-destructive"
                  onClick={() => void deleteModel(model.id)}
                  title={t('olaAi.models.delete', { defaultValue: 'Uninstall model' })}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </>
            ) : (
              <Button
                size="sm"
                variant="outline"
                disabled={isDownloading}
                className="h-6 px-2 text-[11px]"
                onClick={() => void downloadModel(model.id)}
              >
                <Download className="mr-1 size-3" />
                {t('olaAi.models.download', { defaultValue: 'Install' })}
              </Button>
            )}
          </div>
        </div>
      </div>
    )
  }

  const handleBindRemote = async (): Promise<void> => {
    setLocalError(null)
    const baseUrl = remoteUrl.trim()
    const modelId = remoteModelId.trim()
    if (!baseUrl || !modelId) {
      setLocalError(
        t('olaAi.models.remoteRequired', {
          defaultValue: 'Endpoint URL and Model ID are required.'
        })
      )
      return
    }
    const parsedCtx = Number.parseInt(remoteCtx, 10)
    const ok = await bindRemoteEndpoint({
      baseUrl,
      modelId,
      ...(remoteDisplayName.trim() ? { displayName: remoteDisplayName.trim() } : {}),
      ...(remoteToken.trim() ? { token: remoteToken.trim() } : {}),
      ...(Number.isInteger(parsedCtx) && parsedCtx >= 256 ? { contextLength: parsedCtx } : {})
    })
    if (ok) {
      setRemoteToken('')
      setConnectMode('none')
    }
  }

  const handleBindManifest = async (): Promise<void> => {
    setLocalError(null)
    let parsed: unknown
    try {
      parsed = JSON.parse(manifestText.trim())
    } catch {
      setLocalError(
        t('olaAi.models.manifestInvalidJson', {
          defaultValue: 'Invalid JSON. Paste the localLlmManifest object from Model Hub.'
        })
      )
      return
    }
    const candidate =
      parsed &&
      typeof parsed === 'object' &&
      'localLlmManifest' in (parsed as Record<string, unknown>)
        ? (parsed as { localLlmManifest: unknown }).localLlmManifest
        : parsed

    if (!candidate || typeof candidate !== 'object') {
      setLocalError(
        t('olaAi.models.manifestInvalidShape', {
          defaultValue: 'Manifest must be a JSON object with id and mode ("local" or "remote").'
        })
      )
      return
    }

    const ok = await bindHubManifest(candidate as LocalLlmHubBindManifest, {
      startEngine: manifestAutoStart
    })
    if (ok) {
      setManifestText('')
      setConnectMode('none')
    }
  }

  return (
    <div className="flex h-full flex-col overflow-y-auto p-3 text-xs">
      {visibleError ? (
        <div className="mb-2.5 flex items-start justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-2.5 py-2 text-[11px] text-destructive">
          <span className="break-all">{visibleError}</span>
          <button
            type="button"
            onClick={() => {
              setLocalError(null)
              clearError()
            }}
            className="shrink-0 opacity-75 hover:opacity-100"
            title={t('olaAi.models.dismissError', { defaultValue: 'Dismiss' })}
          >
            <X className="size-3.5" />
          </button>
        </div>
      ) : null}

      <div className="rounded-lg border border-border/70 bg-muted/30 p-3">
        <div className="mb-1.5 flex items-center gap-1.5 font-semibold text-foreground">
          <Cpu className="size-3.5 text-primary" />
          <span>{t('olaAi.models.hardwareTitle', { defaultValue: 'Hardware & Engine' })}</span>
        </div>
        {hardware ? (
          <div className="grid grid-cols-2 gap-1.5 text-[11px] text-muted-foreground">
            <span>
              {t('olaAi.models.ram', { defaultValue: 'RAM' })}: {hardware.totalRamGB} GB
            </span>
            <span>
              {t('olaAi.models.disk', { defaultValue: 'Free Disk' })}: {hardware.availableDiskGB} GB
            </span>
            <span className="col-span-2 text-foreground/85">
              {t('olaAi.models.recommended', { defaultValue: 'Recommended tier' })}:{' '}
              <strong className="uppercase">{hardware.recommendedTier}</strong> (
              {hardware.recommendedModelId})
            </span>
          </div>
        ) : (
          <p className="text-[11px] text-muted-foreground">
            {t('olaAi.models.probing', { defaultValue: 'Probing device hardware…' })}
          </p>
        )}

        <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-border/60 pt-2">
          <div className="min-w-0 text-[11px] text-muted-foreground">
            <div className="flex items-center gap-1.5">
              <span>
                {t('olaAi.models.engineState', { defaultValue: 'Engine' })}:{' '}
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
              {isRemoteActive ? (
                <span className="rounded bg-blue-500/15 px-1.5 py-0.5 text-[10px] font-medium text-blue-700 dark:text-blue-300">
                  {t('olaAi.models.remoteBadge', { defaultValue: 'Remote' })}
                </span>
              ) : status?.binaryAvailable === false ? (
                <span className="text-amber-600 dark:text-amber-400">
                  ({t('olaAi.models.binaryMissing', { defaultValue: '未检测到 llama-server' })})
                </span>
              ) : null}
            </div>
            {isRemoteActive && status?.remoteEndpoint ? (
              <div className="mt-0.5 truncate text-[10px] text-foreground/80">
                {status.remoteEndpoint.displayName} · {status.remoteEndpoint.baseUrl}
              </div>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {isRemoteActive ? (
              <Button
                size="sm"
                variant="outline"
                disabled={isBusy}
                className="h-6 px-2 text-[11px]"
                onClick={() => void clearRemoteEndpoint()}
              >
                <Link2Off className="mr-1 size-3" />
                {t('olaAi.models.disconnectRemote', { defaultValue: 'Disconnect' })}
              </Button>
            ) : status?.engineState === 'running' ? (
              <Button
                size="sm"
                variant="outline"
                disabled={isBusy}
                className="h-6 px-2 text-[11px]"
                onClick={() => void stopEngine()}
              >
                <Square className="mr-1 size-3" />
                {t('olaAi.models.stop', { defaultValue: 'Stop' })}
              </Button>
            ) : null}
          </div>
        </div>
        {!isRemoteActive && status?.binaryAvailable === false ? (
          <div className="mt-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-[11px] leading-relaxed text-foreground/90">
            <p className="font-medium">未找到本地推理内核 llama-server，本地模型无法启动。</p>
            <p className="mt-1 text-muted-foreground">
              请将 llama.cpp 的 llama-server（Windows 为 llama-server.exe，需连同同目录 DLL
              一起复制）放到以下任一位置，然后重新打开本页面：
            </p>
            <ul className="mt-1 list-disc space-y-0.5 pl-4 text-muted-foreground">
              <li>
                用户目录 <code>~/.ola/bin/</code> 或 <code>~/.ola/local-llm/</code>
              </li>
              <li>
                设置环境变量 <code>OLA_LLAMA_SERVER_PATH</code> 指向 llama-server
                可执行文件或其目录，或将其加入系统 PATH
              </li>
              <li>
                开发模式：仓库 <code>build/local-llm/&lt;平台-架构&gt;/</code> 或{' '}
                <code>resources/bin/</code>
              </li>
              <li>或在下方绑定远程 / 局域网 llama-server 地址</li>
            </ul>
          </div>
        ) : null}
      </div>

      {isDownloading && downloadProgress ? (
        <div className="mt-2.5 rounded-lg border border-blue-500/30 bg-blue-500/5 p-2.5">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-medium text-foreground">
              {downloadProgress.modelId} ({downloadProgress.phase})
            </span>
            <button
              type="button"
              onClick={() => void cancelDownload()}
              className="text-muted-foreground hover:text-foreground"
              title={t('olaAi.models.cancel', { defaultValue: 'Cancel download' })}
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

      <div className="mt-3 flex flex-wrap items-center justify-between gap-1.5">
        <span className="font-semibold text-foreground">
          {t('olaAi.models.catalog', { defaultValue: 'Local Models' })}
        </span>
        <div className="flex flex-wrap items-center gap-1">
          <Button
            size="sm"
            variant={connectMode === 'remote' ? 'secondary' : 'outline'}
            className="h-6 px-2 text-[11px]"
            onClick={() => {
              setLocalError(null)
              setConnectMode((prev) => (prev === 'remote' ? 'none' : 'remote'))
            }}
          >
            <Globe className="mr-1 size-3" />
            {t('olaAi.models.remoteEndpoint', { defaultValue: 'Remote' })}
          </Button>
          <Button
            size="sm"
            variant={connectMode === 'manifest' ? 'secondary' : 'outline'}
            className="h-6 px-2 text-[11px]"
            onClick={() => {
              setLocalError(null)
              setConnectMode((prev) => (prev === 'manifest' ? 'none' : 'manifest'))
            }}
          >
            <FileJson className="mr-1 size-3" />
            {t('olaAi.models.bindManifest', { defaultValue: 'Hub Manifest' })}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={isBusy}
            className="h-6 px-2 text-[11px]"
            onClick={() => void importGguf()}
          >
            <FolderOpen className="mr-1 size-3" />
            {t('olaAi.models.import', { defaultValue: 'Import .gguf' })}
          </Button>
        </div>
      </div>

      {connectMode === 'remote' ? (
        <div className="mt-2 space-y-2 rounded-lg border border-border/70 bg-muted/20 p-2.5">
          <div className="text-[11px] font-medium text-foreground">
            {t('olaAi.models.remoteFormTitle', {
              defaultValue: 'Bind Remote OpenAI-Compatible Endpoint'
            })}
          </div>
          <input
            type="text"
            value={remoteUrl}
            onChange={(e) => setRemoteUrl(e.target.value)}
            placeholder={REMOTE_PLACEHOLDER}
            className="w-full rounded border border-border bg-background px-2 py-1 text-[11px] text-foreground outline-none focus:border-primary"
          />
          <div className="grid grid-cols-2 gap-1.5">
            <input
              type="text"
              value={remoteModelId}
              onChange={(e) => setRemoteModelId(e.target.value)}
              placeholder={t('olaAi.models.remoteModelId', { defaultValue: 'Model ID' })}
              className="w-full rounded border border-border bg-background px-2 py-1 text-[11px] text-foreground outline-none focus:border-primary"
            />
            <input
              type="text"
              value={remoteDisplayName}
              onChange={(e) => setRemoteDisplayName(e.target.value)}
              placeholder={t('olaAi.models.remoteDisplayName', {
                defaultValue: 'Display name (optional)'
              })}
              className="w-full rounded border border-border bg-background px-2 py-1 text-[11px] text-foreground outline-none focus:border-primary"
            />
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <input
              type="password"
              value={remoteToken}
              onChange={(e) => setRemoteToken(e.target.value)}
              placeholder={t('olaAi.models.remoteToken', {
                defaultValue: 'Bearer token (optional)'
              })}
              className="w-full rounded border border-border bg-background px-2 py-1 text-[11px] text-foreground outline-none focus:border-primary"
            />
            <input
              type="number"
              min={256}
              value={remoteCtx}
              onChange={(e) => setRemoteCtx(e.target.value)}
              placeholder="8192"
              className="w-full rounded border border-border bg-background px-2 py-1 text-[11px] text-foreground outline-none focus:border-primary"
            />
          </div>
          <div className="flex justify-end gap-1.5">
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-[11px]"
              onClick={() => setConnectMode('none')}
            >
              {t('olaAi.models.cancelBtn', { defaultValue: 'Cancel' })}
            </Button>
            <Button
              size="sm"
              disabled={isBusy}
              className="h-6 px-2.5 text-[11px]"
              onClick={() => void handleBindRemote()}
            >
              {t('olaAi.models.connectRemoteBtn', { defaultValue: 'Connect' })}
            </Button>
          </div>
        </div>
      ) : null}

      {connectMode === 'manifest' ? (
        <div className="mt-2 space-y-2 rounded-lg border border-border/70 bg-muted/20 p-2.5">
          <div className="text-[11px] font-medium text-foreground">
            {t('olaAi.models.manifestFormTitle', {
              defaultValue: 'One-Click Bind Hub Manifest (Local GGUF or Remote)'
            })}
          </div>
          <textarea
            rows={4}
            value={manifestText}
            onChange={(e) => setManifestText(e.target.value)}
            placeholder='{"id":"ola-admin-brain","mode":"local","filePath":"/path/to/model.gguf","sha256":"..."}'
            className="w-full rounded border border-border bg-background p-2 font-mono text-[10px] text-foreground outline-none focus:border-primary"
          />
          <div className="flex items-center justify-between gap-2">
            <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <input
                type="checkbox"
                checked={manifestAutoStart}
                onChange={(e) => setManifestAutoStart(e.target.checked)}
                className="size-3 accent-primary"
              />
              <span>
                {t('olaAi.models.autoStartEngine', { defaultValue: 'Auto-start local engine' })}
              </span>
            </label>
            <div className="flex items-center gap-1.5">
              <Button
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-[11px]"
                onClick={() => setConnectMode('none')}
              >
                {t('olaAi.models.cancelBtn', { defaultValue: 'Cancel' })}
              </Button>
              <Button
                size="sm"
                disabled={isBusy}
                className="h-6 px-2.5 text-[11px]"
                onClick={() => void handleBindManifest()}
              >
                {t('olaAi.models.bindManifestBtn', { defaultValue: 'Bind' })}
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      <div className="mt-2.5 space-y-3" data-testid="local-models-dual-catalog">
        {olaNativeModels.length > 0 ? (
          <section data-testid="local-models-section-ola-native" className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-foreground">
                {t('olaAi.models.sectionOlaNative', {
                  defaultValue: 'Ola Native Models (Fast Routing)'
                })}
              </span>
              <span className="text-[10px] text-muted-foreground">
                {t('olaAi.models.sectionOlaNativeHint', {
                  defaultValue: 'Fine-tuned 0.5B · low RAM'
                })}
              </span>
            </div>
            <div className="space-y-2">{olaNativeModels.map(renderModelCard)}</div>
          </section>
        ) : null}

        {generalEdgeModels.length > 0 ? (
          <section data-testid="local-models-section-general-edge" className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-foreground">
                {t('olaAi.models.sectionGeneralEdge', {
                  defaultValue: 'General Edge Models (Skill Reasoning & Q&A)'
                })}
              </span>
              <span className="text-[10px] text-muted-foreground">
                {t('olaAi.models.sectionGeneralEdgeHint', {
                  defaultValue: 'Built-in GGUF chat template'
                })}
              </span>
            </div>
            <div className="space-y-2">{generalEdgeModels.map(renderModelCard)}</div>
          </section>
        ) : null}
      </div>

      <OlaAIModelDebugPanel />
    </div>
  )
}
