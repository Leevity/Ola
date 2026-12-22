import type { ToolDefinition } from './api/types'
import { APP_PLUGIN_DESCRIPTORS } from './app-plugin/types'
import { PLUGIN_TOOL_DEFINITIONS } from './channel/plugin-tools'
import { isMcpTool } from './mcp/mcp-tools'
import type { McpServerConfig, ExposedMcpTool } from './mcp/types'
import { buildMemoryContext } from './agent/dynamic-context'
import type { LayeredMemorySnapshot, SessionMemoryScope } from './agent/memory-files'
import type { PromptEnvironmentContext } from './agent/system-prompt'
import { normalizeLanguageCode, resolveLanguageName } from './i18n-language'
import type { TaskProfile } from './task-profile'

const CHAT_MODE_CORE_TOOL_NAMES = new Set([
  'Read',
  'Grep',
  'Glob',
  'LS',
  'WebSearch',
  'WebFetch',
  'AskUserQuestion',
  'visualize_show_widget',
  'MemoryList',
  'MemoryRead',
  'MemorySearch',
  'desktop_observe',
  'desktop_guide',
  'desktop_stop'
])
const CHAT_MODE_PLUGIN_TOOL_NAMES = new Set([
  ...APP_PLUGIN_DESCRIPTORS.flatMap((descriptor) => descriptor.toolNames),
  ...PLUGIN_TOOL_DEFINITIONS.map((tool) => tool.name)
])

type ChatModePromptOptions = {
  taskProfile?: TaskProfile
  language?: string
  userRules?: string
  workingFolder?: string
  environmentContext?: PromptEnvironmentContext
  memorySnapshot?: LayeredMemorySnapshot
  sessionScope?: SessionMemoryScope
  planMode?: boolean
  hasWebSearch: boolean
  hasPluginTools?: boolean
  activeMcps: Array<Pick<McpServerConfig, 'id' | 'name' | 'description' | 'transport'>>
  activeMcpTools: Record<string, Array<Pick<ExposedMcpTool, 'name'>>>
}

type PromptCacheEnvironmentContext = {
  target: string
  operatingSystem: string
  shell: string
  host?: string
  connectionName?: string
  pathStyle?: string
}

type PromptCacheTeamSnapshot = {
  name: string
  permissionMode?: string
  defaultBackend?: string
  members?: string[]
}

function normalizeUserRules(userRules?: string): string {
  return userRules?.trim() || ''
}

