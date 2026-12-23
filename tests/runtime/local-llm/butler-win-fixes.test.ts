import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const fixture = vi.hoisted(() => ({
  dataRoot: '',
  settings: {} as Record<string, unknown>
}))

vi.mock('../../../src/main/lib/ola-data-root', () => ({ olaDataRoot: () => fixture.dataRoot }))
vi.mock('../../../src/main/ipc/settings-handlers', () => ({
  readPersistedSettingsState: () => fixture.settings,
  decodePersistedStoreState: () => null
}))

import {
  listLlamaServerBinaryCandidates,
  resolveLlamaServerBinaryPath
} from '../../../src/main/local-llm/llama-launcher'
import { runLocalButlerInference } from '../../../src/main/local-llm/butler-inference'
import { executeButlerLocalTool } from '../../../src/main/local-llm/butler-local-tools'

const tempDirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'ola-win1-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  vi.unstubAllEnvs()
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

const binaryName = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server'

describe('llama-server binary discovery', () => {
  it('finds a user-managed binary under the Ola data root (~/.ola/bin)', async () => {
    fixture.dataRoot = await tempDir()
    const repo = await tempDir()
    await mkdir(join(fixture.dataRoot, 'bin'), { recursive: true })
    const target = join(fixture.dataRoot, 'bin', binaryName)
    await writeFile(target, 'binary')
    vi.stubEnv('OLA_LLAMA_SERVER_PATH', '')
    vi.stubEnv('PATH', '')
    expect(resolveLlamaServerBinaryPath({ repoRoot: repo, resourcesPath: repo })).toBe(target)
  })

  it('honours OLA_LLAMA_SERVER_PATH pointing at a file or a directory', async () => {
    fixture.dataRoot = await tempDir()
    const repo = await tempDir()
    const dir = await tempDir()
    const target = join(dir, binaryName)
    await writeFile(target, 'binary')
    vi.stubEnv('PATH', '')
    vi.stubEnv('OLA_LLAMA_SERVER_PATH', dir)
    expect(resolveLlamaServerBinaryPath({ repoRoot: repo, resourcesPath: repo })).toBe(target)
    vi.stubEnv('OLA_LLAMA_SERVER_PATH', target)
    expect(resolveLlamaServerBinaryPath({ repoRoot: repo, resourcesPath: repo })).toBe(target)
    expect(listLlamaServerBinaryCandidates({ repoRoot: repo })).toContain(
      join(fixture.dataRoot, 'local-llm', binaryName)
    )
  })
})

function endpointService() {
  return {
    getActiveEndpointInfo: () => ({
      baseUrl: 'http://127.0.0.1:49152',
      token: 'ephemeral-token',
      modelId: 'ola-butler-0.5b-q4_k_m',
      contextLength: 4096
    }),
    recordMetrics: vi.fn()
  }
}

function routedFetch(routerContent: string, chatContent: string, bodies: string[] = []) {
  return vi.fn(async (_url: unknown, init?: RequestInit) => {
    const body = String(init?.body ?? '')
    bodies.push(body)
    const parsed = JSON.parse(body) as { tools?: unknown }
    const content = parsed.tools ? routerContent : chatContent
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 })
  }) as unknown as typeof fetch
}

describe('butler local routing follow-ups', () => {
  it('answers ordinary Q&A locally when the router returns unknown', async () => {
    const bodies: string[] = []
    const result = await runLocalButlerInference(endpointService(), '用一句话介绍你自己', {
      fetchFn: routedFetch(
        '<tool_call>{"name":"unknown","arguments":{}}</tool_call>',
        '我是小欧，Ola 的内置助理。',
        bodies
      )
    })
    expect(result.decision.outcome).toBe('escalated')
    expect(result.localAnswer).toBe('我是小欧，Ola 的内置助理。')
    expect(bodies).toHaveLength(2)
    expect(bodies[1]).not.toContain('"tools"')
  })

  it('executes file_list locally and never returns raw tool_call markup', async () => {
    const workspace = await tempDir()
    await writeFile(join(workspace, 'README.md'), 'hello')
    await mkdir(join(workspace, 'src'))
    fixture.settings = { lastProjectDirectory: workspace }
    const result = await runLocalButlerInference(
      endpointService(),
      '列出当前工作区目录下有哪些文件',
      {
        fetchFn: routedFetch('<tool_call>{"name": "file_list", "arguments": {}}</tool_call>', '')
      }
    )
    expect(result.engine).toBe('local')
    expect(result.decision.outcome).toBe('acted')
    expect(result.toolExecuted).toBe(true)
    expect(result.text).toContain('README.md')
    expect(result.text).toContain('[目录] src')
    expect(result.text).not.toMatch(/tool_call/)
  })

  it('explains unsupported tool routes without leaking markup', async () => {
    const result = await executeButlerLocalTool('web_search', { query: 'x' }, await tempDir())
    expect(result.handled).toBe(false)
    expect(result.text).toContain('web_search')
    expect(result.text).not.toMatch(/tool_call/)
  })

  it('refuses to list directories outside the workspace', async () => {
    const workspace = await tempDir()
    const result = await executeButlerLocalTool('file_list', { path: '..' }, workspace)
    expect(result.text).toContain('工作区')
  })
})
