import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const fixture = vi.hoisted(() => ({
  dataRoot: '',
  settings: {} as Record<string, unknown>
}))

vi.mock('../../../src/main/lib/ola-data-root', () => ({ olaDataRoot: () => fixture.dataRoot }))
vi.mock('../../../src/main/ipc/settings-handlers', () => ({
  readPersistedSettingsState: () => fixture.settings,
  decodePersistedStoreState: () => null
}))

import { runLocalButlerInference } from '../../../src/main/local-llm/butler-inference'
import {
  detectButlerWorkspaceIntent,
  parseButlerToolCalls,
  stripToolCallMarkup
} from '../../../src/main/local-llm/butler-local-tools'
import { sanitizeButlerDisplayText } from '../../../src/renderer/src/stores/ola-ai-butler-store'

const XML_BASH_CALL = [
  '我会先查看当前目录，再列出其中的文件和子目录。',
  '',
  '<tool_call>',
  '<tool_name>bash</tool_name>',
  '<parameters>',
  "<command>pwd && printf '\\n--- 目录内容 ---\\n' && ls -la</command>",
  '</parameters>',
  '</tool_call>'
].join('\n')

const tempDirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'ola-win3-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('tool_call markup sanitization', () => {
  it('strips the XML-style bash tool call from round 3 Case B', () => {
    for (const sanitize of [stripToolCallMarkup, sanitizeButlerDisplayText]) {
      const cleaned = sanitize(XML_BASH_CALL)
      expect(cleaned).toBe('我会先查看当前目录，再列出其中的文件和子目录。')
      expect(cleaned).not.toMatch(/tool_call|tool_name|<command>/)
    }
  })

  it('strips JSON-style, HTML-escaped and unterminated tool calls', () => {
    expect(
      stripToolCallMarkup('<tool_call>{"name": "file_list", "arguments": {}}</tool_call>')
    ).toBe('')
    const escaped =
      '前言 &lt;tool_call&gt;&lt;tool_name&gt;bash&lt;/tool_name&gt;&lt;/tool_call&gt;'
    expect(sanitizeButlerDisplayText(escaped)).toBe('前言')
    expect(stripToolCallMarkup(escaped)).toBe('前言')
    expect(stripToolCallMarkup('回答<tool_call><tool_name>bash</tool_name>')).toBe('回答')
    expect(sanitizeButlerDisplayText('普通回答')).toBe('普通回答')
    expect(
      sanitizeButlerDisplayText('<tool_call><tool_name>bash</tool_name></tool_call>')
    ).toContain('工具调用')
  })
})

describe('tool call parsing and Case B intent detection', () => {
  it('parses XML bash calls and maps ls / cat to read-only tools', () => {
    expect(parseButlerToolCalls(XML_BASH_CALL)).toEqual([{ name: 'file_list', args: {} }])
    expect(
      parseButlerToolCalls(
        '<tool_call><tool_name>bash</tool_name><parameters><command>cat README.md</command></parameters></tool_call>'
      )
    ).toEqual([{ name: 'file_read', args: { path: 'README.md' } }])
    expect(
      parseButlerToolCalls(
        '<tool_call>{"name": "file_read", "arguments": {"path": "a.txt"}}</tool_call>'
      )
    ).toEqual([{ name: 'file_read', args: { path: 'a.txt' } }])
  })

  it('detects the exact Case B prompts', () => {
    expect(detectButlerWorkspaceIntent('列出当前工作区目录下有哪些文件')).toEqual({
      name: 'file_list',
      args: {}
    })
    expect(detectButlerWorkspaceIntent('读取当前工作区 README.md 文件的内容')).toEqual({
      name: 'file_read',
      args: { path: 'README.md' }
    })
    expect(detectButlerWorkspaceIntent('用一句话介绍你自己')).toBeNull()
    expect(detectButlerWorkspaceIntent('删除当前工作区的文件')).toBeNull()
  })
})

