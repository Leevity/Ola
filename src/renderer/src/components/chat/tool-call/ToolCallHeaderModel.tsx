import * as React from 'react'
import {
  FileCode,
  Search,
  FolderTree,
  SquareTerminal,
  Trash2,
  ListTodo,
  CalendarClock,
  Bell,
  Globe2,
  MousePointerClick,
  Keyboard,
  ScrollText,
  Camera,
  Monitor,
  Box,
  Database,
  Target,
  LogIn,
  LogOut,
  HelpCircle,
  Code2,
  FileText
} from 'lucide-react'
import type { ToolCallStatus } from '@renderer/lib/agent/types'
import type { ToolResultContent } from '@renderer/lib/api/types'
import { useChatStore } from '@renderer/stores/chat-store'
import type { CompactToolHeaderBadge, CompactToolHeaderModel } from '../CompactToolCallHeader'
import { SearchStateBadge } from './ToolCallOutputRenderers'
import {
  COMMAND_TOOL_NAMES,
  bashOutputStats,
  compactWhitespace,
  fileToolPath,
  firstStringInput,
  getReadOutputLineCount,
  getSearchVisualState,
  getSkillNameFromInput,
  getStringInput,
  hasImageBlocks,
  parseGlobOutput,
  parseGrepOutput,
  parseLsEntries,
  pathParent
} from './tool-call-formatters'

function compactPath(value: string, depth = 2): string {
  const activeWorkingFolder = (() => {
    const state = useChatStore.getState()
    const active = state.activeSessionId
      ? state.sessions.find((session) => session.id === state.activeSessionId)
      : null
    return active?.workingFolder?.trim() || ''
  })()
  if (activeWorkingFolder) {
    const normalizedRoot = activeWorkingFolder.replaceAll('\\', '/').replace(/\/+$/, '')
    const normalizedValue = value.replaceAll('\\', '/')
    if (
      normalizedRoot &&
      normalizedValue.toLowerCase().startsWith(`${normalizedRoot.toLowerCase()}/`)
    ) {
      const relative = normalizedValue.slice(normalizedRoot.length + 1)
      if (relative) return relative
    }
  }
  const parts = value.split(/[\\/]/).filter(Boolean)
  if (parts.length === 0) return value
  return parts.slice(-depth).join('/')
}

function pathFileName(value: string): string {
  return compactPath(value, 1)
}

export function ToolStatusDot({
  status
}: {
  status: ToolCallStatus | 'completed'
}): React.JSX.Element {
  switch (status) {
    case 'completed':
      return (
        <span className="relative flex size-3.5 shrink-0 items-center justify-center">
          <span className="size-2.5 rounded-full bg-muted-foreground/45" />
        </span>
      )
    case 'running':
      return (
        <span className="relative flex size-3.5 shrink-0 items-center justify-center">
          <span className="absolute size-2.5 rounded-full bg-foreground/20 animate-ping" />
          <span className="size-2.5 rounded-full bg-foreground/70" />
        </span>
      )
    case 'error':
      return (
        <span className="relative flex size-3.5 shrink-0 items-center justify-center">
          <span className="size-2.5 rounded-full bg-destructive" />
        </span>
      )
    case 'pending_approval':
      return (
        <span className="relative flex size-3.5 shrink-0 items-center justify-center">
          <span className="absolute size-2.5 rounded-full bg-amber-500/25 animate-ping" />
          <span className="size-2.5 rounded-full bg-amber-500/70" />
        </span>
      )
    case 'streaming':
      return (
        <span className="relative flex size-3.5 shrink-0 items-center justify-center">
          <span className="absolute size-2.5 rounded-full bg-foreground/15 animate-ping" />
          <span className="size-2.5 rounded-full bg-muted-foreground/70" />
        </span>
      )
    default:
      return (
        <span className="relative flex size-3.5 shrink-0 items-center justify-center">
          <span className="size-2.5 rounded-full border border-muted-foreground/30" />
        </span>
      )
  }
}

export function compactStatusLabel(
  status: ToolCallStatus | 'completed',
  t: (key: string, options?: Record<string, unknown>) => string
): string | null {
  if (status === 'streaming') return t('toolCall.receivingArgs')
  if (status === 'running') return t('toolCall.executing')
  if (status === 'pending_approval') return t('permission.title')
  if (status === 'error') return t('error.label')
  return null
}

