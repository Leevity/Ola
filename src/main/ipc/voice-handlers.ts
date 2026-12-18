import { BrowserWindow, shell, type IpcMainInvokeEvent } from 'electron'
import { IPC } from '../../shared/ipc/contract'
import { createLogger } from '../../shared/logger'
import type {
  LocalVoiceModelId,
  LocalVoiceModelsListResponse,
  LocalVoiceModelStatus,
  VoiceModelMirrorId,
  VoiceTranscribeRequest,
  VoiceTtsSpeakRequest
} from '../../shared/voice'
import { getDesktopHudController } from '../desktop-engine/hud-window'
import { isTrustedRendererIpcEvent } from '../renderer-security'
import {
  getLocalVoiceModelDefinition,
  listLocalVoiceModelCatalog
} from '../voice/local-model-registry'
import { getLocalVoiceWorkerHost } from '../voice/local-voice-worker-host'
import { getTtsService } from '../voice/tts-service'
import { getVoiceModelManager } from '../voice/voice-model-manager'
import { getVoiceService } from '../voice/voice-service'
import { getRegisteredWindowWorkspace, safeSendMessagePackToWindow } from '../window-ipc'
import { registerMessagePackHandler } from './messagepack-handler'

const log = createLogger('voice-ipc')

const MAC_MICROPHONE_PRIVACY_URL =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone'

function isTrustedVoiceSender(event: IpcMainInvokeEvent): boolean {
  if (!isTrustedRendererIpcEvent(event)) return false
  const win = BrowserWindow.fromWebContents(event.sender)
  if (!win || win.isDestroyed() || win.webContents !== event.sender) return false
  if (event.senderFrame !== event.sender.mainFrame) return false
  const hudWin = getDesktopHudController().getWindow()
  if (hudWin && win === hudWin) return true
  return Boolean(getRegisteredWindowWorkspace(win))
}

export function hydrateVoiceConfig(): void {
  getVoiceService().hydrateConfig()
}

