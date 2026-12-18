import type React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  CheckCircle2,
  ChevronDown,
  CircleDashed,
  ExternalLink,
  GripVertical,
  Loader2,
  Mic,
  Pause,
  Play,
  Square,
  XCircle
} from 'lucide-react'
import {
  DEFAULT_DESKTOP_HUD_SNAPSHOT,
  type DesktopHudSnapshot,
  type DesktopHudStepItem
} from '../../../../shared/desktop-automation'
import { IPC } from '../../../../shared/ipc/contract'
import {
  DEFAULT_VOICE_CONFIG,
  type VoiceConfig,
  type VoiceHudTriggerPayload,
  type VoiceTranscribeResult
} from '../../../../shared/voice'
import { useVoiceRecorder } from '@renderer/hooks/use-voice-recorder'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'

const HUD_STRINGS = {
  zh: {
    runningDefault: '正在操控桌面…',
    pausedTitle: '已暂停（等待你操作）',
    stoppingTitle: '正在停止…',
    stepLabel: (n: number) => `第 ${n} 步`,
    pause: '暂停',
    resume: '继续',
    stop: '停止',
    backToOla: '回到 Ola',
    escHint: '连按两次 Esc 也可随时急停',
    modeBackground: '后台操控',
    modeDrive: '前台接管',
    modeGuide: '视觉引导',
    modeDryRun: '演练模式',
    emptySteps: '暂无最近步骤',
    voiceListening: '正在听你指挥…',
    voiceTranscribing: '正在识别…',
    voiceSent: (text: string) => `「${text}」已发送指挥`,
    voiceQueuedPaused: '已注入指令，点击继续执行',
    voicePaused: '已语音暂停',
    voiceResumed: '已语音继续',
    voiceStopped: '已语音停止',
    voiceFocusMain: '已切回 Ola',
    voiceError: (msg: string) => `语音失败：${msg}`,
    voiceButtonTitle: '语音指挥',
    voiceStopTitle: '结束录音'
  },
  en: {
    runningDefault: 'Controlling desktop…',
    pausedTitle: 'Paused (waiting for you)',
    stoppingTitle: 'Stopping…',
    stepLabel: (n: number) => `Step ${n}`,
    pause: 'Pause',
    resume: 'Resume',
    stop: 'Stop',
    backToOla: 'Back to Ola',
    escHint: 'Press Esc twice anytime to emergency stop',
    modeBackground: 'Background',
    modeDrive: 'Foreground Takeover',
    modeGuide: 'Visual Guide',
    modeDryRun: 'Dry Run',
    emptySteps: 'No recent steps',
    voiceListening: 'Listening for command…',
    voiceTranscribing: 'Transcribing…',
    voiceSent: (text: string) => `Sent: "${text}"`,
    voiceQueuedPaused: 'Instruction queued, click Resume',
    voicePaused: 'Paused by voice',
    voiceResumed: 'Resumed by voice',
    voiceStopped: 'Stopped by voice',
    voiceFocusMain: 'Switched to Ola',
    voiceError: (msg: string) => `Voice error: ${msg}`,
    voiceButtonTitle: 'Voice command',
    voiceStopTitle: 'Stop recording'
  }
} as const

function useHudStrings() {
  const [lang, setLang] = useState<'zh' | 'en'>(() =>
    typeof navigator !== 'undefined' && navigator.language.toLowerCase().startsWith('zh')
      ? 'zh'
      : 'en'
  )

  useEffect(() => {
    let active = true
    void ipcClient
      .invoke(IPC.SETTINGS_GET, 'language')
      .then((res) => {
        if (!active || typeof res !== 'string') return
        const normalized = res.toLowerCase()
        if (normalized === 'zh' || normalized.startsWith('zh-')) {
          setLang('zh')
        } else if (normalized === 'en' || normalized.startsWith('en-')) {
          setLang('en')
        }
      })
      .catch(() => {
        // Fall back to navigator.language
      })
    return () => {
      active = false
    }
  }, [])

  return lang === 'zh' ? HUD_STRINGS.zh : HUD_STRINGS.en
}

