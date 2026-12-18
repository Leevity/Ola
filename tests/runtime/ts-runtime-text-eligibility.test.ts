import { describe, expect, it } from 'vitest'
import type { ProviderConfig, UnifiedMessage } from '../../src/renderer/src/lib/api/types'
import {
  assessTsRuntimeTextEligibility,
  diagnoseTsRuntimeProviderOptions,
  explicitTsRuntimeModelSource,
  supportsTsRuntimeAgentTools,
  supportsTsRuntimeReadOnlyTools
} from '../../src/renderer/src/lib/ipc/ts-runtime-text-eligibility'

const provider: ProviderConfig = {
  type: 'openai-chat',
  apiKey: 'secret',
  model: 'model',
  providerId: 'provider',
  systemPrompt: 'Be concise',
  temperature: 0
}
const messages: UnifiedMessage[] = [
  { id: 'one', role: 'assistant' as const, content: 'Earlier answer', createdAt: 1 },
  { id: 'two', role: 'user' as const, content: 'Current question', createdAt: 2 }
]

describe('TS runtime text eligibility', () => {
  it('projects only a lossless plain-text request and excludes provider secrets', () => {
    expect(
      assessTsRuntimeTextEligibility({
        messages,
        provider,
        modelSource: { kind: 'local', providerId: 'provider', modelId: 'model' }
      })
    ).toEqual({
      eligible: true,
      prompt: 'Current question',
      promptImages: [],
      history: [{ role: 'assistant', text: 'Earlier answer' }],
      modelOptions: { systemPrompt: 'Be concise', temperature: 0 }
    })
  })

  it('keeps trailing system reminders as history before the current prompt', () => {
    expect(
      assessTsRuntimeTextEligibility({
        messages: [
          ...messages,
          { id: 'reminder', role: 'system', content: 'Use saved preferences', createdAt: 3 }
        ],
        provider,
        modelSource: { kind: 'local', providerId: 'provider', modelId: 'model' }
      })
    ).toMatchObject({
      eligible: true,
      prompt: 'Current question',
      history: [
        { role: 'assistant', text: 'Earlier answer' },
        { role: 'system', text: 'Use saved preferences' }
      ]
    })
  })

  it('continues to reject an assistant tail after the current prompt', () => {
    expect(
      assessTsRuntimeTextEligibility({
        messages: [
          ...messages,
          { id: 'tail', role: 'assistant', content: 'Incomplete response', createdAt: 3 }
        ],
        provider,
        modelSource: { kind: 'local', providerId: 'provider', modelId: 'model' }
      })
    ).toEqual({ eligible: false, reason: 'CURRENT_PROMPT_NOT_MIGRATED' })
  })

  it('projects a bounded Responses session scope for local WebSocket reuse', () => {
    expect(
      assessTsRuntimeTextEligibility({
        messages,
        provider: { ...provider, responsesSessionScope: 'main' },
        modelSource: { kind: 'local', providerId: 'provider', modelId: 'model' }
      })
    ).toMatchObject({ eligible: true, modelOptions: { responsesSessionScope: 'main' } })
    expect(
      assessTsRuntimeTextEligibility({
        messages,
        provider: { ...provider, responsesSessionScope: 'x'.repeat(257) },
        modelSource: { kind: 'local', providerId: 'provider', modelId: 'model' }
      })
    ).toEqual({ eligible: false, reason: 'PROVIDER_OPTIONS_NOT_MIGRATED' })
  })

  it('projects bounded base64 and HTTPS image blocks into the TS model request', () => {
    const imageMessages: UnifiedMessage[] = [
      {
        id: 'old',
        role: 'user',
        content: [
          { type: 'text', text: 'Earlier image' },
          {
            type: 'image',
            source: { type: 'base64', mediaType: 'image/png', data: 'aGVsbG8=' }
          }
        ],
        createdAt: 1
      },
      {
        id: 'current',
        role: 'user',
        content: [
          { type: 'text', text: 'Describe these' },
          {
            type: 'image',
            source: { type: 'url', mediaType: 'image/jpeg', url: 'https://example.test/a.jpg' }
          }
        ],
        createdAt: 2
      }
    ] as UnifiedMessage[]
    expect(
      assessTsRuntimeTextEligibility({
        messages: imageMessages,
        provider,
        modelSource: { kind: 'local', providerId: 'provider', modelId: 'model' }
      })
    ).toMatchObject({
      eligible: true,
      prompt: 'Describe these',
      promptImages: [{ mimeType: 'image/jpeg', url: 'https://example.test/a.jpg' }],
      history: [
        {
          text: 'Earlier image',
          images: [{ mimeType: 'image/png', data: 'aGVsbG8=' }]
        }
      ]
    })
  })

  it('projects typed thinking options into the TS runtime request', () => {
    expect(
      assessTsRuntimeTextEligibility({
        messages,
        provider: {
          ...provider,
          thinkingEnabled: true,
          thinkingConfig: {
            bodyParams: { thinking: { type: 'enabled', budget_tokens: 2048 } },
            forceTemperature: 1
          }
        },
        modelSource: { kind: 'local', providerId: 'provider', modelId: 'model' }
      })
    ).toMatchObject({
      eligible: true,
      modelOptions: {
        temperature: 1,
        thinking: { type: 'enabled', budgetTokens: 2048 },
        bodyOverrides: { thinking: { type: 'enabled', budget_tokens: 2048 } }
      }
    })
  })

  it('allows safe custom headers, accountId, and instructionsPrompt while rejecting forbidden headers', () => {
    expect(
      assessTsRuntimeTextEligibility({
        messages,
        provider: {
          ...provider,
          accountId: 'acct-123',
          instructionsPrompt: 'Follow repository guidelines.',
          requestOverrides: {
            headers: {
              'openai-beta': 'responses=experimental',
              originator: 'codex_cli_rs',
              session_id: '{{sessionId}}'
            },
            body: { response_format: { type: 'json_object' } },
            omitBodyKeys: ['top_p']
          }
        },
        modelSource: { kind: 'local', providerId: 'provider', modelId: 'model' }
      })
    ).toMatchObject({
      eligible: true,
      modelOptions: {
        systemPrompt: 'Follow repository guidelines.\n\nBe concise',
        bodyOverrides: { response_format: { type: 'json_object' } },
        omitBodyKeys: ['top_p']
      }
    })
    const forbiddenProvider: ProviderConfig = {
      ...provider,
      requestOverrides: { headers: { Authorization: 'Bearer leaked' } }
    }
    expect(
      assessTsRuntimeTextEligibility({
        messages,
        provider: forbiddenProvider,
        modelSource: { kind: 'local', providerId: 'provider', modelId: 'model' }
      })
    ).toEqual({ eligible: false, reason: 'PROVIDER_OPTIONS_NOT_MIGRATED' })
    expect(diagnoseTsRuntimeProviderOptions(forbiddenProvider)).toEqual([
      'requestOverrides.headers (forbidden header: Authorization)'
    ])
    expect(
      diagnoseTsRuntimeProviderOptions({
        ...provider,
        computerUseEnabled: true,
        thinkingEnabled: true
      })
    ).toEqual(['computerUseEnabled', 'thinkingEnabled (missing thinkingConfig)'])
  })

  it('allows default openai-responses image generation metadata while rejecting inline image edits', () => {
    const defaultResponsesProvider: ProviderConfig = {
      ...provider,
      type: 'openai-responses',
      responsesImageGeneration: { enabled: true, partialImages: 3 }
    }
    expect(
      assessTsRuntimeTextEligibility({
        messages,
        provider: defaultResponsesProvider,
        modelSource: { kind: 'local', providerId: 'provider', modelId: 'model' }
      })
    ).toMatchObject({ eligible: true, prompt: 'Current question' })
    expect(diagnoseTsRuntimeProviderOptions(defaultResponsesProvider)).toEqual([])

    const inlineEditProvider: ProviderConfig = {
      ...provider,
      type: 'openai-responses',
      responsesImageGeneration: { enabled: true, action: 'edit', partialImages: 3 }
    }
    expect(
      assessTsRuntimeTextEligibility({
        messages,
        provider: inlineEditProvider,
        modelSource: { kind: 'local', providerId: 'provider', modelId: 'model' }
      })
    ).toEqual({ eligible: false, reason: 'PROVIDER_OPTIONS_NOT_MIGRATED' })
    expect(diagnoseTsRuntimeProviderOptions(inlineEditProvider)).toEqual([
      'responsesImageGeneration'
    ])
  })

  it('rejects thinking when the provider has no typed thinking configuration', () => {
    expect(
      assessTsRuntimeTextEligibility({
        messages,
        provider: { ...provider, thinkingEnabled: true },
        modelSource: { kind: 'local', providerId: 'provider', modelId: 'model' }
      })
    ).toEqual({ eligible: false, reason: 'PROVIDER_OPTIONS_NOT_MIGRATED' })
  })

  it('skips tool and rich-content transcript entries instead of disabling later turns', () => {
    const toolMessages: UnifiedMessage[] = [{ ...messages[0], role: 'tool' }, messages[1]]
    const richMessages = [
      {
        ...messages[0],
        content: [
          {
            type: 'image',
            source: { type: 'url', mediaType: 'image/png', url: 'file:///tmp/local.png' }
          }
        ]
      },
      messages[1]
    ] as unknown as UnifiedMessage[]
    // A completed tool round is real conversation content the run contract cannot carry yet.
    // Dropping that one history turn must not reject the current prompt — otherwise the first
    // tool call would permanently disable the session (QA 2026-11-06 P0-1).
    for (const input of [toolMessages, richMessages]) {
      expect(
        assessTsRuntimeTextEligibility({
          messages: input,
          provider,
          modelSource: { kind: 'local', providerId: 'provider', modelId: 'model' }
        })
      ).toMatchObject({ eligible: true, prompt: 'Current question', history: [] })
    }
  })

  it('keeps a session usable across three turns after a tool round', () => {
    const toolSession = [
      { id: 'u1', role: 'user', content: '读取 /tmp/demo.txt', createdAt: 1 },
      {
        id: 'a1',
        role: 'assistant',
        content: [
          { type: 'text', text: '我来读取' },
          { type: 'tool_use', id: 'call-1', name: 'Read', input: { path: '/tmp/demo.txt' } }
        ]
      },
      { id: 't1', role: 'tool', content: 'HELLO-OLA', createdAt: 3 },
      { id: 'a2', role: 'assistant', content: '文件内容是 HELLO-OLA', createdAt: 4 },
      { id: 'u2', role: 'user', content: '请总结', createdAt: 5 },
      { id: 'a3', role: 'assistant', content: '已总结', createdAt: 6 },
      { id: 'u3', role: 'user', content: '最后一轮', createdAt: 7 }
    ] as unknown as UnifiedMessage[]
    expect(
      assessTsRuntimeTextEligibility({
        messages: toolSession,
        provider,
        modelSource: { kind: 'local', providerId: 'provider', modelId: 'model' }
      })
    ).toMatchObject({
      eligible: true,
      prompt: '最后一轮',
      history: [
        { role: 'user', text: '读取 /tmp/demo.txt' },
        { role: 'assistant', text: '我来读取' },
        { role: 'assistant', text: '文件内容是 HELLO-OLA' },
        { role: 'user', text: '请总结' },
        { role: 'assistant', text: '已总结' }
      ]
    })
  })

  it('replays a reasoning-model transcript by dropping the blocks the contract cannot carry', () => {
    const reasoningTurn: UnifiedMessage = {
      id: 'one',
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'Planning the answer', startedAt: 1, completedAt: 2 },
        { type: 'text', text: 'Earlier answer' }
      ],
      createdAt: 1
    }
    expect(
      assessTsRuntimeTextEligibility({
        messages: [reasoningTurn, messages[1]],
        provider,
        modelSource: { kind: 'local', providerId: 'provider', modelId: 'model' }
      })
    ).toMatchObject({
      eligible: true,
      history: [{ role: 'assistant', text: 'Earlier answer' }]
    })

    const failedTurn: UnifiedMessage = {
      id: 'one',
      role: 'assistant',
      content: [
        { type: 'text', text: 'Partial answer' },
        { type: 'agent_error', code: 'runtime_error', message: 'Reattach failed' }
      ],
      createdAt: 1
    }
    expect(
      assessTsRuntimeTextEligibility({
        messages: [failedTurn, messages[1]],
        provider,
        modelSource: { kind: 'local', providerId: 'provider', modelId: 'model' }
      })
    ).toMatchObject({
      eligible: true,
      history: [{ role: 'assistant', text: 'Partial answer' }]
    })

    // A turn cut off during reasoning keeps nothing, so it leaves the history rather than
    // disabling every later turn in the session.
    const reasoningOnlyTurn: UnifiedMessage = {
      id: 'one',
      role: 'assistant',
      content: [{ type: 'thinking', thinking: 'Cut off mid-thought' }],
      createdAt: 1
    }
    expect(
      assessTsRuntimeTextEligibility({
        messages: [reasoningOnlyTurn, messages[1]],
        provider,
        modelSource: { kind: 'local', providerId: 'provider', modelId: 'model' }
      })
    ).toMatchObject({ eligible: true, history: [] })
  })

  it('replays completed tool rounds as paired structured toolCalls and tool results', () => {
    const toolRoundMessages: UnifiedMessage[] = [
      {
        ...messages[0],
        content: [
          { type: 'text', text: 'Let me read it first' },
          { type: 'tool_use', id: 'call-1', name: 'Read', input: { path: 'a.ts' } }
        ]
      },
      {
        id: 'tool',
        role: 'user',
        createdAt: 2,
        content: [{ type: 'tool_result', toolUseId: 'call-1', content: 'file body' }]
      },
      {
        id: 'answer',
        role: 'assistant',
        createdAt: 3,
        content: [{ type: 'text', text: 'It exports one function' }]
      },
      messages[1]
    ]
    expect(
      assessTsRuntimeTextEligibility({
        messages: toolRoundMessages,
        provider,
        modelSource: { kind: 'local', providerId: 'provider', modelId: 'model' }
      })
    ).toMatchObject({
      eligible: true,
      history: [
        {
          role: 'assistant',
          text: 'Let me read it first',
          toolCalls: [{ id: 'call-1', name: 'Read', input: { path: 'a.ts' } }]
        },
        {
          role: 'tool',
          results: [{ id: 'call-1', name: 'Read', output: 'file body' }]
        },
        { role: 'assistant', text: 'It exports one function' }
      ]
    })
  })

  it('splits a single multi-step assistant message with trailing tool_result message into paired turns', () => {
    const multiStepTurn: UnifiedMessage[] = [
      { id: 'u1', role: 'user', content: 'Fix bug in app.ts', createdAt: 1 },
      {
        id: 'a1',
        role: 'assistant',
        createdAt: 2,
        content: [
          { type: 'text', text: 'Reading app.ts' },
          { type: 'tool_use', id: 'c1', name: 'Read', input: { file_path: 'app.ts' } },
          { type: 'text', text: 'Applying edit' },
          {
            type: 'tool_use',
            id: 'c2',
            name: 'Edit',
            input: { file_path: 'app.ts', old_string: 'old', new_string: 'new' }
          },
          { type: 'text', text: 'Updated app.ts.' }
        ]
      },
      {
        id: 'tr1',
        role: 'user',
        createdAt: 3,
        content: [
          { type: 'tool_result', toolUseId: 'c1', content: '1\told' },
          { type: 'tool_result', toolUseId: 'c2', content: '{"replaced":true}' }
        ]
      },
      { id: 'u2', role: 'user', content: 'Run tests next', createdAt: 4 }
    ]
    expect(
      assessTsRuntimeTextEligibility({
        messages: multiStepTurn,
        provider,
        modelSource: { kind: 'local', providerId: 'provider', modelId: 'model' }
      })
    ).toMatchObject({
      eligible: true,
      prompt: 'Run tests next',
      history: [
        { role: 'user', text: 'Fix bug in app.ts' },
        {
          role: 'assistant',
          text: 'Reading app.ts',
          toolCalls: [{ id: 'c1', name: 'Read', input: { file_path: 'app.ts' } }]
        },
        { role: 'tool', results: [{ id: 'c1', name: 'Read', output: '1\told' }] },
        {
          role: 'assistant',
          text: 'Applying edit',
          toolCalls: [
            {
              id: 'c2',
              name: 'Edit',
              input: { file_path: 'app.ts', old_string: 'old', new_string: 'new' }
            }
          ]
        },
        { role: 'tool', results: [{ id: 'c2', name: 'Edit', output: '{"replaced":true}' }] },
        { role: 'assistant', text: 'Updated app.ts.' }
      ]
    })
  })

  it('uses a typed session binding and never guesses a managed resource', () => {
    expect(
      explicitTsRuntimeModelSource({
        sessionModelSource: { kind: 'ola-team', workspaceId: 'team-a', resourceId: 'r' },
        modelId: 'ignored'
      })
    ).toEqual({ kind: 'ola-team', workspaceId: 'team-a', resourceId: 'r' })
    expect(
      explicitTsRuntimeModelSource({ providerId: 'ola-managed:team-a', modelId: 'r' })
    ).toBeNull()
  })

  it('only permits Main-owned compatible read tools with an explicit local root', () => {
    expect(
      supportsTsRuntimeReadOnlyTools({
        toolNames: ['Read', 'Grep', 'WebSearch'],
        workingDirectory: '/workspace'
      })
    ).toBe(true)
    expect(supportsTsRuntimeReadOnlyTools({ toolNames: ['Read'] })).toBe(false)
    expect(supportsTsRuntimeReadOnlyTools({ toolNames: ['WebFetch', 'MemorySearch'] })).toBe(false)
  })

  it('matches the MCP alias shape Main is allowed to mint', () => {
    const accepts = (name: string) =>
      supportsTsRuntimeAgentTools({ toolNames: [name], workingDirectory: undefined })
    // The longest advertised REA name stays whole inside the segment budget.
    expect(accepts('mcp__rea__build_reconstruction_obligation_ledger')).toBe(true)
    expect(accepts('mcp__rea__resource__report')).toBe(true)
    expect(accepts('mcp__abcdefghijkl__x')).toBe(true)
    // An underscore in the alias would make `__` ambiguous, and a 13-char alias is not mintable.
    expect(accepts('mcp__docs_v1__search')).toBe(false)
    expect(accepts('mcp__abcdefghijklm__x')).toBe(false)
    // Names over the provider ceiling are never eligible, whatever their shape.
    expect(accepts(`mcp__rea__${'z'.repeat(48)}`)).toBe(false)
  })

  it('permits approved execute-tool equivalents only with a fixed working root', () => {
    expect(
      supportsTsRuntimeAgentTools({
        toolNames: ['Read', 'Write', 'Edit', 'Bash', 'Notify'],
        workingDirectory: '/workspace'
      })
    ).toBe(true)
    expect(supportsTsRuntimeAgentTools({ toolNames: ['Write'] })).toBe(false)
    expect(
      supportsTsRuntimeAgentTools({
        toolNames: ['mcp__docs__search'],
        workingDirectory: undefined
      })
    ).toBe(true)
    expect(
      supportsTsRuntimeAgentTools({
        toolNames: ['mcp__docs__not safe'],
        workingDirectory: undefined
      })
    ).toBe(false)
    expect(
      supportsTsRuntimeAgentTools({
        toolNames: ['extension__weather__lookup'],
        extensionToolNames: ['extension__weather__lookup']
      })
    ).toBe(true)
    expect(
      supportsTsRuntimeAgentTools({
        toolNames: ['extension__weather__script'],
        extensionToolNames: ['extension__weather__lookup']
      })
    ).toBe(false)
    expect(supportsTsRuntimeAgentTools({ toolNames: ['BrowserNavigate'] })).toBe(true)
  })
})