function lineRangeBadge(
  input: Record<string, unknown>,
  t: (key: string, options?: Record<string, unknown>) => string
): string | null {
  const rawOffset = input.offset
  const rawLimit = input.limit
  const offset = typeof rawOffset === 'number' && Number.isFinite(rawOffset) ? rawOffset : null
  const limit = typeof rawLimit === 'number' && Number.isFinite(rawLimit) ? rawLimit : null
  if (offset === null) return null
  if (limit === null || limit <= 0) return t('toolCall.lineRangeFrom', { start: offset })
  return t('toolCall.lineRange', { start: offset, end: offset + limit - 1 })
}

function searchScopeText(
  input: Record<string, unknown>,
  t: (key: string, options?: Record<string, unknown>) => string
): string {
  const path = getStringInput(input, ['path'])
  const include = getStringInput(input, ['include'])
  const exclude = getStringInput(input, ['exclude'])
  return [
    path ? t('toolCall.searchInPath', { path: compactPath(path, 3) }) : null,
    include ? t('toolCall.includeGlob', { include }) : null,
    exclude ? t('toolCall.excludeGlob', { exclude }) : null
  ]
    .filter((item): item is string => !!item)
    .join(' · ')
}

function compactToolPathSummary(value: string): {
  primary: string
  secondary?: string
} {
  return {
    primary: pathFileName(value),
    secondary: value ? pathParent(value) || compactPath(value, 2) : undefined
  }
}

function genericCompactToolHeaderModel({
  icon,
  primary,
  secondary,
  displayName
}: {
  icon: React.ReactNode
  primary?: string
  secondary?: string
  displayName: string
}): CompactToolHeaderModel {
  return {
    icon,
    primary: primary || displayName,
    secondary,
    badges: [],
    title: [primary, secondary].filter(Boolean).join('\n') || displayName
  }
}

function getBuiltinToolIcon(name: string): React.ReactNode {
  if (['Write', 'SavePlan'].includes(name)) return <FileCode className="size-3.5" />
  if (['Edit', 'NotebookEdit'].includes(name)) return <FileCode className="size-3.5" />
  if (name === 'Delete') return <Trash2 className="size-3.5" />
  if (name.startsWith('Task')) return <ListTodo className="size-3.5" />
  if (name.startsWith('Cron')) return <CalendarClock className="size-3.5" />
  if (name === 'Notify') return <Bell className="size-3.5" />
  if (name === 'AskUserQuestion') return <HelpCircle className="size-3.5" />
  if (name === 'visualize_show_widget') return <Code2 className="size-3.5" />
  if (name === 'WebSearch' || name === 'WebFetch' || name.startsWith('Browser')) {
    if (name === 'BrowserClick') return <MousePointerClick className="size-3.5" />
    if (name === 'BrowserType') return <Keyboard className="size-3.5" />
    if (name === 'BrowserScroll') return <ScrollText className="size-3.5" />
    if (name === 'BrowserScreenshot') return <Camera className="size-3.5" />
    if (name === 'BrowserSnapshot') return <Monitor className="size-3.5" />
    return <Globe2 className="size-3.5" />
  }
  if (name === 'Monitor') return <SquareTerminal className="size-3.5" />
  if (name === 'EnterPlanMode') return <LogIn className="size-3.5" />
  if (name === 'ExitPlanMode') return <LogOut className="size-3.5" />
  if (name === 'Skill') return <FileText className="size-3.5" />
  if (name.endsWith('goal')) return <Target className="size-3.5" />
  if (name.startsWith('Memory')) return <Database className="size-3.5" />
  return <Box className="size-3.5" />
}

