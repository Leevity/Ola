/**
 * Main-process IPC handlers for Ola-AI Local LLM engine & model management.
 * All handlers validate trusted renderer sender frames before accessing local services.
 */

import fs from 'node:fs'
import { BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent } from 'electron'
import { IPC } from '../../shared/ipc/contract'
import type {
  ButlerCloudModelOption,
  LocalLlmStatusSnapshot,
  LocalModelDownloadProgress
} from '../../shared/local-llm/contracts'
import { createLogger } from '../../shared/logger'
import { runCloudButlerEscalation, runLocalButlerInference } from '../local-llm/butler-inference'
import { getButlerActionConfirmStore } from '../local-llm/butler-action-confirm-store'
import {
  saveProviderDraft,
  testProviderDraft,
  type ProviderDraftPayload
} from '../local-llm/butler-provider-draft'
import { getButlerSkillRegistry } from '../local-llm/butler-skill-registry'
import { getLocalLlmService, shutdownLocalLlmOnQuit } from '../local-llm/service'
import { isTrustedRendererIpcEvent } from '../renderer-security'

const log = createLogger('local-llm-ipc')

let listenersAttached = false
let handlersRegistered = false

function assertTrustedSender(event: IpcMainInvokeEvent): void {
  if (!isTrustedRendererIpcEvent(event)) {
    throw new Error('Untrusted IPC sender for local-llm handler')
  }
  const win = BrowserWindow.fromWebContents(event.sender)
  if (!win || win.isDestroyed() || win.webContents !== event.sender) {
    throw new Error('Invalid renderer window for local-llm handler')
  }
  if (event.senderFrame !== event.sender.mainFrame) {
    throw new Error('Only main frame may invoke local-llm IPC handlers')
  }
}

function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue
    try {
      win.webContents.send(channel, payload)
    } catch {
      // Window may be tearing down
    }
  }
}

