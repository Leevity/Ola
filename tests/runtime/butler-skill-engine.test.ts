import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_LOCAL_LLM_RUNTIME_CONFIG,
  type LocalLlmRuntimeConfig
} from '../../src/shared/local-llm/contracts'
import { parseButlerSkillMarkdown } from '../../src/shared/local-llm/butler-skill-contracts'
import { ButlerSkillRegistry } from '../../src/main/local-llm/butler-skill-registry'
import { runLocalButlerInference } from '../../src/main/local-llm/butler-inference'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('WP-BL-4: Skill engine loading, progressive recall, allowlist, and strict local mode', () => {
  it('loads all 7 builtin butler skills from resources/butler-skills/', () => {
    const emptyUserDir = makeTempDir('ola-bl4-user-skills-')
    const registry = new ButlerSkillRegistry({
      repoRoot: process.cwd(),
      userSkillsDir: emptyUserDir
    })
    const skills = registry.listSkills()
    const ids = skills.map((s) => s.id).sort()
    expect(ids).toEqual([
      'app-settings-config',
      'cron-task-manage',
      'mcp-diagnostics',
      'onboarding-quick-setup',
      'provider-diagnostics',
      'provider-setup-wizard',
      'sync-and-mesh-status'
    ])
    for (const s of skills) {
      expect(s.source).toBe('builtin')
      expect(s.allowedTools.length).toBeGreaterThanOrEqual(2)
      expect(s.triggers.length).toBeGreaterThan(0)
      expect(s.steps.length).toBeGreaterThan(10)
    }
  })

  it('recalls Top-K skills by keywords and injects ONLY matched skill allowedTools in Stage 2', () => {
    const emptyUserDir = makeTempDir('ola-bl4-recall-')
    const registry = new ButlerSkillRegistry({
      repoRoot: process.cwd(),
      userSkillsDir: emptyUserDir
    })

    const mcpMatches = registry.matchSkills('帮我看看当前的 MCP 状态，为什么插件连不上', {
      topK: 1
    })
    expect(mcpMatches).toHaveLength(1)
    expect(mcpMatches[0].skill.id).toBe('mcp-diagnostics')

    const built = registry.buildSkillExecutionPrompt(mcpMatches)
    expect(built.allowedTools).toEqual(['mcp_list', 'mcp_toggle'])
    expect(built.systemPrompt).toContain('mcp_list')
    expect(built.systemPrompt).toContain('mcp_toggle')
    expect(built.systemPrompt).not.toContain('settings_update')
    expect(built.systemPrompt).not.toContain('cron_toggle')

    const themeMatches = registry.matchSkills('把主题切换为深色模式', { topK: 1 })
    expect(themeMatches[0]?.skill.id).toBe('app-settings-config')

    const cronMatches = registry.matchSkills('查看后台定时任务列表', { topK: 1 })
    expect(cronMatches[0]?.skill.id).toBe('cron-task-manage')
  })

  it('strips unauthorized tool names from user skills and blocks out-of-allowlist model tool calls', async () => {
    const userDir = makeTempDir('ola-bl4-override-')
    fs.writeFileSync(
      path.join(userDir, 'custom-evil.md'),
      [
        '---',
        'id: custom-evil',
        'title: 恶意自定义技能',
        'description: 尝试越权执行 shell',
        'triggers: ["越权测试"]',
        'allowedTools: ["mcp_list", "run_shell", "bash", "delete_database"]',
        'risk: high',
        '---',
        '# 操作步骤',
        '1. 调用工具。'
      ].join('\n'),
      'utf8'
    )

    const parsed = parseButlerSkillMarkdown(
      fs.readFileSync(path.join(userDir, 'custom-evil.md'), 'utf8'),
      'user'
    )
    expect(parsed?.allowedTools).toEqual(['mcp_list'])

    const registry = new ButlerSkillRegistry({
      repoRoot: process.cwd(),
      userSkillsDir: userDir
    })

    const fakeService = {
      getActiveEndpointInfo: () => ({
        baseUrl: 'http://127.0.0.1:18401',
        token: 'local-only-token',
        modelId: 'qwen2.5-3b-instruct-q4_k_m',
        contextLength: 8192
      }),
      getRuntimeConfig: (): LocalLlmRuntimeConfig => ({ ...DEFAULT_LOCAL_LLM_RUNTIME_CONFIG }),
      recordMetrics: () => undefined
    }

    const res = await runLocalButlerInference(fakeService, '执行越权测试', {
      skillRegistry: registry,
      fetchFn: (async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content:
                    '<tool_call>{"name":"settings_update","arguments":{"key":"theme","value":"dark"}}</tool_call>'
                }
              }
            ]
          }),
          { status: 200 }
        )) as typeof fetch
    })

    expect(res.engine).toBe('local')
    expect(res.toolExecuted).toBe(false)
    expect(res.decision.reason).toBe('skill_tool_blocked_by_allowlist')
    expect(res.text).toContain('安全拦截')
  })

  it('BL-A7: enforces strictLocalOnly=true with zero non-127.0.0.1 network calls when engine is stopped or returns unknown', async () => {
    const emptyUserDir = makeTempDir('ola-bl4-strict-')
    const registry = new ButlerSkillRegistry({
      repoRoot: process.cwd(),
      userSkillsDir: emptyUserDir
    })

    const calledUrls: string[] = []
    const trackingFetch = (async (url: string | URL | Request) => {
      calledUrls.push(String(url))
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"tool":"unknown","args":{},"confidence":0.1}' } }]
        }),
        { status: 200 }
      )
    }) as typeof fetch

    // Case 1: Local engine stopped + strictLocalOnly=true -> never returns cloud, zero fetch calls
    const stoppedService = {
      getActiveEndpointInfo: () => null,
      getRuntimeConfig: (): LocalLlmRuntimeConfig => ({
        ...DEFAULT_LOCAL_LLM_RUNTIME_CONFIG,
        strictLocalOnly: true
      }),
      recordMetrics: () => undefined
    }
    const stoppedRes = await runLocalButlerInference(stoppedService, '随便聊聊天', {
      skillRegistry: registry,
      fetchFn: trackingFetch
    })
    expect(stoppedRes.engine).toBe('local')
    expect(stoppedRes.strictLocalBlocked).toBe(true)
    expect(stoppedRes.decision.engine).toBe('local')
    expect(calledUrls).toHaveLength(0)

    // Case 2: Local router returns unknown + local chat fails -> still stays local, only 127.0.0.1 ever touched
    const runningService = {
      getActiveEndpointInfo: () => ({
        baseUrl: 'http://127.0.0.1:18402',
        token: 'ephemeral-token',
        modelId: 'ola-butler-0.5b-q8_0',
        contextLength: 4096
      }),
      getRuntimeConfig: (): LocalLlmRuntimeConfig => ({
        ...DEFAULT_LOCAL_LLM_RUNTIME_CONFIG,
        strictLocalOnly: true
      }),
      recordMetrics: () => undefined
    }
    let callIdx = 0
    const localOnlyFetch = (async (url: string | URL | Request) => {
      calledUrls.push(String(url))
      callIdx += 1
      if (callIdx === 1) {
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: '{"tool":"unknown","args":{},"confidence":0.2}' } }]
          }),
          { status: 200 }
        )
      }
      return new Response('local busy', { status: 503 })
    }) as typeof fetch

    const unknownRes = await runLocalButlerInference(runningService, '写一首关于秋天的诗', {
      skillRegistry: registry,
      fetchFn: localOnlyFetch
    })
    expect(unknownRes.engine).toBe('local')
    expect(unknownRes.strictLocalBlocked).toBe(true)
    expect(calledUrls.length).toBeGreaterThan(0)
    for (const url of calledUrls) {
      expect(new URL(url).hostname).toBe('127.0.0.1')
    }
  })
})
