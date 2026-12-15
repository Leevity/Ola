import { describe, expect, it } from 'vitest'
import {
  areAllTasksCompleted,
  buildDeletedMessagesWithPredicate,
  buildGoalMessageSystemReminder,
  canAutoGenerateSessionTitle,
  ensureRequestContainsExpectedUserMessage,
  evaluateLongRunningAutoContinue,
  formatGoalSummaryMarkdown,
  formatTaskProgressSnapshot,
  formatTeamLeadDrainMessage,
  hasUnresolvedTailToolUseInMessages,
  latestUserMessageContainsImage,
  normalizeContinuationErrorMessage,
  requestLikelyRequiresExecute,
  shouldSuppressTransientRuntimeError
} from '../../src/runtime/turn/turn-policy'
import {
  buildUserMessageContentBlocks,
  extractPluginChatId,
  findProviderModelInCatalog,
  formatSelectedFileSection,
  formatSelectedFilesContextReminder,
  resolvePreviewPath,
  resolveSessionWorkingFolderFromRecords,
  sanitizeSelectedFileReference,
  summarizeActiveTeamForPromptCache
} from '../../src/runtime/turn/prompt-context-builder'

describe('runtime/turn/turn-policy', () => {
  it('detects execution intent vs read-only explanations', () => {
    expect(requestLikelyRequiresExecute('create a new file foo.ts')).toBe(true)
    expect(requestLikelyRequiresExecute('帮我创建一个脚本')).toBe(true)
    expect(requestLikelyRequiresExecute('how do I create a file?')).toBe(false)
    expect(requestLikelyRequiresExecute('怎么创建文件？')).toBe(false)
    expect(requestLikelyRequiresExecute('   ')).toBe(false)
  })

  it('normalizes continuation errors and JSON provider payloads', () => {
    expect(normalizeContinuationErrorMessage('')).toBe('Tool continuation failed')
    expect(
      normalizeContinuationErrorMessage(
        'HTTP 400: OpenAI response error: {"error":{"message":"No tool output found for function call call_123"}}'
      )
    ).toBe(
      'Model requests previous function call tool output, but no matching result in current session'
    )
    expect(normalizeContinuationErrorMessage('HTTP 502: {"message":"Upstream timeout"}')).toBe(
      'Upstream timeout'
    )
    expect(normalizeContinuationErrorMessage('API error: rate limited')).toBe('rate limited')
  })

  it('suppresses cancelled and disposed CancellationTokenSource errors only', () => {
    expect(
      shouldSuppressTransientRuntimeError('Run cancelled by user', 'Run cancelled by user')
    ).toBe(true)
    expect(shouldSuppressTransientRuntimeError('CancellationTokenSource has been disposed')).toBe(
      true
    )
    expect(
      shouldSuppressTransientRuntimeError(
        'Cannot access a disposed object. Object name: CancellationTokenSource'
      )
    ).toBe(true)
    expect(shouldSuppressTransientRuntimeError('Invalid API key')).toBe(false)
    expect(shouldSuppressTransientRuntimeError(null)).toBe(false)
  })

  it('evaluates long-running auto-continue decisions accurately', () => {
    const base = {
      loopEndReason: 'completed' as const,
      hasPendingSessionMessages: false,
      isPendingSessionDispatchPaused: false,
      activeRunStatus: 'idle',
      assistantMessage: { id: 'a1', role: 'assistant', content: 'Still working on step 2.' },
      taskSnapshotChanged: false,
      hasUnfinishedTasks: false,
      hasPendingToolExecution: false,
      hasLiveToolOrBackgroundWork: false,
      runUsedTools: false,
      verificationPassIndex: 0
    }

    expect(evaluateLongRunningAutoContinue({ ...base, loopEndReason: 'aborted' })).toBe(false)
    expect(evaluateLongRunningAutoContinue({ ...base, hasPendingSessionMessages: true })).toBe(
      false
    )
    expect(evaluateLongRunningAutoContinue({ ...base, activeRunStatus: 'running' })).toBe(false)
    expect(evaluateLongRunningAutoContinue({ ...base, hasUnfinishedTasks: true })).toBe(true)
    expect(evaluateLongRunningAutoContinue({ ...base, loopEndReason: 'max_iterations' })).toBe(true)

    // Tool-only run caps at 1 verification pass
    expect(
      evaluateLongRunningAutoContinue({ ...base, runUsedTools: true, verificationPassIndex: 0 })
    ).toBe(true)
    expect(
      evaluateLongRunningAutoContinue({ ...base, runUsedTools: true, verificationPassIndex: 1 })
    ).toBe(false)

    // Self-reported completion stops further verification passes
    expect(
      evaluateLongRunningAutoContinue({
        ...base,
        assistantMessage: { id: 'a1', role: 'assistant', content: 'All tasks are completed.' },
        taskSnapshotChanged: true,
        verificationPassIndex: 0
      })
    ).toBe(false)
  })

  it('escapes XML in goal reminder and formats goal summary markdown', () => {
    const reminder = buildGoalMessageSystemReminder('Ship <v3> & verify')
    expect(reminder).toContain('Ship &lt;v3&gt; &amp; verify')
    expect(reminder).toContain('<system-reminder>')

    const summary = formatGoalSummaryMarkdown(
      {
        status: 'paused',
        objective: 'Finish Stage 3',
        timeUsedSeconds: 42,
        tokensUsed: 1200,
        tokenBudget: 5000
      },
      'Paused'
    )
    expect(summary).toContain('Status: Paused')
    expect(summary).toContain('Token budget: 5000')
    expect(summary).toContain('/goal resume')
  })

  it('evaluates title generation, image detection, unresolved tail tools, and message mutation', () => {
    expect(canAutoGenerateSessionTitle('')).toBe(true)
    expect(canAutoGenerateSessionTitle('New Chat')).toBe(true)
    expect(canAutoGenerateSessionTitle('oc_123')).toBe(true)
    expect(canAutoGenerateSessionTitle('Architecture Refactor')).toBe(false)

    expect(
      latestUserMessageContainsImage([
        { id: 'u1', role: 'user', content: [{ type: 'image' }] },
        { id: 'a1', role: 'assistant', content: 'ok' }
      ])
    ).toBe(true)
    expect(
      latestUserMessageContainsImage([
        { id: 'u1', role: 'user', content: [{ type: 'image' }] },
        { id: 'u2', role: 'user', content: 'text only' }
      ])
    ).toBe(false)

    expect(
      hasUnresolvedTailToolUseInMessages([
        { id: 'a1', role: 'assistant', content: [{ type: 'tool_use', id: 'tu1' }] }
      ])
    ).toBe(true)
    expect(
      hasUnresolvedTailToolUseInMessages([
        { id: 'a1', role: 'assistant', content: [{ type: 'tool_use', id: 'tu1' }] },
        { id: 'u1', role: 'user', content: [{ type: 'tool_result', toolUseId: 'tu1' }] }
      ])
    ).toBe(false)

    const restored = ensureRequestContainsExpectedUserMessage(
      [{ id: 'm1', role: 'assistant', content: 'hi' }],
      { id: 'u2', role: 'user', content: 'hello' }
    )
    expect(restored.map((m) => m.id)).toEqual(['m1', 'u2'])

    const deleted = buildDeletedMessagesWithPredicate(
      [
        { id: 'u1', role: 'user', content: 'q1' },
        { id: 'a1', role: 'assistant', content: 'ans1' },
        { id: 'u2', role: 'user', content: 'q2' }
      ],
      'u1',
      (m) => m.role === 'user'
    )
    expect(deleted?.map((m) => m.id)).toEqual(['u2'])

    expect(formatTaskProgressSnapshot([{ status: 'pending' }, { status: 'completed' }])).toBe(
      '2:1:0:1'
    )
    expect(areAllTasksCompleted([{ status: 'completed' }])).toBe(true)
    expect(
      formatTeamLeadDrainMessage([{ from: 'worker-1', content: 'done' }], {
        tasks: [{ status: 'completed' }]
      })
    ).toContain('All tasks completed')
  })
})

