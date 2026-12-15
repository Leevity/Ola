import { useSettingsStore } from '@renderer/stores/settings-store'

export type NotificationSoundKind = 'taskComplete' | 'permissionApproval' | 'planApproval'

let sharedAudioContext: AudioContext | null = null

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctor) return null
  if (!sharedAudioContext) {
    sharedAudioContext = new Ctor()
  }
  if (sharedAudioContext.state === 'suspended') {
    void sharedAudioContext.resume().catch(() => {})
  }
  return sharedAudioContext
}

function playToneSequence(
  notes: ReadonlyArray<{ frequency: number; startOffset: number; duration: number; gain: number }>
): void {
  const ctx = getAudioContext()
  if (!ctx) return
  const now = ctx.currentTime
  for (const note of notes) {
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(note.frequency, now + note.startOffset)
    gain.gain.setValueAtTime(0.0001, now + note.startOffset)
    gain.gain.exponentialRampToValueAtTime(note.gain, now + note.startOffset + 0.015)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + note.startOffset + note.duration)
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start(now + note.startOffset)
    osc.stop(now + note.startOffset + note.duration + 0.02)
  }
}

export function previewNotificationSound(kind: NotificationSoundKind): void {
  try {
    if (kind === 'taskComplete') {
      // Gentle ascending fifth chime (C5 -> G5)
      playToneSequence([
        { frequency: 523.25, startOffset: 0, duration: 0.16, gain: 0.09 },
        { frequency: 783.99, startOffset: 0.11, duration: 0.24, gain: 0.08 }
      ])
      return
    }
    if (kind === 'permissionApproval') {
      // Clear double-ping attention tone (A4 -> D5)
      playToneSequence([
        { frequency: 440, startOffset: 0, duration: 0.12, gain: 0.09 },
        { frequency: 587.33, startOffset: 0.14, duration: 0.18, gain: 0.09 }
      ])
      return
    }
    // planApproval: soft triad arpeggio (E5 -> G#5 -> B5)
    playToneSequence([
      { frequency: 659.25, startOffset: 0, duration: 0.11, gain: 0.07 },
      { frequency: 830.61, startOffset: 0.09, duration: 0.11, gain: 0.07 },
      { frequency: 987.77, startOffset: 0.18, duration: 0.22, gain: 0.07 }
    ])
  } catch {
    // Ignore audio playback errors in headless/restricted environments
  }
}

export function playNotificationSound(kind: NotificationSoundKind): void {
  const sounds = useSettingsStore.getState().notificationSounds
  if (!sounds?.[kind]) return
  previewNotificationSound(kind)
}
