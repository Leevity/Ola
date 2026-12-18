import * as React from 'react'
import { Mic, Square } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@renderer/components/ui/button'
import { Spinner } from '@renderer/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { useVoiceRecorder } from '@renderer/hooks/use-voice-recorder'
import { IPC } from '@renderer/lib/ipc/channels'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { cn } from '@renderer/lib/utils'
import { DEFAULT_VOICE_CONFIG, type VoiceConfig } from '../../../../../shared/voice'

export interface VoiceInputButtonProps {
  disabled?: boolean
  onTranscript: (text: string, autoSend: boolean) => void
  sessionId?: string | null
  className?: string
}

function formatElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

export function VoiceInputButton({
  disabled = false,
  onTranscript,
  sessionId,
  className
}: VoiceInputButtonProps): React.JSX.Element | null {
  const { t } = useTranslation('chat')
  const [config, setConfig] = React.useState<VoiceConfig>(DEFAULT_VOICE_CONFIG)
  const [configLoaded, setConfigLoaded] = React.useState(false)

  const loadConfig = React.useCallback(async (): Promise<VoiceConfig> => {
    try {
      const result = (await ipcClient.invoke(IPC.VOICE_CONFIG_GET)) as VoiceConfig | null
      if (result && typeof result === 'object') {
        setConfig(result)
        setConfigLoaded(true)
        return result
      }
    } catch {
      // Fall back to default config if voice IPC is not yet available
    }
    setConfigLoaded(true)
    return DEFAULT_VOICE_CONFIG
  }, [])

  React.useEffect(() => {
    void loadConfig()
    const off = ipcClient.on(IPC.VOICE_STATE_CHANGED, (data: unknown) => {
      if (!data || typeof data !== 'object') return
      const payload = data as { config?: VoiceConfig }
      if (payload.config && typeof payload.config === 'object') {
        setConfig(payload.config)
        setConfigLoaded(true)
      }
    })
    return () => {
      off()
    }
  }, [loadConfig])

  const handleOpenMicSettings = React.useCallback(() => {
    void ipcClient.invoke(IPC.VOICE_OPEN_PERMISSION_SETTINGS).catch(() => {})
  }, [])

  const { state, level, elapsedMs, start, stop, cancel } = useVoiceRecorder({
    target: 'chat',
    language: config.language,
    silenceAutoStopMs: config.silenceAutoStopMs,
    maxDurationMs: config.maxDurationMs,
    inputDeviceId: config.inputDeviceId,
    context: sessionId ? { sessionId } : undefined,
    onResult: (result) => {
      const trimmed = result.text.trim()
      if (!trimmed) {
        toast.info(
          t('voice.emptyResult', {
            defaultValue: 'No speech was recognized. Please try again.'
          })
        )
        return
      }
      onTranscript(trimmed, config.chatAutoSend)
    },
    onError: (code, message) => {
      if (code === 'MIC_PERMISSION_DENIED' || /NotAllowedError/i.test(message)) {
        toast.error(
          t('voice.permissionDeniedTitle', {
            defaultValue: 'Microphone permission is required'
          }),
          {
            description: t('voice.permissionDeniedDesc', {
              defaultValue: 'Allow microphone access in System Settings to use voice input.'
            }),
            action: {
              label: t('voice.openMicSettings', {
                defaultValue: 'Open Microphone Settings'
              }),
              onClick: handleOpenMicSettings
            }
          }
        )
        return
      }

      if (code === 'AUDIO_TOO_SHORT') {
        toast.info(
          t('voice.audioTooShort', {
            defaultValue: 'Recording was too short. Hold or speak a bit longer.'
          })
        )
        return
      }

      toast.error(
        t('voice.transcribeFailed', {
          defaultValue: 'Voice transcription failed'
        }),
        {
          description: message || code
        }
      )
    }
  })

  const isListening = state === 'listening'
  const isTranscribing = state === 'transcribing'

  React.useEffect(() => {
    if (!isListening) return
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        cancel()
      }
    }
    window.addEventListener('keydown', handleKeyDown, true)
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [cancel, isListening])

  const handleClick = React.useCallback(async () => {
    if (isListening) {
      await stop()
      return
    }
    if (isTranscribing) return
    const latest = await loadConfig()
    if (!latest.enabled) {
      toast.info(
        t('voice.disabledNotice', {
          defaultValue: 'Voice input is disabled in Settings.'
        })
      )
      return
    }
    await start()
  }, [isListening, isTranscribing, loadConfig, start, stop, t])

  if (configLoaded && !config.enabled) {
    return null
  }

  if (isListening) {
    const bar1 = Math.max(25, Math.min(100, Math.round(level * 85 + 20)))
    const bar2 = Math.max(30, Math.min(100, Math.round(level * 115 + 25)))
    const bar3 = Math.max(25, Math.min(100, Math.round(level * 90 + 18)))

    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => void handleClick()}
            aria-label={t('voice.stopTooltip', {
              defaultValue: 'Stop recording (Esc to cancel)'
            })}
            className={cn(
              'h-7 gap-1.5 rounded-full border border-red-500/40 bg-red-500/10 px-2 text-red-600 hover:bg-red-500/20 dark:text-red-400',
              className
            )}
          >
            <span className="relative flex size-2 shrink-0">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-500 opacity-75" />
              <span className="relative inline-flex size-2 rounded-full bg-red-500" />
            </span>
            <span className="flex h-3 items-end gap-[2px]" aria-hidden="true">
              <span
                className="w-[2px] rounded-full bg-current transition-[height] duration-75"
                style={{ height: `${bar1}%` }}
              />
              <span
                className="w-[2px] rounded-full bg-current transition-[height] duration-75"
                style={{ height: `${bar2}%` }}
              />
              <span
                className="w-[2px] rounded-full bg-current transition-[height] duration-75"
                style={{ height: `${bar3}%` }}
              />
            </span>
            <span className="font-mono text-[11px] tabular-nums">{formatElapsed(elapsedMs)}</span>
            <Square className="size-2.5 fill-current" aria-hidden="true" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          {t('voice.stopTooltip', {
            defaultValue: 'Click to stop & transcribe (Esc to cancel)'
          })}
        </TooltipContent>
      </Tooltip>
    )
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={disabled || isTranscribing}
          onClick={() => void handleClick()}
          aria-label={
            isTranscribing
              ? t('voice.transcribingTooltip', { defaultValue: 'Transcribing voice...' })
              : t('voice.startTooltip', { defaultValue: 'Voice input' })
          }
          className={cn('composer-control size-7 rounded-full', className)}
        >
          {isTranscribing ? <Spinner className="size-3.5" /> : <Mic className="size-3.5" />}
        </Button>
      </TooltipTrigger>
      <TooltipContent>
        {isTranscribing
          ? t('voice.transcribingTooltip', { defaultValue: 'Transcribing voice...' })
          : t('voice.startTooltip', { defaultValue: 'Voice input' })}
      </TooltipContent>
    </Tooltip>
  )
}
