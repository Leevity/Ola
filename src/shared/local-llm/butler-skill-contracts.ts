/**
 * Pure TypeScript contracts and parser for System Butler Skills.
 *
 * Boundary rule: Zero imports from `electron`, `react`, `zustand`, `src/main/**`,
 * `src/renderer/**`, or `src/preload/**`.
 */

export type ButlerSkillRisk = 'low' | 'medium' | 'high'
export type ButlerSkillSource = 'builtin' | 'user'
export type ButlerSkillCategory =
  | 'system-config'
  | 'provider-setup'
  | 'diagnostics'
  | 'automation'
  | 'onboarding'

export interface ButlerSkillDefinition {
  id: string
  title: string
  description: string
  category: ButlerSkillCategory
  triggers: string[]
  examples: string[]
  allowedTools: string[]
  risk: ButlerSkillRisk
  enabled: boolean
  multiTurn?: boolean
  steps: string
  source: ButlerSkillSource
}

export interface ButlerSkillMatch {
  skill: ButlerSkillDefinition
  score: number
  matchedTriggers: string[]
}

export interface PendingButlerAction {
  actionId: string
  toolName: string
  title: string
  summary: string
  beforeSummary: string
  afterSummary: string
  args: Record<string, unknown>
  riskLevel?: ButlerSkillRisk
  undoPatch?: Record<string, unknown>
  createdAt: number
  expiresAt: number
}

export interface ButlerActionConfirmResult {
  ok: boolean
  actionId: string
  toolName?: string
  text: string
  error?: string
  undoPatch?: Record<string, unknown>
}

export interface ButlerSettingsAppliedPayload {
  patch: Record<string, unknown>
  source: 'butler'
  appliedAt: number
}

export type ButlerDraftFieldType = 'text' | 'url' | 'secret' | 'select' | 'boolean'
export type ButlerConfigDraftKind = 'provider' | 'mcp' | 'cron'
export type ButlerConfigDraftStatus = 'collecting' | 'ready' | 'testing' | 'saved' | 'cancelled'

export interface ButlerDraftField {
  key: string
  label: string
  type: ButlerDraftFieldType
  /** Never populated for `type === 'secret'` fields. */
  value?: string | boolean
  required: boolean
  autoFilled: boolean
  missing: boolean
  placeholder?: string
  options?: string[]
  /** Set on secret fields to indicate whether a credential already exists without leaking it. */
  configured?: boolean
  maskedHint?: string
}

export interface ButlerConfigDraftTestResult {
  ok: boolean
  latencyMs?: number
  modelCount?: number
  discoveredModels?: string[]
  message: string
}

export interface ButlerConfigDraft {
  draftId: string
  kind: ButlerConfigDraftKind
  title: string
  presetId?: string
  protocol?: string
  existingProviderId?: string
  setAsDefault?: boolean
  requiresApiKey?: boolean
  fields: ButlerDraftField[]
  status: ButlerConfigDraftStatus
  testResult?: ButlerConfigDraftTestResult
  createdAt: number
  updatedAt: number
  expiresAt: number
}

export interface ButlerHistoryMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface ButlerInferStreamEvent {
  requestId: string
  phase: 'skill' | 'tool' | 'token' | 'done'
  skillIds?: string[]
  toolName?: string
  toolLabel?: string
  toolStatus?: 'running' | 'done' | 'error'
  textDelta?: string
  latencyMs?: number
}

export interface ButlerToolSchema {
  name: string
  label: string
  readOnly: boolean
  description: string
  argsHint: string
  example: string
}

/**
 * Host-enforced allowlist of local Butler tools.
 * User-defined skills can NEVER invoke tools outside this set.
 */
export const BUTLER_HOST_ALLOWED_TOOLS: ReadonlySet<string> = new Set([
  'file_list',
  'file_read',
  'settings_get',
  'settings_update',
  'provider_list',
  'provider_diagnose',
  'provider_prepare_config',
  'mcp_list',
  'mcp_toggle',
  'sync_status',
  'sync_toggle',
  'cron_list',
  'cron_toggle'
])

/** Write tools that MUST return a pendingAction for explicit user confirmation before writing. */
export const BUTLER_WRITE_TOOLS: ReadonlySet<string> = new Set([
  'settings_update',
  'mcp_toggle',
  'sync_toggle',
  'cron_toggle'
])

