import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { BrowserWindow } from 'electron'

const state = vi.hoisted(() => ({
  root: '',
  workspace: 'local-personal' as string | null,
  handlers: new Map<string, (args: unknown, event: unknown) => Promise<unknown>>(),
  saveDialog: vi.fn(),
  frame: {},
  window: {} as Record<string, unknown>,
  sender: {} as Record<string, unknown>
}))
vi.mock('electron', () => ({
  app: { getPath: () => state.root },
  BrowserWindow: { fromWebContents: () => state.window },
  dialog: { showSaveDialog: (...args: unknown[]) => state.saveDialog(...args) },
  protocol: { handle: () => undefined }
}))
vi.mock('../../src/main/window-ipc', () => ({
  getRegisteredWindowWorkspace: () => state.workspace
}))
vi.mock('../../src/main/remote/account-client', () => ({
  loadOfflineWorkspaceIds: async () => new Set(['team-a'])
}))
vi.mock('../../src/main/db/sessions-dao', () => ({ getSession: async () => null }))
vi.mock('../../src/main/db/projects-dao', () => ({ getProject: async () => null }))
vi.mock('../../src/main/runtime/desktop-runtime', () => ({
  desktopRuntime: { recordExternalArtifact: async () => undefined }
}))
vi.mock('../../src/main/providers/provider-main-store', () => ({
  listMainProviderModels: async () => [],
  resolveMainProviderModel: () => ({ provider: { type: 'seedance-video' }, model: {} })
}))
vi.mock('../../src/main/media/seedance-video-adapter', () => ({
  createSeedanceTask: async () => 'remote',
  cancelSeedanceTask: async () => undefined,
  getSeedanceTaskStatus: async () => ({ state: 'running' }),
  downloadVideoResult: vi.fn()
}))
vi.mock('../../src/main/ipc/messagepack-handler', () => ({
  registerMessagePackHandler: (
    channel: string,
    handler: (args: unknown, event: unknown) => Promise<unknown>
  ) => state.handlers.set(channel, handler)
}))

const event = () => ({ sender: state.sender, senderFrame: state.frame })
async function invoke(channel: string, args: unknown = {}) {
  return await state.handlers.get(channel)!(args, event())
}
const read = (p: string): string => readFileSync(resolve(__dirname, '../..', p), 'utf8')

beforeEach(async () => {
  vi.resetModules()
  state.root = await mkdtemp(join(tmpdir(), 'ola-media-win5-'))
  state.workspace = 'local-personal'
  state.handlers.clear()
  state.saveDialog.mockReset()
  state.sender = { mainFrame: state.frame }
  state.window = { isDestroyed: () => false, webContents: state.sender }
  await mkdir(join(state.root, 'media-cache'))
  await writeFile(join(state.root, 'media-cache', 'personal.mp4'), 'personal-video-bytes')
  await writeFile(join(state.root, 'media-cache', 'team.mp4'), 'team-video-bytes')
  await writeFile(
    join(state.root, 'media-tasks.json'),
    JSON.stringify([
      {
        id: 'personal',
        workspaceId: 'local-personal',
        state: 'completed',
        outputUrl: 'personal.mp4'
      },
      { id: 'pending', workspaceId: 'local-personal', state: 'running' },
      { id: 'gone', workspaceId: 'local-personal', state: 'completed', outputUrl: 'missing.mp4' },
      { id: 'team', workspaceId: 'team-a', state: 'completed', outputUrl: 'team.mp4' }
    ])
  )
  const { registerMediaRuntimeHandlers } = await import('../../src/main/ipc/media-runtime-handlers')
  registerMediaRuntimeHandlers()
})
afterEach(async () => {
  await rm(state.root, { recursive: true, force: true })
  await rm(join(state.root, '..', 'never'), { force: true }).catch(() => undefined)
})

