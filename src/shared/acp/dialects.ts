import type { AcpNormalizedUsage } from './contracts'

export type AcpDialectId = 'claude' | 'codex' | 'gemini' | 'devin' | 'default'
export type AcpToolCategory = 'shell' | 'edit' | 'read' | 'search' | 'mcp' | 'other'

const USAGE_KEYS: Record<keyof AcpNormalizedUsage, string[]> = {
  inputTokens: ['input_tokens', 'inputTokens', 'prompt_tokens'],
  outputTokens: ['output_tokens', 'outputTokens', 'completion_tokens'],
  cacheReadTokens: ['cached_input_tokens', 'cache_read_input_tokens', 'cached_read_tokens'],
  cacheWriteTokens: ['cache_creation_input_tokens', 'cached_write_tokens'],
  reasoningTokens: ['reasoning_tokens', 'thought_tokens']
}

function finiteNonnegative(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
}

export function normalizeAcpUsage(_dialectId: AcpDialectId, rawMeta: unknown): AcpNormalizedUsage {
  const raw = rawMeta && typeof rawMeta === 'object' ? (rawMeta as Record<string, unknown>) : {}
  const metadata =
    raw._meta && typeof raw._meta === 'object' ? (raw._meta as Record<string, unknown>) : raw
  const result = {} as AcpNormalizedUsage
  for (const [outputKey, inputKeys] of Object.entries(USAGE_KEYS) as Array<
    [keyof AcpNormalizedUsage, string[]]
  >) {
    result[outputKey] = 0
    for (const key of inputKeys) {
      const value = finiteNonnegative(metadata[key])
      if (value) {
        result[outputKey] = value
        break
      }
    }
  }
  return result
}

const TOOL_PATTERNS: Array<[RegExp, AcpToolCategory]> = [
  [/^(bash|shell|execute_command|run_shell|terminal)$/i, 'shell'],
  [/^(edit|write|str_replace_editor|apply_patch|file_write)$/i, 'edit'],
  [/^(read|view|cat|file_read)$/i, 'read'],
  [/^(grep|search|glob|find)$/i, 'search'],
  [/^mcp(?:_|$)/i, 'mcp']
]

export function normalizeAcpToolCall(_dialectId: AcpDialectId, rawCall: unknown): AcpToolCategory {
  const value =
    typeof rawCall === 'string'
      ? rawCall
      : rawCall && typeof rawCall === 'object'
        ? String(
            (rawCall as Record<string, unknown>).name ??
              (rawCall as Record<string, unknown>).kind ??
              ''
          )
        : ''
  return TOOL_PATTERNS.find(([pattern]) => pattern.test(value))?.[1] ?? 'other'
}