export function registerVoiceHandlers(): void {
  const voiceService = getVoiceService()

  registerMessagePackHandler<undefined>(IPC.VOICE_CONFIG_GET, (_args, event) => {
    if (!isTrustedVoiceSender(event)) {
      throw new Error('UNAUTHORIZED_VOICE_IPC')
    }
    return voiceService.getPublicConfig()
  })

  registerMessagePackHandler<{ patch?: unknown } | Record<string, unknown>>(
    IPC.VOICE_CONFIG_UPDATE,
    (args, event) => {
      if (!isTrustedVoiceSender(event)) {
        throw new Error('UNAUTHORIZED_VOICE_IPC')
      }
      const patch =
        args && typeof args === 'object' && 'patch' in args
          ? (args as { patch?: unknown }).patch
          : args
      return voiceService.updateConfig(patch)
    }
  )

  registerMessagePackHandler<undefined>(IPC.VOICE_CHECK_PERMISSION, (_args, event) => {
    if (!isTrustedVoiceSender(event)) {
      throw new Error('UNAUTHORIZED_VOICE_IPC')
    }
    return voiceService.checkPermission()
  })

  registerMessagePackHandler<undefined>(IPC.VOICE_REQUEST_PERMISSION, async (_args, event) => {
    if (!isTrustedVoiceSender(event)) {
      throw new Error('UNAUTHORIZED_VOICE_IPC')
    }
    return voiceService.requestPermission()
  })

  registerMessagePackHandler<undefined>(
    IPC.VOICE_OPEN_PERMISSION_SETTINGS,
    async (_args, event) => {
      if (!isTrustedVoiceSender(event)) {
        throw new Error('UNAUTHORIZED_VOICE_IPC')
      }
      if (process.platform === 'darwin') {
        await shell.openExternal(MAC_MICROPHONE_PRIVACY_URL)
        return { opened: true }
      }
      return { opened: false }
    }
  )

  registerMessagePackHandler<VoiceTranscribeRequest>(IPC.VOICE_TRANSCRIBE, async (args, event) => {
    if (!isTrustedVoiceSender(event)) {
      throw new Error('UNAUTHORIZED_VOICE_IPC')
    }
    return voiceService.transcribe(args)
  })

  registerMessagePackHandler<undefined>(IPC.VOICE_TEST_CONNECTION, async (_args, event) => {
    if (!isTrustedVoiceSender(event)) {
      throw new Error('UNAUTHORIZED_VOICE_IPC')
    }
    return voiceService.testConnection()
  })

  const modelManager = getVoiceModelManager()
  const workerHost = getLocalVoiceWorkerHost()
  const ttsService = getTtsService(() => voiceService.getInternalConfig())

  const broadcastModelProgress = (status: LocalVoiceModelStatus): void => {
    try {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) {
          safeSendMessagePackToWindow(win, IPC.VOICE_LOCAL_MODEL_PROGRESS, status)
        }
      }
    } catch (error) {
      log.warn('Failed to broadcast local voice model progress', { error })
    }
  }

  registerMessagePackHandler<undefined>(
    IPC.VOICE_LOCAL_MODELS_LIST,
    async (_args, event): Promise<LocalVoiceModelsListResponse> => {
      if (!isTrustedVoiceSender(event)) {
        throw new Error('UNAUTHORIZED_VOICE_IPC')
      }
      const health = await workerHost.checkHealth()
      return {
        runtimeAvailable: health.available,
        runtimeError: health.error ?? null,
        modelsDir: modelManager.getModelsDir(),
        catalog: listLocalVoiceModelCatalog(),
        statuses: modelManager.getAllStatuses()
      }
    }
  )

  registerMessagePackHandler<{ modelId: string; mirror?: VoiceModelMirrorId }>(
    IPC.VOICE_LOCAL_MODEL_DOWNLOAD,
    async (args, event) => {
      if (!isTrustedVoiceSender(event)) {
        throw new Error('UNAUTHORIZED_VOICE_IPC')
      }
      const def = getLocalVoiceModelDefinition(args?.modelId)
      if (!def) {
        throw new Error(`UNKNOWN_LOCAL_VOICE_MODEL: "${String(args?.modelId)}"`)
      }
      const mirror = args?.mirror ?? voiceService.getInternalConfig().modelMirror ?? 'auto'
      return modelManager.downloadModel(def.catalog.id as LocalVoiceModelId, {
        mirror,
        onProgress: broadcastModelProgress
      })
    }
  )

  registerMessagePackHandler<{ modelId: string }>(
    IPC.VOICE_LOCAL_MODEL_CANCEL,
    async (args, event) => {
      if (!isTrustedVoiceSender(event)) {
        throw new Error('UNAUTHORIZED_VOICE_IPC')
      }
      const def = getLocalVoiceModelDefinition(args?.modelId)
      if (!def) {
        throw new Error(`UNKNOWN_LOCAL_VOICE_MODEL: "${String(args?.modelId)}"`)
      }
      const cancelled = modelManager.cancelDownload(def.catalog.id as LocalVoiceModelId)
      const status = modelManager.getModelStatus(def.catalog.id as LocalVoiceModelId)
      broadcastModelProgress(status)
      return { cancelled, status }
    }
  )

  registerMessagePackHandler<{ modelId: string }>(
    IPC.VOICE_LOCAL_MODEL_DELETE,
    async (args, event) => {
      if (!isTrustedVoiceSender(event)) {
        throw new Error('UNAUTHORIZED_VOICE_IPC')
      }
      const def = getLocalVoiceModelDefinition(args?.modelId)
      if (!def) {
        throw new Error(`UNKNOWN_LOCAL_VOICE_MODEL: "${String(args?.modelId)}"`)
      }
      const kind =
        def.catalog.kind === 'asr' ? 'asr' : def.catalog.kind === 'tts' ? 'tts' : undefined
      await workerHost.unload(kind)
      const deleted = await modelManager.deleteModel(def.catalog.id as LocalVoiceModelId)
      const status = modelManager.getModelStatus(def.catalog.id as LocalVoiceModelId)
      broadcastModelProgress(status)
      return { deleted, status }
    }
  )

  registerMessagePackHandler<VoiceTtsSpeakRequest>(IPC.VOICE_TTS_SPEAK, async (args, event) => {
    if (!isTrustedVoiceSender(event)) {
      throw new Error('UNAUTHORIZED_VOICE_IPC')
    }
    return ttsService.speak(args)
  })

  registerMessagePackHandler<{ requestId?: string } | undefined>(
    IPC.VOICE_TTS_STOP,
    async (args, event) => {
      if (!isTrustedVoiceSender(event)) {
        throw new Error('UNAUTHORIZED_VOICE_IPC')
      }
      return ttsService.stop(args?.requestId)
    }
  )

  ttsService.attachDesktopEngineAnnouncements()

  log.info('Voice IPC handlers registered')
}

export function shutdownVoiceOnQuit(): void {
  try {
    getVoiceService().dispose()
  } catch (error) {
    log.warn('Failed to shutdown voice service cleanly:', error)
  }
}