function stoppedService(ensure?: () => Promise<unknown>) {
  let running = false
  return {
    getActiveEndpointInfo: () =>
      running
        ? {
            baseUrl: 'http://127.0.0.1:49152',
            token: 'ephemeral-token',
            modelId: 'ola-butler-0.5b-q4_k_m',
            contextLength: 4096
          }
        : null,
    recordMetrics: vi.fn(),
    ensureEngineRunning: vi.fn(async () => {
      if (ensure) await ensure()
      running = Boolean(ensure)
      return undefined
    })
  }
}

describe('butler Case B execution', () => {
  let workspace = ''
  beforeEach(async () => {
    workspace = await tempDir()
    await writeFile(join(workspace, 'README.md'), '# Round 3 workspace readme')
    await mkdir(join(workspace, 'src'))
    fixture.settings = { lastProjectDirectory: workspace }
  })

  it('lists the workspace even when the local engine is stopped and cannot start', async () => {
    const service = stoppedService()
    const result = await runLocalButlerInference(service as never, '列出当前工作区目录下有哪些文件')
    expect(result.engine).toBe('local')
    expect(result.decision.outcome).toBe('acted')
    expect(result.toolExecuted).toBe(true)
    expect(result.text).toContain('README.md')
    expect(result.text).toContain('[目录] src')
    expect(result.text).not.toMatch(/tool_call/)
  })

  it('reads README.md in the workspace even when the local engine is stopped', async () => {
    const result = await runLocalButlerInference(
      stoppedService() as never,
      '读取当前工作区 README.md 文件的内容'
    )
    expect(result.engine).toBe('local')
    expect(result.toolName).toBe('file_read')
    expect(result.text).toContain('# Round 3 workspace readme')
  })

  it('starts the selected local engine on demand for ordinary questions', async () => {
    const service = stoppedService(async () => undefined)
    const fetchFn = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? '')) as { tools?: unknown }
      const content = parsed.tools
        ? '<tool_call>{"name":"unknown","arguments":{}}</tool_call>'
        : '我是小欧，Ola 的内置助理。'
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 })
    }) as unknown as typeof fetch
    const result = await runLocalButlerInference(service as never, '用一句话介绍你自己', {
      fetchFn
    })
    expect(service.ensureEngineRunning).toHaveBeenCalledTimes(1)
    expect(result.localAnswer).toBe('我是小欧，Ola 的内置助理。')
  })

  it('executes an XML bash listing emitted by the local chat model instead of leaking it', async () => {
    const service = stoppedService(async () => undefined)
    const fetchFn = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? '')) as { tools?: unknown }
      const content = parsed.tools
        ? '<tool_call>{"name":"unknown","arguments":{}}</tool_call>'
        : XML_BASH_CALL
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 })
    }) as unknown as typeof fetch
    const result = await runLocalButlerInference(service as never, '帮我看看这里都有什么东西呀', {
      fetchFn
    })
    const shown = result.text ?? result.localAnswer ?? ''
    expect(shown).not.toMatch(/tool_call|tool_name/)
  })
})

describe('renderer CSP', () => {
  it('allows ola-media video playback in dev and production policies', () => {
    const config = readFileSync(resolve(__dirname, '../../../electron.vite.config.ts'), 'utf8')
    expect(config).toContain('DEVELOPMENT_RENDERER_CSP')
    expect(config).toContain('PRODUCTION_RENDERER_CSP')
    const cspSource = readFileSync(
      resolve(__dirname, '../../../src/shared/security/renderer-csp.ts'),
      'utf8'
    )
    const policies = [
      ...cspSource.matchAll(/export const (PRODUCTION|DEVELOPMENT)_RENDERER_CSP =\s*"([^"]+)"/g)
    ]
    expect(policies).toHaveLength(2)
    for (const [, , policy] of policies) {
      const media = /media-src ([^;]+)/.exec(policy)?.[1] ?? ''
      expect(media.split(/\s+/)).toEqual(
        expect.arrayContaining(["'self'", 'ola-media:', 'blob:', 'data:'])
      )
    }
    for (const html of ['src/renderer/index.html', 'src/renderer/desktop-hud.html']) {
      expect(readFileSync(resolve(__dirname, '../../../', html), 'utf8')).toContain(
        '__OLA_RENDERER_CSP__'
      )
    }
  })
})