function formatDuration(startedAt: number | null, nowMs: number): string {
  if (!startedAt) return '00:00'
  const totalSec = Math.max(0, Math.floor((nowMs - startedAt) / 1000))
  const mm = String(Math.floor(totalSec / 60)).padStart(2, '0')
  const ss = String(totalSec % 60).padStart(2, '0')
  return `${mm}:${ss}`
}

const DRAG_STYLE = { WebkitAppRegion: 'drag' } as React.CSSProperties
const NO_DRAG_STYLE = { WebkitAppRegion: 'no-drag' } as React.CSSProperties

function StepStatusIcon({ status }: { status: DesktopHudStepItem['status'] }): React.JSX.Element {
  if (status === 'done') return <CheckCircle2 className="size-3.5 shrink-0 text-emerald-400" />
  if (status === 'failed') return <XCircle className="size-3.5 shrink-0 text-rose-400" />
  if (status === 'paused') return <Pause className="size-3.5 shrink-0 text-amber-400" />
  return <CircleDashed className="size-3.5 shrink-0 animate-spin text-sky-400" />
}

const VOICE_FEEDBACK_DURATION_MS = 3500

interface VoiceFeedbackBanner {
  kind: 'info' | 'error'
  text: string
}

function VoiceWaveformBars({ level }: { level: number }): React.JSX.Element {
  const clamped = Math.max(0, Math.min(1, level))
  const heights = [
    Math.max(4, Math.round(4 + clamped * 8)),
    Math.max(5, Math.round(5 + clamped * 11)),
    Math.max(4, Math.round(4 + clamped * 7))
  ]
  return (
    <span className="flex h-3 items-center gap-[1.5px]" aria-hidden="true">
      {heights.map((h, idx) => (
        <span
          key={idx}
          style={{ height: `${h}px` }}
          className="w-[2px] rounded-full bg-rose-300 transition-[height] duration-75"
        />
      ))}
    </span>
  )
}