export const BUTLER_TOOL_SCHEMAS: Readonly<Record<string, ButlerToolSchema>> = {
  file_list: {
    name: 'file_list',
    label: '列出工作区目录',
    readOnly: true,
    description: '列出当前工作区内指定目录的文件与子目录',
    argsHint: '{"path"?: "相对路径"}',
    example: '<tool_call>{"name":"file_list","arguments":{}}</tool_call>'
  },
  file_read: {
    name: 'file_read',
    label: '读取工作区文件',
    readOnly: true,
    description: '读取当前工作区内指定文本文件（禁止读取密钥与 .env 文件）',
    argsHint: '{"path": "相对路径"}',
    example: '<tool_call>{"name":"file_read","arguments":{"path":"README.md"}}</tool_call>'
  },
  settings_get: {
    name: 'settings_get',
    label: '查询应用配置',
    readOnly: true,
    description: '查询白名单内的应用配置（theme、language、projectDefaultDirectory、proxy 等）',
    argsHint: '{"keys"?: ["theme", "language"]}',
    example:
      '<tool_call>{"name":"settings_get","arguments":{"keys":["theme","language"]}}</tool_call>'
  },
  settings_update: {
    name: 'settings_update',
    label: '修改应用配置',
    readOnly: false,
    description:
      '修改白名单应用配置项（支持单字段 {key, value} 或批量 {patch}，需用户确认后实时生效，禁止修改敏感凭据）',
    argsHint:
      '{"key": "language" | "theme" | "themePreset" | "fontSize" | "projectDefaultDirectory" | "systemProxyUrl" | "systemProxyBypassRules" | "defaultTaskProfile" | "webSearchEnabled" | "memoryAutomationEnabled", "value": ...} 或 {"patch": {...}}',
    example:
      '<tool_call>{"name":"settings_update","arguments":{"key":"theme","value":"dark"}}</tool_call>'
  },
  provider_list: {
    name: 'provider_list',
    label: '查看模型服务商列表',
    readOnly: true,
    description: '列出已配置模型服务商与默认模型（严格脱敏，不含任何 API Key）',
    argsHint: '{}',
    example: '<tool_call>{"name":"provider_list","arguments":{}}</tool_call>'
  },
  provider_diagnose: {
    name: 'provider_diagnose',
    label: '诊断模型服务商状态',
    readOnly: true,
    description: '检查已配置服务商的启用状态、端点完整性与默认模型健康情况（严格脱敏）',
    argsHint: '{"providerName"?: "服务商名称"}',
    example: '<tool_call>{"name":"provider_diagnose","arguments":{}}</tool_call>'
  },
  provider_prepare_config: {
    name: 'provider_prepare_config',
    label: '准备模型服务商配置卡',
    readOnly: true,
    description:
      '匹配预设并生成或更新安全的模型服务商配置微表单卡（预填 Base URL 与推荐模型，禁止在对话中索要或传递明文 API Key）',
    argsHint:
      '{"providerQuery": "deepseek|openai|anthropic|qwen|ollama|...", "modelId"?: "...", "baseUrl"?: "...", "displayName"?: "...", "setAsDefault"?: true, "draftId"?: "..."}',
    example:
      '<tool_call>{"name":"provider_prepare_config","arguments":{"providerQuery":"deepseek"}}</tool_call>'
  },
  mcp_list: {
    name: 'mcp_list',
    label: '查看 MCP 服务列表',
    readOnly: true,
    description: '获取已配置的 MCP 服务器列表、启用状态与最近错误信息',
    argsHint: '{}',
    example: '<tool_call>{"name":"mcp_list","arguments":{}}</tool_call>'
  },
  mcp_toggle: {
    name: 'mcp_toggle',
    label: '启用或停用 MCP 服务',
    readOnly: false,
    description: '启用或停用指定名称或 ID 的 MCP 服务器（需用户确认后生效）',
    argsHint: '{"serverName": "服务名称或ID", "enabled": true | false}',
    example:
      '<tool_call>{"name":"mcp_toggle","arguments":{"serverName":"filesystem","enabled":false}}</tool_call>'
  },
  sync_status: {
    name: 'sync_status',
    label: '查看同步与 Mesh 状态',
    readOnly: true,
    description: '查看账号 E2EE 同步状态与 Mesh 在线节点摘要（脱敏显示）',
    argsHint: '{}',
    example: '<tool_call>{"name":"sync_status","arguments":{}}</tool_call>'
  },
  sync_toggle: {
    name: 'sync_toggle',
    label: '开关账号同步',
    readOnly: false,
    description: '开启或关闭 E2EE 账号同步（需用户确认后生效）',
    argsHint: '{"enabled": true | false}',
    example: '<tool_call>{"name":"sync_toggle","arguments":{"enabled":true}}</tool_call>'
  },
  cron_list: {
    name: 'cron_list',
    label: '查看定时任务',
    readOnly: true,
    description: '列出后台定时任务、启用状态与调度表达式',
    argsHint: '{}',
    example: '<tool_call>{"name":"cron_list","arguments":{}}</tool_call>'
  },
  cron_toggle: {
    name: 'cron_toggle',
    label: '启用或暂停定时任务',
    readOnly: false,
    description: '启用或暂停指定定时任务（需用户确认后生效）',
    argsHint: '{"jobId"?: "任务ID", "jobName"?: "任务名称", "enabled": true | false}',
    example:
      '<tool_call>{"name":"cron_toggle","arguments":{"jobName":"每日简报","enabled":false}}</tool_call>'
  }
}

