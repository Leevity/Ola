import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { assertTrustedRendererIpcEvent } from '../renderer-security'
import type {
  SyncConfig,
  SyncConflictResolution,
  SyncProviderConfig
} from '../../shared/sync-types'
import { readSyncConfig } from '../sync/sync-config'
import { syncEngine } from '../sync/sync-engine'
import {
  assertLegacySyncIpcOwner,
  assertWorkspaceSyncIpcOwner
} from '../sync/sync-ipc-authorization'
import {
  decodeMessagePackPayload,
  encodeMessagePackPayload,
  toMessagePackChannel
} from '../../shared/messagepack/binary-ipc'

export const SYNC_RETIRED_ERROR_CODE = 'SYNC_RETIRED'

let autoSyncTimer: ReturnType<typeof setInterval> | null = null

function stopAutoSyncTimer(): void {
  if (!autoSyncTimer) return
  clearInterval(autoSyncTimer)
  autoSyncTimer = null
}

function createSyncRetiredError(): Error {
  return new Error(SYNC_RETIRED_ERROR_CODE)
}

function registerSyncMessagePackHandler<TArgs>(
  channel: string,
  handler: (args: TArgs) => Promise<unknown> | unknown
): void {
  ipcMain.handle(toMessagePackChannel(channel), async (event, bytes: Uint8Array) => {
    assertLegacySyncIpcOwner(event)
    const args = decodeMessagePackPayload<TArgs>(bytes)
    return encodeMessagePackPayload(await handler(args))
  })
}

function registerWorkspaceSyncMessagePackHandler(
  handler: (
    args: { workspaceId?: unknown; resolutions?: unknown } | undefined,
    event: IpcMainInvokeEvent
  ) => Promise<unknown>
): void {
  ipcMain.handle(toMessagePackChannel('sync:workspace-run'), async (event, bytes: Uint8Array) => {
    assertTrustedRendererIpcEvent(event)
    const args = decodeMessagePackPayload<{ workspaceId?: unknown; resolutions?: unknown }>(bytes)
    return encodeMessagePackPayload(await handler(args, event))
  })
}

/**
 * WebDAV and workspace sync are retired. Calling this only ensures any legacy
 * timer is stopped and never schedules new background sync runs.
 */
export async function configureAutoSyncTimer(): Promise<void> {
  stopAutoSyncTimer()
}

export async function quiesceLegacySyncForHandover(): Promise<void> {
  stopAutoSyncTimer()
  await syncEngine.quiesceForHandover()
}

export function registerSyncHandlers(): void {
  stopAutoSyncTimer()

  // Read-only compatibility endpoints remain available without exposing extra secrets.
  registerSyncMessagePackHandler<undefined>('sync:config:get', () => readSyncConfig())

  registerSyncMessagePackHandler<undefined>('sync:providers:list', () =>
    syncEngine.getProviderDescriptors()
  )

  registerSyncMessagePackHandler<undefined>('sync:status', () => syncEngine.getStatus())

  // Retired mutating/network sync endpoints fail closed inside their original auth boundary.
  registerSyncMessagePackHandler<SyncConfig>('sync:config:set', () => {
    throw createSyncRetiredError()
  })

  registerSyncMessagePackHandler<SyncProviderConfig | undefined>('sync:connection:test', () => {
    throw createSyncRetiredError()
  })

  registerSyncMessagePackHandler<{ mode?: unknown } | undefined>('sync:run', () => {
    throw createSyncRetiredError()
  })

  registerSyncMessagePackHandler<{ resolutions?: SyncConflictResolution[] } | undefined>(
    'sync:conflicts:resolve',
    () => {
      throw createSyncRetiredError()
    }
  )

  registerWorkspaceSyncMessagePackHandler(async (args, event) => {
    const workspaceId = typeof args?.workspaceId === 'string' ? args.workspaceId : ''
    await assertWorkspaceSyncIpcOwner(event, workspaceId)
    throw createSyncRetiredError()
  })

  // Phase 2 Account Sync (E2EE) IPC surface (default OFF, independent of retired WebDAV).
  ipcMain.handle(toMessagePackChannel('sync:account:get'), async (event) => {
    assertTrustedRendererIpcEvent(event)
    const { readAccountSyncConfig } = await import('../sync/sync-config')
    return encodeMessagePackPayload(await readAccountSyncConfig())
  })

  ipcMain.handle(
    toMessagePackChannel('sync:account:set-enabled'),
    async (event, bytes: Uint8Array) => {
      assertTrustedRendererIpcEvent(event)
      const args = decodeMessagePackPayload<{ enabled?: boolean }>(bytes)
      const { patchAccountSyncConfig } = await import('../sync/sync-config')
      return encodeMessagePackPayload(
        await patchAccountSyncConfig({ enabled: Boolean(args?.enabled) })
      )
    }
  )

  ipcMain.handle(toMessagePackChannel('sync:account:run'), async (event, bytes: Uint8Array) => {
    assertTrustedRendererIpcEvent(event)
    const args = decodeMessagePackPayload<{ mode?: 'sync' | 'push' | 'pull' } | undefined>(bytes)
    const mode = args?.mode === 'push' || args?.mode === 'pull' ? args.mode : 'sync'
    return encodeMessagePackPayload(await syncEngine.runAccountSync(mode))
  })
}
