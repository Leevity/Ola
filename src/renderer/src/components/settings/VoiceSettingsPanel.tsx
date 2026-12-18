import { useCallback, useEffect, useState } from 'react'
import {
  CheckCircle2,
  CircleAlert,
  Download,
  ExternalLink,
  HardDrive,
  Mic,
  PlugZap,
  RefreshCw,
  Square,
  Trash2,
  Volume2,
  X
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Badge } from '@renderer/components/ui/badge'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@renderer/components/ui/select'
import { Spinner } from '@renderer/components/ui/spinner'
import { Switch } from '@renderer/components/ui/switch'
import { useTtsPlayer } from '@renderer/hooks/use-tts-player'
import { useVoiceRecorder } from '@renderer/hooks/use-voice-recorder'
import { IPC } from '@renderer/lib/ipc/channels'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { useProviderStore } from '@renderer/stores/provider-store'
import { SettingsPageHeader, SettingsSectionCard } from './settings-primitives'
import {
  DEFAULT_VOICE_CONFIG,
  DEFAULT_VOICE_TTS_CONFIG,
  type LocalVoiceModelId,
  type LocalVoiceModelsListResponse,
  type LocalVoiceModelStatus,
  type VoiceConfig,
  type VoiceModelMirrorId,
  type VoicePermissionStatus,
  type VoiceSttProviderType,
  type VoiceTestConnectionResult,
  type VoiceTtsConfig,
  type VoiceTtsProviderType
} from '../../../../shared/voice'

const STT_PROVIDERS: readonly VoiceSttProviderType[] = [
  'local-sherpa',
  'openai',
  'groq',
  'openai-compatible',
  'gemini',
  'whisper-local'
]

const DEFAULT_MODEL_BY_PROVIDER: Record<VoiceSttProviderType, string> = {
  'local-sherpa': 'sense-voice-small-int8',
  openai: 'whisper-1',
  groq: 'whisper-large-v3-turbo',
  'openai-compatible': 'whisper-1',
  gemini: 'gemini-2.5-flash',
  'whisper-local': 'whisper-1'
}

const TTS_PROVIDERS: readonly VoiceTtsProviderType[] = [
  'local-sherpa',
  'openai',
  'openai-compatible',
  'disabled'
]

const MODEL_MIRRORS: readonly VoiceModelMirrorId[] = ['auto', 'cn-mirror', 'official']

const TTS_PREVIEW_ID = 'settings-test'

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(0)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

const NONE_LINKED_PROVIDER = '__none__'
const SYSTEM_DEFAULT_DEVICE = '__default__'

interface AudioInputDevice {
  deviceId: string
  label: string
}

