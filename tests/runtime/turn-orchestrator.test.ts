import { describe, expect, it, vi } from 'vitest'
import {
  buildPlanExecutionPrompt,
  buildPlanRevisionPrompt,
  mergeTokenUsage,
  sliceContextWindowMessages,
  TurnOrchestrator
} from '../../src/runtime/turn/turn-orchestrator'
import type {
  TurnContinuationSnapshot,
  TurnOrchestratorHost,
  TurnRunDispatchInput,
  TurnRunDispatchResult,
  TurnSessionSnapshot
} from '../../src/runtime/turn/turn-orchestrator-ports'

function createInMemoryHost(overrides?: {
  session?: TurnSessionSnapshot | null
  provider?: {
    providerId: string
    modelId: string
    supportsVision?: boolean
    explicitlyRejectsVision?: boolean
  } | null
  dispatchImpl?: (input: TurnRunDispatchInput) => Promise<TurnRunDispatchResult>
  continuationImpl?: (pass: number) => TurnContinuationSnapshot
}) {
  const session: TurnSessionSnapshot | null =
    overrides?.session === undefined
      ? {
          id: 'sess-1',
          mode: 'cowork',
          messages: [{ id: 'm0', role: 'user', content: 'initial' }]
        }
      : overrides.session

  const statuses: string[] = []
  const errors: Array<{ sessionId: string; message: string; suppressed: boolean }> = []
  let activeController: AbortController | null = null
  let continuationCalls = 0
  const appendedUsers: string[] = []

  const host: TurnOrchestratorHost = {
    async getSession(id) {
      return session && session.id === id ? { ...session, messages: [...session.messages] } : null
    },
    async resolveProvider() {
      if (overrides?.provider !== undefined) return overrides.provider
      return { providerId: 'openai', modelId: 'gpt-5', supportsVision: true }
    },
    async appendUserMessage({ text }) {
      appendedUsers.push(text)
      const msg = { id: `u-${appendedUsers.length}`, role: 'user', content: text }
      if (session) {
        ;(session.messages as Array<{ id: string; role: string; content: string }>).push(msg)
      }
      return msg
    },
    async createAssistantPlaceholder() {
      return { id: 'a-1' }
    },
    setSessionRunStatus(_sessionId, status) {
      statuses.push(status)
    },
    registerAbortController(_sessionId, controller) {
      activeController = controller
    },
    clearAbortController(_sessionId, controller) {
      if (activeController === controller) activeController = null
    },
    async getContinuationSnapshot() {
      continuationCalls += 1
      if (overrides?.continuationImpl) {
        return overrides.continuationImpl(continuationCalls)
      }
      return {
        hasPendingSessionMessages: false,
        isPendingSessionDispatchPaused: false,
        activeRunStatus: 'idle',
        assistantMessage: { id: 'a-1', role: 'assistant', content: 'All tasks are completed.' },
        taskProgressSnapshot: '0:0:0:0',
        hasUnfinishedTasks: false,
        hasPendingToolExecution: false,
        hasLiveToolOrBackgroundWork: false
      }
    },
    async dispatchRun(input) {
      if (overrides?.dispatchImpl) return overrides.dispatchImpl(input)
      return {
        loopEndReason: 'completed',
        runUsedTools: false,
        usage: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 25 }
      }
    },
    onTurnError(err) {
      errors.push(err)
    }
  }

  return {
    host,
    statuses,
    errors,
    appendedUsers,
    getActiveController: () => activeController
  }
}