export function DesktopControlHud(): React.JSX.Element {
  const s = useHudStrings()
  const [snapshot, setSnapshot] = useState<DesktopHudSnapshot>(DEFAULT_DESKTOP_HUD_SNAPSHOT)
  const [expanded, setExpanded] = useState(false)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [stoppingLocal, setStoppingLocal] = useState(false)
  const [voiceConfig, setVoiceConfig] = useState<VoiceConfig>(DEFAULT_VOICE_CONFIG)
  const [voiceFeedback, setVoiceFeedback] = useState<VoiceFeedbackBanner | null>(null)

  const snapshotRef = useRef(snapshot)
  snapshotRef.current = snapshot
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const showVoiceFeedback = useCallback((kind: 'info' | 'error', text: string) => {
    if (feedbackTimerRef.current) {
      clearTimeout(feedbackTimerRef.current)
      feedbackTimerRef.current = null
    }
    setVoiceFeedback({ kind, text })
    feedbackTimerRef.current = setTimeout(() => {
      feedbackTimerRef.current = null
      setVoiceFeedback(null)
    }, VOICE_FEEDBACK_DURATION_MS)
  }, [])

  const handleVoiceResult = useCallback(
    (result: VoiceTranscribeResult) => {
      if (result.fastCommand === 'pause') {
        showVoiceFeedback('info', s.voicePaused)
      } else if (result.fastCommand === 'resume') {
        showVoiceFeedback('info', s.voiceResumed)
      } else if (result.fastCommand === 'stop') {
        showVoiceFeedback('info', s.voiceStopped)
      } else if (result.fastCommand === 'focus-main') {
        showVoiceFeedback('info', s.voiceFocusMain)
      } else if (snapshotRef.current.status === 'paused') {
        showVoiceFeedback('info', s.voiceQueuedPaused)
      } else {
        showVoiceFeedback('info', s.voiceSent(result.text))
      }
    },
    [s, showVoiceFeedback]
  )

  const handleVoiceError = useCallback(
    (_code: string, message: string) => {
      showVoiceFeedback('error', s.voiceError(message))
    },
    [s, showVoiceFeedback]
  )

  const recorder = useVoiceRecorder({
    target: 'desktop-steer',
    silenceAutoStopMs: voiceConfig.silenceAutoStopMs,
    maxDurationMs: voiceConfig.maxDurationMs,
    inputDeviceId: voiceConfig.inputDeviceId,
    language: voiceConfig.language,
    context: {
      workspaceId: snapshot.activeWorkspaceId ?? undefined,
      activeApp: snapshot.targetApp,
      currentAction: snapshot.currentAction
    },
    onResult: handleVoiceResult,
    onError: handleVoiceError
  })

  useEffect(() => {
    let active = true
    void ipcClient
      .invoke(IPC.VOICE_CONFIG_GET)
      .then((res) => {
        if (active && res && typeof res === 'object') {
          setVoiceConfig({ ...DEFAULT_VOICE_CONFIG, ...(res as Partial<VoiceConfig>) })
        }
      })
      .catch(() => {
        // Voice config unavailable; keep defaults
      })
    const off = ipcClient.on(IPC.VOICE_STATE_CHANGED, (data: unknown) => {
      if (!active || !data || typeof data !== 'object') return
      const payload = data as { config?: Partial<VoiceConfig> }
      if (payload.config && typeof payload.config === 'object') {
        setVoiceConfig({ ...DEFAULT_VOICE_CONFIG, ...payload.config })
      }
    })
    return () => {
      active = false
      off()
    }
  }, [])

  useEffect(() => {
    const off = ipcClient.on(IPC.VOICE_HUD_TRIGGER, (payload: unknown) => {
      if (!payload || typeof payload !== 'object') return
      const { action } = payload as Partial<VoiceHudTriggerPayload>
      if (action === 'toggle') {
        void recorder.toggle()
      } else if (action === 'start') {
        void recorder.start()
      } else if (action === 'stop') {
        void recorder.stop()
      }
    })
    return () => {
      off()
    }
  }, [recorder.start, recorder.stop, recorder.toggle])

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current) {
        clearTimeout(feedbackTimerRef.current)
        feedbackTimerRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    let active = true
    void ipcClient
      .invoke(IPC.DESKTOP_AUTOMATION_HUD_STATE_GET)
      .then((res) => {
        if (active && res && typeof res === 'object') {
          setSnapshot(res as DesktopHudSnapshot)
        }
      })
      .catch((err) => {
        console.warn('[DesktopControlHud] Failed to fetch initial HUD state:', err)
      })

    const off = ipcClient.on(IPC.DESKTOP_AUTOMATION_HUD_STATE_CHANGED, (data: unknown) => {
      if (!active || !data || typeof data !== 'object') return
      const next = data as DesktopHudSnapshot
      setSnapshot(next)
      if (!next.visible) {
        setExpanded(false)
        setStoppingLocal(false)
        recorder.cancel()
      } else if (next.status !== 'stopping') {
        setStoppingLocal(false)
      }
    })

    return () => {
      active = false
      off()
    }
  }, [recorder.cancel])

  // Freeze timer while paused, stopping, or idle; tick every second while running.
  useEffect(() => {
    if (snapshot.status !== 'running' || stoppingLocal || !snapshot.startedAt) return
    setNowMs(Date.now())
    const timer = setInterval(() => setNowMs(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [snapshot.status, stoppingLocal, snapshot.startedAt])

  const isPaused = snapshot.status === 'paused'
  const isStopping = stoppingLocal || snapshot.status === 'stopping'

  const toggleExpanded = (): void => {
    const next = !expanded
    setExpanded(next)
    void ipcClient.invoke(IPC.DESKTOP_AUTOMATION_HUD_RESIZE, { expanded: next }).catch((err) => {
      console.warn('[DesktopControlHud] Failed to resize HUD:', err)
    })
  }

  const handlePauseOrResume = (): void => {
    if (isStopping) return
    if (isPaused) {
      void ipcClient.invoke(IPC.DESKTOP_AUTOMATION_RESUME).catch((err) => {
        console.warn('[DesktopControlHud] Failed to resume desktop automation:', err)
      })
    } else {
      void ipcClient
        .invoke(IPC.DESKTOP_AUTOMATION_PAUSE, { reason: 'user clicked HUD pause' })
        .catch((err) => {
          console.warn('[DesktopControlHud] Failed to pause desktop automation:', err)
        })
    }
  }

  const handleStop = (): void => {
    if (isStopping) return
    setStoppingLocal(true)
    void ipcClient.invoke(IPC.DESKTOP_AUTOMATION_STOP, { reason: 'hud stop' }).catch((err) => {
      console.warn('[DesktopControlHud] Failed to stop desktop automation:', err)
      setStoppingLocal(false)
    })
  }

  const handleFocusMain = (): void => {
    void ipcClient.invoke(IPC.DESKTOP_AUTOMATION_HUD_FOCUS_MAIN).catch((err) => {
      console.warn('[DesktopControlHud] Failed to focus main window:', err)
    })
  }

  const modeLabel =
    snapshot.mode === 'drive'
      ? s.modeDrive
      : snapshot.mode === 'guide'
        ? s.modeGuide
        : snapshot.mode === 'dry-run'
          ? s.modeDryRun
          : s.modeBackground

  const isVoiceListening = recorder.state === 'listening'
  const isVoiceTranscribing = recorder.state === 'transcribing'

  const primaryText = isVoiceListening
    ? s.voiceListening
    : isVoiceTranscribing
      ? s.voiceTranscribing
      : voiceFeedback
        ? voiceFeedback.text
        : isStopping
          ? s.stoppingTitle
          : isPaused
            ? s.pausedTitle
            : snapshot.currentAction || s.runningDefault

  const primaryTextClass = isVoiceListening
    ? 'text-rose-200'
    : isVoiceTranscribing
      ? 'text-sky-200'
      : voiceFeedback?.kind === 'error'
        ? 'text-rose-300'
        : voiceFeedback?.kind === 'info'
          ? 'text-emerald-200'
          : 'text-zinc-100'

  const dotClass = isVoiceListening
    ? 'bg-rose-500 animate-pulse'
    : isVoiceTranscribing
      ? 'bg-sky-400 animate-pulse'
      : isStopping
        ? 'bg-zinc-400'
        : isPaused
          ? 'bg-amber-400'
          : 'bg-emerald-400 animate-pulse'

  return (
    <div className="flex h-full w-full items-start justify-center p-1.5">
      <div
        className={`w-full border border-white/15 bg-zinc-950/95 text-zinc-100 shadow-lg backdrop-blur-md transition-all ${
          expanded ? 'rounded-2xl' : 'rounded-full'
        }`}
      >
        {/* Top capsule bar: tiny grip is draggable; clicking status toggles expanded drawer */}
        <div style={NO_DRAG_STYLE} className="flex h-11 items-center justify-between gap-2 px-2.5">
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <span
              style={DRAG_STYLE}
              className="flex size-5 shrink-0 cursor-grab items-center justify-center rounded text-zinc-500 hover:text-zinc-300"
              title="Drag HUD"
            >
              <GripVertical className="size-3.5" />
            </span>
            <button
              type="button"
              onClick={toggleExpanded}
              className="flex min-w-0 flex-1 items-center gap-2 rounded-full py-1 text-left transition-colors hover:opacity-90"
              title={primaryText}
            >
              <span className={`size-2 shrink-0 rounded-full ${dotClass}`} />
              <span className={`truncate text-xs font-medium ${primaryTextClass}`}>
                {primaryText}
              </span>
            </button>
          </div>

          <div className="flex shrink-0 items-center gap-1.5" style={NO_DRAG_STYLE}>
            <span className="mr-1 font-mono text-[11px] text-zinc-400">
              {s.stepLabel(Math.max(1, snapshot.stepCount))} ·{' '}
              {formatDuration(snapshot.startedAt, nowMs)}
            </span>

            <button
              type="button"
              onClick={toggleExpanded}
              className="flex size-6 items-center justify-center rounded-full text-zinc-300 transition-colors hover:bg-white/10 hover:text-white"
              title={expanded ? 'Collapse' : 'Expand'}
            >
              <ChevronDown
                className={`size-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`}
              />
            </button>

            <button
              type="button"
              disabled={isStopping || isVoiceTranscribing}
              onClick={() => {
                void recorder.toggle()
              }}
              title={isVoiceListening ? s.voiceStopTitle : s.voiceButtonTitle}
              className={`flex h-6 items-center justify-center gap-1 rounded-full px-2 text-[11px] font-medium transition-colors disabled:opacity-50 ${
                isVoiceListening
                  ? 'bg-rose-500/25 text-rose-200 ring-1 ring-rose-400/50 hover:bg-rose-500/35'
                  : 'bg-white/10 text-zinc-200 hover:bg-white/20 hover:text-white'
              }`}
            >
              {isVoiceTranscribing ? (
                <Loader2 className="size-3 animate-spin text-sky-300" />
              ) : isVoiceListening ? (
                <>
                  <span className="size-1.5 rounded-full bg-rose-400 animate-pulse" />
                  <VoiceWaveformBars level={recorder.level} />
                </>
              ) : (
                <Mic className="size-3" />
              )}
            </button>

            <button
              type="button"
              disabled={isStopping}
              onClick={handlePauseOrResume}
              className={`flex h-6 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium transition-colors disabled:opacity-50 ${
                isPaused
                  ? 'bg-amber-400/20 text-amber-200 hover:bg-amber-400/30'
                  : 'bg-white/10 text-zinc-100 hover:bg-white/20'
              }`}
            >
              {isPaused ? <Play className="size-3" /> : <Pause className="size-3" />}
              <span>{isPaused ? s.resume : s.pause}</span>
            </button>

            <button
              type="button"
              disabled={isStopping}
              onClick={handleStop}
              className="flex h-6 items-center gap-1 rounded-full bg-rose-500/20 px-2.5 text-[11px] font-medium text-rose-200 transition-colors hover:bg-rose-500/35 disabled:opacity-50"
            >
              <Square className="size-2.5 fill-current" />
              <span>{s.stop}</span>
            </button>
          </div>
        </div>

        {/* Expanded drawer */}
        {expanded && (
          <div
            style={NO_DRAG_STYLE}
            className="border-t border-white/10 px-3.5 pb-3 pt-2.5 text-xs"
          >
            <div className="mb-2 flex items-center justify-between text-[11px] text-zinc-400">
              <div className="flex items-center gap-1.5">
                <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-medium text-zinc-200">
                  {modeLabel}
                </span>
                {snapshot.targetApp && (
                  <span className="truncate text-zinc-300">{snapshot.targetApp}</span>
                )}
              </div>
              {snapshot.pauseReason && (
                <span className="truncate text-amber-300">{snapshot.pauseReason}</span>
              )}
            </div>

            <div className="mb-2.5 max-h-[112px] space-y-1 overflow-y-auto">
              {snapshot.recentSteps.length === 0 ? (
                <div className="py-2 text-center text-[11px] text-zinc-500">{s.emptySteps}</div>
              ) : (
                snapshot.recentSteps.map((step) => (
                  <div
                    key={step.id}
                    className="flex items-center gap-2 rounded-md bg-white/5 px-2 py-1 text-[11px]"
                  >
                    <StepStatusIcon status={step.status} />
                    <span className="font-mono text-[10px] text-zinc-500">#{step.index}</span>
                    <span className="truncate text-zinc-200">{step.label}</span>
                  </div>
                ))
              )}
            </div>

            <div className="flex items-center justify-between border-t border-white/10 pt-2">
              <span className="text-[10px] text-zinc-500">{s.escHint}</span>
              <button
                type="button"
                onClick={handleFocusMain}
                className="flex items-center gap-1 rounded-full bg-white/10 px-2.5 py-1 text-[11px] font-medium text-zinc-100 transition-colors hover:bg-white/20"
              >
                <ExternalLink className="size-3" />
                <span>{s.backToOla}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
