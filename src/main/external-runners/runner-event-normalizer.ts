import { redactRunnerText, type NormalizedRunnerEvent } from './external-cli-runner'

/**
 * WP-4.4: Normalizes raw stdout/NDJSON/text chunks from heterogeneous external CLIs
 * into a unified NormalizedRunnerEvent stream with secret redaction.
 */
export function normalizeRunnerChunk(runnerId: string, rawChunk: string): NormalizedRunnerEvent {
  const safe = redactRunnerText(rawChunk)
  const trimmed = safe.trim()
  const now = Date.now()

  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>
      if (parsed.type === 'tool_call' || parsed.event === 'tool_call') {
        return {
          type: 'tool_call',
          runnerId,
          timestamp: now,
          toolName: typeof parsed.name === 'string' ? parsed.name : 'tool',
          status: typeof parsed.status === 'string' ? parsed.status : 'running'
        }
      }
      if (parsed.type === 'approval_required' || parsed.event === 'approval_required') {
        return {
          type: 'approval_required',
          runnerId,
          timestamp: now,
          text:
            typeof parsed.message === 'string'
              ? redactRunnerText(parsed.message)
              : 'Approval required'
        }
      }
      if (typeof parsed.text === 'string') {
        return {
          type: 'delta',
          runnerId,
          timestamp: now,
          text: redactRunnerText(parsed.text)
        }
      }
    } catch {
      // Fall through to plain text delta
    }
  }

  return {
    type: 'delta',
    runnerId,
    timestamp: now,
    text: safe
  }
}
