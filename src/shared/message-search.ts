export const HISTORY_QUERY_MAX_CODE_POINTS = 128
export const HISTORY_SNIPPET_MAX_CODE_POINTS = 160

export type HistoryQuery = {
  workspaceId: string
  query: string
  limit?: number
}

export type HistoryHit = {
  session_id: string
  snippet: string
  message_id?: string
  sort_order?: number
}

export function normalizeHistoryQuery(rawQuery: unknown): string {
  if (typeof rawQuery !== 'string') {
    throw new Error('INVALID_HISTORY_QUERY')
  }
  const trimmed = rawQuery.trim()
  if (!trimmed) return ''
  if (Array.from(trimmed).length > HISTORY_QUERY_MAX_CODE_POINTS) {
    throw new Error('HISTORY_QUERY_TOO_LONG')
  }
  return trimmed
}

function isSystemPromptText(text: string): boolean {
  return text.trim().toLowerCase().startsWith('<system')
}

function isTeamMessageText(text: string): boolean {
  return /^\[Team message from .+?\]:\n?/u.test(text)
}

function parseMetaObject(rawMeta: unknown): Record<string, unknown> | null {
  if (!rawMeta) return null
  if (typeof rawMeta === 'object' && !Array.isArray(rawMeta)) {
    return rawMeta as Record<string, unknown>
  }
  if (typeof rawMeta !== 'string') return null
  try {
    const parsed = JSON.parse(rawMeta) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

export function extractVisibleMessageText(row: {
  role?: unknown
  content?: unknown
  meta?: unknown
}): string | null {
  if (row.role !== 'user' && row.role !== 'assistant') return null
  if (typeof row.content !== 'string' || !row.content) return null

  const meta = parseMetaObject(row.meta)
  if (meta && (meta.compactBoundary || meta.compressionStatus || meta.compactSummary)) {
    return null
  }

  let text = ''
  const trimmedStart = row.content.trimStart()
  if (
    trimmedStart.startsWith('[') ||
    trimmedStart.startsWith('"') ||
    trimmedStart.startsWith('{')
  ) {
    try {
      const parsed = JSON.parse(row.content) as unknown
      if (typeof parsed === 'string') {
        text = parsed
      } else if (Array.isArray(parsed)) {
        const parts: string[] = []
        for (const block of parsed) {
          if (!block || typeof block !== 'object') continue
          const record = block as Record<string, unknown>
          if (row.role === 'user') {
            if (
              record.type === 'text' &&
              typeof record.text === 'string' &&
              !isSystemPromptText(record.text)
            ) {
              parts.push(record.text)
            }
          } else if (record.type === 'text' && typeof record.text === 'string') {
            parts.push(record.text)
          } else if (record.type === 'agent_error' && typeof record.message === 'string') {
            parts.push(record.message)
          }
        }
        text = parts.join('\n')
      } else {
        return null
      }
    } catch {
      if (/^\s*(?:\{\s*"|\[\s*\{)/.test(row.content)) {
        return null
      }
      text = row.content
    }
  } else {
    text = row.content
  }

  if (row.role === 'user' && (isSystemPromptText(text) || isTeamMessageText(text))) {
    return null
  }

  const normalized = text.replace(/\s+/g, ' ').trim()
  return normalized || null
}

export function buildSnippetAroundMatch(
  visibleText: string,
  query: string,
  maxCodePoints = HISTORY_SNIPPET_MAX_CODE_POINTS
): string {
  const normalized = visibleText.replace(/\s+/g, ' ').trim()
  if (!normalized) return ''

  const allCodePoints = Array.from(normalized)
  if (allCodePoints.length <= maxCodePoints) {
    return normalized
  }

  const queryTrimmed = query.trim()
  const matchIdx = queryTrimmed ? normalized.toLowerCase().indexOf(queryTrimmed.toLowerCase()) : -1
  const matchCpStart = matchIdx >= 0 ? Array.from(normalized.slice(0, matchIdx)).length : 0
  const queryCpLen = queryTrimmed ? Array.from(queryTrimmed).length : 0

  const beforeContext = Math.max(0, Math.floor((maxCodePoints - queryCpLen) / 2))
  let windowStart = Math.max(0, matchCpStart - beforeContext)
  let windowEnd = Math.min(allCodePoints.length, windowStart + maxCodePoints)
  if (windowEnd === allCodePoints.length) {
    windowStart = Math.max(0, windowEnd - maxCodePoints)
  }

  const hasPrefix = windowStart > 0
  const hasSuffix = windowEnd < allCodePoints.length
  const ellipsisCount = (hasPrefix ? 1 : 0) + (hasSuffix ? 1 : 0)
  if (windowEnd - windowStart + ellipsisCount > maxCodePoints) {
    const budget = Math.max(1, maxCodePoints - ellipsisCount)
    windowEnd = Math.min(allCodePoints.length, windowStart + budget)
  }

  const slice = allCodePoints.slice(windowStart, windowEnd).join('')
  return `${hasPrefix ? '…' : ''}${slice}${hasSuffix ? '…' : ''}`
}

export function sanitizeHistorySnippet(rawSnippet: string, query: string): string {
  const extracted =
    extractVisibleMessageText({ role: 'assistant', content: rawSnippet }) ??
    extractVisibleMessageText({ role: 'user', content: rawSnippet })
  if (extracted) {
    return buildSnippetAroundMatch(extracted, query)
  }
  const plain = rawSnippet.replace(/\s+/g, ' ').trim()
  return buildSnippetAroundMatch(plain, query)
}
