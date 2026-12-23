import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createImageRuntimeTool } from '../../src/main/runtime/image-runtime-tool'
import { hydrateProviderMainMirror } from '../../src/main/providers/provider-main-store'
import { PROVIDER_STORE_KEY } from '../../src/shared/provider-contract'
import { ToolExecutor, type ToolContext } from '../../src/runtime/tools/tool-executor'
import type { RunSpec } from '../../src/shared/runtime/contracts'
import {
  createSeedanceTask,
  getSeedanceTaskStatus
} from '../../src/main/media/seedance-video-adapter'

vi.mock('../../src/main/remote/account-client', () => ({
  loadManagedModelResources: vi.fn(async () => []),
  openManagedModelRequest: vi.fn()
}))

const originalFetch = globalThis.fetch
const originalDataRoot = process.env.OLA_E2E_DATA_ROOT
let testDataRoot = ''

async function isolate(): Promise<void> {
  testDataRoot = await mkdtemp(join(tmpdir(), 'ola-win2-'))
  await writeFile(join(testDataRoot, '.ola-e2e-root'), 'OLA_ISOLATED_E2E_ROOT\n')
  process.env.OLA_E2E_DATA_ROOT = testDataRoot
}

function configureImageModel(modelId: string): void {
  hydrateProviderMainMirror({
    [PROVIDER_STORE_KEY]: {
      providers: [
        {
          id: 'image-provider',
          name: 'QA-nbotu-test',
          type: 'openai-chat',
          baseUrl: 'https://gz3.nbotu.com/v1',
          apiKey: 'secret',
          enabled: true,
          models: [{ id: modelId, category: 'image', type: 'openai-images', enabled: true }]
        }
      ],
      activeImageProviderId: 'image-provider',
      activeImageModelId: modelId
    }
  })
}

