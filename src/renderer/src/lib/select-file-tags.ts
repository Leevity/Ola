export type SelectAgentTargetKind = 'subagent' | 'acp'

export interface SelectAgentPayload {
  targetKind: SelectAgentTargetKind
  targetId: string
  label: string
}

export type SelectFileTextSegment =
  | {
      type: 'text' | 'file'
      text: string
      raw: string
    }
  | {
      type: 'plugin'
      text: string
      raw: string
      pluginId: string
      label: string
      prompt: string
    }
  | {
      type: 'agent'
      text: string
      raw: string
      targetKind: SelectAgentTargetKind
      targetId: string
      label: string
    }

export interface SelectFileMentionQuery {
  start: number
  end: number
  query: string
}

export interface SelectFileTagRange {
  start: number
  end: number
  text: string
  raw: string
  syntax: 'tag' | 'token' | 'plugin' | 'agent'
  pluginId?: string
  label?: string
  prompt?: string
  targetKind?: SelectAgentTargetKind
  targetId?: string
}

const SELECT_FILE_TAG_RE = /<select-file>([\s\S]*?)<\/select-file>/gi
const SELECT_PLUGIN_TAG_RE = /<select-plugin>([\s\S]*?)<\/select-plugin>/gi
const SELECT_AGENT_TAG_RE = /<select-agent>([\s\S]*?)<\/select-agent>/gi
const SELECT_FILE_TOKEN_RE = /@\{([^}\r\n]+)\}/g
const SELECT_FILE_TAG_TEST_RE = /<select-file>[\s\S]*?<\/select-file>/i
const SELECT_FILE_TOKEN_TEST_RE = /@\{[^}\r\n]+\}/
const SELECT_PLUGIN_TAG_TEST_RE = /<select-plugin>[\s\S]*?<\/select-plugin>/i
const SELECT_AGENT_TAG_TEST_RE = /<select-agent>[\s\S]*?<\/select-agent>/i

export interface SelectPluginPayload {
  pluginId: string
  label: string
  prompt: string
}

function decodeTagText(value: string): string {
  return value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
}

function encodeTagText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function normalizeFilePath(value: string): string {
  return value.replace(/\\/g, '/').trim()
}

function normalizePluginPayload(value: Partial<SelectPluginPayload>): SelectPluginPayload | null {
  const pluginId = String(value.pluginId ?? '').trim()
  if (!pluginId) return null
  const label = String(value.label ?? pluginId).trim() || pluginId
  const prompt = String(value.prompt ?? '').trim()
  if (!prompt) return null
  return { pluginId, label, prompt }
}

function parsePluginPayload(value: string): SelectPluginPayload | null {
  try {
    const parsed = JSON.parse(decodeTagText(value)) as Partial<SelectPluginPayload>
    return normalizePluginPayload(parsed)
  } catch {
    return null
  }
}

function normalizeAgentPayload(value: Partial<SelectAgentPayload>): SelectAgentPayload | null {
  const targetKind =
    value.targetKind === 'acp' ? 'acp' : value.targetKind === 'subagent' ? 'subagent' : null
  if (!targetKind) return null
  const targetId = String(value.targetId ?? '').trim()
  if (!targetId) return null
  const label = String(value.label ?? targetId).trim() || targetId
  return { targetKind, targetId, label }
}

function parseAgentPayload(value: string): SelectAgentPayload | null {
  try {
    const parsed = JSON.parse(decodeTagText(value)) as Partial<SelectAgentPayload>
    return normalizeAgentPayload(parsed)
  } catch {
    return null
  }
}

