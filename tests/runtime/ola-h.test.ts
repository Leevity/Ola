import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProviderConfig, UnifiedMessage } from '../../src/renderer/src/lib/api/types'
import {
  arbitrateComposerKey,
  createIgnoreBackoffState,
  recordIgnoredNextHint,
  resetIgnoreBackoff
} from '../../src/renderer/src/lib/recommendation/assist-policy'
import {
  extractLastTurnPlainText,
  isCompletedRunTransition,
  NEXT_STEP_MAX_INPUT_CODE_POINTS,
  NEXT_STEP_MAX_OUTPUT_CHARS,
  NEXT_STEP_TIMEOUT_MS,
  sanitizeNextStepOutput,
  suggestNext
} from '../../src/renderer/src/lib/recommendation/next-step'

function makeProviderConfig(): ProviderConfig {
  return {
    type: 'openai-chat',
    apiKey: 'test-key',
    baseUrl: 'https://api.example.com/v1',
    model: 'gpt-4o-mini',
    maxTokens: 128
  }
}

describe('Task H unified composer suggestion controller', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('triggers next-step only on active foreground transitions to completed', () => {
    expect(
      isCompletedRunTransition(
        { runId: 'run-1', status: 'thinking' },
        { runId: 'run-1', status: 'completed' }
      )
    ).toBe(true)
    expect(
      isCompletedRunTransition(
        { runId: 'run-1', status: 'executing' },
        { runId: 'run-1', status: 'completed' }
      )
    ).toBe(true)
    expect(
      isCompletedRunTransition(
        { runId: 'run-1', status: 'summarizing' },
        { runId: 'run-1', status: 'completed' }
      )
    ).toBe(true)

    // Mount / reattach terminal state / same terminal state / background mismatch / non-completed
    expect(isCompletedRunTransition(undefined, { runId: 'run-1', status: 'completed' })).toBe(false)
    expect(
      isCompletedRunTransition(
        { runId: 'run-1', status: 'idle' },
        { runId: 'run-1', status: 'completed' }
      )
    ).toBe(false)
    expect(
      isCompletedRunTransition(
        { runId: 'run-1', status: 'completed' },
        { runId: 'run-1', status: 'completed' }
      )
    ).toBe(false)
    expect(
      isCompletedRunTransition(
        { runId: 'run-1', status: 'thinking' },
        { runId: 'run-2', status: 'completed' }
      )
    ).toBe(false)
    expect(
      isCompletedRunTransition(
        { runId: 'run-1', status: 'thinking' },
        { runId: 'run-1', status: 'partial' }
      )
    ).toBe(false)
    expect(
      isCompletedRunTransition(
        { runId: 'run-1', status: 'thinking' },
        { runId: 'run-1', status: 'failed' }
      )
    ).toBe(false)
    expect(
      isCompletedRunTransition(
        { runId: 'run-1', status: 'thinking' },
        { runId: 'run-1', status: 'canceled' }
      )
    ).toBe(false)
  })

  it('extracts last user & finalized assistant plain text bounded to 1000 code points without secrets or streaming draft', () => {
    const emojiStream = '😀'.repeat(1200)
    const messages: UnifiedMessage[] = [
      {
        id: 'u1',
        role: 'user',
        content: `Inspect config api_key=sk-secret1234567890 ${emojiStream}`,
        createdAt: 1
      },
      {
        id: 'a1',
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 't1', name: 'bash', input: { cmd: 'ls' } },
          { type: 'text', text: '<think>hidden</think>Checked files.\nNext step ready.' }
        ],
        createdAt: 2
      },
      {
        id: 'a-streaming',
        role: 'assistant',
        content: 'Still streaming partial output',
        createdAt: 3
      }
    ]

    const extracted = extractLastTurnPlainText(messages, 'a-streaming')
    expect(extracted).not.toBeNull()
    expect(extracted?.lastAssistantId).toBe('a1')
    expect(extracted?.lastUser).not.toContain('sk-secret1234567890')
    expect(Array.from(extracted?.lastUser ?? '').length).toBeLessThanOrEqual(
      NEXT_STEP_MAX_INPUT_CODE_POINTS
    )
    expect(extracted?.lastAssistant).toBe('Checked files. Next step ready.')
    expect(extracted?.lastAssistant).not.toContain('hidden')
  })

  it('sanitizes next-step output to a short single line <= 100 chars', () => {
    const raw =
      '```md\n- Run `npm test` to verify everything works cleanly across all suites and packages\nsecond line ignored\n```'
    const clean = sanitizeNextStepOutput(raw)
    expect(clean).not.toBeNull()
    expect(clean?.includes('\n')).toBe(false)
    expect(Array.from(clean ?? '').length).toBeLessThanOrEqual(NEXT_STEP_MAX_OUTPUT_CHARS)

    const longLine = 'a'.repeat(150)
    expect(Array.from(sanitizeNextStepOutput(longLine) ?? '').length).toBe(
      NEXT_STEP_MAX_OUTPUT_CHARS
    )
  })

  it('enforces consent, single-turn bounds, 5s timeout with fake timers, and silent failure', async () => {
    const runTextRequest = vi.fn(
      async (_params: { maxIterations?: number; signal?: AbortSignal }) =>
        'Run unit tests for Task H'
    )

    // Unauthorized -> zero requests
    const blocked = await suggestNext(
      {
        workspaceId: 'ws-1',
        sessionId: 'sess-1',
        runId: 'run-1',
        lastUser: 'Fix build',
        lastAssistant: 'Build fixed.'
      },
      new AbortController().signal,
      {
        isHydrated: () => true,
        getSettings: () => ({
          assistConsent: { version: 1, inline: true, next: false },
          promptRecommendationModels: { chat: null },
          language: 'en'
        }),
        resolveConfig: () => ({ config: makeProviderConfig() }),
        runTextRequest
      }
    )
    expect(blocked).toBeNull()
    expect(runTextRequest).toHaveBeenCalledTimes(0)

    // Authorized -> single call, strips credentials, 1 iteration, returns sanitized text
    const ok = await suggestNext(
      {
        workspaceId: 'ws-1',
        sessionId: 'sess-1',
        runId: 'run-1',
        lastUser: 'Fix build',
        lastAssistant: 'Fixed it.'
      },
      new AbortController().signal,
      {
        isHydrated: () => true,
        getSettings: () => ({
          assistConsent: { version: 1, inline: false, next: true },
          promptRecommendationModels: { chat: null },
          language: 'en'
        }),
        resolveConfig: () => ({ config: makeProviderConfig() }),
        runTextRequest
      }
    )
    expect(ok).toBe('Run unit tests for Task H')
    expect(runTextRequest).toHaveBeenCalledTimes(1)
    expect(runTextRequest.mock.calls[0]?.[0]?.maxIterations).toBe(1)

    // 5s timeout with fake timers -> silent null, zero retries
    vi.useFakeTimers()
    const stalledRequest = vi.fn(
      ({ signal }: { signal?: AbortSignal }) =>
        new Promise<string>((resolve) => {
          signal?.addEventListener('abort', () => resolve('late response'))
        })
    )
    const pendingPromise = suggestNext(
      {
        workspaceId: 'ws-1',
        sessionId: 'sess-1',
        runId: 'run-2',
        lastUser: 'Continue',
        lastAssistant: 'Done.'
      },
      new AbortController().signal,
      {
        isHydrated: () => true,
        getSettings: () => ({
          assistConsent: { version: 1, inline: false, next: true },
          promptRecommendationModels: { chat: null },
          language: 'en'
        }),
        resolveConfig: () => ({ config: makeProviderConfig() }),
        runTextRequest: stalledRequest
      }
    )
    await vi.advanceTimersByTimeAsync(NEXT_STEP_TIMEOUT_MS + 10)
    await expect(pendingPromise).resolves.toBeNull()
    expect(stalledRequest).toHaveBeenCalledTimes(1)
  })

  it('tracks 3 consecutive ignores before pausing and resets on accept or re-enable', () => {
    let state = createIgnoreBackoffState()
    expect(state.paused).toBe(false)
    state = recordIgnoredNextHint(state)
    state = recordIgnoredNextHint(state)
    expect(state.paused).toBe(false)
    state = recordIgnoredNextHint(state)
    expect(state.paused).toBe(true)
    expect(state.consecutiveIgnores).toBe(3)

    state = resetIgnoreBackoff()
    expect(state).toEqual({ consecutiveIgnores: 0, paused: false })
  })

  it('arbitrates composer keys strictly: IME -> menus -> file -> model -> default/send', () => {
    const base = {
      isComposing: false,
      isOptimizing: false,
      fileMenuOpen: false,
      slashMenuOpen: false,
      hasHotFile: false,
      hasModelHint: false,
      key: 'Tab',
      shiftKey: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false
    }

    expect(arbitrateComposerKey({ ...base, isComposing: true, hasHotFile: true })).toBe(
      'ime_or_busy'
    )
    expect(arbitrateComposerKey({ ...base, fileMenuOpen: true, hasHotFile: true })).toBe(
      'file_menu'
    )
    expect(arbitrateComposerKey({ ...base, slashMenuOpen: true, hasModelHint: true })).toBe(
      'slash_menu'
    )
    expect(arbitrateComposerKey({ ...base, hasHotFile: true, hasModelHint: true })).toBe(
      'accept_file'
    )
    expect(arbitrateComposerKey({ ...base, hasModelHint: true })).toBe('accept_model')
    expect(arbitrateComposerKey({ ...base, shiftKey: true, hasModelHint: true })).toBe(
      'passthrough'
    )
    expect(arbitrateComposerKey({ ...base, key: 'Escape', hasModelHint: true })).toBe(
      'dismiss_hint'
    )
    expect(arbitrateComposerKey({ ...base, key: 'Enter', hasModelHint: true })).toBe('send')
    expect(arbitrateComposerKey({ ...base })).toBe('passthrough')
  })
})
