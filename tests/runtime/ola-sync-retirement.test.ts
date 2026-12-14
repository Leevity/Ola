import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const {
  handlers,
  syncEngineRunSpy,
  syncEngineTestSpy,
  syncEngineResolveSpy,
  syncEngineGetStatusSpy,
  syncEngineGetProvidersSpy,
  readSyncConfigSpy
} = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, bytes: Uint8Array) => Promise<unknown>>(),
  syncEngineRunSpy: vi.fn(),
  syncEngineTestSpy: vi.fn(),
  syncEngineResolveSpy: vi.fn(),
  syncEngineGetStatusSpy: vi.fn(async () => ({
    running: false,
    pendingConflicts: []
  })),
  syncEngineGetProvidersSpy: vi.fn(() => []),
  readSyncConfigSpy: vi.fn(async () => ({
    deviceId: 'dev-1',
    activeProviderId: 'webdav-1',
    providers: [
      {
        id: 'webdav-1',
        type: 'webdav',
        enabled: true,
        webdav: {
          serverUrl: 'https://example.invalid/dav',
          autoSyncEnabled: true,
          syncIntervalMinutes: 5
        }
      }
    ]
  }))
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, bytes: Uint8Array) => Promise<unknown>) => {
      handlers.set(channel, fn)
    }
  }
}))

vi.mock('../../src/main/renderer-security', () => ({
  assertTrustedRendererIpcEvent: vi.fn()
}))

vi.mock('../../src/main/sync/sync-ipc-authorization', () => ({
  assertLegacySyncIpcOwner: vi.fn(),
  assertWorkspaceSyncIpcOwner: vi.fn(async () => undefined)
}))

vi.mock('../../src/main/sync/sync-config', () => ({
  readSyncConfig: readSyncConfigSpy
}))

vi.mock('../../src/main/sync/sync-engine', () => ({
  syncEngine: {
    run: syncEngineRunSpy,
    testConnection: syncEngineTestSpy,
    resolveConflicts: syncEngineResolveSpy,
    getStatus: syncEngineGetStatusSpy,
    getProviderDescriptors: syncEngineGetProvidersSpy,
    quiesceForHandover: vi.fn(async () => undefined)
  }
}))

import {
  configureAutoSyncTimer,
  registerSyncHandlers,
  SYNC_RETIRED_ERROR_CODE
} from '../../src/main/ipc/sync-handlers'
import {
  decodeMessagePackPayload,
  encodeMessagePackPayload,
  toMessagePackChannel
} from '../../src/shared/messagepack/binary-ipc'

describe('Dual sync path retirement (Task D)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    handlers.clear()
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('never schedules background sync timers even when legacy config has autoSyncEnabled=true', async () => {
    registerSyncHandlers()
    await configureAutoSyncTimer()

    await vi.advanceTimersByTimeAsync(30 * 60 * 1000)

    expect(syncEngineRunSpy).not.toHaveBeenCalled()
    expect(syncEngineTestSpy).not.toHaveBeenCalled()
  })

  it('fails closed with SYNC_RETIRED on all mutating and network sync IPC channels', async () => {
    registerSyncHandlers()

    const retiredChannels = [
      'sync:config:set',
      'sync:connection:test',
      'sync:run',
      'sync:conflicts:resolve',
      'sync:workspace-run'
    ]

    for (const channel of retiredChannels) {
      const handler = handlers.get(toMessagePackChannel(channel))
      expect(handler).toBeDefined()
      await expect(
        handler!({}, encodeMessagePackPayload({ workspaceId: 'local-personal' }))
      ).rejects.toThrow(SYNC_RETIRED_ERROR_CODE)
    }

    expect(syncEngineRunSpy).not.toHaveBeenCalled()
    expect(syncEngineTestSpy).not.toHaveBeenCalled()
    expect(syncEngineResolveSpy).not.toHaveBeenCalled()
  })

  it('keeps read-only compatibility endpoints readable', async () => {
    registerSyncHandlers()

    const getConfigHandler = handlers.get(toMessagePackChannel('sync:config:get'))
    expect(getConfigHandler).toBeDefined()
    const encoded = (await getConfigHandler!({}, encodeMessagePackPayload(undefined))) as Uint8Array
    const config = decodeMessagePackPayload<{ activeProviderId: string }>(encoded)
    expect(config.activeProviderId).toBe('webdav-1')
  })
})