function context(): ToolContext {
  const run: RunSpec = {
    runId: 'image-run',
    taskId: 'image-task',
    requestId: 'request',
    traceId: 'trace',
    sessionId: 'session',
    workspaceId: 'local-personal',
    environmentId: 'local',
    modelSource: { kind: 'local', providerId: 'image-provider', modelId: 'image-model' },
    prompt: 'generate',
    toolNames: ['ImageGenerate'],
    unattended: false
  }
  return { run, signal: new AbortController().signal }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

function sentBodies(mock: ReturnType<typeof vi.fn>): Array<Record<string, unknown>> {
  return mock.mock.calls
    .filter((call) => String(call[0]).endsWith('/images/generations'))
    .map((call) => JSON.parse(String((call[1] as RequestInit).body)) as Record<string, unknown>)
}

afterEach(async () => {
  globalThis.fetch = originalFetch
  if (testDataRoot) await rm(testDataRoot, { recursive: true, force: true })
  testDataRoot = ''
  if (originalDataRoot === undefined) delete process.env.OLA_E2E_DATA_ROOT
  else process.env.OLA_E2E_DATA_ROOT = originalDataRoot
  vi.restoreAllMocks()
})

describe('in-chat ImageGenerate compatibility with providers rejecting response_format', () => {
  it('retries without response_format when the provider reports it as unknown and saves a URL result', async () => {
    await isolate()
    configureImageModel('custom-image-model')
    const png = Buffer.from('url-png')
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const href = String(url)
      if (href === 'https://cdn.example.test/out.png') {
        return new Response(png, { status: 200, headers: { 'content-type': 'image/png' } })
      }
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      if ('response_format' in body) {
        return json({ error: { message: "Unknown parameter: 'response_format'." } }, 400)
      }
      return json({ data: [{ url: 'https://cdn.example.test/out.png' }] })
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const tool = createImageRuntimeTool()
    const result = (await tool.execute(
      tool.validate({ prompt: 'cat', count: 1 }),
      context()
    )) as string
    const parsed = JSON.parse(result) as { images: Array<{ filePath: string }> }
    expect(parsed.images).toHaveLength(1)
    expect((await readFile(parsed.images[0].filePath)).toString()).toBe('url-png')
    const bodies = sentBodies(fetchMock)
    expect(bodies).toHaveLength(2)
    expect(bodies[0].response_format).toBe('b64_json')
    expect(bodies[1].response_format).toBeUndefined()
  })

  it('omits response_format up front for gpt-image models', async () => {
    await isolate()
    configureImageModel('gpt-image-2')
    const fetchMock = vi.fn(async () =>
      json({ data: [{ b64_json: Buffer.from('gpt-png').toString('base64') }] })
    )
    globalThis.fetch = fetchMock as unknown as typeof fetch
    const tool = createImageRuntimeTool()
    await tool.execute(tool.validate({ prompt: 'cat' }), context())
    const bodies = sentBodies(fetchMock)
    expect(bodies).toHaveLength(1)
    expect(bodies[0].response_format).toBeUndefined()
  })

  it('does not retry on unrelated 400 errors and surfaces a Chinese failure message', async () => {
    await isolate()
    configureImageModel('custom-image-model')
    const fetchMock = vi.fn(async () => json({ error: { message: 'model not found' } }, 400))
    globalThis.fetch = fetchMock as unknown as typeof fetch
    const executor = new ToolExecutor([createImageRuntimeTool()], async () => true)
    const [result] = await executor.executeAll(
      [{ id: 'call', name: 'ImageGenerate', input: { prompt: 'cat' } }],
      context(),
      async () => undefined
    )
    expect(result.isError).toBe(true)
    expect(String(result.output)).toContain('生图失败')
    expect(sentBodies(fetchMock)).toHaveLength(1)
  })
})

describe('seedance adapter against an OpenAI-compatible aggregator base URL', () => {
  const provider = {
    id: 'p',
    name: 'QA-nbotu-test',
    type: 'seedance-video',
    baseUrl: 'https://gz3.nbotu.com/v1',
    apiKey: 'secret',
    enabled: true,
    models: []
  }
  const request = {
    provider: 'seedance' as const,
    providerId: 'p',
    model: 'doubao-seedance-2.0',
    prompt: 'cat',
    aspectRatio: '16:9',
    durationSeconds: 5,
    resolution: '720p'
  }

  it('creates the task on /api/v3/contents/generations/tasks and polls the same route', async () => {
    const calls: string[] = []
    globalThis.fetch = vi.fn(async (url: string | URL) => {
      const href = String(url)
      calls.push(href)
      if (href === 'https://gz3.nbotu.com/api/v3/contents/generations/tasks')
        return json({ id: 'task-1' })
      if (href === 'https://gz3.nbotu.com/api/v3/contents/generations/tasks/task-1') {
        return json({
          status: 'succeeded',
          content: { video_url: 'https://cdn.example.test/v.mp4' }
        })
      }
      return json({ error: { message: `Invalid URL (POST ${new URL(href).pathname})` } }, 404)
    }) as unknown as typeof fetch
    const signal = new AbortController().signal
    const id = await createSeedanceTask({ provider, request }, signal)
    expect(id).toBe('task-1')
    const status = await getSeedanceTaskStatus({ provider, request }, id, signal)
    expect(status.state).toBe('completed')
    expect(calls).toEqual([
      'https://gz3.nbotu.com/api/v3/contents/generations/tasks',
      'https://gz3.nbotu.com/api/v3/contents/generations/tasks/task-1'
    ])
  })

  it('falls back to the /doubao mirror when the root native route is missing', async () => {
    const calls: string[] = []
    globalThis.fetch = vi.fn(async (url: string | URL) => {
      const href = String(url)
      calls.push(href)
      if (href === 'https://gz3.nbotu.com/doubao/api/v3/contents/generations/tasks') {
        return json({ id: 'task-2' })
      }
      return json(
        { error: { message: 'Invalid URL (POST /api/v3/contents/generations/tasks)' } },
        404
      )
    }) as unknown as typeof fetch
    const id = await createSeedanceTask({ provider, request }, new AbortController().signal)
    expect(id).toBe('task-2')
    expect(calls).toHaveLength(2)
  })

  it('does not fall back on authentication errors', async () => {
    const fetchMock = vi.fn(async () => json({ error: { message: '当前凭证无效。' } }, 401))
    globalThis.fetch = fetchMock as unknown as typeof fetch
    await expect(
      createSeedanceTask({ provider, request }, new AbortController().signal)
    ).rejects.toThrow(/当前凭证无效/)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('still calls the official Ark endpoint unchanged', async () => {
    const fetchMock = vi.fn(async () => json({ id: 'cgt-1' }))
    globalThis.fetch = fetchMock as unknown as typeof fetch
    await createSeedanceTask(
      { provider: { ...provider, baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' }, request },
      new AbortController().signal
    )
    expect((fetchMock.mock.calls as unknown as Array<[string]>)[0][0]).toBe(
      'https://ark.cn-beijing.volces.com/api/v3/contents/generations/tasks'
    )
  })
})
