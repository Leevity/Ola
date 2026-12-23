import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { VideoTask } from '../../src/shared/media-runtime'
import { parseRunSpec } from '../../src/shared/runtime/contracts'

const state = vi.hoisted(() => ({
  root: '',
  handlers: new Map<string, (args: unknown, event: unknown) => Promise<unknown>>(),
  protocol: undefined as
    | undefined
    | ((request: { url: string; method?: string; headers?: Headers }) => Promise<Response>),
  index: vi.fn(async (_spec: unknown, _artifact: unknown) => undefined),
  frame: {},
  window: {} as Record<string, unknown>,
  sender: {} as Record<string, unknown>
}))
vi.mock('electron', () => ({
  app: { getPath: () => state.root },
  BrowserWindow: { fromWebContents: () => state.window },
  protocol: {
    handle: (_name: string, handler: typeof state.protocol) => {
      state.protocol = handler
    }
  }
}))
vi.mock('../../src/main/window-ipc', () => ({
  getRegisteredWindowWorkspace: () => 'local-personal'
}))
vi.mock('../../src/main/remote/account-client', () => ({
  loadOfflineWorkspaceIds: async () => new Set<string>()
}))
vi.mock('../../src/main/db/sessions-dao', () => ({ getSession: async () => null }))
vi.mock('../../src/main/db/projects-dao', () => ({ getProject: async () => null }))
vi.mock('../../src/main/runtime/desktop-runtime', () => ({
  desktopRuntime: { recordExternalArtifact: state.index }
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
async function listTasks() {
  return (await state.handlers.get('media:tasks-list')!({}, event())) as VideoTask[]
}

let parseByteRange: typeof import('../../src/main/ipc/media-runtime-handlers').parseByteRange

beforeEach(async () => {
  vi.resetModules()
  state.root = await mkdtemp(join(tmpdir(), 'ola-media-win3-'))
  state.handlers.clear()
  state.index.mockReset()
  state.index.mockImplementation(async () => undefined)
  state.sender = { mainFrame: state.frame }
  state.window = { isDestroyed: () => false, webContents: state.sender }
  await mkdir(join(state.root, 'media-cache'))
  await writeFile(join(state.root, 'media-cache', 'done.mp4'), '0123456789')
  await writeFile(
    join(state.root, 'media-tasks.json'),
    JSON.stringify([
      {
        id: 'done',
        workspaceId: 'local-personal',
        providerId: 'provider',
        model: 'doubao-seedance-2.0',
        prompt: '一只橘猫在夕阳下的草地上慢跑，\n电影感光影',
        state: 'completed',
        outputUrl: 'done.mp4'
      }
    ])
  )
  const mod = await import('../../src/main/ipc/media-runtime-handlers')
  parseByteRange = mod.parseByteRange
  mod.registerMediaRuntimeHandlers()
})
afterEach(async () => {
  await rm(state.root, { recursive: true, force: true })
})

describe('media result indexing', () => {
  it('records completed videos with a run spec accepted by parseRunSpec', async () => {
    await listTasks()
    expect(state.index).toHaveBeenCalledTimes(1)
    const spec = state.index.mock.calls[0][0] as Record<string, unknown>
    expect(spec.businessTaskId).toBe('media-result-done')
    expect(() => parseRunSpec(spec)).not.toThrow()
    await listTasks()
    expect(state.index).toHaveBeenCalledTimes(1)
    const saved = JSON.parse(await readFile(join(state.root, 'media-tasks.json'), 'utf8'))
    expect((saved.tasks ?? saved)[0].artifactRegistered).toBe(true)
  })

  it('stops retrying after a non-retryable INVALID_RUN', async () => {
    state.index.mockImplementation(async () => {
      throw Object.assign(new Error('INVALID_RUN'), { code: 'INVALID_RUN' })
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await listTasks()
    await listTasks()
    await listTasks()
    expect(state.index).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })

  it('keeps retrying transient failures such as a disconnected runtime', async () => {
    state.index.mockImplementation(async () => {
      throw Object.assign(new Error('RUNTIME_DISCONNECTED'), { code: 'RUNTIME_DISCONNECTED' })
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await listTasks()
    await listTasks()
    expect(state.index).toHaveBeenCalledTimes(2)
    warn.mockRestore()
  })
})

describe('ola-media byte ranges', () => {
  async function previewUrl() {
    const [task] = await listTasks()
    return task.previewUrl!
  }

  it('parses range headers', () => {
    expect(parseByteRange(null, 10)).toBeNull()
    expect(parseByteRange('bytes=2-5', 10)).toEqual({ start: 2, end: 5 })
    expect(parseByteRange('bytes=4-', 10)).toEqual({ start: 4, end: 9 })
    expect(parseByteRange('bytes=-3', 10)).toEqual({ start: 7, end: 9 })
    expect(parseByteRange('bytes=20-', 10)).toBe('unsatisfiable')
  })

  it('serves full and partial content for video playback', async () => {
    const url = await previewUrl()
    const full = await state.protocol!({ url })
    expect(full.status).toBe(200)
    expect(full.headers.get('accept-ranges')).toBe('bytes')
    expect(await full.text()).toBe('0123456789')

    const part = await state.protocol!({ url, headers: new Headers({ range: 'bytes=2-5' }) })
    expect(part.status).toBe(206)
    expect(part.headers.get('content-range')).toBe('bytes 2-5/10')
    expect(await part.text()).toBe('2345')

    const bad = await state.protocol!({ url, headers: new Headers({ range: 'bytes=50-' }) })
    expect(bad.status).toBe(416)
  })
})
