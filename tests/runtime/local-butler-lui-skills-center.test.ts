import path from 'node:path'
import { describe, expect, it } from 'vitest'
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
})