function collectSelectFileRanges(text: string): SelectFileTagRange[] {
  if (!text) return []

  const ranges: SelectFileTagRange[] = []

  for (const match of text.matchAll(SELECT_FILE_TAG_RE)) {
    const start = match.index ?? -1
    const raw = match[0] ?? ''
    if (start < 0 || !raw) continue
    ranges.push({
      start,
      end: start + raw.length,
      raw,
      text: normalizeFilePath(decodeTagText(match[1] ?? '')),
      syntax: 'tag'
    })
  }

  for (const match of text.matchAll(SELECT_PLUGIN_TAG_RE)) {
    const start = match.index ?? -1
    const raw = match[0] ?? ''
    if (start < 0 || !raw) continue
    const payload = parsePluginPayload(match[1] ?? '')
    if (!payload) continue
    ranges.push({
      start,
      end: start + raw.length,
      raw,
      text: payload.label,
      syntax: 'plugin',
      pluginId: payload.pluginId,
      label: payload.label,
      prompt: payload.prompt
    })
  }

  for (const match of text.matchAll(SELECT_AGENT_TAG_RE)) {
    const start = match.index ?? -1
    const raw = match[0] ?? ''
    if (start < 0 || !raw) continue
    const payload = parseAgentPayload(match[1] ?? '')
    if (!payload) continue
    ranges.push({
      start,
      end: start + raw.length,
      raw,
      text: `@${payload.label}`,
      syntax: 'agent',
      targetKind: payload.targetKind,
      targetId: payload.targetId,
      label: payload.label
    })
  }

  for (const match of text.matchAll(SELECT_FILE_TOKEN_RE)) {
    const start = match.index ?? -1
    const raw = match[0] ?? ''
    if (start < 0 || !raw) continue
    ranges.push({
      start,
      end: start + raw.length,
      raw,
      text: normalizeFilePath(match[1] ?? ''),
      syntax: 'token'
    })
  }

  ranges.sort((left, right) => {
    if (left.start !== right.start) return left.start - right.start
    return left.end - right.end
  })

  const merged: SelectFileTagRange[] = []
  for (const range of ranges) {
    const previous = merged[merged.length - 1]
    if (previous && range.start < previous.end) continue
    if (!range.text) continue
    merged.push(range)
  }

  return merged
}

export function createSelectFileTag(filePath: string): string {
  const normalized = normalizeFilePath(filePath)
  if (!normalized) return ''
  return `<select-file>${encodeTagText(normalized)}</select-file>`
}

export function createSelectFileToken(filePath: string): string {
  const normalized = normalizeFilePath(filePath)
  if (!normalized || normalized.includes('}')) return ''
  return `@{${normalized}}`
}

export function createSelectPluginTag(payload: SelectPluginPayload): string {
  const normalized = normalizePluginPayload(payload)
  if (!normalized) return ''
  return `<select-plugin>${encodeTagText(JSON.stringify(normalized))}</select-plugin>`
}

export function createSelectAgentTag(payload: SelectAgentPayload): string {
  const normalized = normalizeAgentPayload(payload)
  if (!normalized) return ''
  return `<select-agent>${encodeTagText(JSON.stringify(normalized))}</select-agent>`
}

export function extractAgentMentions(text: string): {
  acpMentions: Array<{ targetId: string; label: string }>
  subagentMentions: Array<{ targetId: string; label: string }>
} {
  const acpSeen = new Set<string>()
  const subagentSeen = new Set<string>()
  const acpMentions: Array<{ targetId: string; label: string }> = []
  const subagentMentions: Array<{ targetId: string; label: string }> = []
  for (const segment of parseSelectFileText(text)) {
    if (segment.type !== 'agent') continue
    if (segment.targetKind === 'acp') {
      if (!acpSeen.has(segment.targetId)) {
        acpSeen.add(segment.targetId)
        acpMentions.push({ targetId: segment.targetId, label: segment.label })
      }
    } else if (!subagentSeen.has(segment.targetId)) {
      subagentSeen.add(segment.targetId)
      subagentMentions.push({ targetId: segment.targetId, label: segment.label })
    }
  }
  return { acpMentions, subagentMentions }
}

export function resolveAgentMentionDispatch(
  text: string,
  conversationMode?: 'chat' | 'plan' | 'execute' | 'code' | 'acp'
): {
  blockedReason: 'chat-readonly' | 'plan-acp-forbidden' | null
  dispatchInstructions: string | null
  acpMentions: Array<{ targetId: string; label: string }>
  subagentMentions: Array<{ targetId: string; label: string }>
} {
  const { acpMentions, subagentMentions } = extractAgentMentions(text)
  if (acpMentions.length === 0 && subagentMentions.length === 0) {
    return { blockedReason: null, dispatchInstructions: null, acpMentions, subagentMentions }
  }
  if (conversationMode === 'chat') {
    return {
      blockedReason: 'chat-readonly',
      dispatchInstructions: null,
      acpMentions,
      subagentMentions
    }
  }
  if (conversationMode === 'plan' && acpMentions.length > 0) {
    return {
      blockedReason: 'plan-acp-forbidden',
      dispatchInstructions: null,
      acpMentions,
      subagentMentions
    }
  }
  const lines: string[] = []
  if (acpMentions.length > 0) {
    const list = acpMentions.map((m) => `${m.targetId} (${m.label})`).join(', ')
    lines.push(
      `[Explicit Agent Dispatch] The user explicitly mentioned external ACP agent(s): ${list}. Delegate the relevant task via the Task tool with external_agent_id="${acpMentions[0].targetId}"${acpMentions.length > 1 ? ' (or the corresponding target id for each mentioned agent)' : ''}.`
    )
  }
  if (subagentMentions.length > 0) {
    const list = subagentMentions.map((m) => `${m.targetId} (${m.label})`).join(', ')
    const planHint =
      conversationMode === 'plan'
        ? ' Keep the delegation strictly read-only for investigation.'
        : ''
    lines.push(
      `[Explicit Agent Dispatch] The user explicitly mentioned internal sub-agent(s): ${list}. Delegate the relevant task via the Task tool with subagent_type="${subagentMentions[0].targetId}"${subagentMentions.length > 1 ? ' (or the corresponding subagent_type for each mentioned agent)' : ''}.${planHint}`
    )
  }
  return {
    blockedReason: null,
    dispatchInstructions: lines.join('\n'),
    acpMentions,
    subagentMentions
  }
}

