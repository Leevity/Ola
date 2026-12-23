import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const fixture = vi.hoisted(() => ({
  root: '/tmp/ola-custom-provider-persistence-fixture',
  vault: new Map<string, string>(),
  persistent: true
}))

vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => fixture.root },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: () => undefined }
}))
vi.mock('../../src/main/lib/ola-data-root', () => ({ olaDataRoot: () => fixture.root }))
vi.mock('../../src/main/renderer-security', () => ({
  assertTrustedRendererIpcEvent: () => undefined,
  isTrustedRendererIpcEvent: () => true,
  registerTrustedRendererUrl: () => undefined
}))
vi.mock('../../src/main/providers/provider-secret-store', () => ({
  getProviderSecretStore: () => ({
    isPersistent: () => fixture.persistent,
    getAuthBundle: async (id: string) => fixture.vault.get(id) ?? '',
    setAuthBundle: async (id: string, value: string) => {
      fixture.vault.set(id, value)
    },
    deleteAuthBundle: async (id: string) => {
      fixture.vault.delete(id)
    },
    get: async () => ''
  })
}))

import { getConfigValue, setConfigValue } from '../../src/main/ipc/secure-key-store'

const key = 'ola-providers'
const configPath = (): string => join(fixture.root, 'config.json')

/** Disk state as left by another build (e.g. installed app) whose vault this process cannot see. */
const diskStateWithForeignCredentials = (): Record<string, unknown> => ({
  [key]: {
    state: {
      providers: [
        {
          id: 'deepseek',
          name: 'DeepSeek',
          builtinId: 'deepseek',
          type: 'openai-chat',
          apiKey: '',
          apiKeyStored: true,
          baseUrl: 'https://api.deepseek.com/v1',
          enabled: true,
          models: []
        }
      ],
      activeProviderId: 'deepseek'
    },
    version: 0
  }
})

/** What the renderer holds after reading: the foreign key was not hydrated, marker stripped. */
const rendererStatePlusCustom = (): Record<string, unknown> => ({
  state: {
    providers: [
      {
        id: 'deepseek',
        name: 'DeepSeek',
        builtinId: 'deepseek',
        type: 'openai-chat',
        apiKey: '',
        baseUrl: 'https://api.deepseek.com/v1',
        enabled: true,
        models: []
      },
      {
        id: 'qa-custom',
        name: 'QA-nbotu-test',
        type: 'openai-chat',
        apiKey: '',
        baseUrl: 'https://gz3.nbotu.com/v1',
        enabled: true,
        models: [],
        createdAt: 1
      }
    ],
    activeProviderId: 'deepseek'
  },
  version: 0
})

beforeEach(async () => {
  await rm(fixture.root, { recursive: true, force: true })
  await mkdir(fixture.root, { recursive: true })
  fixture.vault.clear()
  fixture.persistent = true
})

describe('custom provider persistence', () => {
  it('persists a new custom provider when stored credentials belong to another vault', async () => {
    await writeFile(configPath(), JSON.stringify(diskStateWithForeignCredentials()))
    expect(await setConfigValue(key, rendererStatePlusCustom())).toEqual({ success: true })
    const disk = JSON.parse(await readFile(configPath(), 'utf8')) as {
      'ola-providers': { state: { providers: Array<Record<string, unknown>> } }
    }
    const providers = disk['ola-providers'].state.providers
    const custom = providers.find((p) => p.id === 'qa-custom')
    expect(custom).toMatchObject({ name: 'QA-nbotu-test', baseUrl: 'https://gz3.nbotu.com/v1' })
    // The marker for the credential owned by the other vault is kept, not silently dropped.
    expect(providers.find((p) => p.id === 'deepseek')?.apiKeyStored).toBe(true)

    // Simulated restart: a fresh read still lists the custom provider.
    const reread = (await getConfigValue(key)) as {
      state: { providers: Array<{ id: string }> }
    }
    expect(reread.state.providers.map((p) => p.id)).toContain('qa-custom')
  })

  it('still refuses an empty snapshot while stored credentials are unavailable', async () => {
    await writeFile(configPath(), JSON.stringify(diskStateWithForeignCredentials()))
    const before = await readFile(configPath(), 'utf8')
    expect(await setConfigValue(key, { state: { providers: [] }, version: 0 })).toMatchObject({
      success: false
    })
    expect(await readFile(configPath(), 'utf8')).toBe(before)
  })

  it('persists a custom provider on a clean profile and survives reload', async () => {
    expect(await setConfigValue(key, rendererStatePlusCustom())).toEqual({ success: true })
    const reread = (await getConfigValue(key)) as { state: { providers: Array<{ id: string }> } }
    expect(reread.state.providers.map((p) => p.id)).toEqual(['deepseek', 'qa-custom'])
  })

  it('drops the stored marker when the user clears a key whose credential is in this vault', async () => {
    const withKey = {
      state: {
        providers: [
          {
            id: 'deepseek',
            name: 'DeepSeek',
            type: 'openai-chat',
            apiKey: 'sk-local-secret',
            baseUrl: 'https://api.deepseek.com/v1',
            enabled: true,
            models: []
          }
        ]
      },
      version: 0
    }
    expect(await setConfigValue(key, withKey)).toEqual({ success: true })
    const cleared = JSON.parse(JSON.stringify(withKey)) as typeof withKey
    cleared.state.providers[0].apiKey = ''
    expect(await setConfigValue(key, cleared)).toEqual({ success: true })
    const disk = await readFile(configPath(), 'utf8')
    expect(disk).not.toContain('apiKeyStored')
  })
})