describe('win round-5 media:task-download', () => {
  it('copies the completed MP4 to the path chosen in the native save dialog', async () => {
    const target = join(state.root, 'saved video.mp4')
    state.saveDialog.mockResolvedValue({ canceled: false, filePath: target })
    const result = await invoke('media:task-download', { id: 'personal' })
    expect(result).toEqual({ success: true, path: resolve(target) })
    expect(await readFile(target, 'utf8')).toBe('personal-video-bytes')
    expect(state.saveDialog).toHaveBeenCalledTimes(1)
    expect(state.saveDialog.mock.calls[0][0]).toBe(state.window)
    expect(state.saveDialog.mock.calls[0][1]).toMatchObject({
      defaultPath: 'ola-video-personal.mp4'
    })
    // The window workspace registration is untouched by downloading.
    expect(((await invoke('media:tasks-list')) as unknown[]).length).toBe(3)
  })

  it('returns canceled without writing anything when the user dismisses the dialog', async () => {
    state.saveDialog.mockResolvedValue({ canceled: true })
    expect(await invoke('media:task-download', { id: 'personal' })).toEqual({ canceled: true })
    state.saveDialog.mockResolvedValue({ canceled: false, filePath: '' })
    expect(await invoke('media:task-download', { id: 'personal' })).toEqual({ canceled: true })
  })

  it('rejects invalid ids, unknown tasks, unfinished tasks and missing files before opening a dialog', async () => {
    await expect(invoke('media:task-download', {})).rejects.toThrow('id is required')
    await expect(invoke('media:task-download', { id: 42 })).rejects.toThrow('id is required')
    await expect(invoke('media:task-download', { id: 'nope' })).rejects.toThrow('unavailable')
    await expect(invoke('media:task-download', { id: 'pending' })).rejects.toThrow('unavailable')
    await expect(invoke('media:task-download', { id: 'gone' })).rejects.toThrow('missing')
    expect(state.saveDialog).not.toHaveBeenCalled()
  })

  it('never exports a video that belongs to another workspace', async () => {
    await expect(invoke('media:task-download', { id: 'team' })).rejects.toThrow('unavailable')
    state.workspace = 'team-a'
    await expect(invoke('media:task-download', { id: 'personal' })).rejects.toThrow('unavailable')
    expect(state.saveDialog).not.toHaveBeenCalled()
  })

  it('requires a registered window workspace', async () => {
    state.workspace = null
    await expect(invoke('media:task-download', { id: 'personal' })).rejects.toThrow(
      'not registered'
    )
    state.workspace = 'unauthorized'
    await expect(invoke('media:task-download', { id: 'personal' })).rejects.toThrow('unavailable')
    expect(state.saveDialog).not.toHaveBeenCalled()
  })

  it('does not write the file if the window switched workspace while the dialog was open', async () => {
    const target = join(state.root, 'late.mp4')
    state.saveDialog.mockImplementation(async () => {
      state.workspace = 'team-a'
      return { canceled: false, filePath: target }
    })
    await expect(invoke('media:task-download', { id: 'personal' })).rejects.toThrow()
    await expect(readFile(target)).rejects.toThrow()
  })
})

describe('win round-5 renderer video download', () => {
  it('no longer clicks an <a download> on the ola-media preview URL', () => {
    const src = read('src/renderer/src/components/draw/draw-page/VideoTaskCard.tsx')
    expect(src).not.toContain("document.createElement('a')")
    expect(src).not.toMatch(/anchor\.download/)
    expect(src).not.toMatch(/anchor\.click\(\)/)
    expect(src).toContain("ipcClient.invoke('media:task-download', { id: task.id })")
    expect(src).toContain('if (result?.canceled) return')
  })

  it('routes media:task-download over MessagePack like the other media channels', () => {
    const routing = read('src/renderer/src/lib/ipc/messagepack-channel-routing.ts')
    expect(routing).toContain("'media:task-download'")
  })

  it('has no remaining ola-media anchor downloads in the renderer', () => {
    const card = read('src/renderer/src/components/chat/VideoGenerationTaskCard.tsx')
    expect(card).not.toMatch(/download=/)
  })
})