export function parseSelectFileText(text: string): SelectFileTextSegment[] {
  if (!text) return []

  const segments: SelectFileTextSegment[] = []
  let lastIndex = 0

  for (const range of collectSelectFileRanges(text)) {
    if (range.start > lastIndex) {
      const plainText = text.slice(lastIndex, range.start)
      if (plainText) {
        segments.push({ type: 'text', text: plainText, raw: plainText })
      }
    }

    if (range.syntax === 'plugin' && range.pluginId && range.label && range.prompt) {
      segments.push({
        type: 'plugin',
        text: range.label,
        raw: range.raw,
        pluginId: range.pluginId,
        label: range.label,
        prompt: range.prompt
      })
    } else if (range.syntax === 'agent' && range.targetKind && range.targetId && range.label) {
      segments.push({
        type: 'agent',
        text: `@${range.label}`,
        raw: range.raw,
        targetKind: range.targetKind,
        targetId: range.targetId,
        label: range.label
      })
    } else {
      segments.push({
        type: 'file',
        text: range.text,
        raw: range.raw
      })
    }

    lastIndex = range.end
  }

  if (lastIndex < text.length) {
    const plainText = text.slice(lastIndex)
    if (plainText) {
      segments.push({ type: 'text', text: plainText, raw: plainText })
    }
  }

  return segments
}

export function getSelectFileTagRanges(text: string): SelectFileTagRange[] {
  return collectSelectFileRanges(text)
}

export function hasSelectFileTag(text: string): boolean {
  return (
    SELECT_FILE_TAG_TEST_RE.test(text) ||
    SELECT_FILE_TOKEN_TEST_RE.test(text) ||
    SELECT_PLUGIN_TAG_TEST_RE.test(text) ||
    SELECT_AGENT_TAG_TEST_RE.test(text)
  )
}

export function selectFileTextToPlainText(text: string): string {
  const segments = parseSelectFileText(text)
  if (segments.length === 0) return text
  return segments.map((segment) => segment.text).join('')
}

export function normalizeSelectFileText(text: string): string {
  if (!text) return ''
  const segments = parseSelectFileText(text)
  if (segments.length === 0) return text
  return segments
    .map((segment) => {
      if (segment.type === 'file') return createSelectFileToken(segment.text)
      return segment.raw
    })
    .join('')
}

export function serializeSelectFileText(text: string): string {
  if (!text) return ''
  const segments = parseSelectFileText(text)
  if (segments.length === 0) return text
  return segments
    .map((segment) => {
      if (segment.type === 'file') return createSelectFileTag(segment.text)
      if (segment.type === 'plugin') return createSelectPluginTag(segment)
      if (segment.type === 'agent') return createSelectAgentTag(segment)
      return segment.raw
    })
    .join('')
}

export function findSelectFileTagAt(text: string, cursor: number): SelectFileTagRange | null {
  const safeCursor = Math.max(0, Math.min(cursor, text.length))
  for (const range of collectSelectFileRanges(text)) {
    if (safeCursor > range.start && safeCursor < range.end) {
      return range
    }
  }
  return null
}

export function getSelectFileMentionQuery(
  text: string,
  cursor: number
): SelectFileMentionQuery | null {
  const safeCursor = Math.max(0, Math.min(cursor, text.length))
  if (findSelectFileTagAt(text, safeCursor)) return null

  let mentionStart = -1

  for (let index = safeCursor - 1; index >= 0; index -= 1) {
    const char = text[index]
    if (/\s/.test(char)) break
    if (char === '}' || char === '<' || char === '>') return null
    if (char === '@') {
      if (text[index + 1] === '{') return null
      mentionStart = index
      break
    }
  }

  if (mentionStart < 0) return null

  const prefixChar = mentionStart > 0 ? text[mentionStart - 1] : ''
  if (prefixChar && /[A-Za-z0-9_./\\-]/.test(prefixChar)) {
    return null
  }

  return {
    start: mentionStart,
    end: safeCursor,
    query: text.slice(mentionStart + 1, safeCursor)
  }
}