export function buildCompactToolHeaderModel({
  name,
  input,
  output,
  outputText,
  displayName,
  summary,
  t
}: {
  name: string
  input: Record<string, unknown>
  output?: ToolResultContent
  outputText?: string
  displayName: string
  summary?: string | null
  t: (key: string, options?: Record<string, unknown>) => string
}): CompactToolHeaderModel {
  if (COMMAND_TOOL_NAMES.has(name)) {
    const command = compactWhitespace(getStringInput(input, ['command', 'command_preview']))
    const description = getStringInput(input, ['description'])
    const stats = bashOutputStats(outputText)
    const badges: CompactToolHeaderBadge[] = []
    if (stats.exitCode !== null)
      badges.push({ label: t('toolCall.exitCode', { code: stats.exitCode }) })
    if (stats.lines !== null) {
      badges.push({ label: t('toolCall.outputLineCount', { count: stats.lines }), tone: 'blue' })
    }
    const commandLines = typeof input.command_lines === 'number' ? input.command_lines : null
    if (commandLines !== null && stats.lines === null) {
      badges.push({ label: t('toolCall.lineCount', { count: commandLines }), tone: 'blue' })
    }
    return {
      icon: <SquareTerminal className="size-3.5" />,
      primary: command || summary || t('toolCall.receivingArgs'),
      secondary: description || undefined,
      badges,
      title: command || summary || displayName
    }
  }

  if (name === 'Read') {
    const filePath = getStringInput(input, ['file_path', 'path'])
    const lines = getReadOutputLineCount(outputText)
    const range = lineRangeBadge(input, t)
    const badges: CompactToolHeaderBadge[] = []
    if (lines !== null)
      badges.push({ label: t('toolCall.lineCount', { count: lines }), tone: 'blue' })
    if (range) badges.push({ label: range })
    if (hasImageBlocks(output)) badges.push({ label: t('toolCall.imageFile'), tone: 'blue' })
    return {
      icon: <FileCode className="size-3.5" />,
      primary: pathFileName(filePath) || summary || t('toolCall.receivingArgs'),
      secondary: filePath ? pathParent(filePath) || compactPath(filePath, 2) : undefined,
      badges,
      title: filePath || summary || displayName
    }
  }

  if (['Write', 'Edit', 'Delete', 'NotebookEdit', 'SavePlan'].includes(name)) {
    const targetPath = fileToolPath(input)
    const pathSummary = compactToolPathSummary(targetPath)
    const badges: CompactToolHeaderBadge[] = []
    const lineTotal =
      typeof input.content_lines === 'number'
        ? input.content_lines
        : typeof input.old_string_lines === 'number' || typeof input.new_string_lines === 'number'
          ? Math.max(
              typeof input.old_string_lines === 'number' ? input.old_string_lines : 0,
              typeof input.new_string_lines === 'number' ? input.new_string_lines : 0
            )
          : null
    const editCount = Array.isArray(input.edits) ? input.edits.length : null
    if (editCount !== null) badges.push({ label: t('toolCall.pathCount', { count: editCount }) })
    if (lineTotal !== null) {
      badges.push({ label: t('toolCall.lineCount', { count: lineTotal }), tone: 'blue' })
    }
    if (
      input.content_truncated === true ||
      input.old_string_truncated === true ||
      input.new_string_truncated === true
    ) {
      badges.push({ label: t('toolCall.preview'), tone: 'amber' })
    }
    return {
      icon: getBuiltinToolIcon(name),
      primary: pathSummary.primary || summary || displayName,
      secondary: pathSummary.secondary,
      badges,
      title: targetPath || summary || displayName
    }
  }

  if (name === 'Grep') {
    const pattern = getStringInput(input, ['pattern'])
    const parsed = outputText ? parseGrepOutput(outputText) : null
    const matchCount = parsed?.matches.length ?? null
    const fileCount = parsed ? new Set(parsed.matches.map((match) => match.file)).size : null
    const badges: CompactToolHeaderBadge[] = []
    if (matchCount !== null && fileCount !== null) {
      badges.push({
        label: t('toolCall.matchesInFiles', { matches: matchCount, files: fileCount }),
        tone: matchCount > 0 ? 'amber' : 'default'
      })
    }
    return {
      icon: <Search className="size-3.5" />,
      primary: pattern ? `/${pattern}/` : summary || t('toolCall.receivingArgs'),
      secondary: searchScopeText(input, t) || undefined,
      badges,
      statusBadge: parsed ? (
        <SearchStateBadge state={getSearchVisualState(parsed.meta, parsed.matches.length)} />
      ) : undefined,
      title: [pattern ? `/${pattern}/` : '', searchScopeText(input, t)].filter(Boolean).join('\n')
    }
  }

  if (name === 'Glob') {
    const pattern = getStringInput(input, ['pattern'])
    const path = getStringInput(input, ['path'])
    const parsed = outputText ? parseGlobOutput(outputText) : null
    const badges: CompactToolHeaderBadge[] = []
    if (parsed) {
      badges.push({
        label: t('toolCall.pathCount', { count: parsed.matches.length }),
        tone: parsed.matches.length > 0 ? 'green' : 'default'
      })
    }
    return {
      icon: <Search className="size-3.5" />,
      primary: pattern || summary || t('toolCall.receivingArgs'),
      secondary: path ? t('toolCall.searchInPath', { path: compactPath(path, 3) }) : undefined,
      badges,
      statusBadge: parsed ? (
        <SearchStateBadge state={getSearchVisualState(parsed.meta, parsed.matches.length)} />
      ) : undefined,
      title: [pattern, path].filter(Boolean).join('\n') || summary || displayName
    }
  }

  if (name === 'LS') {
    const path = getStringInput(input, ['path'])
    const parsed = parseLsEntries(outputText)
    const dirs = parsed?.filter((entry) => entry.type === 'directory').length ?? null
    const files = parsed?.filter((entry) => entry.type === 'file').length ?? null
    const badges: CompactToolHeaderBadge[] = []
    if (dirs !== null && files !== null) {
      badges.push({ label: t('toolCall.foldersAndFiles', { folders: dirs, files }) })
    }
    return {
      icon: <FolderTree className="size-3.5" />,
      primary: compactPath(path, 3) || summary || t('toolCall.receivingArgs'),
      secondary: path && compactPath(path, 3) !== path ? path : undefined,
      badges,
      title: path || summary || displayName
    }
  }

  if (name.startsWith('Task')) {
    const taskTitle = firstStringInput(input, ['title', 'subject', 'name', 'content'])
    const taskId = firstStringInput(input, ['taskId', 'task_id', 'id'])
    const taskStatus = firstStringInput(input, ['status', 'state'])
    return genericCompactToolHeaderModel({
      icon: getBuiltinToolIcon(name),
      primary: taskTitle || (taskId ? `#${taskId}` : summary || displayName),
      secondary: taskStatus || undefined,
      displayName
    })
  }

  if (name.startsWith('Cron')) {
    const cronName = firstStringInput(input, ['name', 'title', 'id', 'cronId'])
    const schedule = firstStringInput(input, ['expr', 'cron', 'schedule', 'rrule'])
    return genericCompactToolHeaderModel({
      icon: getBuiltinToolIcon(name),
      primary: cronName || summary || displayName,
      secondary: schedule || undefined,
      displayName
    })
  }

  if (name === 'AskUserQuestion') {
    const questions = Array.isArray(input.questions) ? input.questions.length : null
    return {
      icon: getBuiltinToolIcon(name),
      primary: summary || displayName,
      secondary: questions ? t('toolCall.pathCount', { count: questions }) : undefined,
      badges: [],
      title: summary || displayName
    }
  }

  if (name === 'Skill') {
    const skillName = getSkillNameFromInput(input)
    return {
      icon: getBuiltinToolIcon(name),
      primary: skillName || summary || displayName,
      badges: [],
      title: skillName || summary || displayName
    }
  }

  if (name === 'visualize_show_widget') {
    const title = firstStringInput(input, ['title', 'name'])
    const chars =
      typeof input.widget_code_chars === 'number'
        ? input.widget_code_chars
        : typeof input.widget_code === 'string'
          ? input.widget_code.length
          : null
    return {
      icon: getBuiltinToolIcon(name),
      primary: title || summary || displayName,
      badges:
        chars !== null ? [{ label: t('toolCall.charCount', { count: chars }), tone: 'blue' }] : [],
      title: title || summary || displayName
    }
  }

  if (name.startsWith('Browser') || name === 'WebFetch' || name === 'WebSearch') {
    const target = firstStringInput(input, ['url', 'query', 'selector', 'text'])
    return genericCompactToolHeaderModel({
      icon: getBuiltinToolIcon(name),
      primary: target || summary || displayName,
      displayName
    })
  }

  if (
    [
      'Notify',
      'Monitor',
      'EnterPlanMode',
      'ExitPlanMode',
      'get_goal',
      'create_goal',
      'update_goal',
      'MemoryList',
      'MemoryRead',
      'MemorySearch'
    ].includes(name)
  ) {
    const primary = firstStringInput(input, [
      'message',
      'objective',
      'query',
      'name',
      'uri',
      'path',
      'command',
      'reason'
    ])
    return genericCompactToolHeaderModel({
      icon: getBuiltinToolIcon(name),
      primary: primary || summary || displayName,
      displayName
    })
  }

  return {
    icon: getBuiltinToolIcon(name),
    primary: summary || displayName,
    badges: [],
    title: summary || displayName
  }
}

export function hasFocusedExpandedOutput(
  name: string,
  output: ToolResultContent | undefined,
  outputText: string | undefined
): boolean {
  if (!output) return false
  if (name === 'Read') return true
  return ['Grep', 'Glob', 'LS'].includes(name) && (outputText?.length ?? 0) > 0
}
