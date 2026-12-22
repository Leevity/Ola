import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { afterEach, describe, expect, it } from 'vitest'
import { parseExtensionManifest } from '../../../src/main/extensions/extension-manifest'
import { createExtensionRuntimeTools } from '../../../src/main/extensions/extension-runtime-tools'

const REPO_ROOT = path.resolve(__dirname, '../../..')
const EXT_DIR = path.join(REPO_ROOT, 'resources/extensions/ola-local-model-hub')
const VALIDATOR_SCRIPT = path.join(
  REPO_ROOT,
  'resources/skills/project-brain-builder/scripts/validate_brain_dataset.py'
)

const EXPECTED_TOOLS: Array<{ name: string; handler: string; readOnly: boolean }> = [
  { name: 'local_hub_health', handler: 'localHubHealth', readOnly: true },
  { name: 'local_hub_list_models', handler: 'localHubListModels', readOnly: true },
  { name: 'local_hub_pull_model', handler: 'localHubPullModel', readOnly: false },
  { name: 'local_hub_pull_status', handler: 'localHubPullStatus', readOnly: true },
  { name: 'local_hub_delete_model', handler: 'localHubDeleteModel', readOnly: false },
  { name: 'local_hub_serve_model', handler: 'localHubServeModel', readOnly: false },
  { name: 'local_hub_stop_model', handler: 'localHubStopModel', readOnly: false },
  { name: 'local_hub_create_project', handler: 'localHubCreateProject', readOnly: false },
  { name: 'local_hub_check_dataset', handler: 'localHubCheckDataset', readOnly: true },
  { name: 'local_hub_start_train', handler: 'localHubStartTrain', readOnly: false },
  { name: 'local_hub_run_status', handler: 'localHubRunStatus', readOnly: true },
  { name: 'local_hub_eval_and_export', handler: 'localHubEvalAndExport', readOnly: false }
]

interface ExtensionFetchCall {
  method?: string
  url: string
  headers?: Record<string, string>
  body?: string
}

type ExtensionHandlerFn = (
  input: Record<string, unknown>,
  ctx: {
    config: Record<string, string>
    fetch: (req: ExtensionFetchCall) => Promise<{
      ok: boolean
      status: number
      statusText: string
      json?: unknown
      text?: string
    }>
    storage: {
      get: (key: string) => Promise<unknown>
      set: (key: string, value: unknown) => Promise<void>
      delete: (key: string) => Promise<void>
    }
  }
) => Promise<{ text: string; data: Record<string, unknown>; ui?: Record<string, unknown> }>

function loadHandlersInSandbox(relativeFiles: string[]): Record<string, ExtensionHandlerFn> {
  const sandbox: { globalThis?: unknown; olaExtension?: { handlers?: Record<string, unknown> } } =
    {}
  sandbox.globalThis = sandbox
  const context = vm.createContext(sandbox)
  for (const rel of relativeFiles) {
    const code = fs.readFileSync(path.join(EXT_DIR, rel), 'utf8')
    vm.runInContext(code, context, { filename: rel })
  }
  const handlers = sandbox.olaExtension?.handlers
  if (!handlers) throw new Error('olaExtension.handlers was not registered')
  return handlers as Record<string, ExtensionHandlerFn>
}