export function VoiceSettingsPanel(): React.JSX.Element {
  const { t } = useTranslation('settings')
  const providers = useProviderStore((s) => s.providers)

  const [config, setConfig] = useState<VoiceConfig>(DEFAULT_VOICE_CONFIG)
  const [permission, setPermission] = useState<VoicePermissionStatus | null>(null)
  const [checkingPerm, setCheckingPerm] = useState(false)
  const [requestingPerm, setRequestingPerm] = useState(false)
  const [testingConnection, setTestingConnection] = useState(false)
  const [connectionResult, setConnectionResult] = useState<VoiceTestConnectionResult | null>(null)

  const [baseUrlDraft, setBaseUrlDraft] = useState('')
  const [apiKeyDraft, setApiKeyDraft] = useState('')
  const [modelDraft, setModelDraft] = useState(DEFAULT_VOICE_CONFIG.model)
  const [shortcutDraft, setShortcutDraft] = useState(DEFAULT_VOICE_CONFIG.globalShortcut)
  const [silenceDraft, setSilenceDraft] = useState(String(DEFAULT_VOICE_CONFIG.silenceAutoStopMs))

  const [audioDevices, setAudioDevices] = useState<AudioInputDevice[]>([])
  const [testTranscript, setTestTranscript] = useState<{
    text: string
    durationMs: number
  } | null>(null)

  const [localModelsData, setLocalModelsData] = useState<LocalVoiceModelsListResponse | null>(null)
  const [loadingLocalModels, setLoadingLocalModels] = useState(false)
  const [busyModelIds, setBusyModelIds] = useState<Record<string, boolean>>({})
  const ttsPlayer = useTtsPlayer()

  const syncDrafts = useCallback((cfg: VoiceConfig) => {
    setBaseUrlDraft(cfg.customBaseUrl ?? '')
    setModelDraft(cfg.model)
    setShortcutDraft(cfg.globalShortcut)
    setSilenceDraft(String(cfg.silenceAutoStopMs))
  }, [])

  const loadAudioDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return
    try {
      const devices = await navigator.mediaDevices.enumerateDevices()
      const inputs = devices
        .filter((d) => d.kind === 'audioinput' && d.deviceId)
        .map((d, index) => ({
          deviceId: d.deviceId,
          label: d.label || `Microphone ${index + 1}`
        }))
      setAudioDevices(inputs)
    } catch {
      // Ignore enumerateDevices errors
    }
  }, [])

  const refreshPermission = useCallback(async () => {
    setCheckingPerm(true)
    try {
      const status = (await ipcClient.invoke(IPC.VOICE_CHECK_PERMISSION)) as VoicePermissionStatus
      if (status && typeof status === 'object') {
        setPermission(status)
      }
    } catch {
      // Ignore
    } finally {
      setCheckingPerm(false)
    }
  }, [])

  const loadConfig = useCallback(async () => {
    try {
      const loaded = (await ipcClient.invoke(IPC.VOICE_CONFIG_GET)) as VoiceConfig | null
      if (loaded && typeof loaded === 'object') {
        setConfig(loaded)
        syncDrafts(loaded)
      }
    } catch {
      toast.error(
        t('voice.errors.loadFailed', {
          defaultValue: 'Failed to load voice settings'
        })
      )
    }
  }, [syncDrafts, t])

  const loadLocalModels = useCallback(async () => {
    setLoadingLocalModels(true)
    try {
      const data = (await ipcClient.invoke(
        IPC.VOICE_LOCAL_MODELS_LIST
      )) as LocalVoiceModelsListResponse | null
      if (data && typeof data === 'object') {
        setLocalModelsData(data)
      }
    } catch {
      // Ignore if local voice backend is not yet ready
    } finally {
      setLoadingLocalModels(false)
    }
  }, [])

  useEffect(() => {
    void loadConfig()
    void refreshPermission()
    void loadAudioDevices()
    void loadLocalModels()
    const offState = ipcClient.on(IPC.VOICE_STATE_CHANGED, (data: unknown) => {
      if (!data || typeof data !== 'object') return
      const payload = data as { config?: VoiceConfig }
      if (payload.config && typeof payload.config === 'object') {
        setConfig(payload.config)
      }
    })
    const offProgress = ipcClient.on(IPC.VOICE_LOCAL_MODEL_PROGRESS, (raw: unknown) => {
      if (!raw || typeof raw !== 'object') return
      const status = raw as LocalVoiceModelStatus
      if (!status.id) return
      setLocalModelsData((prev) => {
        if (!prev) return prev
        return {
          ...prev,
          statuses: {
            ...prev.statuses,
            [status.id]: status
          }
        }
      })
    })
    return () => {
      offState()
      offProgress()
    }
  }, [loadAudioDevices, loadConfig, loadLocalModels, refreshPermission])

  const updateConfig = useCallback(
    async (patch: Partial<VoiceConfig>) => {
      try {
        const updated = (await ipcClient.invoke(IPC.VOICE_CONFIG_UPDATE, patch)) as VoiceConfig
        if (updated && typeof updated === 'object') {
          setConfig(updated)
          syncDrafts(updated)
        }
      } catch {
        toast.error(
          t('voice.errors.saveFailed', {
            defaultValue: 'Failed to save voice settings'
          })
        )
      }
    },
    [syncDrafts, t]
  )

  const handleRequestPermission = async (): Promise<void> => {
    setRequestingPerm(true)
    try {
      const status = (await ipcClient.invoke(IPC.VOICE_REQUEST_PERMISSION)) as VoicePermissionStatus
      if (status && typeof status === 'object') {
        setPermission(status)
      }
      await loadAudioDevices()
    } catch {
      toast.error(
        t('voice.errors.permissionRequestFailed', {
          defaultValue: 'Could not request microphone permission'
        })
      )
    } finally {
      setRequestingPerm(false)
    }
  }

  const handleOpenPermissionSettings = async (): Promise<void> => {
    try {
      await ipcClient.invoke(IPC.VOICE_OPEN_PERMISSION_SETTINGS)
    } catch {
      toast.error(
        t('voice.errors.openSettingsFailed', {
          defaultValue: 'Could not open System Settings'
        })
      )
    }
  }

  const handleTestConnection = async (): Promise<void> => {
    setTestingConnection(true)
    setConnectionResult(null)
    try {
      const result = (await ipcClient.invoke(
        IPC.VOICE_TEST_CONNECTION
      )) as VoiceTestConnectionResult
      setConnectionResult(result)
      if (result.ok) {
        toast.success(
          t('voice.connection.successToast', {
            latency: result.latencyMs ?? 0,
            defaultValue: 'Connection succeeded ({{latency}}ms)'
          })
        )
      } else {
        toast.error(
          t('voice.connection.failedToast', {
            defaultValue: 'Connection test failed'
          }),
          { description: result.errorMessage ?? result.errorCode }
        )
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      toast.error(
        t('voice.connection.failedToast', {
          defaultValue: 'Connection test failed'
        }),
        { description: msg }
      )
    } finally {
      setTestingConnection(false)
    }
  }

  const {
    state: testRecState,
    level: testRecLevel,
    toggle: toggleTestVoice
  } = useVoiceRecorder({
    target: 'chat',
    language: config.language,
    silenceAutoStopMs: config.silenceAutoStopMs,
    maxDurationMs: 15000,
    inputDeviceId: config.inputDeviceId,
    onResult: (result) => {
      setTestTranscript({
        text: result.text.trim(),
        durationMs: result.durationMs
      })
    },
    onError: (code, message) => {
      toast.error(
        t('voice.testVoice.failedToast', {
          defaultValue: 'Voice test failed'
        }),
        { description: message || code }
      )
    }
  })

  const updateTtsConfig = useCallback(
    async (patch: Partial<VoiceTtsConfig>) => {
      const currentTts = config.tts ?? DEFAULT_VOICE_TTS_CONFIG
      await updateConfig({
        tts: {
          ...currentTts,
          ...patch
        }
      })
    },
    [config.tts, updateConfig]
  )

  const handleDownloadModel = useCallback(
    async (modelId: LocalVoiceModelId) => {
      setBusyModelIds((prev) => ({ ...prev, [modelId]: true }))
      try {
        await ipcClient.invoke(IPC.VOICE_LOCAL_MODEL_DOWNLOAD, {
          modelId,
          mirror: config.modelMirror
        })
        await loadLocalModels()
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        toast.error(
          t('voice.localModels.downloadFailed', {
            defaultValue: 'Failed to download local voice model'
          }),
          { description: msg }
        )
      } finally {
        setBusyModelIds((prev) => ({ ...prev, [modelId]: false }))
      }
    },
    [config.modelMirror, loadLocalModels, t]
  )

  const handleCancelModelDownload = useCallback(
    async (modelId: LocalVoiceModelId) => {
      try {
        await ipcClient.invoke(IPC.VOICE_LOCAL_MODEL_CANCEL, { modelId })
        await loadLocalModels()
      } catch {
        // Ignore cancel errors
      }
    },
    [loadLocalModels]
  )

  const handleDeleteModel = useCallback(
    async (modelId: LocalVoiceModelId) => {
      setBusyModelIds((prev) => ({ ...prev, [modelId]: true }))
      try {
        await ipcClient.invoke(IPC.VOICE_LOCAL_MODEL_DELETE, { modelId })
        await loadLocalModels()
        toast.success(
          t('voice.localModels.deletedToast', {
            defaultValue: 'Local voice model deleted'
          })
        )
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        toast.error(
          t('voice.localModels.deleteFailed', {
            defaultValue: 'Failed to delete local voice model'
          }),
          { description: msg }
        )
      } finally {
        setBusyModelIds((prev) => ({ ...prev, [modelId]: false }))
      }
    },
    [loadLocalModels, t]
  )

  const handlePreviewTts = useCallback(async () => {
    if (ttsPlayer.activeId === TTS_PREVIEW_ID && (ttsPlayer.isPlaying || ttsPlayer.isLoading)) {
      ttsPlayer.stop()
      return
    }
    const ttsCfg = config.tts ?? DEFAULT_VOICE_TTS_CONFIG
    const sampleText = t('voice.tts.previewSentence', {
      defaultValue: '你好，我是 Ola 本地语音助手。Hello, offline speech synthesis is ready.'
    })
    const result = await ttsPlayer.speak({
      id: TTS_PREVIEW_ID,
      text: sampleText,
      speed: ttsCfg.speed,
      speakerId: ttsCfg.speakerId,
      source: 'settings-test'
    })
    if (!result.ok) {
      toast.error(
        t('voice.tts.previewFailed', {
          defaultValue: 'Voice preview failed'
        }),
        { description: result.errorMessage ?? result.errorCode }
      )
    }
  }, [config.tts, t, ttsPlayer])

  const micGranted = permission?.microphone === 'granted'
  const isLocalSherpa = config.provider === 'local-sherpa'
  const showCustomBaseUrl =
    config.provider === 'openai-compatible' || config.provider === 'whisper-local'
  const senseVoiceStatus = localModelsData?.statuses?.['sense-voice-small-int8']
  const senseVoiceInstalled = senseVoiceStatus?.state === 'installed'
  const senseVoiceBusy =
    senseVoiceStatus?.state === 'downloading' ||
    senseVoiceStatus?.state === 'verifying' ||
    senseVoiceStatus?.state === 'extracting' ||
    Boolean(busyModelIds['sense-voice-small-int8'])
  const ttsConfig = config.tts ?? DEFAULT_VOICE_TTS_CONFIG
  const ttsCatalogItems = (localModelsData?.catalog ?? []).filter((item) => item.kind === 'tts')
  const selectedTtsCatalogItem =
    ttsCatalogItems.find((item) => item.id === ttsConfig.localModelId) ?? ttsCatalogItems[0] ?? null
  const isPreviewingTts =
    ttsPlayer.activeId === TTS_PREVIEW_ID && (ttsPlayer.isPlaying || ttsPlayer.isLoading)

  return (
    <div className="w-full space-y-3">
      <SettingsPageHeader
        icon={Mic}
        title={t('voice.title', { defaultValue: 'Voice Input & Steering' })}
        description={t('voice.subtitle', {
          defaultValue:
            'Configure speech-to-text providers, microphone access, and voice steering during desktop takeover.'
        })}
      />

      {/* Block 1: Master Switch & Microphone Permission */}
      <SettingsSectionCard
        title={t('voice.general.title', { defaultValue: 'Voice Status & Microphone' })}
        description={t('voice.general.description', {
          defaultValue: 'Enable voice input and verify system microphone access.'
        })}
        action={
          <Switch
            checked={config.enabled}
            onCheckedChange={(checked) => void updateConfig({ enabled: checked })}
            aria-label={t('voice.general.enableLabel', { defaultValue: 'Enable voice input' })}
          />
        }
      >
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/60 bg-muted/10 px-3 py-2.5 text-xs">
          <div className="flex items-center gap-2">
            {micGranted ? (
              <CheckCircle2 className="size-4 text-emerald-600" />
            ) : (
              <CircleAlert className="size-4 text-amber-600" />
            )}
            <span className="font-medium">
              {t('voice.permission.label', { defaultValue: 'Microphone Permission' })}
            </span>
            <Badge variant={micGranted ? 'secondary' : 'outline'} className="text-[11px]">
              {t(`voice.permission.status.${permission?.microphone ?? 'unknown'}`, {
                defaultValue: permission?.microphone ?? 'unknown'
              })}
            </Badge>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              variant="outline"
              disabled={checkingPerm}
              onClick={() => void refreshPermission()}
            >
              <RefreshCw className={`mr-1.5 size-3.5 ${checkingPerm ? 'animate-spin' : ''}`} />
              {t('voice.permission.check', { defaultValue: 'Check' })}
            </Button>
            {!micGranted && (
              <Button
                size="sm"
                variant="outline"
                disabled={requestingPerm}
                onClick={() => void handleRequestPermission()}
              >
                {t('voice.permission.request', { defaultValue: 'Request Access' })}
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => void handleOpenPermissionSettings()}>
              <ExternalLink className="mr-1.5 size-3.5" />
              {t('voice.permission.openSettings', { defaultValue: 'Open System Settings' })}
            </Button>
          </div>
        </div>
      </SettingsSectionCard>

      {/* Block 2: STT Provider & Credentials */}
      <SettingsSectionCard
        title={t('voice.provider.title', { defaultValue: 'Speech-to-Text Provider' })}
        description={t('voice.provider.description', {
          defaultValue:
            'Choose a speech recognition service. API keys remain in the main process and are never exposed to the renderer.'
        })}
        action={
          <Button
            size="sm"
            variant="outline"
            disabled={testingConnection || !config.enabled}
            onClick={() => void handleTestConnection()}
          >
            {testingConnection ? (
              <Spinner className="mr-1.5 size-3.5" />
            ) : (
              <PlugZap className="mr-1.5 size-3.5" />
            )}
            {t('voice.connection.testButton', { defaultValue: 'Test Connection' })}
          </Button>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label className="text-xs font-medium">
              {t('voice.provider.selectLabel', { defaultValue: 'STT Provider' })}
            </label>
            <Select
              value={config.provider}
              onValueChange={(value) => {
                const nextProvider = value as VoiceSttProviderType
                void updateConfig({
                  provider: nextProvider,
                  model: DEFAULT_MODEL_BY_PROVIDER[nextProvider]
                })
              }}
            >
              <SelectTrigger className="h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {STT_PROVIDERS.map((p) => (
                  <SelectItem key={p} value={p} className="text-xs">
                    {t(`voice.provider.options.${p}`, { defaultValue: p })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {!isLocalSherpa && (
            <div className="space-y-1.5">
              <label className="text-xs font-medium">
                {t('voice.provider.linkedProviderLabel', {
                  defaultValue: 'Link Existing Ola Provider'
                })}
              </label>
              <Select
                value={config.linkedProviderId ?? NONE_LINKED_PROVIDER}
                onValueChange={(value) =>
                  void updateConfig({
                    linkedProviderId: value === NONE_LINKED_PROVIDER ? null : value
                  })
                }
              >
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE_LINKED_PROVIDER} className="text-xs">
                    {t('voice.provider.useCustomCredentials', {
                      defaultValue: 'Use custom API key / URL'
                    })}
                  </SelectItem>
                  {providers.map((provider) => (
                    <SelectItem key={provider.id} value={provider.id} className="text-xs">
                      {provider.name} ({provider.type})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          {showCustomBaseUrl && (
            <div className="space-y-1.5 sm:col-span-2">
              <label className="text-xs font-medium">
                {t('voice.provider.baseUrlLabel', { defaultValue: 'Custom Base URL' })}
              </label>
              <Input
                className="h-8 text-xs"
                value={baseUrlDraft}
                placeholder={
                  config.provider === 'whisper-local'
                    ? 'http://127.0.0.1:8080/v1'
                    : 'https://api.openai.com/v1'
                }
                onChange={(e) => setBaseUrlDraft(e.target.value)}
                onBlur={() => void updateConfig({ customBaseUrl: baseUrlDraft.trim() || null })}
              />
            </div>
          )}

          {!isLocalSherpa && !config.linkedProviderId && config.provider !== 'whisper-local' && (
            <div className="space-y-1.5">
              <label className="text-xs font-medium">
                {t('voice.provider.apiKeyLabel', { defaultValue: 'API Key' })}
              </label>
              <Input
                type="password"
                className="h-8 text-xs"
                value={apiKeyDraft}
                placeholder={
                  config.hasCustomApiKey
                    ? t('voice.provider.apiKeyConfiguredPlaceholder', {
                        defaultValue: '•••••••• (configured, enter to replace)'
                      })
                    : t('voice.provider.apiKeyPlaceholder', {
                        defaultValue: 'sk-...'
                      })
                }
                onChange={(e) => setApiKeyDraft(e.target.value)}
                onBlur={() => {
                  const trimmed = apiKeyDraft.trim()
                  if (trimmed) {
                    void updateConfig({ customApiKey: trimmed })
                    setApiKeyDraft('')
                  }
                }}
              />
            </div>
          )}

          {!isLocalSherpa && (
            <div className="space-y-1.5">
              <label className="text-xs font-medium">
                {t('voice.provider.modelLabel', { defaultValue: 'Model Name' })}
              </label>
              <Input
                className="h-8 text-xs"
                value={modelDraft}
                placeholder={DEFAULT_MODEL_BY_PROVIDER[config.provider]}
                onChange={(e) => setModelDraft(e.target.value)}
                onBlur={() => {
                  const trimmed = modelDraft.trim()
                  if (trimmed && trimmed !== config.model) {
                    void updateConfig({ model: trimmed })
                  }
                }}
              />
            </div>
          )}
        </div>

        {isLocalSherpa && !senseVoiceInstalled && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs">
            <div className="space-y-0.5">
              <div className="font-medium text-amber-800 dark:text-amber-300">
                {t('voice.provider.localAsrMissingTitle', {
                  defaultValue: 'Offline speech recognition model not installed'
                })}
              </div>
              <div className="text-[11px] text-amber-700/90 dark:text-amber-300/80">
                {t('voice.provider.localAsrMissingDesc', {
                  defaultValue:
                    'Download SenseVoiceSmall (int8, ~228MB) once to use offline recognition with zero API keys.'
                })}
              </div>
            </div>
            <Button
              size="sm"
              variant="outline"
              disabled={senseVoiceBusy}
              onClick={() => void handleDownloadModel('sense-voice-small-int8')}
            >
              {senseVoiceBusy ? (
                <Spinner className="mr-1.5 size-3.5" />
              ) : (
                <Download className="mr-1.5 size-3.5" />
              )}
              {senseVoiceBusy
                ? t('voice.localModels.downloadingPercent', {
                    percent: Math.round(senseVoiceStatus?.progressPercent ?? 0),
                    defaultValue: 'Downloading {{percent}}%'
                  })
                : t('voice.provider.downloadSenseVoiceButton', {
                    defaultValue: 'Download SenseVoiceSmall (~228MB)'
                  })}
            </Button>
          </div>
        )}

        {connectionResult && (
          <div
            className={`mt-2 rounded-md border px-3 py-2 text-xs ${
              connectionResult.ok
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'border-destructive/40 bg-destructive/10 text-destructive'
            }`}
          >
            {connectionResult.ok
              ? t('voice.connection.okDetail', {
                  latency: connectionResult.latencyMs ?? 0,
                  defaultValue: 'Connected successfully ({{latency}}ms)'
                })
              : (connectionResult.errorMessage ?? connectionResult.errorCode)}
          </div>
        )}
      </SettingsSectionCard>

      {/* Block 3: Recognition Preferences & Microphone Test */}
      <SettingsSectionCard
        title={t('voice.recognition.title', { defaultValue: 'Recognition & Microphone' })}
        description={t('voice.recognition.description', {
          defaultValue: 'Configure language preference, chat behavior, and test your microphone.'
        })}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label className="text-xs font-medium">
              {t('voice.recognition.languageLabel', { defaultValue: 'Recognition Language' })}
            </label>
            <Select
              value={config.language}
              onValueChange={(value) =>
                void updateConfig({ language: value as VoiceConfig['language'] })
              }
            >
              <SelectTrigger className="h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="auto" className="text-xs">
                  {t('voice.recognition.languages.auto', { defaultValue: 'Auto-detect' })}
                </SelectItem>
                <SelectItem value="zh" className="text-xs">
                  {t('voice.recognition.languages.zh', { defaultValue: 'Chinese' })}
                </SelectItem>
                <SelectItem value="en" className="text-xs">
                  {t('voice.recognition.languages.en', { defaultValue: 'English' })}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium">
              {t('voice.recognition.deviceLabel', { defaultValue: 'Microphone Device' })}
            </label>
            <Select
              value={config.inputDeviceId ?? SYSTEM_DEFAULT_DEVICE}
              onValueChange={(value) =>
                void updateConfig({
                  inputDeviceId: value === SYSTEM_DEFAULT_DEVICE ? null : value
                })
              }
            >
              <SelectTrigger className="h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={SYSTEM_DEFAULT_DEVICE} className="text-xs">
                  {t('voice.recognition.systemDefault', { defaultValue: 'System Default' })}
                </SelectItem>
                {audioDevices.map((device) => (
                  <SelectItem key={device.deviceId} value={device.deviceId} className="text-xs">
                    {device.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="mt-3 flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-muted/10 px-3 py-2">
          <div className="space-y-0.5">
            <div className="text-xs font-medium">
              {t('voice.recognition.chatAutoSendLabel', {
                defaultValue: 'Auto-send after chat transcription'
              })}
            </div>
            <div className="text-[11px] text-muted-foreground">
              {t('voice.recognition.chatAutoSendDesc', {
                defaultValue:
                  'When off, transcribed text is inserted into the input box so you can review or edit before sending.'
              })}
            </div>
          </div>
          <Switch
            checked={config.chatAutoSend}
            onCheckedChange={(checked) => void updateConfig({ chatAutoSend: checked })}
          />
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg border border-border/60 bg-muted/10 px-3 py-2.5">
          <Button
            size="sm"
            variant={testRecState === 'listening' ? 'destructive' : 'outline'}
            disabled={!config.enabled || testRecState === 'transcribing'}
            onClick={() => void toggleTestVoice()}
          >
            {testRecState === 'transcribing' ? (
              <Spinner className="mr-1.5 size-3.5" />
            ) : testRecState === 'listening' ? (
              <Square className="mr-1.5 size-3 fill-current" />
            ) : (
              <Mic className="mr-1.5 size-3.5" />
            )}
            {testRecState === 'listening'
              ? t('voice.testVoice.stop', { defaultValue: 'Stop & Transcribe' })
              : testRecState === 'transcribing'
                ? t('voice.testVoice.transcribing', { defaultValue: 'Transcribing...' })
                : t('voice.testVoice.button', { defaultValue: 'Test Voice' })}
          </Button>

          {testRecState === 'listening' && (
            <div className="flex h-2 w-24 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full bg-red-500 transition-[width] duration-75"
                style={{ width: `${Math.min(100, Math.round(testRecLevel * 100))}%` }}
              />
            </div>
          )}

          {testTranscript && (
            <div className="min-w-0 flex-1 text-xs">
              <span className="font-medium">“{testTranscript.text}”</span>
              <span className="ml-2 text-[11px] text-muted-foreground">
                ({testTranscript.durationMs}ms)
              </span>
            </div>
          )}
        </div>
      </SettingsSectionCard>

      {/* Block 4: Desktop Takeover Voice Steering */}
      <SettingsSectionCard
        title={t('voice.desktopSteering.title', {
          defaultValue: 'Desktop Takeover Voice Steering'
        })}
        description={t('voice.desktopSteering.description', {
          defaultValue:
            'Steer active desktop automation tasks hands-free without stealing focus from the controlled application.'
        })}
        action={
          <Switch
            checked={config.desktopSteeringEnabled}
            onCheckedChange={(checked) => void updateConfig({ desktopSteeringEnabled: checked })}
          />
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label className="text-xs font-medium">
              {t('voice.desktopSteering.shortcutLabel', {
                defaultValue: 'Global Steering Shortcut'
              })}
            </label>
            <Input
              className="h-8 font-mono text-xs"
              value={shortcutDraft}
              placeholder="Alt+Shift+V"
              onChange={(e) => setShortcutDraft(e.target.value)}
              onBlur={() => {
                const trimmed = shortcutDraft.trim()
                if (trimmed && trimmed !== config.globalShortcut) {
                  void updateConfig({ globalShortcut: trimmed })
                }
              }}
            />
            <p className="text-[11px] text-muted-foreground">
              {t('voice.desktopSteering.shortcutHint', {
                defaultValue:
                  'Active only while desktop takeover is running or paused (Electron Accelerator format, e.g. Alt+Shift+V).'
              })}
            </p>
            {config.shortcutConflict && (
              <p className="text-[11px] text-amber-600 dark:text-amber-400">
                {t('voice.desktopSteering.shortcutConflict', {
                  defaultValue:
                    'Shortcut registration conflicted with another app. Try a different key combination.'
                })}
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium">
              {t('voice.desktopSteering.silenceTimeoutLabel', {
                defaultValue: 'Silence Auto-Stop (ms)'
              })}
            </label>
            <Input
              type="number"
              min={0}
              max={15000}
              step={100}
              className="h-8 text-xs"
              value={silenceDraft}
              onChange={(e) => setSilenceDraft(e.target.value)}
              onBlur={() => {
                const parsed = Number.parseInt(silenceDraft, 10)
                if (!Number.isNaN(parsed) && parsed >= 0 && parsed !== config.silenceAutoStopMs) {
                  void updateConfig({ silenceAutoStopMs: parsed })
                }
              }}
            />
            <p className="text-[11px] text-muted-foreground">
              {t('voice.desktopSteering.silenceTimeoutHint', {
                defaultValue: 'Automatically stop recording after silence (0 disables auto-stop).'
              })}
            </p>
          </div>
        </div>
      </SettingsSectionCard>
      {/* Block 5: Local Offline Models (sherpa-onnx) */}
      <SettingsSectionCard
        title={t('voice.localModels.title', { defaultValue: 'Local Offline Models (sherpa-onnx)' })}
        description={t('voice.localModels.description', {
          defaultValue:
            'Download quantized CPU models for private offline speech recognition and text-to-speech across macOS, Windows, and Linux.'
        })}
        action={
          <div className="flex items-center gap-2">
            <Badge
              variant={localModelsData?.runtimeAvailable ? 'secondary' : 'outline'}
              className="text-[11px]"
            >
              {localModelsData?.runtimeAvailable
                ? t('voice.localModels.runtimeReady', { defaultValue: 'Runtime Ready' })
                : t('voice.localModels.runtimeUnavailable', {
                    defaultValue: 'Runtime Not Installed'
                  })}
            </Badge>
            <Button
              size="sm"
              variant="outline"
              disabled={loadingLocalModels}
              onClick={() => void loadLocalModels()}
            >
              <RefreshCw
                className={`mr-1.5 size-3.5 ${loadingLocalModels ? 'animate-spin' : ''}`}
              />
              {t('voice.localModels.refresh', { defaultValue: 'Refresh' })}
            </Button>
          </div>
        }
      >
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/60 bg-muted/10 px-3 py-2 text-xs">
          <div className="flex items-center gap-2">
            <HardDrive className="size-3.5 text-muted-foreground" />
            <span className="font-medium">
              {t('voice.localModels.mirrorLabel', { defaultValue: 'Download Mirror' })}
            </span>
          </div>
          <div className="w-44">
            <Select
              value={config.modelMirror ?? 'auto'}
              onValueChange={(value) =>
                void updateConfig({ modelMirror: value as VoiceModelMirrorId })
              }
            >
              <SelectTrigger className="h-7 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {MODEL_MIRRORS.map((mirror) => (
                  <SelectItem key={mirror} value={mirror} className="text-xs">
                    {t(`voice.localModels.mirrors.${mirror}`, { defaultValue: mirror })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="mt-3 space-y-2">
          {(localModelsData?.catalog ?? []).map((item) => {
            const status = localModelsData?.statuses?.[item.id]
            const state = status?.state ?? 'not-installed'
            const isActiveTransfer =
              state === 'downloading' || state === 'verifying' || state === 'extracting'
            const isBusy = Boolean(busyModelIds[item.id])
            const progress = Math.min(100, Math.max(0, Math.round(status?.progressPercent ?? 0)))

            return (
              <div
                key={item.id}
                className="rounded-lg border border-border/60 bg-muted/10 px-3 py-2.5 text-xs"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium">{item.name}</span>
                      <Badge variant="outline" className="text-[10px] uppercase">
                        {item.kind}
                      </Badge>
                      {item.recommended && (
                        <Badge variant="secondary" className="text-[10px]">
                          {t('voice.localModels.recommended', { defaultValue: 'Recommended' })}
                        </Badge>
                      )}
                      <span className="text-[11px] text-muted-foreground">
                        {formatBytes(item.sizeBytes)}
                      </span>
                    </div>
                    <p className="text-[11px] text-muted-foreground">{item.description}</p>
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                      <span>{item.languages.join(' · ')}</span>
                      <span>·</span>
                      <span>{t(`voice.localModels.states.${state}`, { defaultValue: state })}</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    {isActiveTransfer ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => void handleCancelModelDownload(item.id)}
                      >
                        <X className="mr-1 size-3.5" />
                        {t('voice.localModels.cancel', { defaultValue: 'Cancel' })}
                      </Button>
                    ) : state === 'installed' ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={isBusy}
                        onClick={() => void handleDeleteModel(item.id)}
                      >
                        <Trash2 className="mr-1 size-3.5 text-destructive" />
                        {t('voice.localModels.delete', { defaultValue: 'Delete' })}
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={isBusy}
                        onClick={() => void handleDownloadModel(item.id)}
                      >
                        {isBusy ? (
                          <Spinner className="mr-1.5 size-3.5" />
                        ) : (
                          <Download className="mr-1.5 size-3.5" />
                        )}
                        {t('voice.localModels.download', { defaultValue: 'Download' })}
                      </Button>
                    )}
                  </div>
                </div>

                {isActiveTransfer && (
                  <div className="mt-2 space-y-1">
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full bg-primary transition-[width] duration-150"
                        style={{ width: `${progress}%` }}
                      />
                    </div>
                    <div className="flex justify-between text-[10px] text-muted-foreground">
                      <span>{t(`voice.localModels.states.${state}`, { defaultValue: state })}</span>
                      <span>{progress}%</span>
                    </div>
                  </div>
                )}

                {state === 'error' && status?.errorMessage && (
                  <p className="mt-1.5 text-[11px] text-destructive">{status.errorMessage}</p>
                )}
              </div>
            )
          })}
        </div>
      </SettingsSectionCard>

      {/* Block 6: Voice Read-Aloud (TTS) */}
      <SettingsSectionCard
        title={t('voice.tts.title', { defaultValue: 'Voice Read-Aloud (TTS)' })}
        description={t('voice.tts.description', {
          defaultValue:
            'Read assistant messages aloud and optionally announce key desktop takeover events using offline or cloud TTS.'
        })}
        action={
          <Switch
            checked={ttsConfig.enabled}
            onCheckedChange={(checked) => void updateTtsConfig({ enabled: checked })}
            aria-label={t('voice.tts.enableLabel', { defaultValue: 'Enable voice read-aloud' })}
          />
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label className="text-xs font-medium">
              {t('voice.tts.providerLabel', { defaultValue: 'TTS Engine' })}
            </label>
            <Select
              value={ttsConfig.provider}
              onValueChange={(value) =>
                void updateTtsConfig({ provider: value as VoiceTtsProviderType })
              }
            >
              <SelectTrigger className="h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TTS_PROVIDERS.map((p) => (
                  <SelectItem key={p} value={p} className="text-xs">
                    {t(`voice.tts.providers.${p}`, { defaultValue: p })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {ttsConfig.provider === 'local-sherpa' && (
            <div className="space-y-1.5">
              <label className="text-xs font-medium">
                {t('voice.tts.localModelLabel', { defaultValue: 'Local TTS Model' })}
              </label>
              <Select
                value={ttsConfig.localModelId}
                onValueChange={(value) =>
                  void updateTtsConfig({
                    localModelId: value as VoiceTtsConfig['localModelId'],
                    speakerId: 0
                  })
                }
              >
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="kokoro-multi-lang-v1-int8" className="text-xs">
                    Kokoro-82M (zh/en int8)
                  </SelectItem>
                  <SelectItem value="vits-melo-tts-zh-en" className="text-xs">
                    VITS-MeloTTS (zh/en)
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}

          {ttsConfig.provider === 'local-sherpa' &&
            selectedTtsCatalogItem?.speakers &&
            selectedTtsCatalogItem.speakers.length > 0 && (
              <div className="space-y-1.5">
                <label className="text-xs font-medium">
                  {t('voice.tts.speakerLabel', { defaultValue: 'Voice / Speaker' })}
                </label>
                <Select
                  value={String(ttsConfig.speakerId)}
                  onValueChange={(value) =>
                    void updateTtsConfig({ speakerId: Number.parseInt(value, 10) || 0 })
                  }
                >
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {selectedTtsCatalogItem.speakers.map((speaker) => (
                      <SelectItem key={speaker.id} value={String(speaker.id)} className="text-xs">
                        {speaker.label} ({speaker.lang})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs font-medium">
              <label>{t('voice.tts.speedLabel', { defaultValue: 'Speech Speed' })}</label>
              <span className="font-mono text-[11px] text-muted-foreground">
                {ttsConfig.speed.toFixed(1)}x
              </span>
            </div>
            <input
              type="range"
              min={0.6}
              max={1.6}
              step={0.1}
              value={ttsConfig.speed}
              onChange={(e) => {
                const next = Number.parseFloat(e.target.value)
                if (!Number.isNaN(next)) {
                  void updateTtsConfig({ speed: next })
                }
              }}
              className="h-8 w-full accent-primary"
            />
          </div>
        </div>

        <div className="mt-3 flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-muted/10 px-3 py-2">
          <div className="space-y-0.5">
            <div className="text-xs font-medium">
              {t('voice.tts.announceDesktopLabel', {
                defaultValue: 'Announce desktop takeover events'
              })}
            </div>
            <div className="text-[11px] text-muted-foreground">
              {t('voice.tts.announceDesktopDesc', {
                defaultValue:
                  'Play brief voice status updates when desktop automation pauses, finishes, or needs approval without stealing focus.'
              })}
            </div>
          </div>
          <Switch
            checked={ttsConfig.announceDesktopEvents}
            onCheckedChange={(checked) => void updateTtsConfig({ announceDesktopEvents: checked })}
          />
        </div>

        <div className="mt-3 flex items-center gap-2">
          <Button
            size="sm"
            variant={isPreviewingTts ? 'destructive' : 'outline'}
            disabled={!ttsConfig.enabled || ttsConfig.provider === 'disabled'}
            onClick={() => void handlePreviewTts()}
          >
            {ttsPlayer.activeId === TTS_PREVIEW_ID && ttsPlayer.isLoading ? (
              <Spinner className="mr-1.5 size-3.5" />
            ) : isPreviewingTts ? (
              <Square className="mr-1.5 size-3 fill-current" />
            ) : (
              <Volume2 className="mr-1.5 size-3.5" />
            )}
            {isPreviewingTts
              ? t('voice.tts.stopPreview', { defaultValue: 'Stop Preview' })
              : t('voice.tts.previewButton', { defaultValue: 'Preview Voice' })}
          </Button>
        </div>
      </SettingsSectionCard>
    </div>
  )
}