export function registerLocalLlmHandlers(): void {
  if (handlersRegistered) return
  handlersRegistered = true

  const service = getLocalLlmService()
  getButlerSkillRegistry().setDisabledSkillIds(service.getRuntimeConfig().disabledSkillIds ?? [])

  if (!listenersAttached) {
    listenersAttached = true
    service.on('status-changed', (status: LocalLlmStatusSnapshot) => {
      broadcast(IPC.LOCAL_LLM_STATUS_CHANGED, status)
    })
    service.on('download-progress', (progress: LocalModelDownloadProgress) => {
      broadcast(IPC.LOCAL_LLM_DOWNLOAD_PROGRESS, progress)
    })
  }

  ipcMain.handle(IPC.LOCAL_LLM_PROBE_HARDWARE, async (event) => {
    assertTrustedSender(event)
    return service.probeHardware()
  })

  ipcMain.handle(IPC.LOCAL_LLM_LIST_MODELS, async (event) => {
    assertTrustedSender(event)
    await service.refreshManifest(false)
    return service.listModels()
  })

  ipcMain.handle(
    IPC.LOCAL_LLM_LIST_CLOUD_MODELS,
    async (event): Promise<ButlerCloudModelOption[]> => {
      assertTrustedSender(event)
      const { getProviderMainMirrorSnapshot } = await import('../providers/provider-main-store')
      const { getProviderSecretStore } = await import('../providers/provider-secret-store')
      let snap = getProviderMainMirrorSnapshot()
      if (snap.providers.length === 0) {
        try {
          const { readConfig } = await import('./secure-key-store')
          await readConfig()
          snap = getProviderMainMirrorSnapshot()
        } catch {
          // Ignore hydration errors
        }
      }
      const secretStore = getProviderSecretStore()
      const options: ButlerCloudModelOption[] = []
      for (const provider of snap.providers) {
        if (!provider.enabled) continue
        let hasSecret = Boolean(provider.hasSecret)
        if (!hasSecret) {
          try {
            hasSecret = Boolean(await secretStore.get(provider.id))
          } catch {
            hasSecret = false
          }
        }
        for (const modelId of provider.modelIds) {
          if (!modelId) continue
          options.push({
            providerId: provider.id,
            providerName: provider.name,
            modelId,
            modelName: modelId,
            protocol: provider.type,
            hasSecret,
            enabled: provider.enabled
          })
        }
      }
      return options
    }
  )

  ipcMain.handle(IPC.LOCAL_LLM_STATUS, async (event) => {
    assertTrustedSender(event)
    return service.getStatus()
  })

  ipcMain.handle(IPC.LOCAL_LLM_DOWNLOAD, async (event, modelId: unknown) => {
    assertTrustedSender(event)
    if (typeof modelId !== 'string' || !modelId.trim()) {
      throw new Error('modelId must be a non-empty string.')
    }
    return await service.downloadModel(modelId.trim())
  })

  ipcMain.handle(IPC.LOCAL_LLM_CANCEL, async (event) => {
    assertTrustedSender(event)
    return { cancelled: service.cancelDownload() }
  })

  ipcMain.handle(IPC.LOCAL_LLM_SWITCH, async (event, payload: unknown) => {
    assertTrustedSender(event)
    if (!payload || typeof payload !== 'object') {
      throw new Error('switch payload must be an object.')
    }
    const { modelId, startEngine } = payload as { modelId?: unknown; startEngine?: unknown }
    if (typeof modelId !== 'string' || !modelId.trim()) {
      throw new Error('modelId must be a non-empty string.')
    }
    return await service.switchModel(modelId.trim(), startEngine !== false)
  })

  ipcMain.handle(IPC.LOCAL_LLM_IMPORT_GGUF, async (event, payload?: unknown) => {
    assertTrustedSender(event)
    let filePath =
      payload &&
      typeof payload === 'object' &&
      typeof (payload as { filePath?: unknown }).filePath === 'string'
        ? (payload as { filePath: string }).filePath.trim()
        : ''
    const displayName =
      payload &&
      typeof payload === 'object' &&
      typeof (payload as { displayName?: unknown }).displayName === 'string'
        ? (payload as { displayName: string }).displayName.trim()
        : undefined
    const expectedSha256 =
      payload &&
      typeof payload === 'object' &&
      typeof (payload as { expectedSha256?: unknown }).expectedSha256 === 'string'
        ? (payload as { expectedSha256: string }).expectedSha256.trim()
        : undefined
    const startEngine = Boolean(
      payload &&
        typeof payload === 'object' &&
        (payload as { startEngine?: unknown }).startEngine === true
    )

    if (!filePath) {
      const parent = BrowserWindow.fromWebContents(event.sender)
      const result = parent
        ? await dialog.showOpenDialog(parent, {
            title: 'Import Local GGUF Model',
            properties: ['openFile'],
            filters: [{ name: 'GGUF Models', extensions: ['gguf'] }]
          })
        : await dialog.showOpenDialog({
            title: 'Import Local GGUF Model',
            properties: ['openFile'],
            filters: [{ name: 'GGUF Models', extensions: ['gguf'] }]
          })
      if (result.canceled || result.filePaths.length === 0) {
        return { canceled: true }
      }
      filePath = result.filePaths[0]
    }
    const model = await service.importGguf(filePath, displayName, {
      expectedSha256,
      startEngine
    })
    return { canceled: false, model }
  })

  ipcMain.handle(IPC.LOCAL_LLM_BIND_HUB_MANIFEST, async (event, payload: unknown) => {
    assertTrustedSender(event)
    if (!payload || typeof payload !== 'object') {
      throw new Error('bind-hub-manifest payload must be an object.')
    }
    const raw = payload as {
      manifest?: unknown
      startEngine?: unknown
    }
    const manifest = (raw.manifest ?? payload) as {
      id?: unknown
      mode?: unknown
      displayName?: unknown
      filePath?: unknown
      endpoint?: unknown
      apiKey?: unknown
      sha256?: unknown
      contextLength?: unknown
    }
    if (typeof manifest.id !== 'string' || !manifest.id.trim()) {
      throw new Error('Hub manifest id must be a non-empty string.')
    }
    if (manifest.mode !== 'local' && manifest.mode !== 'remote') {
      throw new Error('Hub manifest mode must be "local" or "remote".')
    }
    return await service.bindHubManifest(
      {
        id: manifest.id.trim(),
        mode: manifest.mode,
        ...(typeof manifest.displayName === 'string' ? { displayName: manifest.displayName } : {}),
        ...(typeof manifest.filePath === 'string' ? { filePath: manifest.filePath } : {}),
        ...(typeof manifest.endpoint === 'string' ? { endpoint: manifest.endpoint } : {}),
        ...(typeof manifest.apiKey === 'string' ? { apiKey: manifest.apiKey } : {}),
        ...(typeof manifest.sha256 === 'string' ? { sha256: manifest.sha256 } : {}),
        ...(typeof manifest.contextLength === 'number'
          ? { contextLength: manifest.contextLength }
          : {})
      },
      { startEngine: raw.startEngine === true }
    )
  })

  ipcMain.handle(IPC.LOCAL_LLM_BIND_REMOTE, async (event, payload: unknown) => {
    assertTrustedSender(event)
    if (!payload || typeof payload !== 'object') {
      throw new Error('bind-remote payload must be an object.')
    }
    const { baseUrl, token, modelId, displayName, contextLength } = payload as {
      baseUrl?: unknown
      token?: unknown
      modelId?: unknown
      displayName?: unknown
      contextLength?: unknown
    }
    if (typeof baseUrl !== 'string' || !baseUrl.trim()) {
      throw new Error('baseUrl must be a non-empty string.')
    }
    if (typeof modelId !== 'string' || !modelId.trim()) {
      throw new Error('modelId must be a non-empty string.')
    }
    return await service.bindRemoteEndpoint({
      baseUrl: baseUrl.trim(),
      ...(typeof token === 'string' ? { token } : {}),
      modelId: modelId.trim(),
      ...(typeof displayName === 'string' ? { displayName } : {}),
      ...(typeof contextLength === 'number' ? { contextLength } : {})
    })
  })

  ipcMain.handle(IPC.LOCAL_LLM_CLEAR_REMOTE, async (event) => {
    assertTrustedSender(event)
    return service.clearRemoteEndpoint()
  })

  ipcMain.handle(IPC.LOCAL_LLM_DELETE, async (event, modelId: unknown) => {
    assertTrustedSender(event)
    if (typeof modelId !== 'string' || !modelId.trim()) {
      throw new Error('modelId must be a non-empty string.')
    }
    return { deleted: await service.deleteModel(modelId.trim()) }
  })

  ipcMain.handle(IPC.LOCAL_LLM_STOP, async (event) => {
    assertTrustedSender(event)
    return await service.stop()
  })

  ipcMain.handle(IPC.LOCAL_LLM_INFER, async (event, payload: unknown) => {
    assertTrustedSender(event)
    const raw =
      payload && typeof payload === 'object' && !Array.isArray(payload)
        ? (payload as {
            prompt?: unknown
            history?: unknown
            activeDraftId?: unknown
            requestId?: unknown
            cloudTarget?: unknown
          })
        : {}
    const prompt = typeof raw.prompt === 'string' ? raw.prompt.trim() : ''
    if (!prompt) {
      throw new Error('prompt must be a non-empty string.')
    }
    const history = Array.isArray(raw.history)
      ? raw.history.filter(
          (item): item is { role: 'user' | 'assistant'; content: string } =>
            Boolean(item) &&
            typeof item === 'object' &&
            ((item as { role?: unknown }).role === 'user' ||
              (item as { role?: unknown }).role === 'assistant') &&
            typeof (item as { content?: unknown }).content === 'string'
        )
      : undefined
    const activeDraftId =
      typeof raw.activeDraftId === 'string' && raw.activeDraftId.trim()
        ? raw.activeDraftId.trim()
        : undefined
    const requestId =
      typeof raw.requestId === 'string' && raw.requestId.trim() ? raw.requestId.trim() : undefined
    const rawCloudTarget =
      raw.cloudTarget && typeof raw.cloudTarget === 'object' && !Array.isArray(raw.cloudTarget)
        ? (raw.cloudTarget as { providerId?: unknown; modelId?: unknown })
        : null
    const cloudTarget =
      rawCloudTarget &&
      typeof rawCloudTarget.providerId === 'string' &&
      rawCloudTarget.providerId.trim() &&
      typeof rawCloudTarget.modelId === 'string' &&
      rawCloudTarget.modelId.trim()
        ? {
            providerId: rawCloudTarget.providerId.trim(),
            modelId: rawCloudTarget.modelId.trim()
          }
        : undefined
    getButlerSkillRegistry().setDisabledSkillIds(service.getRuntimeConfig().disabledSkillIds ?? [])
    return await runLocalButlerInference(service, prompt, {
      ...(history ? { history } : {}),
      ...(activeDraftId ? { activeDraftId } : {}),
      ...(cloudTarget ? { cloudTarget } : {}),
      ...(requestId
        ? {
            requestId,
            onStreamEvent: (streamEvent) => {
              if (!event.sender.isDestroyed()) {
                try {
                  event.sender.send(IPC.LOCAL_LLM_INFER_STREAM, streamEvent)
                } catch {
                  // Ignore if renderer closed mid-stream
                }
              }
            }
          }
        : {})
    })
  })

  ipcMain.handle(IPC.LOCAL_LLM_CLOUD_ESCALATE, async (event, payload: unknown) => {
    assertTrustedSender(event)
    const prompt =
      payload &&
      typeof payload === 'object' &&
      typeof (payload as { prompt?: unknown }).prompt === 'string'
        ? (payload as { prompt: string }).prompt.trim()
        : ''
    if (!prompt) {
      throw new Error('prompt must be a non-empty string.')
    }
    return await runCloudButlerEscalation(prompt)
  })

  ipcMain.handle(IPC.LOCAL_LLM_GET_CONFIG, async (event) => {
    assertTrustedSender(event)
    return service.getRuntimeConfig()
  })

  ipcMain.handle(IPC.LOCAL_LLM_UPDATE_CONFIG, async (event, payload: unknown) => {
    assertTrustedSender(event)
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('update-config payload must be an object.')
    }
    const record = payload as {
      patch?: Record<string, unknown>
      restartIfRunning?: unknown
    } & Record<string, unknown>
    const patch =
      record.patch && typeof record.patch === 'object' && !Array.isArray(record.patch)
        ? record.patch
        : record
    return await service.updateRuntimeConfig(patch, {
      restartIfRunning: record.restartIfRunning === true
    })
  })

  ipcMain.handle(IPC.LOCAL_LLM_GET_LOGS, async (event, payload?: unknown) => {
    assertTrustedSender(event)
    const limit =
      payload &&
      typeof payload === 'object' &&
      typeof (payload as { limit?: unknown }).limit === 'number'
        ? (payload as { limit: number }).limit
        : 200
    return { logs: service.getRecentLogs(limit) }
  })

  ipcMain.handle(IPC.LOCAL_LLM_DEBUG_INFER, async (event, payload: unknown) => {
    assertTrustedSender(event)
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('debug-infer payload must be an object.')
    }
    const raw = payload as {
      prompt?: unknown
      mode?: unknown
      dryRun?: unknown
      overrides?: unknown
    }
    const prompt = typeof raw.prompt === 'string' ? raw.prompt.trim() : ''
    if (!prompt) {
      throw new Error('prompt must be a non-empty string.')
    }
    const mode =
      raw.mode === 'skill' || raw.mode === 'chat' || raw.mode === 'auto' ? raw.mode : 'auto'
    const overridesObj =
      raw.overrides && typeof raw.overrides === 'object' && !Array.isArray(raw.overrides)
        ? (raw.overrides as Record<string, unknown>)
        : undefined
    return await service.debugInfer({
      prompt,
      mode,
      dryRun: raw.dryRun !== false,
      ...(overridesObj
        ? {
            overrides: {
              ...(typeof overridesObj.temperature === 'number'
                ? { temperature: overridesObj.temperature }
                : {}),
              ...(typeof overridesObj.topP === 'number' ? { topP: overridesObj.topP } : {}),
              ...(typeof overridesObj.maxTokens === 'number'
                ? { maxTokens: overridesObj.maxTokens }
                : {}),
              ...(typeof overridesObj.systemPrompt === 'string'
                ? { systemPrompt: overridesObj.systemPrompt }
                : {})
            }
          }
        : {})
    })
  })

  ipcMain.handle(IPC.LOCAL_LLM_CONFIRM_ACTION, async (event, payload: unknown) => {
    assertTrustedSender(event)
    const actionId =
      typeof payload === 'string'
        ? payload.trim()
        : payload &&
            typeof payload === 'object' &&
            typeof (payload as { actionId?: unknown }).actionId === 'string'
          ? (payload as { actionId: string }).actionId.trim()
          : ''
    if (!actionId) {
      throw new Error('actionId must be a non-empty string.')
    }
    return await getButlerActionConfirmStore().confirmAction(actionId)
  })

  ipcMain.handle(IPC.LOCAL_LLM_REJECT_ACTION, async (event, payload: unknown) => {
    assertTrustedSender(event)
    const actionId =
      typeof payload === 'string'
        ? payload.trim()
        : payload &&
            typeof payload === 'object' &&
            typeof (payload as { actionId?: unknown }).actionId === 'string'
          ? (payload as { actionId: string }).actionId.trim()
          : ''
    if (!actionId) {
      throw new Error('actionId must be a non-empty string.')
    }
    return getButlerActionConfirmStore().rejectAction(actionId)
  })

  ipcMain.handle(IPC.LOCAL_LLM_LIST_SKILLS, async (event) => {
    assertTrustedSender(event)
    const registry = getButlerSkillRegistry()
    registry.setDisabledSkillIds(service.getRuntimeConfig().disabledSkillIds ?? [])
    return registry.listSkills()
  })

  ipcMain.handle(IPC.LOCAL_LLM_TOGGLE_SKILL, async (event, payload: unknown) => {
    assertTrustedSender(event)
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('toggle-skill payload must be an object.')
    }
    const { skillId, enabled } = payload as { skillId?: unknown; enabled?: unknown }
    if (typeof skillId !== 'string' || !skillId.trim()) {
      throw new Error('skillId must be a non-empty string.')
    }
    if (typeof enabled !== 'boolean') {
      throw new Error('enabled must be a boolean.')
    }
    const id = skillId.trim()
    const currentDisabled = new Set(service.getRuntimeConfig().disabledSkillIds ?? [])
    if (enabled) currentDisabled.delete(id)
    else currentDisabled.add(id)
    const nextDisabled = [...currentDisabled]
    await service.updateRuntimeConfig(
      { disabledSkillIds: nextDisabled },
      { restartIfRunning: false }
    )
    const registry = getButlerSkillRegistry()
    registry.setDisabledSkillIds(nextDisabled)
    return registry.listSkills()
  })

  ipcMain.handle(IPC.LOCAL_LLM_RELOAD_SKILLS, async (event) => {
    assertTrustedSender(event)
    const registry = getButlerSkillRegistry()
    registry.setDisabledSkillIds(service.getRuntimeConfig().disabledSkillIds ?? [])
    return registry.reload()
  })

  ipcMain.handle(IPC.LOCAL_LLM_OPEN_SKILLS_DIR, async (event) => {
    assertTrustedSender(event)
    const dir = getButlerSkillRegistry().getUserSkillsDir()
    if (!dir) return { ok: false, error: 'skills_dir_unavailable' }
    await fs.promises.mkdir(dir, { recursive: true })
    const err = await shell.openPath(dir)
    return err ? { ok: false, path: dir, error: err } : { ok: true, path: dir }
  })

  ipcMain.handle(IPC.LOCAL_LLM_TEST_PROVIDER_DRAFT, async (event, payload: unknown) => {
    assertTrustedSender(event)
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('test-provider-draft payload must be an object.')
    }
    const raw = payload as Record<string, unknown>
    const draftPayload: ProviderDraftPayload = {
      ...(typeof raw.draftId === 'string' ? { draftId: raw.draftId } : {}),
      ...(typeof raw.presetId === 'string' ? { presetId: raw.presetId } : {}),
      ...(typeof raw.providerId === 'string' ? { providerId: raw.providerId } : {}),
      ...(typeof raw.protocol === 'string' ? { protocol: raw.protocol } : {}),
      displayName: typeof raw.displayName === 'string' ? raw.displayName : '',
      baseUrl: typeof raw.baseUrl === 'string' ? raw.baseUrl : '',
      modelId: typeof raw.modelId === 'string' ? raw.modelId : '',
      ...(typeof raw.apiKey === 'string' ? { apiKey: raw.apiKey } : {}),
      ...(typeof raw.setAsDefault === 'boolean' ? { setAsDefault: raw.setAsDefault } : {}),
      ...(typeof raw.requiresApiKey === 'boolean' ? { requiresApiKey: raw.requiresApiKey } : {})
    }
    return await testProviderDraft(draftPayload)
  })

  ipcMain.handle(IPC.LOCAL_LLM_SAVE_PROVIDER_DRAFT, async (event, payload: unknown) => {
    assertTrustedSender(event)
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('save-provider-draft payload must be an object.')
    }
    const raw = payload as Record<string, unknown>
    const draftPayload: ProviderDraftPayload = {
      ...(typeof raw.draftId === 'string' ? { draftId: raw.draftId } : {}),
      ...(typeof raw.presetId === 'string' ? { presetId: raw.presetId } : {}),
      ...(typeof raw.providerId === 'string' ? { providerId: raw.providerId } : {}),
      ...(typeof raw.protocol === 'string' ? { protocol: raw.protocol } : {}),
      displayName: typeof raw.displayName === 'string' ? raw.displayName : '',
      baseUrl: typeof raw.baseUrl === 'string' ? raw.baseUrl : '',
      modelId: typeof raw.modelId === 'string' ? raw.modelId : '',
      ...(typeof raw.apiKey === 'string' ? { apiKey: raw.apiKey } : {}),
      ...(typeof raw.setAsDefault === 'boolean' ? { setAsDefault: raw.setAsDefault } : {}),
      ...(typeof raw.requiresApiKey === 'boolean' ? { requiresApiKey: raw.requiresApiKey } : {})
    }
    return await saveProviderDraft(draftPayload, {
      onProvidersUpdated: (eventPayload) => {
        broadcast(IPC.LOCAL_LLM_PROVIDERS_UPDATED, eventPayload)
      }
    })
  })

  log.info('Local LLM IPC handlers registered')
}

export { shutdownLocalLlmOnQuit }