describe('runtime/turn/turn-orchestrator', () => {
  it('completes a standard headless turn and accumulates usage', async () => {
    const { host, statuses, appendedUsers } = createInMemoryHost()
    const orchestrator = new TurnOrchestrator(host)

    const result = await orchestrator.executeTurn({
      sessionId: 'sess-1',
      text: 'Summarize the architecture',
      conversationMode: 'chat'
    })

    expect(result.status).toBe('completed')
    expect(result.passesExecuted).toBe(1)
    expect(result.assistantMessageId).toBe('a-1')
    expect(result.usage.inputTokens).toBe(100)
    expect(result.usage.outputTokens).toBe(50)
    expect(result.usage.cacheReadRatio).toBeCloseTo(25 / 125)
    expect(appendedUsers).toEqual(['Summarize the architecture'])
    expect(statuses).toEqual(['running', 'completed'])
  })

  it('rejects image turns when provider explicitly rejects vision before mutating messages', async () => {
    const { host, appendedUsers } = createInMemoryHost({
      provider: { providerId: 'text-only', modelId: 'm1', explicitlyRejectsVision: true }
    })
    const orchestrator = new TurnOrchestrator(host)

    const result = await orchestrator.executeTurn({
      sessionId: 'sess-1',
      text: 'describe this screenshot',
      hasImages: true
    })

    expect(result.status).toBe('rejected_vision')
    expect(appendedUsers).toEqual([])
  })

  it('auto-continues when unfinished tasks remain and stops once completed', async () => {
    const dispatchSpy = vi.fn(
      async (_input: TurnRunDispatchInput): Promise<TurnRunDispatchResult> => ({
        loopEndReason: 'completed',
        runUsedTools: true,
        usage: { inputTokens: 40, outputTokens: 20 }
      })
    )

    const { host } = createInMemoryHost({
      dispatchImpl: dispatchSpy,
      continuationImpl: (call) => ({
        hasPendingSessionMessages: false,
        isPendingSessionDispatchPaused: false,
        activeRunStatus: 'idle',
        assistantMessage: {
          id: 'a-1',
          role: 'assistant',
          content: call >= 3 ? 'All tasks are completed.' : 'Working on step 1.'
        },
        taskProgressSnapshot: call === 1 ? '2:2:0:0' : '2:1:0:1',
        hasUnfinishedTasks: call === 2,
        hasPendingToolExecution: false,
        hasLiveToolOrBackgroundWork: false
      })
    })

    const orchestrator = new TurnOrchestrator(host)
    const result = await orchestrator.executeTurn({
      sessionId: 'sess-1',
      text: 'Run multi-step build'
    })

    expect(result.status).toBe('completed')
    expect(result.passesExecuted).toBe(2)
    expect(result.usage.inputTokens).toBe(80)
    expect(dispatchSpy).toHaveBeenCalledTimes(2)
    expect(dispatchSpy.mock.calls[1][0].isContinue).toBe(true)
  })

  it('handles run cancellation and suppresses transient cancellation errors', async () => {
    const { host, errors } = createInMemoryHost({
      dispatchImpl: async () => ({
        loopEndReason: 'error',
        runUsedTools: false,
        errorMessage: 'Run cancelled by user'
      })
    })

    const orchestrator = new TurnOrchestrator(host)
    const result = await orchestrator.executeTurn({
      sessionId: 'sess-1',
      text: 'Long job',
      cancelledMessage: 'Run cancelled by user'
    })

    expect(result.status).toBe('canceled')
    expect(result.errorMessage).toBeUndefined()
    expect(errors).toEqual([
      { sessionId: 'sess-1', message: 'Run cancelled by user', suppressed: true }
    ])
  })

  it('normalizes provider errors and fails cleanly', async () => {
    const { host, errors } = createInMemoryHost({
      dispatchImpl: async () => ({
        loopEndReason: 'error',
        runUsedTools: false,
        errorMessage: 'HTTP 429: API error: {"error":{"message":"Rate limit exceeded"}}'
      })
    })

    const orchestrator = new TurnOrchestrator(host)
    const result = await orchestrator.executeTurn({
      sessionId: 'sess-1',
      text: 'Hello'
    })

    expect(result.status).toBe('failed')
    expect(result.errorMessage).toBe('Rate limit exceeded')
    expect(errors[0]).toEqual({
      sessionId: 'sess-1',
      message: 'Rate limit exceeded',
      suppressed: false
    })
  })

  it('slices context window and formats plan prompts & merges token usage', () => {
    const msgs = Array.from({ length: 10 }, (_, i) => ({
      id: `m${i}`,
      role: 'user',
      content: `msg ${i}`
    }))
    expect(sliceContextWindowMessages(msgs, 3).map((m) => m.id)).toEqual(['m7', 'm8', 'm9'])

    expect(buildPlanRevisionPrompt('Stage 3', '/tmp/plan.md', 'Add tests')).toContain('Add tests')
    expect(buildPlanExecutionPrompt({ filePath: '/tmp/plan.md' }, { delegate: true })).toContain(
      'Do not directly edit files'
    )

    const usage: {
      inputTokens: number
      outputTokens: number
      cacheReadTokens?: number
      reasoningTokens?: number
    } = { inputTokens: 10, outputTokens: 5 }
    mergeTokenUsage(usage, {
      inputTokens: 20,
      outputTokens: 15,
      cacheReadTokens: 30,
      reasoningTokens: 7
    })
    expect(usage.inputTokens).toBe(30)
    expect(usage.outputTokens).toBe(20)
    expect(usage.cacheReadTokens).toBe(30)
    expect(usage.reasoningTokens).toBe(7)
  })
})
