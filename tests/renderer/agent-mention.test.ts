import { describe, expect, it } from 'vitest'
import {
  createSelectAgentTag,
  createSelectFileTag,
  createSelectPluginTag,
  extractAgentMentions,
  hasSelectFileTag,
  parseSelectFileText,
  resolveAgentMentionDispatch,
  serializeSelectFileText
} from '../../src/renderer/src/lib/select-file-tags'
import {
  createAgentReferenceNode,
  deserializeEditorState,
  editorDocumentToPlainText,
  getNodePlainText,
  getNodePlainTextLength,
  serializeEditorDocument
} from '../../src/renderer/src/lib/select-file-editor'
import {
  buildAcpOrchestratorSection,
  buildSystemPrompt
} from '../../src/renderer/src/lib/agent/system-prompt'
import { buildSystemPromptContextCacheKey } from '../../src/renderer/src/lib/chat-mode-tools'
import { resolveAvailableExternalAcpAgents } from '../../src/shared/acp/config'

describe('Agent mention tags, EditorAgentNode, and ACP prompt integration', () => {
  it('serializes, parses, and round-trips EditorAgentNode alongside file and plugin nodes', () => {
    const acpTag = createSelectAgentTag({
      targetKind: 'acp',
      targetId: 'codex',
      label: 'Codex CLI'
    })
    const subTag = createSelectAgentTag({
      targetKind: 'subagent',
      targetId: 'code-reviewer',
      label: 'code-reviewer'
    })
    const fileTag = createSelectFileTag('src/main/index.ts')
    const pluginTag = createSelectPluginTag({
      pluginId: 'image-generate',
      label: 'Image',
      prompt: 'Generate an image'
    })

    const combined = `Ask ${acpTag} and ${subTag} about ${fileTag} with ${pluginTag}`
    expect(hasSelectFileTag(combined)).toBe(true)

    const segments = parseSelectFileText(combined)
    expect(segments.map((s) => s.type)).toEqual([
      'text',
      'agent',
      'text',
      'agent',
      'text',
      'file',
      'text',
      'plugin'
    ])
    expect(serializeSelectFileText(combined)).toBe(combined)

    const { document, selectedFiles } = deserializeEditorState(combined, '/repo')
    expect(selectedFiles).toHaveLength(1)
    expect(editorDocumentToPlainText(document, selectedFiles)).toBe(
      'Ask @Codex CLI and @code-reviewer about src/main/index.ts with Image'
    )
    expect(serializeEditorDocument(document, selectedFiles)).toBe(combined)

    const agentNode = createAgentReferenceNode('acp', 'codex', 'Codex CLI')
    expect(getNodePlainText(agentNode, [])).toBe('@Codex CLI')
    expect(getNodePlainTextLength(agentNode, [])).toBe('@Codex CLI'.length)
  })

  it('enforces chat and plan mode restrictions and builds dispatch instructions for execute/code/acp', () => {
    const acpTag = createSelectAgentTag({
      targetKind: 'acp',
      targetId: 'codex',
      label: 'Codex CLI'
    })
    const subTag = createSelectAgentTag({
      targetKind: 'subagent',
      targetId: 'explorer',
      label: 'explorer'
    })

    expect(extractAgentMentions(`${acpTag} ${subTag}`)).toEqual({
      acpMentions: [{ targetId: 'codex', label: 'Codex CLI' }],
      subagentMentions: [{ targetId: 'explorer', label: 'explorer' }]
    })

    // chat mode blocks both @acp and @subagent
    expect(resolveAgentMentionDispatch(`${subTag} check`, 'chat').blockedReason).toBe(
      'chat-readonly'
    )
    expect(resolveAgentMentionDispatch(`${acpTag} fix`, 'chat').blockedReason).toBe('chat-readonly')

    // plan mode blocks @acp but allows @subagent (read-only)
    expect(resolveAgentMentionDispatch(`${acpTag} fix`, 'plan').blockedReason).toBe(
      'plan-acp-forbidden'
    )
    const planSub = resolveAgentMentionDispatch(`${subTag} inspect`, 'plan')
    expect(planSub.blockedReason).toBeNull()
    expect(planSub.dispatchInstructions).toContain('subagent_type="explorer"')
    expect(planSub.dispatchInstructions).toContain('read-only')

    // execute / code / acp modes inject explicit dispatch instructions
    for (const mode of ['execute', 'code', 'acp'] as const) {
      const dispatched = resolveAgentMentionDispatch(`${acpTag} ${subTag} implement`, mode)
      expect(dispatched.blockedReason).toBeNull()
      expect(dispatched.dispatchInstructions).toContain('external_agent_id="codex"')
      expect(dispatched.dispatchInstructions).toContain('subagent_type="explorer"')
    }
  })

  it('injects ACP orchestrator catalog into system prompt and invalidates cache key on catalog changes', () => {
    const section = buildAcpOrchestratorSection({
      acpCatalog: {
        defaultDelegationBackend: 'codex',
        externalAgents: [
          {
            id: 'codex',
            name: 'Codex CLI',
            permissionMode: 'approve-edits',
            description: 'OpenAI Codex'
          }
        ],
        subAgents: [{ name: 'reviewer', description: 'Code reviewer' }]
      }
    })
    expect(section).toContain('Mode: ACP Orchestrator (ACTIVE)')
    expect(section).toContain('delegation_role: "research"')
    expect(section).toContain('delegation_role: "implement"')
    expect(section).toContain('delegation_role: "verify"')
    expect(section).toContain('external_agent_id: `codex`')
    expect(section).toContain('`reviewer`')

    const fullPrompt = buildSystemPrompt({
      mode: 'execute',
      conversationMode: 'acp',
      acpCatalog: {
        defaultDelegationBackend: 'codex',
        externalAgents: [{ id: 'codex', name: 'Codex CLI' }],
        subAgents: [{ name: 'reviewer' }]
      },
      toolDefs: []
    })
    expect(fullPrompt).toContain('Mode: ACP Orchestrator (ACTIVE)')
    expect(fullPrompt).toContain('external_agent_id: `codex`')

    const key1 = buildSystemPromptContextCacheKey({
      conversationMode: 'acp',
      acpCatalogDigest: 'codex'
    })
    const key2 = buildSystemPromptContextCacheKey({
      conversationMode: 'acp',
      acpCatalogDigest: 'codex,gemini'
    })
    const key3 = buildSystemPromptContextCacheKey({
      conversationMode: 'code',
      acpCatalogDigest: null
    })
    expect(key1).not.toBe(key2)
    expect(key1).not.toBe(key3)
  })

  it('resolves external ACP catalog using config.overrides and merges enabled customAgents', () => {
    const resolved = resolveAvailableExternalAcpAgents({
      catalog: [
        { id: 'codex', name: 'Codex CLI', acp: true, description: 'OpenAI Codex' },
        { id: 'claude-code', name: 'Claude Code', acp: true, description: 'Anthropic CLI' },
        { id: 'gemini', name: 'Gemini CLI', acp: true, description: 'Unavailable CLI' }
      ],
      scan: {
        entries: {
          codex: { found: true, acpAvailable: true },
          'claude-code': { found: true, acpAvailable: true },
          gemini: { found: false, acpAvailable: false }
        }
      },
      config: {
        schemaVersion: 1,
        defaultDelegationBackend: 'codex',
        overrides: {
          codex: { enabled: true, permissionMode: 'approve-edits' },
          'claude-code': { enabled: false, permissionMode: 'full-access' }
        },
        customAgents: [
          {
            id: 'my-custom-acp',
            name: 'My Custom ACP',
            enabled: true,
            command: '/usr/local/bin/my-acp',
            args: ['--acp'],
            permissionMode: 'standard'
          },
          {
            id: 'disabled-custom',
            name: 'Disabled Custom',
            enabled: false,
            command: '/usr/local/bin/disabled',
            args: []
          }
        ]
      }
    })

    expect(resolved.defaultDelegationBackend).toBe('codex')
    expect(resolved.externalAgents).toEqual([
      {
        id: 'codex',
        name: 'Codex CLI',
        permissionMode: 'approve-edits',
        description: 'OpenAI Codex'
      },
      {
        id: 'my-custom-acp',
        name: 'My Custom ACP',
        permissionMode: 'standard'
      }
    ])
  })
})
