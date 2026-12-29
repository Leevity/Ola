import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  AppendTeamRuntimeMessageArgs,
  ConsumeTeamRuntimeMessagesArgs,
  CreateTeamRuntimeArgs,
  DeleteTeamRuntimeArgs,
  GetTeamRuntimeSnapshotArgs,
  UpdateTeamRuntimeManifestArgs,
  UpdateTeamRuntimeMemberArgs
} from '../shared/team-runtime-types'
import {
  decodeMessagePackPayload,
  encodeMessagePackPayload,
  toMessagePackChannel
} from '../shared/messagepack/binary-ipc'
import { isKnownIpcTransportChannel } from '../shared/ipc/contract'

const strictIpcAllowlist =
  process.env.NODE_ENV === 'production' || process.env.OLA_STRICT_IPC_ALLOWLIST === '1'

function validateIpcChannel(channel: string): void {
  if (isKnownIpcTransportChannel(channel)) return
  if (strictIpcAllowlist) {
    throw new Error(`IPC channel is not registered: ${channel}`)
  }
}

async function invokeMessagePackBinary<T>(channel: string, payload: unknown): Promise<T> {
  validateIpcChannel(channel)

  const response = await ipcRenderer.invoke(
    toMessagePackChannel(channel),
    encodeMessagePackPayload(payload)
  )
  return decodeMessagePackPayload<T>(response as ArrayBuffer | ArrayBufferView)
}

const olaIpc = {
  invokeMessagePack: <T>(channel: string, payload: unknown): Promise<T> =>
    invokeMessagePackBinary<T>(channel, payload),
  invoke: (channel: string, ...args: unknown[]) => {
    validateIpcChannel(channel)
    return ipcRenderer.invoke(channel, ...args)
  },
  send: (channel: string, ...args: unknown[]) => {
    validateIpcChannel(channel)
    return ipcRenderer.send(channel, ...args)
  },
  on: (channel: string, listener: (...args: unknown[]) => void) => {
    validateIpcChannel(channel)
    const handler = (_event: unknown, ...args: unknown[]): void => listener(...args)
    ipcRenderer.on(channel, handler)
    return () => ipcRenderer.removeListener(channel, handler)
  },
  removeAllListeners: (channel: string) => {
    validateIpcChannel(channel)
    return ipcRenderer.removeAllListeners(channel)
  },
  onLocalLlmSettingsApplied: (
    listener: (payload: {
      patch: Record<string, unknown>
      source: 'butler'
      appliedAt: number
    }) => void
  ) => {
    const channel = 'local-llm:settings-applied'
    validateIpcChannel(channel)
    const handler = (
      _event: unknown,
      payload: { patch: Record<string, unknown>; source: 'butler'; appliedAt: number }
    ): void => listener(payload)
    ipcRenderer.on(channel, handler)
    return () => ipcRenderer.removeListener(channel, handler)
  },
  onLocalLlmProvidersUpdated: (
    listener: (payload: {
      providerId: string
      activeProviderId?: string
      activeModelId?: string
      updatedAt: number
    }) => void
  ) => {
    const channel = 'local-llm:providers-updated'
    validateIpcChannel(channel)
    const handler = (
      _event: unknown,
      payload: {
        providerId: string
        activeProviderId?: string
        activeModelId?: string
        updatedAt: number
      }
    ): void => listener(payload)
    ipcRenderer.on(channel, handler)
    return () => ipcRenderer.removeListener(channel, handler)
  }
}

// Legacy custom APIs for renderer. New callers should use window.ola by domain.
const api = {
  downloadImage: (args: { url: string; defaultName?: string }) =>
    invokeMessagePackBinary('image:download', args),
  fetchImageBase64: (args: { url: string }) => invokeMessagePackBinary('image:fetch-base64', args),
  writeImageToClipboard: (args: { data: string }) =>
    invokeMessagePackBinary('clipboard:write-image', args),
  teamRuntimeCreate: (args: CreateTeamRuntimeArgs) =>
    invokeMessagePackBinary('team-runtime:create', args),
  teamRuntimeDelete: (args: DeleteTeamRuntimeArgs) =>
    invokeMessagePackBinary('team-runtime:delete', args),
  teamRuntimeAppendMessage: (args: AppendTeamRuntimeMessageArgs) =>
    invokeMessagePackBinary('team-runtime:message:append', args),
  teamRuntimeGetSnapshot: (args: GetTeamRuntimeSnapshotArgs) =>
    invokeMessagePackBinary('team-runtime:snapshot', args),
  teamRuntimeUpdateMember: (args: UpdateTeamRuntimeMemberArgs) =>
    invokeMessagePackBinary('team-runtime:member:update', args),
  teamRuntimeUpdateManifest: (args: UpdateTeamRuntimeManifestArgs) =>
    invokeMessagePackBinary('team-runtime:manifest:update', args),
  teamRuntimeConsumeMessages: (args: ConsumeTeamRuntimeMessagesArgs) =>
    invokeMessagePackBinary('team-runtime:messages:consume', args)
}

// Use `contextBridge` APIs to expose Electron APIs to
// renderer only if context isolation is enabled, otherwise
// just add to the DOM global.
const ola = {
  desktop: {
    platform: process.platform,
    versions: {
      electron: process.versions.electron ?? '',
      chrome: process.versions.chrome ?? '',
      node: process.versions.node ?? ''
    },
    getPathForFile: (file: File): string => webUtils.getPathForFile(file)
  },
  ipc: olaIpc,
  media: {
    downloadImage: api.downloadImage,
    fetchImageBase64: api.fetchImageBase64,
    writeImageToClipboard: api.writeImageToClipboard
  },
  teamRuntime: {
    create: api.teamRuntimeCreate,
    delete: api.teamRuntimeDelete,
    appendMessage: api.teamRuntimeAppendMessage,
    getSnapshot: api.teamRuntimeGetSnapshot,
    updateMember: api.teamRuntimeUpdateMember,
    updateManifest: api.teamRuntimeUpdateManifest,
    consumeMessages: api.teamRuntimeConsumeMessages
  },
  runTrace: {
    list: (args?: { limit?: number }) => invokeMessagePackBinary('run-trace:list', args ?? {}),
    get: (args: { runId: string }) => invokeMessagePackBinary('run-trace:get', args),
    findByRequest: (args: { requestId: string }) =>
      invokeMessagePackBinary('run-trace:find-by-request', args),
    export: (args?: { runId?: string }) => invokeMessagePackBinary('run-trace:export', args ?? {}),
    clear: () => invokeMessagePackBinary('run-trace:clear', {})
  }
}

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('ola', ola)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // biome-ignore lint/suspicious/noTsIgnore: the window shape is declared in dts
  // @ts-ignore (define in dts)
  window.ola = ola
  // biome-ignore lint/suspicious/noTsIgnore: the window shape is declared in dts
  // @ts-ignore (define in dts)
  window.api = api
}
