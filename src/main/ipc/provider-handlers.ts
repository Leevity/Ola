import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { listProviderHealth, resetProviderHealth } from '../provider/provider-health-registry'
import { resolveProviderFallback } from '../provider/provider-fallback-resolver'
import { syncModelsDevCatalog } from '../lib/model-catalog-sync'
import type { ProviderCandidate } from '../../shared/provider-health'
import { isTrustedRendererIpcEvent } from '../renderer-security'

function isTrustedProviderIpcSender(event: IpcMainInvokeEvent): boolean {
  const ownerWindow = BrowserWindow.fromWebContents(event.sender)
  return (
    ownerWindow !== null &&
    !ownerWindow.isDestroyed() &&
    ownerWindow.webContents === event.sender &&
    event.senderFrame === event.sender.mainFrame &&
    isTrustedRendererIpcEvent(event)
  )
}

export function registerProviderHandlers(): void {
  ipcMain.handle('provider:catalog:sync', async (event, args?: { force?: boolean }) => {
    if (!isTrustedProviderIpcSender(event)) {
      return {
        success: false,
        source: 'unavailable',
        updatedAt: 0,
        modelCount: 0,
        models: {},
        catalogEntries: [],
        error: 'Unauthorized provider IPC sender'
      }
    }
    return await syncModelsDevCatalog({ force: args?.force === true })
  })
  ipcMain.handle('provider:health', (event) => {
    if (!isTrustedProviderIpcSender(event)) return { providers: [], generatedAt: Date.now() }
    return listProviderHealth()
  })
  ipcMain.handle('provider:health:reset', (event, args?: { providerKey?: string }) => {
    if (!isTrustedProviderIpcSender(event))
      return { success: false, error: 'Unauthorized provider IPC sender' }
    resetProviderHealth(args?.providerKey)
    return { success: true }
  })
  ipcMain.handle(
    'provider:fallback:resolve',
    (
      event,
      args?: {
        preferredProviderId?: string | null
        preferredModelId?: string | null
        candidates?: ProviderCandidate[]
        requireVision?: boolean
        requireComputerUse?: boolean
      }
    ) => {
      if (!isTrustedProviderIpcSender(event)) {
        return { selected: null, fallbacks: [], reason: 'none' as const }
      }
      const candidates = Array.isArray(args?.candidates) ? args.candidates.slice(0, 100) : []
      return resolveProviderFallback({
        preferredProviderId: args?.preferredProviderId,
        preferredModelId: args?.preferredModelId,
        candidates,
        health: listProviderHealth().providers,
        requireVision: args?.requireVision === true,
        requireComputerUse: args?.requireComputerUse === true
      })
    }
  )
}