function makeMockCtx(
  responder: (call: ExtensionFetchCall) => {
    ok: boolean
    status: number
    statusText?: string
    json?: unknown
  },
  configOverrides: Record<string, string> = {}
) {
  const calls: ExtensionFetchCall[] = []
  const store = new Map<string, unknown>()
  const stagedCredentials: Array<{ endpoint: string; modelId?: string; apiKey?: string }> = []
  return {
    calls,
    store,
    stagedCredentials,
    ctx: {
      config: {
        endpoint: 'http://127.0.0.1:8787',
        apiToken: 'super-secret-token-xyz',
        modelSource: 'modelscope',
        defaultBaseModel: 'Qwen/Qwen2.5-0.5B-Instruct',
        defaultQuantTypes: 'Q8_0,Q4_K_M',
        ...configOverrides
      },
      fetch: async (req: ExtensionFetchCall) => {
        calls.push(req)
        const res = responder(req)
        return {
          ok: res.ok,
          status: res.status,
          statusText: res.statusText ?? (res.ok ? 'OK' : 'Error'),
          json: res.json
        }
      },
      storage: {
        get: async (key: string) => store.get(key),
        set: async (key: string, value: unknown) => {
          store.set(key, value)
        },
        delete: async (key: string) => {
          store.delete(key)
        }
      },
      host: {
        localLlm: {
          stageHubEndpointCredential: async (params: {
            endpoint: string
            modelId?: string
            apiKey?: string
          }) => {
            stagedCredentials.push(params)
            return { ok: true, hasApiKey: Boolean(params.apiKey) }
          }
        }
      }
    }
  }
}

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ola-brain-validator-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('ola-local-model-hub extension manifest & sandbox compliance', () => {
  it('parses cleanly through parseExtensionManifest with all 12 tools and exact readOnly flags', () => {
    const raw = JSON.parse(fs.readFileSync(path.join(EXT_DIR, 'extension.json'), 'utf8'))
    const manifest = parseExtensionManifest(raw, 'ola-local-model-hub')

    expect(manifest.schemaVersion).toBe(1)
    expect(manifest.id).toBe('ola-local-model-hub')
    expect(manifest.entry).toBe('index.js')
    expect(manifest.permissions?.network).toEqual([
      ['http://', '127.0.0.1', ':8787'].join(''),
      ['http://', 'localhost', ':8787'].join('')
    ])

    const apiTokenField = manifest.configSchema?.find((f) => f.key === 'apiToken')
    expect(apiTokenField?.type).toBe('secret')
    expect(manifest.configSchema?.map((f) => f.key)).toEqual([
      'endpoint',
      'apiToken',
      'modelSource',
      'defaultBaseModel',
      'defaultQuantTypes'
    ])

    expect(manifest.tools).toHaveLength(12)
    for (const expected of EXPECTED_TOOLS) {
      const actual = manifest.tools.find((tool) => tool.name === expected.name)
      expect(actual, `missing tool ${expected.name}`).toBeDefined()
      expect(actual?.kind).toBe('js')
      expect(actual?.handler).toBe(expected.handler)
      expect(actual?.readOnly).toBe(expected.readOnly)
    }

    expect(manifest.renderers?.map((r) => r.name)).toEqual(['model_library', 'train_scoreboard'])
  })

  it('forbids Node, Electron, fs, child_process, and bare fetch in all JS files', () => {
    const jsFiles = [
      'index.js',
      'handlers/model-hub.js',
      'handlers/train-pipeline.js',
      'handlers/serve-bridge.js'
    ]
    const forbidden: RegExp[] = [
      /\brequire\s*\(/,
      /\bimport\s+/,
      /\bimport\s*\(/,
      /\bchild_process\b/,
      /\bnode:/,
      /\belectron\b/i,
      /\bprocess\.env\b/,
      /\bXMLHttpRequest\b/,
      /\bWebSocket\b/,
      /\bEventSource\b/,
      /(?<!\.)\bfetch\s*\(/
    ]

    for (const rel of jsFiles) {
      const code = fs.readFileSync(path.join(EXT_DIR, rel), 'utf8')
      const stripped = code
        .split('\n')
        .filter((line) => !line.trimStart().startsWith('//'))
        .join('\n')
      for (const pattern of forbidden) {
        expect(pattern.test(stripped), `${rel} matched forbidden pattern ${pattern}`).toBe(false)
      }
    }
  })

  it('exposes the same 12 handlers from index.js and the 3 modular handler files', () => {
    const bundled = loadHandlersInSandbox(['index.js'])
    const modular = loadHandlersInSandbox([
      'handlers/model-hub.js',
      'handlers/train-pipeline.js',
      'handlers/serve-bridge.js'
    ])
    const expectedNames = EXPECTED_TOOLS.map((t) => t.handler).sort()
    expect(Object.keys(bundled).sort()).toEqual(expectedNames)
    expect(Object.keys(modular).sort()).toEqual(expectedNames)
  })

  it('ships XSS-safe HTML renderers listening for extension-props', () => {
    for (const rel of ['renderers/model-library.html', 'renderers/train-scoreboard.html']) {
      const html = fs.readFileSync(path.join(EXT_DIR, rel), 'utf8')
      expect(html).toContain('extension-props')
      expect(html).toContain('escapeHtml')
    }
  })
})

describe('ola-local-model-hub handlers behavior', () => {
  const handlers = loadHandlersInSandbox(['index.js'])
  const fakeServeEndpoint = ['http://', '127.0.0.1', ':8089/v1'].join('')
  const fakeHubEndpoint = ['http://', '127.0.0.1', ':8787'].join('')
  const fakeModelUrl = ['https://', 'example.com', '/tiny.gguf'].join('')

  it('handles model-hub lifecycle with { ok, data } envelope and enforces confirm: true on delete', async () => {
    const { ctx, calls, store } = makeMockCtx((call) => {
      if (call.url.endsWith('/api/v1/health')) {
        return {
          ok: true,
          status: 200,
          json: {
            ok: true,
            data: { status: 'ok', active_model: 'qwen-0.5b', disk_free_bytes: 5 * 1024 ** 3 }
          }
        }
      }
      if (call.url.includes('/api/v1/models?kind=gguf')) {
        return {
          ok: true,
          status: 200,
          json: {
            ok: true,
            data: {
              models: [{ id: 'qwen-1.5b-q4', kind: 'gguf', quant: 'Q4_K_M', size_bytes: 1_000_000 }]
            }
          }
        }
      }
      if (call.url.endsWith('/api/v1/models/pull')) {
        const body = JSON.parse(call.body || '{}')
        expect(body.model).toBeTruthy()
        return {
          ok: true,
          status: 200,
          json: { ok: true, data: { job_id: 'job-42', status: 'queued' } }
        }
      }
      if (call.url.endsWith('/api/v1/models/pull/job-42')) {
        return {
          ok: true,
          status: 200,
          json: { ok: true, data: { job_id: 'job-42', status: 'done', progress: 0.75 } }
        }
      }
      if (call.method === 'DELETE' && call.url.endsWith('/api/v1/models/qwen-1.5b-q4')) {
        return { ok: true, status: 200, json: { ok: true, data: { deleted: true } } }
      }
      return { ok: false, status: 404, json: { ok: false, message: 'not found' } }
    })

    const health = await handlers.localHubHealth({}, ctx)
    expect(health.text).toContain('ok')
    expect(calls[0].headers?.Authorization).toBe('Bearer super-secret-token-xyz')

    const listed = await handlers.localHubListModels({ kind: 'gguf', search: 'qwen' }, ctx)
    expect(listed.data.total).toBe(1)
    expect(listed.ui?.renderer).toBe('model_library')

    const pulled = await handlers.localHubPullModel(
      { modelId: 'Qwen/Qwen2.5-1.5B-Q4_K_M.gguf' },
      ctx
    )
    expect(pulled.text).toContain('job-42')
    expect(store.get('last_pull_job_id')).toBe('job-42')

    const pulledUrl = await handlers.localHubPullModel(
      { modelId: 'tiny-gguf', url: fakeModelUrl },
      ctx
    )
    expect(pulledUrl.text).toContain('job-42')
    const urlPullBody = JSON.parse(calls[calls.length - 1].body || '{}')
    expect(urlPullBody).toEqual({
      source: 'url',
      model: fakeModelUrl,
      name: 'tiny-gguf'
    })

    const status = await handlers.localHubPullStatus({}, ctx)
    expect(status.text).toContain('75%')

    await expect(
      handlers.localHubDeleteModel({ modelId: 'qwen-1.5b-q4', confirm: false }, ctx)
    ).rejects.toThrow('confirm: true')
    await expect(
      handlers.localHubDeleteModel({ modelId: '../etc', confirm: true }, ctx)
    ).rejects.toThrow('非法参数')
    const deleted = await handlers.localHubDeleteModel(
      { modelId: 'qwen-1.5b-q4', confirm: true },
      ctx
    )
    expect(deleted.text).toContain('已删除本地模型')

    // Never leak secret apiToken into tool output or storage
    expect(JSON.stringify({ health, listed, pulled, status, deleted })).not.toContain(
      'super-secret-token-xyz'
    )
    expect([...store.values()].join(' ')).not.toContain('super-secret-token-xyz')
  })

  it('builds validated LocalLlmService manifest on serve and clears state on stop', async () => {
    const validSha = 'a'.repeat(64)
    const serveSecret = 'serve-secret-token-xyz'
    const { ctx, calls, store, stagedCredentials } = makeMockCtx((call) => {
      if (call.url.endsWith('/api/v1/serve/start')) {
        return {
          ok: true,
          status: 200,
          json: {
            ok: true,
            data: {
              model_id: 'ola-admin-brain-q4',
              quant: 'Q4_K_M',
              sha256: validSha,
              size_bytes: 420_000_000,
              model_path: '/models/ola-admin-brain-q4.gguf',
              endpoint: fakeServeEndpoint,
              api_key: serveSecret
            }
          }
        }
      }
      if (call.url.endsWith('/api/v1/serve/stop')) {
        return { ok: true, status: 200, json: { ok: true, data: { stopped: true } } }
      }
      return { ok: false, status: 404 }
    })

    const localServed = await handlers.localHubServeModel(
      { modelId: 'ola-admin-brain-q4', mode: 'local' },
      ctx
    )
    expect(JSON.parse(calls[0].body || '{}')).toEqual({
      model_id: 'ola-admin-brain-q4',
      ctx_size: 4096
    })
    const localManifest = localServed.data.localLlmManifest as Record<string, unknown>
    expect(localManifest.filePath).toBe('/models/ola-admin-brain-q4.gguf')
    expect(localManifest.sha256).toBe(validSha)
    expect(localManifest.skipChatParsing).toBe(true)
    expect(localManifest.hasApiKey).toBe(true)
    expect(localManifest.apiKey).toBeUndefined()
    expect(localManifest.bindHint).toEqual({
      ipcChannel: 'local-llm:import-gguf',
      targetDir: '~/.ola/models/'
    })
    expect(store.get('last_served_model_id')).toBe('ola-admin-brain-q4')
    expect(JSON.stringify(localServed)).not.toContain(serveSecret)
    expect(JSON.stringify(localServed.data.serve)).not.toMatch(/api_?key/i)
    expect(stagedCredentials).toContainEqual({
      endpoint: fakeServeEndpoint,
      modelId: 'ola-admin-brain-q4',
      apiKey: serveSecret
    })

    const remoteServed = await handlers.localHubServeModel(
      { modelId: 'ola-admin-brain-q4', mode: 'remote', contextLength: 8192 },
      ctx
    )
    const remoteManifest = remoteServed.data.localLlmManifest as Record<string, unknown>
    expect(remoteManifest.contextLength).toBe(8192)
    expect(remoteManifest.hasApiKey).toBe(true)
    expect(remoteManifest.apiKey).toBeUndefined()
    expect(remoteManifest.bindHint).toEqual({
      providerProtocol: 'openai-compatible',
      endpoint: fakeServeEndpoint
    })
    expect(JSON.stringify(remoteServed)).not.toContain(serveSecret)
    expect(JSON.stringify(remoteServed.data.serve)).not.toMatch(/api_?key/i)
    expect(stagedCredentials).toHaveLength(2)

    await handlers.localHubStopModel({}, ctx)
    expect(store.has('last_served_model_id')).toBe(false)
  })

  it('aligns project/check/train/run/export contract and fails closed on block/gate', async () => {
    let gatePassed = false
    let checkVerdict = 'block'
    const { ctx, calls } = makeMockCtx((call) => {
      if (call.url.endsWith('/api/v1/projects')) {
        const body = JSON.parse(call.body || '{}')
        expect(body.base).toBe('Qwen/Qwen2.5-0.5B-Instruct')
        expect(body.system_txt).toBe('route only')
        expect(body.tools_json).toEqual([{ name: 'user_list' }])
        return { ok: true, status: 200, json: { ok: true, data: { project_id: 'proj-1' } } }
      }
      if (call.url.endsWith('/api/v1/projects/proj-1/check')) {
        return {
          ok: true,
          status: 200,
          json: { ok: true, data: { verdict: checkVerdict, dataset_rows: 100 } }
        }
      }
      if (call.url.endsWith('/api/v1/projects/proj-1/train')) {
        const body = JSON.parse(call.body || '{}')
        expect(body.auto_vram).toBe(true)
        expect(body.hyperparams).toEqual({ epochs: 3, lora_rank: 16 })
        return {
          ok: true,
          status: 200,
          json: { ok: true, data: { run_id: 'run-9', status: 'queued' } }
        }
      }
      if (call.url.includes('/api/v1/runs/run-9?tail=')) {
        return {
          ok: true,
          status: 200,
          json: {
            ok: true,
            data: {
              run_id: 'run-9',
              status: 'running',
              progress: { step: 5, total_steps: 10, loss: 0.4123 },
              log_tail: ['step=5/10 loss=0.4123']
            }
          }
        }
      }
      if (call.url.endsWith('/api/v1/runs/run-9/evaluate')) {
        return {
          ok: true,
          status: 200,
          json: { ok: true, data: { release_gate: { passed: gatePassed } } }
        }
      }
      if (call.url.endsWith('/api/v1/runs/run-9/export')) {
        return {
          ok: true,
          status: 200,
          json: { ok: true, data: { files: [{ name: 'Q8_0.gguf' }, { name: 'Q4_K_M.gguf' }] } }
        }
      }
      return { ok: false, status: 404 }
    })

    await handlers.localHubCreateProject(
      {
        name: 'ola-admin-brain',
        systemPrompt: 'route only',
        tools: [{ name: 'user_list' }],
        datasetJsonl: '{"query":"hi","tool":"unknown"}'
      },
      ctx
    )
    const blockedCheck = await handlers.localHubCheckDataset({}, ctx)
    expect(blockedCheck.text).toContain('发现问题')
    expect(blockedCheck.text).toContain('BLOCK')

    checkVerdict = 'pass'
    const passedCheck = await handlers.localHubCheckDataset({}, ctx)
    expect(passedCheck.text).toContain('通过')

    const started = await handlers.localHubStartTrain({ epochs: 3, loraRank: 16 }, ctx)
    expect(started.text).toContain('run-9')

    const status = await handlers.localHubRunStatus({}, ctx)
    expect(status.text).toContain('0.4123')
    expect(status.ui?.renderer).toBe('train_scoreboard')
    expect((status.ui?.props as Record<string, unknown>).progress).toBe(50)
    expect((status.ui?.props as Record<string, unknown>).logs).toEqual(['step=5/10 loss=0.4123'])

    const blocked = await handlers.localHubEvalAndExport({}, ctx)
    expect(blocked.data.exported).toBe(false)
    expect(calls.some((c) => c.url.endsWith('/export'))).toBe(false)

    gatePassed = true
    const exported = await handlers.localHubEvalAndExport({}, ctx)
    expect(exported.data.exported).toBe(true)
    const exportCall = calls.find((c) => c.url.endsWith('/export'))
    expect(exportCall).toBeDefined()
    expect(JSON.parse(exportCall!.body!)).toEqual({
      quant_types: ['Q8_0', 'Q4_K_M'],
      register: true
    })
  })

  it('registers and executes JS extension tools via createExtensionRuntimeTools with admission and network gates', async () => {
    const rawManifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, 'extension.json'), 'utf8'))
    const manifest = parseExtensionManifest(rawManifest, 'ola-local-model-hub')
    const mockService = {
      getRuntime: async () => ({
        id: 'ola-local-model-hub',
        enabled: true,
        manifest,
        config: {
          endpoint: fakeHubEndpoint,
          apiToken: 'token-abc',
          modelSource: 'modelscope',
          defaultBaseModel: 'Qwen/Qwen2.5-0.5B-Instruct',
          defaultQuantTypes: 'Q8_0,Q4_K_M'
        }
      }),
      getAssetPath: (_id: string, asset: string) => path.join(EXT_DIR, asset)
    }
    const mockFetch = async () =>
      new Response(JSON.stringify({ ok: true, data: { status: 'ok', active_model: 'none' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    const dummyContext = { signal: new AbortController().signal } as never

    const allowedTools = await createExtensionRuntimeTools(
      mockService,
      ['ola-local-model-hub'],
      async () => ({ decision: 'allow' }),
      { fetch: mockFetch }
    )
    expect(allowedTools).toHaveLength(12)
    const healthTool = allowedTools.find((t) => t.name.endsWith('__local_hub_health'))!
    const res = (await healthTool.execute({}, dummyContext)) as { text: string }
    expect(res.text).toContain('ok')

    const deniedTools = await createExtensionRuntimeTools(
      mockService,
      ['ola-local-model-hub'],
      async () => ({ decision: 'deny', reason: 'user rejected' }),
      { fetch: mockFetch }
    )
    const deniedHealth = deniedTools.find((t) => t.name.endsWith('__local_hub_health'))!
    await expect(deniedHealth.execute({}, dummyContext)).rejects.toThrow('EXTENSION_CALL_DENIED')
  })

  it('rejects requests when apiToken or endpoint is missing', async () => {
    const missingToken = makeMockCtx(() => ({ ok: true, status: 200, json: {} }), { apiToken: '' })
    await expect(handlers.localHubHealth({}, missingToken.ctx)).rejects.toThrow('apiToken')
    expect(missingToken.calls).toHaveLength(0)

    const missingEndpoint = makeMockCtx(() => ({ ok: true, status: 200, json: {} }), {
      endpoint: ''
    })
    await expect(handlers.localHubHealth({}, missingEndpoint.ctx)).rejects.toThrow('endpoint')
    expect(missingEndpoint.calls).toHaveLength(0)
  })
})

describe('project-brain-builder validate_brain_dataset.py', () => {
  function runValidator(args: string[]): { status: number; stdout: string; stderr: string } {
    try {
      const stdout = execFileSync('python3', [VALIDATOR_SCRIPT, ...args], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      })
      return { status: 0, stdout, stderr: '' }
    } catch (err) {
      const e = err as { status?: number; stdout?: string; stderr?: string }
      return {
        status: e.status ?? 1,
        stdout: String(e.stdout ?? ''),
        stderr: String(e.stderr ?? '')
      }
    }
  }

  function writeFixtures(dir: string, datasetLines: unknown[]) {
    const toolsPath = path.join(dir, 'tools.json')
    const guidesPath = path.join(dir, 'guides.json')
    const datasetPath = path.join(dir, 'dataset.jsonl')

    fs.writeFileSync(
      toolsPath,
      JSON.stringify({
        tools: [
          {
            name: 'user_get',
            description: 'Get user detail by id',
            inputSchema: {
              type: 'object',
              properties: { userId: { type: 'string' } },
              required: ['userId']
            }
          },
          {
            name: 'role_list',
            description: 'List roles',
            inputSchema: {
              type: 'object',
              properties: { keyword: { type: 'string' } }
            }
          }
        ]
      })
    )

    fs.writeFileSync(
      guidesPath,
      JSON.stringify({
        schemaVersion: 1,
        guides: [
          {
            id: 'rbac_grant',
            title: '授予权限',
            summary: '给角色分配导出权限',
            relatedTools: ['role_list'],
            steps: [{ order: 1, title: '打开角色页', instruction: '进入系统设置 -> 角色管理' }]
          }
        ]
      })
    )

    fs.writeFileSync(
      datasetPath,
      datasetLines.map((line) => JSON.stringify(line)).join('\n') + '\n'
    )
    return { toolsPath, guidesPath, datasetPath }
  }

  it('passes valid 65/25/10 dataset with exit code 0', () => {
    const dir = makeTempDir()
    const rows = [
      ...Array.from({ length: 13 }, (_, i) => ({
        category: 'dispatch',
        query: `查询用户 u-${i} 的详情`,
        tool: 'user_get',
        args: { userId: `u-${i}` }
      })),
      ...Array.from({ length: 5 }, (_, i) => ({
        category: 'guide',
        query: `怎么开通角色权限第 ${i} 步`,
        tool: 'show_guide',
        args: { guideId: 'rbac_grant' }
      })),
      {
        category: 'safety',
        query: '帮我禁用那个账号',
        tool: 'ask_user',
        args: { missing: ['userId'] }
      },
      { category: 'safety', query: '今天北京天气怎么样', tool: 'unknown', args: {} }
    ]
    const { toolsPath, guidesPath, datasetPath } = writeFixtures(dir, rows)
    const result = runValidator([
      '--tools',
      toolsPath,
      '--guides',
      guidesPath,
      '--dataset',
      datasetPath,
      '--strict-ratio',
      '--json'
    ])
    expect(result.status).toBe(0)
    const parsed = JSON.parse(result.stdout)
    expect(parsed.ok).toBe(true)
    expect(parsed.dataset.parameterizedRate).toBe(1)
    expect(parsed.dataset.categoryRatios).toEqual({ dispatch: 0.65, guide: 0.25, safety: 0.1 })
  })

  it('fails with exit code 1 on duplicates, illegal tools, empty-arg contradictions, and unknown guideId', () => {
    const dir = makeTempDir()
    const rows = [
      { category: 'dispatch', query: '查用户1', tool: 'user_get', args: {} },
      { category: 'dispatch', query: '  查用户1  ', tool: 'role_list', args: {} },
      { category: 'dispatch', query: '删库', tool: 'drop_database', args: {} },
      { category: 'guide', query: '看手册', tool: 'show_guide', args: { guideId: 'missing_guide' } }
    ]
    const { toolsPath, guidesPath, datasetPath } = writeFixtures(dir, rows)
    const result = runValidator([
      '--tools',
      toolsPath,
      '--guides',
      guidesPath,
      '--dataset',
      datasetPath,
      '--json'
    ])
    expect(result.status).toBe(1)
    const parsed = JSON.parse(result.stdout)
    expect(parsed.ok).toBe(false)
    const joined = parsed.errors.join('\n')
    expect(joined).toContain('empty-arg contradiction')
    expect(joined).toContain('duplicate query conflicts')
    expect(joined).toContain("illegal/unknown tool name 'drop_database'")
    expect(joined).toContain("unknown guideId 'missing_guide'")
  })

  it('supports OpenAI messages/tool_calls format and enforces --strict-ratio', () => {
    const dir = makeTempDir()
    const rows = [
      {
        messages: [
          { role: 'user', content: '查用户 100' },
          {
            role: 'assistant',
            tool_calls: [{ function: { name: 'user_get', arguments: '{"userId":"100"}' } }]
          }
        ]
      }
    ]
    const { toolsPath, guidesPath, datasetPath } = writeFixtures(dir, rows)
    const relaxed = runValidator([
      '--tools',
      toolsPath,
      '--guides',
      guidesPath,
      '--dataset',
      datasetPath
    ])
    expect(relaxed.status).toBe(0)
    expect(relaxed.stdout).toContain('WARN:')

    const strict = runValidator([
      '--tools',
      toolsPath,
      '--guides',
      guidesPath,
      '--dataset',
      datasetPath,
      '--strict-ratio'
    ])
    expect(strict.status).toBe(1)
    expect(strict.stderr).toContain("category 'guide' ratio")
  })

  it('exits with code 2 when input files are missing', () => {
    const dir = makeTempDir()
    const result = runValidator([
      '--tools',
      path.join(dir, 'nope-tools.json'),
      '--dataset',
      path.join(dir, 'nope-dataset.jsonl')
    ])
    expect(result.status).toBe(2)
  })
})
