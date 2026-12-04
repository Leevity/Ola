import { describe, expect, it } from 'vitest'
import { loadAgentCatalog, validateAgentCatalog } from '../../src/main/acp/catalog-loader'

describe('ACP agent catalog', () => {
  it('loads valid schema entries and modern adapter launch commands', () => {
    const catalog = loadAgentCatalog()
    expect(catalog.map((entry) => entry.id)).toEqual(
      expect.arrayContaining([
        'claude-code',
        'codex',
        'gemini',
        'agy',
        'devin',
        'opencode',
        'copilot',
        'qwen',
        'kimi',
        'goose',
        'cline',
        'cursor'
      ])
    )
    expect(catalog.find((entry) => entry.id === 'claude-code')?.acp?.args).toContain(
      '--package=@agentclientprotocol/claude-agent-acp'
    )
    expect(catalog.find((entry) => entry.id === 'codex')?.acp?.args).toContain(
      '@agentclientprotocol/codex-acp'
    )
    expect(catalog.find((entry) => entry.id === 'gemini')?.acp?.args).toEqual([
      '--experimental-acp'
    ])
    expect(catalog.find((entry) => entry.id === 'gemini')?.verified).toBe(false)
    expect(catalog.find((entry) => entry.id === 'claude-code')?.acp?.permissionModes).toEqual({
      standard: 'default',
      'approve-edits': 'acceptEdits',
      'read-only': 'plan',
      'full-access': 'bypassPermissions'
    })
    expect(
      catalog.find((entry) => entry.id === 'codex')?.acp?.permissionModes?.['approve-edits']
    ).toBe('workspace-write')
    expect(
      catalog.find((entry) => entry.id === 'gemini')?.acp?.permissionModes?.['read-only']
    ).toBe('plan')
    expect(
      catalog.find((entry) => entry.id === 'devin')?.acp?.permissionModes?.['full-access']
    ).toBe('bypass')
    expect(
      catalog.find((entry) => entry.id === 'qwen')?.acp?.permissionModes?.['approve-edits']
    ).toBe('auto-edit')
  })

  it('rejects malformed capability data instead of silently dropping an entry', () => {
    const entry = structuredClone(loadAgentCatalog()[0])
    const malformed = entry as unknown as { capabilities: { supportsEffort: unknown } }
    malformed.capabilities.supportsEffort = 'yes'

    expect(() => validateAgentCatalog([entry])).toThrow('capabilities.supportsEffort')
  })

  it('rejects duplicate ids and incompatible ACP declarations', () => {
    const entry = structuredClone(loadAgentCatalog()[0])
    expect(() => validateAgentCatalog([entry, entry])).toThrow('duplicate id')

    const invalid = structuredClone(entry)
    const invalidAcp = invalid as unknown as { acp: { dialectId: string } }
    invalidAcp.acp.dialectId = 'unknown'
    expect(() => validateAgentCatalog([invalid])).toThrow('acp.dialectId')
  })
})
