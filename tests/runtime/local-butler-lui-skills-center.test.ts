import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { tryParseRelaxedSkillToolCall } from '../../src/main/local-llm/butler-inference'
import { ButlerSkillRegistry } from '../../src/main/local-llm/butler-skill-registry'
import { BUTLER_HOST_ALLOWED_TOOLS } from '../../src/shared/local-llm/butler-skill-contracts'

describe('WP-LUI-4/5: Butler skill matrix completeness and disable filtering', () => {
  const repoRoot = path.resolve(process.cwd())

  it('loads all 7 builtin skills with valid metadata, examples, and allowlisted tools', () => {
    const registry = new ButlerSkillRegistry({ repoRoot, userSkillsDir: '/nonexistent-dir-for-test' })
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
      expect(['system-config', 'provider-setup', 'diagnostics', 'automation', 'onboarding']).toContain(
        skill.category
      )
      for (const tool of skill.allowedTools) {
        expect(BUTLER_HOST_ALLOWED_TOOLS.has(tool)).toBe(true)
      }
    }
  })

  it('filters disabled skills out of Stage 1 recall and restores them when re-enabled', () => {
    const registry = new ButlerSkillRegistry({ repoRoot, userSkillsDir: '/nonexistent-dir-for-test' })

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
      tryParseRelaxedSkillToolCall('我将调用 {"name":"provider_prepare_config","arguments":{"providerQuery":"DeepSeek"}}', allowed)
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
      tryParseRelaxedSkillToolCall('你可以在设置页查看模型，或者调用 provider_list 工具来列出配置。', allowed)
    ).toBeNull()
  })
})