type NavListener = (...args: unknown[]) => void
function fakeWindow(initialUrl: string) {
  const listeners = new Map<string, NavListener[]>()
  let url = initialUrl
  const add = (name: string, listener: NavListener) => {
    listeners.set(name, [...(listeners.get(name) ?? []), listener])
  }
  const win = {
    isDestroyed: () => false,
    on: (name: string, listener: NavListener) => add(name, listener),
    webContents: {
      isDestroyed: () => false,
      getURL: () => url,
      on: (name: string, listener: NavListener) => add(name, listener)
    }
  } as unknown as BrowserWindow
  return {
    win,
    setUrl: (next: string) => {
      url = next
    },
    startNavigation: (target: string, isInPlace = false, isMainFrame = true) => {
      for (const l of listeners.get('did-start-navigation') ?? [])
        l({}, target, isInPlace, isMainFrame)
    },
    commitNavigation: (target: string) => {
      url = target
      for (const l of listeners.get('did-navigate') ?? []) l({}, target, 200, 'OK')
    }
  }
}

describe('win round-5 window workspace navigation guard', () => {
  async function load() {
    return await vi.importActual<typeof import('../../src/main/window-ipc')>(
      '../../src/main/window-ipc'
    )
  }
  const register = (
    api: typeof import('../../src/main/window-ipc'),
    win: BrowserWindow,
    id = 'local-personal'
  ) => {
    expect(
      api.registerWindowWorkspace(win, id, api.beginWindowWorkspaceRegistration(win), true)
    ).toBe(true)
  }

  it('keeps the registration when a main-frame navigation to ola-media:// starts but never commits', async () => {
    const api = await load()
    const w = fakeWindow('http://localhost:5173/?layoutWindowScope=primary')
    register(api, w.win)
    w.startNavigation('ola-media://6f1c2d3e-0000-4000-8000-000000000000/')
    expect(api.getRegisteredWindowWorkspace(w.win)).toBe('local-personal')
    // A blocked navigation to an external page likewise leaves the mounted renderer registered.
    w.startNavigation('https://example.com/')
    expect(api.getRegisteredWindowWorkspace(w.win)).toBe('local-personal')
  })

  it('still drops the registration early when the renderer document reloads', async () => {
    const api = await load()
    const w = fakeWindow('http://localhost:5173/?layoutWindowScope=primary')
    register(api, w.win)
    const pending = api.beginWindowWorkspaceRegistration(w.win)
    register(api, w.win)
    w.startNavigation('http://localhost:5173/?layoutWindowScope=primary')
    expect(api.getRegisteredWindowWorkspace(w.win)).toBeNull()
    void pending
  })

  it('drops the registration when a navigation to another document commits', async () => {
    const api = await load()
    const w = fakeWindow('file:///ola/index.html')
    register(api, w.win)
    w.startNavigation('file:///ola/other.html')
    expect(api.getRegisteredWindowWorkspace(w.win)).toBe('local-personal')
    w.commitNavigation('file:///ola/other.html')
    expect(api.getRegisteredWindowWorkspace(w.win)).toBeNull()
  })

  it('rejects a registration that was pending when a reload started', async () => {
    const api = await load()
    const w = fakeWindow('file:///ola/index.html')
    register(api, w.win)
    const pending = api.beginWindowWorkspaceRegistration(w.win)
    w.startNavigation('file:///ola/index.html')
    expect(api.registerWindowWorkspace(w.win, 'team-a', pending, true)).toBe(false)
  })

  it('ignores same-document and subframe navigations', async () => {
    const api = await load()
    const w = fakeWindow('file:///ola/index.html')
    register(api, w.win)
    w.startNavigation('file:///ola/index.html#/draw', true, true)
    w.startNavigation('https://example.com/', false, false)
    expect(api.getRegisteredWindowWorkspace(w.win)).toBe('local-personal')
  })
})