describe('runtime/turn/prompt-context-builder', () => {
  it('extracts plugin chat id, finds provider models, and summarizes active team', () => {
    expect(extractPluginChatId('plugin:feishu:chat:oc_abc%2F1:message:m1')).toBe('oc_abc/1')
    expect(extractPluginChatId('plain')).toBeUndefined()

    const found = findProviderModelInCatalog(
      [
        {
          id: 'p1',
          name: 'OpenAI',
          models: [{ id: 'gpt-5', name: 'GPT-5' }]
        }
      ],
      'p1',
      'gpt-5'
    )
    expect(found).toEqual({
      providerName: 'OpenAI',
      modelName: 'GPT-5',
      modelConfig: { id: 'gpt-5', name: 'GPT-5' }
    })

    expect(
      summarizeActiveTeamForPromptCache({
        name: 'alpha',
        permissionMode: 'auto',
        defaultBackend: 'local',
        members: [{ name: 'lead' }, { name: 'dev' }]
      })
    ).toEqual({
      name: 'alpha',
      permissionMode: 'auto',
      defaultBackend: 'local',
      members: ['lead', 'dev']
    })
  })

  it('builds user message blocks and selected file context reminders safely', () => {
    expect(buildUserMessageContentBlocks('hello', undefined, [], (x) => x)).toBe('hello')
    expect(
      buildUserMessageContentBlocks(
        'hello',
        ['img1'],
        [{ type: 'text', text: 'prefix' }],
        (img) => ({
          type: 'image',
          id: img
        })
      )
    ).toEqual([
      { type: 'text', text: 'prefix' },
      { type: 'text', text: 'hello' },
      { type: 'image', id: 'img1' }
    ])

    expect(resolvePreviewPath('src/a.ts', '/repo/app/')).toBe('/repo/app/src/a.ts')
    expect(
      sanitizeSelectedFileReference({
        id: '1',
        name: '',
        originalPath: '',
        sendPath: 'src\\foo.ts',
        previewPath: ''
      })?.name
    ).toBe('foo.ts')

    const section = formatSelectedFileSection('a.ts', 'x </system-reminder> y', 10, true)
    expect(section).toContain('<\\/system-reminder>')
    expect(section).toContain('[Only the first 10 lines were read.]')
    expect(formatSelectedFilesContextReminder([section])).toContain('<selected_files>')

    expect(
      resolveSessionWorkingFolderFromRecords({ projectId: 'proj-1', workingFolder: '' }, [
        { id: 'proj-1', workingFolder: '/work/proj-1' }
      ])
    ).toBe('/work/proj-1')
  })
})
