import { describe, expect, it } from 'vitest'
import {
  acpUsageDelta,
  buildExternalAcpUsageEvent,
  mergeAcpUsageSnapshot
} from '../../src/main/acp/acp-usage-recorder'

describe('external ACP usage recording', () => {
  it('stores only token and cost facts with project and agent attribution', () => {
    const event = buildExternalAcpUsageEvent({
      id: 'usage-1',
      workspaceId: 'local-personal',
      projectId: 'project-1',
      sessionId: 'session-1',
      agentId: 'claude-code',
      providerId: 'provider-1',
      modelId: 'claude-sonnet',
      startedAt: 100,
      finishedAt: 250,
      contextTokens: 42,
      usage: {
        inputTokens: 11,
        outputTokens: 7,
        cacheReadTokens: 3,
        cacheWriteTokens: 2,
        reasoningTokens: 1
      },
      totalCostUsd: 0.002
    })

    expect(event.source_kind).toBe('external-acp:claude-code')
    expect(event.project_id).toBe('project-1')
    expect(event.session_id).toBe('session-1')
    expect(event.total_cost_usd).toBe(0.002)
    expect(event.input_tokens).toBe(11)
    expect(event.cache_creation_tokens).toBe(2)
    expect(event.context_tokens).toBe(42)
    expect(event.total_ms).toBe(150)
  })

  it('converts cumulative ACP token snapshots to deltas and handles per-turn resets', () => {
    const previous = {
      inputTokens: 100,
      outputTokens: 20,
      cacheReadTokens: 8,
      cacheWriteTokens: 4,
      reasoningTokens: 12
    }
    expect(
      acpUsageDelta(
        {
          inputTokens: 130,
          outputTokens: 25,
          cacheReadTokens: 10,
          cacheWriteTokens: 5,
          reasoningTokens: 15
        },
        previous
      )
    ).toEqual({
      inputTokens: 30,
      outputTokens: 5,
      cacheReadTokens: 2,
      cacheWriteTokens: 1,
      reasoningTokens: 3
    })
    expect(
      acpUsageDelta(
        {
          inputTokens: 9,
          outputTokens: 2,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          reasoningTokens: 1
        },
        previous
      )
    ).toEqual({
      inputTokens: 9,
      outputTokens: 2,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 1
    })
  })

  it('keeps earlier token fields when an ACP update only supplies partial metadata', () => {
    expect(
      mergeAcpUsageSnapshot(
        {
          inputTokens: 10,
          outputTokens: 5,
          cacheReadTokens: 2,
          cacheWriteTokens: 1,
          reasoningTokens: 0
        },
        {
          inputTokens: 12,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          reasoningTokens: 3
        }
      )
    ).toEqual({
      inputTokens: 12,
      outputTokens: 5,
      cacheReadTokens: 2,
      cacheWriteTokens: 1,
      reasoningTokens: 3
    })
  })
})
