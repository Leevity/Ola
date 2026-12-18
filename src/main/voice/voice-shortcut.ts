import { globalShortcut } from 'electron'
import { IPC } from '../../shared/ipc/contract'
import { createLogger } from '../../shared/logger'
import type { VoiceConfig, VoiceHudTriggerPayload } from '../../shared/voice'
import { getDesktopHudController } from '../desktop-engine/hud-window'
import { safeSendMessagePackToWindow } from '../window-ipc'

const log = createLogger('voice-shortcut')

export class VoiceShortcutManager {
  private registeredAccelerator: string | null = null
  private hasConflict = false
  private lastActive = false

  getHasConflict(): boolean {
    return this.hasConflict
  }

  getRegisteredAccelerator(): string | null {
    return this.registeredAccelerator
  }

  syncState(active: boolean, config: VoiceConfig): void {
    this.lastActive = active
    const accelerator = config.globalShortcut?.trim() ?? ''
    const shouldRegister = Boolean(
      active && config.enabled && config.desktopSteeringEnabled && accelerator
    )

    if (!shouldRegister) {
      this.unregisterCurrent()
      this.hasConflict = false
      return
    }

    if (this.registeredAccelerator === accelerator) {
      return
    }

    this.unregisterCurrent()

    try {
      const ok = globalShortcut.register(accelerator, () => {
        this.triggerHudToggle()
      })
      if (ok) {
        this.registeredAccelerator = accelerator
        this.hasConflict = false
        log.info(`Registered voice steering shortcut: ${accelerator}`)
      } else {
        this.registeredAccelerator = null
        this.hasConflict = true
        log.warn(`Voice steering shortcut conflict: ${accelerator}`)
      }
    } catch (error) {
      this.registeredAccelerator = null
      this.hasConflict = true
      log.warn(`Failed to register voice steering shortcut "${accelerator}":`, error)
    }
  }

  syncConfig(config: VoiceConfig): void {
    this.syncState(this.lastActive, config)
  }

  private triggerHudToggle(): void {
    const hudWin = getDesktopHudController().getWindow()
    if (!hudWin || hudWin.isDestroyed()) return
    const payload: VoiceHudTriggerPayload = {
      action: 'toggle',
      source: 'shortcut'
    }
    safeSendMessagePackToWindow(hudWin, IPC.VOICE_HUD_TRIGGER, payload)
  }

  private unregisterCurrent(): void {
    if (!this.registeredAccelerator) return
    const prev = this.registeredAccelerator
    this.registeredAccelerator = null
    try {
      globalShortcut.unregister(prev)
      log.info(`Unregistered voice steering shortcut: ${prev}`)
    } catch (error) {
      log.warn(`Failed to unregister voice steering shortcut "${prev}":`, error)
    }
  }

  dispose(): void {
    this.lastActive = false
    this.hasConflict = false
    this.unregisterCurrent()
  }
}

let singleton: VoiceShortcutManager | null = null

export function getVoiceShortcutManager(): VoiceShortcutManager {
  if (!singleton) {
    singleton = new VoiceShortcutManager()
  }
  return singleton
}
