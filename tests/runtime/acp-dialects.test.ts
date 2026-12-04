import { describe, expect, it } from 'vitest'
import { normalizeAcpToolCall, normalizeAcpUsage } from '../../src/shared/acp/dialects'

describe('ACP dialect normalization', () => {
  it('normalizes current token metadata variants and ignores unknown values', () => {
    expect(
      normalizeAcpUsage('devin', {
        input_tokens: 7,
        output_tokens: 5,
        cached_read_tokens: 3,
        cached_write_tokens: 2,
        thought_tokens: 1,
        extra_tokens: 900
      })
    ).toEqual({
      inputTokens: 7,
      outputTokens: 5,
      cacheReadTokens: 3,
      cacheWriteTokens: 2,
      reasoningTokens: 1
    })
    expect(
      normalizeAcpUsage('claude', {
        _meta: { cached_read_tokens: 3, thought_tokens: 2 }
      })
    ).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 3,
      cacheWriteTokens: 0,
      reasoningTokens: 2
    })
  })

  it('categorizes common CLI tool names and falls back safely', () => {
    expect(normalizeAcpToolCall('claude', { name: 'Bash' })).toBe('shell')
    expect(normalizeAcpToolCall('codex', 'str_replace_editor')).toBe('edit')
    expect(normalizeAcpToolCall('gemini', 'unknown_tool')).toBe('other')
  })
})