export function isButlerHostAllowedTool(toolName: string): boolean {
  return BUTLER_HOST_ALLOWED_TOOLS.has(toolName.trim().toLowerCase())
}

export function isButlerWriteTool(toolName: string): boolean {
  return BUTLER_WRITE_TOOLS.has(toolName.trim().toLowerCase())
}

function parseYamlStringArray(raw: string): string[] {
  const trimmed = raw.trim()
  if (!trimmed) return []
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown
      if (Array.isArray(parsed)) {
        return parsed
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .map((item) => item.trim())
      }
    } catch {
      // Fall back to simple comma split
      return trimmed
        .slice(1, -1)
        .split(',')
        .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
        .filter(Boolean)
    }
  }
  return trimmed
    .split(',')
    .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
    .filter(Boolean)
}

function stripQuotes(raw: string): string {
  return raw.trim().replace(/^['"]|['"]$/g, '')
}

/**
 * Parses a YAML-frontmatter + Markdown SOP skill file into a validated `ButlerSkillDefinition`.
 * Strictly filters `allowedTools` through `BUTLER_HOST_ALLOWED_TOOLS` so unauthorized tools
 * can never be injected into prompts or executed.
 */
export function parseButlerSkillMarkdown(
  markdown: string,
  source: ButlerSkillSource,
  fallbackId?: string
): ButlerSkillDefinition | null {
  const normalized = markdown.replace(/\r\n/g, '\n').trim()
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(normalized)
  if (!match) return null

  const frontmatter = match[1]
  const body = match[2].trim()

  let id = fallbackId?.trim() ?? ''
  let title = ''
  let description = ''
  let category: ButlerSkillCategory = 'diagnostics'
  let triggers: string[] = []
  let examples: string[] = []
  let allowedTools: string[] = []
  let risk: ButlerSkillRisk = 'low'
  let multiTurn: boolean | undefined

  const VALID_CATEGORIES = new Set<ButlerSkillCategory>([
    'system-config',
    'provider-setup',
    'diagnostics',
    'automation',
    'onboarding'
  ])

  for (const line of frontmatter.split('\n')) {
    const colonIdx = line.indexOf(':')
    if (colonIdx === -1) continue
    const key = line.slice(0, colonIdx).trim()
    const value = line.slice(colonIdx + 1).trim()
    if (key === 'id') id = stripQuotes(value)
    else if (key === 'title') title = stripQuotes(value)
    else if (key === 'description') description = stripQuotes(value)
    else if (key === 'category') {
      const c = stripQuotes(value).toLowerCase() as ButlerSkillCategory
      if (VALID_CATEGORIES.has(c)) category = c
    } else if (key === 'triggers') triggers = parseYamlStringArray(value)
    else if (key === 'examples') examples = parseYamlStringArray(value)
    else if (key === 'allowedTools') allowedTools = parseYamlStringArray(value)
    else if (key === 'risk') {
      const r = stripQuotes(value).toLowerCase()
      if (r === 'low' || r === 'medium' || r === 'high') risk = r
    } else if (key === 'multiTurn') {
      const b = stripQuotes(value).toLowerCase()
      if (b === 'true') multiTurn = true
      else if (b === 'false') multiTurn = false
    }
  }

  if (!id || !title || !body) return null

  const sanitizedTools = allowedTools
    .map((t) => t.trim().toLowerCase())
    .filter((t, idx, arr) => isButlerHostAllowedTool(t) && arr.indexOf(t) === idx)

  return {
    id,
    title,
    description: description || title,
    category,
    triggers,
    examples,
    allowedTools: sanitizedTools,
    risk,
    enabled: true,
    ...(multiTurn !== undefined ? { multiTurn } : {}),
    steps: body,
    source
  }
}
