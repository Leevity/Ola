import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  runLocalButlerChat,
  sanitizeHistoryMessages,
  tryParseRelaxedSkillToolCall
} from '../../src/main/local-llm/butler-inference'
import { detectButlerReadOnlySystemIntent } from '../../src/main/local-llm/butler-local-tools'
import { ButlerSkillRegistry } from '../../src/main/local-llm/butler-skill-registry'
import {
  BUTLER_HOST_ALLOWED_TOOLS,
  type ButlerInferStreamEvent
} from '../../src/shared/local-llm/butler-skill-contracts'

describe('WP-LUI-4/5: Butler skill matrix completeness and disable filtering', () => {
  const repoRoot = path.resolve(process.cwd())

  it('loads all 7 builtin skills with valid metadata, examples, and allowlisted tools', () => {
    const registry = new ButlerSkillRegistry({
      repoRoot,
      userSkillsDir: '/nonexistent-dir-for-test'
    })
    const skills = registry.listSkills()
    expect(skills.length).toBe(7)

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

    for (const skill of skills) {
      expect(skill.source).toBe('builtin')
      expect(skill.enabled).toBe(true)
      expect(skill.examples.length).toBeGreaterThanOrEqual(2)
      expect([
        'system-config',
        'provider-setup',
        'diagnostics',
        'automation',
        'onboarding'
      ]).toContain(skill.category)
      for (const tool of skill.allowedTools) {
        expect(BUTLER_HOST_ALLOWED_TOOLS.has(tool)).toBe(true)
      }
    }
  })

  it('filters disabled skills out of Stage 1 recall and restores them when re-enabled', () => {
    const registry = new ButlerSkillRegistry({
      repoRoot,
      userSkillsDir: '/nonexistent-dir-for-test'
    })

    const before = registry.matchSkills('把软件语言改成英文')
    expect(before.some((m) => m.skill.id === 'app-settings-config')).toBe(true)

    registry.setDisabledSkillIds(['app-settings-config'])
    const listAfterDisable = registry.listSkills()
    expect(listAfterDisable.find((s) => s.id === 'app-settings-config')?.enabled).toBe(false)

    const duringDisable = registry.matchSkills('把软件语言改成英文')
    expect(duringDisable.some((m) => m.skill.id === 'app-settings-config')).toBe(false)

    registry.setDisabledSkillIds([])
    const afterReenable = registry.matchSkills('把软件语言改成英文')
    expect(afterReenable.some((m) => m.skill.id === 'app-settings-config')).toBe(true)
  })

  it('parses relaxed 0.5B skill tool outputs strictly within the matched allowlist', () => {
    const allowed = new Set(['provider_list', 'provider_prepare_config', 'settings_update'])

    expect(tryParseRelaxedSkillToolCall('provider_list', allowed)).toEqual({
      name: 'provider_list',
      args: {}
    })
    expect(tryParseRelaxedSkillToolCall('`provider_list`', allowed)).toEqual({
      name: 'provider_list',
      args: {}
    })
    expect(tryParseRelaxedSkillToolCall('provider_list()', allowed)).toEqual({
      name: 'provider_list',
      args: {}
    })
    expect(
      tryParseRelaxedSkillToolCall('```json\n{"name":"provider_list","arguments":{}}\n```', allowed)
    ).toEqual({
      name: 'provider_list',
      args: {}
    })
    expect(
      tryParseRelaxedSkillToolCall(
        '我将调用 {"name":"provider_prepare_config","arguments":{"providerQuery":"DeepSeek"}}',
        allowed
      )
    ).toEqual({
      name: 'provider_prepare_config',
      args: { providerQuery: 'DeepSeek' }
    })
    expect(
      tryParseRelaxedSkillToolCall('settings_update(key="language", value="zh")', allowed)
    ).toEqual({
      name: 'settings_update',
      args: { key: 'language', value: 'zh' }
    })
    // Reject tools outside the matched Skill allowlist
    expect(tryParseRelaxedSkillToolCall('run_shell', allowed)).toBeNull()
    // Do not mis-trigger on normal natural-language replies mentioning a tool name
    expect(
      tryParseRelaxedSkillToolCall(
        '你可以在设置页查看模型，或者调用 provider_list 工具来列出配置。',
        allowed
      )
    ).toBeNull()
  })

  it('routes read-only system queries deterministically while respecting disabled skills and skipping writes', () => {
    const allEnabled = new Set([
      'provider-diagnostics',
      'app-settings-config',
      'mcp-diagnostics',
      'sync-and-mesh-status',
      'cron-task-manage'
    ])

    expect(detectButlerReadOnlySystemIntent('我现在有哪些模型配置', allEnabled)).toEqual({
      skillId: 'provider-diagnostics',
      toolName: 'provider_list',
      args: {}
    })
    expect(detectButlerReadOnlySystemIntent('我现在可以用哪些模型？？', allEnabled)).toEqual({
      skillId: 'provider-diagnostics',
      toolName: 'provider_list',
      args: {}
    })
    expect(detectButlerReadOnlySystemIntent('诊断一下模型服务商状态', allEnabled)).toEqual({
      skillId: 'provider-diagnostics',
      toolName: 'provider_diagnose',
      args: {}
    })
    expect(detectButlerReadOnlySystemIntent('查看当前应用配置', allEnabled)).toEqual({
      skillId: 'app-settings-config',
      toolName: 'settings_get',
      args: {}
    })
    expect(detectButlerReadOnlySystemIntent('有哪些 MCP 服务', allEnabled)).toEqual({
      skillId: 'mcp-diagnostics',
      toolName: 'mcp_list',
      args: {}
    })
    expect(detectButlerReadOnlySystemIntent('查看同步状态', allEnabled)).toEqual({
      skillId: 'sync-and-mesh-status',
      toolName: 'sync_status',
      args: {}
    })
    expect(detectButlerReadOnlySystemIntent('我有哪些定时任务', allEnabled)).toEqual({
      skillId: 'cron-task-manage',
      toolName: 'cron_list',
      args: {}
    })

    // Respect disabled skills
    const withoutProviderDiag = new Set(['app-settings-config'])
    expect(detectButlerReadOnlySystemIntent('我现在有哪些模型配置', withoutProviderDiag)).toBeNull()

    // Never intercept write / configuration intents
    expect(detectButlerReadOnlySystemIntent('帮我配置一个 DeepSeek 模型', allEnabled)).toBeNull()
    expect(detectButlerReadOnlySystemIntent('把软件语言改成英文', allEnabled)).toBeNull()
    expect(detectButlerReadOnlySystemIntent('关闭 filesystem MCP 服务', allEnabled)).toBeNull()
    expect(detectButlerReadOnlySystemIntent('暂停每日简报定时任务', allEnabled)).toBeNull()
  })

  it('filters stale bare tool names and tool_call markup out of multi-turn history', () => {
    const sanitized = sanitizeHistoryMessages([
      { role: 'user', content: '我现在有哪些模型配置' },
      { role: 'assistant', content: 'provider_list' },
      {
        role: 'assistant',
        content: '<tool_call>{"name":"provider_list","arguments":{}}</tool_call>'
      },
      { role: 'user', content: '那 DeepSeek 呢' },
      { role: 'assistant', content: '已配置 DeepSeek 服务商，当前默认模型为 deepseek-chat。' }
    ])

    expect(sanitized).toEqual([
      { role: 'user', content: '我现在有哪些模型配置' },
      { role: 'user', content: '那 DeepSeek 呢' },
      { role: 'assistant', content: '已配置 DeepSeek 服务商，当前默认模型为 deepseek-chat。' }
    ])
  })

  it('streams SSE tokens in order from runLocalButlerChat', async () => {
    const events: ButlerInferStreamEvent[] = []
    const encoder = new TextEncoder()
    const sseChunks = [
      'data: {"choices":[{"delta":{"content":"你好"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"，我是小欧"}}]}\n\n',
      'data: [DONE]\n\n'
    ]
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of sseChunks) {
          controller.enqueue(encoder.encode(chunk))
        }
        controller.close()
      }
    })
    const mockFetch: typeof fetch = async () =>
      new Response(body, {
        status: 200,
        headers: { 'content-type': 'text/event-stream; charset=utf-8' }
      })
    const mockBaseUrl = ['http:', '', '127.0.0.1:18080', 'v1'].join('/')

    const result = await runLocalButlerChat(
      { baseUrl: mockBaseUrl, token: 'tok', modelId: 'ola-butler-0.5b' },
      '你好',
      {
        fetchFn: mockFetch,
        requestId: 'req-sse-1',
        onStreamEvent: (ev) => events.push(ev)
      }
    )

    expect(result).toBe('你好，我是小欧')
    expect(events).toEqual([
      { requestId: 'req-sse-1', phase: 'token', textDelta: '你好' },
      { requestId: 'req-sse-1', phase: 'token', textDelta: '，我是小欧' }
    ])
  })
})