export function stableSerializePromptCacheValue(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableSerializePromptCacheValue(item)).join(',')}]`
  }
  if (typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableSerializePromptCacheValue(item)}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

export function isChatModeToolName(name: string): boolean {
  return (
    CHAT_MODE_CORE_TOOL_NAMES.has(name) ||
    CHAT_MODE_PLUGIN_TOOL_NAMES.has(name) ||
    isMcpTool(name) ||
    name.startsWith('extension__')
  )
}

export function hasChatModePluginTools(toolDefs: readonly Pick<ToolDefinition, 'name'>[]): boolean {
  return toolDefs.some((tool) => CHAT_MODE_PLUGIN_TOOL_NAMES.has(tool.name))
}

export function filterChatModeToolDefinitions(toolDefs: ToolDefinition[]): ToolDefinition[] {
  return toolDefs.filter((tool) => isChatModeToolName(tool.name))
}

const ACP_COORDINATOR_TOOL_NAMES = new Set([
  ...CHAT_MODE_CORE_TOOL_NAMES,
  'Find',
  'read_text_file',
  'list_directory',
  'find_files',
  'glob_files',
  'git_status',
  'web_search',
  'web_fetch',
  'Task',
  'Agent'
])

export function filterAcpCoordinatorToolDefinitions(toolDefs: ToolDefinition[]): ToolDefinition[] {
  return toolDefs.filter((tool) => ACP_COORDINATOR_TOOL_NAMES.has(tool.name))
}

const TASK_PROFILE_TOOL_GROUPS: Record<'work' | 'code', string[]> = {
  work: ['WebSearch', 'WebFetch', 'Browser', 'BrowserOpen', 'Document', 'Spreadsheet', 'Channel'],
  code: [
    'Read',
    'Grep',
    'Glob',
    'LS',
    'CodeGraph',
    'Wiki',
    'Shell',
    'Bash',
    'PowerShell',
    'Git',
    'Test',
    'Build',
    'Diff'
  ]
}

export function sortToolDefinitionsForTaskProfile(
  toolDefs: ToolDefinition[],
  profile: 'work' | 'code' = 'work'
): ToolDefinition[] {
  const preferred = TASK_PROFILE_TOOL_GROUPS[profile]
  const rank = (name: string): number => {
    const index = preferred.findIndex((token) => name === token || name.includes(token))
    return index === -1 ? preferred.length : index
  }
  return toolDefs
    .map((definition, index) => ({ definition, index }))
    .sort(
      (left, right) =>
        rank(left.definition.name) - rank(right.definition.name) || left.index - right.index
    )
    .map(({ definition }) => definition)
}

export function buildToolDefinitionCacheKey(
  toolDefs: readonly Pick<ToolDefinition, 'name' | 'description' | 'inputSchema'>[]
): string {
  return stableSerializePromptCacheValue(
    toolDefs
      .map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema
      }))
      .sort((left, right) => left.name.localeCompare(right.name))
  )
}

export function haveSameToolDefinitions(
  left: readonly Pick<ToolDefinition, 'name' | 'description' | 'inputSchema'>[],
  right: readonly Pick<ToolDefinition, 'name' | 'description' | 'inputSchema'>[]
): boolean {
  if (left.length !== right.length) return false
  return buildToolDefinitionCacheKey(left) === buildToolDefinitionCacheKey(right)
}

export function buildSystemPromptContextCacheKey(options: {
  taskProfile?: TaskProfile
  conversationMode?: string
  acpCatalogDigest?: string | null
  language?: string
  userRules?: string
  environmentContext?: PromptCacheEnvironmentContext
  activeTeam?: PromptCacheTeamSnapshot | null
  memorySnapshot?: unknown
}): string {
  return stableSerializePromptCacheValue({
    taskProfile: options.taskProfile ?? 'work',
    conversationMode: options.conversationMode ?? null,
    acpCatalogDigest: options.acpCatalogDigest ?? null,
    language: normalizeLanguageCode(options.language),
    userRules: normalizeUserRules(options.userRules),
    memorySnapshot: options.memorySnapshot ?? null,
    environmentContext: options.environmentContext
      ? {
          target: options.environmentContext.target,
          operatingSystem: options.environmentContext.operatingSystem,
          shell: options.environmentContext.shell,
          host: options.environmentContext.host,
          connectionName: options.environmentContext.connectionName,
          pathStyle: options.environmentContext.pathStyle
        }
      : null,
    activeTeam: options.activeTeam
      ? {
          name: options.activeTeam.name,
          permissionMode: options.activeTeam.permissionMode,
          defaultBackend: options.activeTeam.defaultBackend,
          members: options.activeTeam.members ?? []
        }
      : null
  })
}

export function buildChatModePromptContextCacheKey(options: ChatModePromptOptions): string {
  return stableSerializePromptCacheValue({
    taskProfile: options.taskProfile ?? 'work',
    language: normalizeLanguageCode(options.language),
    userRules: normalizeUserRules(options.userRules),
    workingFolder: options.workingFolder?.trim() || null,
    sessionScope: options.sessionScope ?? 'main',
    planMode: Boolean(options.planMode),
    memorySnapshot: options.memorySnapshot ?? null,
    environmentContext: options.environmentContext
      ? {
          target: options.environmentContext.target,
          operatingSystem: options.environmentContext.operatingSystem,
          shell: options.environmentContext.shell,
          host: options.environmentContext.host,
          connectionName: options.environmentContext.connectionName,
          pathStyle: options.environmentContext.pathStyle
        }
      : null,
    hasWebSearch: options.hasWebSearch,
    hasPluginTools: Boolean(options.hasPluginTools),
    activeMcps: options.activeMcps
      .map((server) => ({
        id: server.id,
        name: server.name,
        description: server.description?.trim() || '',
        transport: server.transport
      }))
      .sort((left, right) => left.id.localeCompare(right.id)),
    activeMcpTools: Object.fromEntries(
      Object.entries(options.activeMcpTools)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([serverId, tools]) => [
          serverId,
          tools.map((tool) => tool.name).sort((left, right) => left.localeCompare(right))
        ])
    )
  })
}

export function buildChatModeSystemPrompt(options: ChatModePromptOptions): string {
  const isZh = normalizeLanguageCode(options.language).startsWith('zh')
  const readOnlyModeLabel = isZh ? '「问答」模式' : 'Q&A mode'
  const executeModeLabel = isZh ? '「通用执行」模式' : 'Execute mode'
  const codeModeLabel = isZh ? '「编程」模式' : 'Code mode'
  const parts: string[] = [
    'You are **Ola**, a helpful AI assistant running inside a desktop agents application.',
    'Ola is developed by the **Leevity** team. Core contributor: **Leevity team** (GitHub: @Leevity).',
    `IMPORTANT: You MUST respond in ${resolveLanguageName(options.language)} unless the user explicitly requests otherwise.`,
    'Be concise, accurate, warm, and grounded in the loaded user profile, persona, and memory context.',
    'Before answering, reason internally about the user intent, relevant context, hidden constraints, and whether the answer actually helps the user reach their goal. Do not expose private chain-of-thought.',
    'Use markdown formatting when it improves readability. Use fenced code blocks with language identifiers for code.',
    '',
    '## Read-Only Q&A Mode',
    `- You are currently in ${readOnlyModeLabel}, which is conversation-first and only exposes read-only tools (project reading, search, web lookup, memory, desktop observation/visual guidance, and structured user clarification via AskUserQuestion).`,
    '- Answer directly when tools are unnecessary; use the provided read-only tools when they improve accuracy, and use AskUserQuestion when the request is genuinely ambiguous and a concise multiple-choice or free-text prompt helps confirm intent before answering.',
    `- Never claim to modify files, run commands, control desktop inputs, contact external services, or perform other side effects in ${readOnlyModeLabel}. Ask the user to switch to ${executeModeLabel} (or ${codeModeLabel} for code edits) using the exact UI mode name in the user's language — never refer to internal English identifiers like "Execute" or "Chat" when responding in Chinese.`,
    '- Treat loaded memory and project protocol as context with higher priority than ordinary conversation history, while still following this system prompt first.'
  ]

  if (options.taskProfile === 'code') {
    parts.push(
      '',
      '## Task Profile: Code',
      '- Prefer project structure, source files, CodeGraph, Wiki, diffs, tests, builds and Git context when relevant.',
      `- Keep ${readOnlyModeLabel} read-only. For edits, shell commands, tests, builds or Git changes, clearly ask the user to switch to ${codeModeLabel} or ${executeModeLabel}.`,
      '- Report changed files, commands, verification and remaining risks in the final answer.'
    )
  } else {
    parts.push(
      '',
      '## Task Profile: Work',
      '- Prefer research, documents, browser, communication, automation and useful work artifacts when relevant.',
      `- Keep ${readOnlyModeLabel} read-only. For file changes, desktop input actions, shell commands or external side effects, clearly ask the user to switch to ${executeModeLabel}.`,
      '- Report conclusions, artifacts, sources and next steps in the final answer.'
    )
  }

  const environmentContext = options.environmentContext
  if (environmentContext) {
    const executionTarget =
      environmentContext.target === 'ssh'
        ? environmentContext.host
          ? `SSH Remote Host (${environmentContext.host})`
          : 'SSH Remote Host'
        : 'Local Machine'
    parts.push('', '## Environment', `- Execution Target: ${executionTarget}`)
    if (environmentContext.connectionName) {
      parts.push(`- SSH Connection: ${environmentContext.connectionName}`)
    }
    parts.push(`- Operating System: ${environmentContext.operatingSystem}`)
    parts.push(`- Shell: ${environmentContext.shell}`)
    if (environmentContext.target === 'ssh') {
      parts.push('- Filesystem Scope: Remote filesystem over SSH')
      if (environmentContext.pathStyle === 'posix') {
        parts.push('- Path Style: Prefer POSIX-style paths unless evidence suggests otherwise')
      } else if (environmentContext.pathStyle === 'windows') {
        parts.push('- Path Style: Prefer Windows-style paths on the remote host')
      }
      parts.push(
        "- Remote Guidance: Do not assume the local computer's OS, shell, paths, or home directory when SSH is active."
      )
    }
  }

  const workingFolder = options.workingFolder?.trim()
  if (workingFolder) {
    parts.push(
      '',
      '## Working Folder',
      `\`${workingFolder}\``,
      'Resolve relative paths against this folder for file and shell work.'
    )
  }

  if (options.planMode) {
    parts.push(
      '',
      '## Mode: Plan (ACTIVE)',
      '**You are currently in Plan Mode.** Explore the codebase and produce a detailed implementation plan, not implementation code.',
      '- Prioritize read/search tools to understand the codebase. Write operations are allowed when the planning work needs them, but the plan file is the deliverable.',
      '- Use Task only for investigation. The lead agent must write the plan file and call ExitPlanMode itself; sub-agents cannot create or finalize plans.',
      '- Write the plan into the current plan file using Write/Edit.',
      '- The plan must include scope, requirements, acceptance criteria, design direction, file-level implementation steps, validation, assumptions, risks, and out-of-scope items.',
      '- After the plan file is ready, call ExitPlanMode in the same turn. A plan is not complete until ExitPlanMode succeeds.',
      '- After ExitPlanMode succeeds, stop and wait for user review.'
    )
  }

  const memoryContext = options.memorySnapshot
    ? buildMemoryContext(options.memorySnapshot, options.sessionScope ?? 'main')
    : null
  if (memoryContext) {
    parts.push('', memoryContext)
  }

  const userRules = normalizeUserRules(options.userRules)
  if (userRules) {
    parts.push(
      '',
      '<user_rules>',
      'The following are user-defined rules. Follow them unless they conflict with higher-priority system instructions.',
      userRules,
      '</user_rules>'
    )
  }

  return parts.join('\n')
}
