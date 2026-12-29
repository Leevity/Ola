/**
 * Executes safe, read-only System Butler tool routes returned by the local routing model.
 *
 * The local 0.5B router emits "<tool_call>{\"name\":...,\"arguments\":{...}}</tool_call>".
 * Previously that raw text was surfaced to the user. This module turns supported routes
 * (directory listing / file reading inside the current workspace) into readable results and
 * guarantees raw tool-call markup is never shown.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { IPC } from '../../shared/ipc/contract'
import type {
  ButlerConfigDraft,
  ButlerDraftField,
  ButlerSettingsAppliedPayload,
  ButlerSkillRisk,
  PendingButlerAction
} from '../../shared/local-llm/butler-skill-contracts'
import { redactBriefingSecrets } from '../../shared/local-llm/contracts'
import { matchProviderPreset } from '../../shared/local-llm/provider-presets-catalog'
import { ROUTER_TOOLS } from '../../shared/local-llm/router-contract'
import {
  ButlerActionConfirmStore,
  getButlerActionConfirmStore
} from './butler-action-confirm-store'
import { ButlerConfigDraftStore, getButlerConfigDraftStore } from './butler-config-draft-store'

const KNOWN_TOOLS = new Set(ROUTER_TOOLS.map((tool) => tool.function.name))
const MAX_LIST_ENTRIES = 200
const MAX_READ_BYTES = 16 * 1024

export const SETTINGS_WHITELIST: ReadonlySet<string> = new Set([
  'language',
  'theme',
  'themePreset',
  'fontSize',
  'projectDefaultDirectory',
  'systemProxyUrl',
  'systemProxyBypassRules',
  'defaultTaskProfile',
  'webSearchEnabled',
  'memoryAutomationEnabled'
])

const LOW_RISK_SETTINGS = new Set([
  'language',
  'theme',
  'themePreset',
  'fontSize',
  'defaultTaskProfile',
  'webSearchEnabled',
  'memoryAutomationEnabled'
])

const VALID_THEMES = new Set(['light', 'dark', 'system'])
const VALID_LANGUAGES = new Set(['zh', 'en'])
const VALID_THEME_PRESETS = new Set([
  'connected',
  'mulberry',
  'studio',
  'graphite',
  'ocean',
  'forest',
  'dawn'
])
const VALID_TASK_PROFILES = new Set(['work', 'code'])
const MIN_FONT_SIZE = 12
const MAX_FONT_SIZE = 24

const SETTING_LABELS: Record<string, string> = {
  language: '界面语言',
  theme: '外观主题',
  themePreset: '主题配色',
  fontSize: '字体大小',
  projectDefaultDirectory: '默认项目目录',
  systemProxyUrl: '系统代理地址',
  systemProxyBypassRules: '代理绕过规则',
  defaultTaskProfile: '默认工作模式',
  webSearchEnabled: '联网搜索',
  memoryAutomationEnabled: '自动记忆'
}

export function normalizeButlerSettingValue(
  key: string,
  rawValue: unknown
): { ok: true; value: string | number | boolean } | { ok: false; error: string } {
  if (rawValue === undefined || rawValue === null) {
    return { ok: false, error: `请提供配置项「${key}」的目标值。` }
  }

  if (key === 'language') {
    const lower = String(rawValue).trim().toLowerCase()
    if (
      lower === 'zh' ||
      lower === 'zh-cn' ||
      lower === 'zh_cn' ||
      lower === 'zh-hans' ||
      lower === 'chinese' ||
      lower === 'cn' ||
      /(中文|简体|简体中文|汉语)/.test(lower)
    ) {
      return { ok: true, value: 'zh' }
    }
    if (
      lower === 'en' ||
      lower === 'en-us' ||
      lower === 'en_us' ||
      lower === 'english' ||
      /(英文|英语)/.test(lower)
    ) {
      return { ok: true, value: 'en' }
    }
    if (VALID_LANGUAGES.has(lower)) return { ok: true, value: lower }
    return { ok: false, error: `界面语言仅支持 zh（中文）或 en（英文），收到无效值：${rawValue}。` }
  }

  if (key === 'theme') {
    const lower = String(rawValue).trim().toLowerCase()
    if (lower === 'dark' || /(深色|暗黑|暗色|夜间|黑色|黑夜)/.test(lower)) {
      return { ok: true, value: 'dark' }
    }
    if (lower === 'light' || /(浅色|亮色|明亮|白天|白色|日间)/.test(lower)) {
      return { ok: true, value: 'light' }
    }
    if (lower === 'system' || lower === 'auto' || /(跟随系统|系统|自动)/.test(lower)) {
      return { ok: true, value: 'system' }
    }
    if (VALID_THEMES.has(lower)) return { ok: true, value: lower }
    return {
      ok: false,
      error: `主题仅支持 light、dark 或 system，收到无效值：${String(rawValue)}。`
    }
  }

  if (key === 'themePreset') {
    const lower = String(rawValue).trim().toLowerCase()
    if (VALID_THEME_PRESETS.has(lower)) {
      return { ok: true, value: lower }
    }
    return {
      ok: false,
      error: `主题配色仅支持 ${[...VALID_THEME_PRESETS].join(' / ')}，收到无效值：${String(rawValue)}。`
    }
  }

  if (key === 'fontSize') {
    const num =
      typeof rawValue === 'number' ? rawValue : Number(String(rawValue).replace(/px$/i, '').trim())
    if (!Number.isFinite(num) || num < MIN_FONT_SIZE || num > MAX_FONT_SIZE) {
      return {
        ok: false,
        error: `字号需为 ${MIN_FONT_SIZE}–${MAX_FONT_SIZE} 之间的数字，收到无效值：${String(rawValue)}。`
      }
    }
    return { ok: true, value: Math.round(num) }
  }

  if (key === 'projectDefaultDirectory') {
    const raw = String(rawValue).trim()
    if (!raw) return { ok: true, value: '' }
    const expanded =
      raw === '~'
        ? os.homedir()
        : raw.startsWith('~/')
          ? path.join(os.homedir(), raw.slice(2))
          : raw
    if (expanded.includes('\0')) {
      return { ok: false, error: '默认项目目录路径包含非法字符。' }
    }
    return { ok: true, value: expanded }
  }

  if (key === 'systemProxyUrl') {
    const raw = String(rawValue).trim()
    if (!raw || /^(none|off|direct|关闭|清空|无)$/i.test(raw)) {
      return { ok: true, value: '' }
    }
    if (!/^(https?|socks5?):\/\/\S+$/i.test(raw)) {
      return {
        ok: false,
        error: `代理地址需以 http://、https:// 或 socks5:// 开头（或留空清空），收到无效值：${raw}。`
      }
    }
    return { ok: true, value: raw }
  }

  if (key === 'systemProxyBypassRules') {
    return { ok: true, value: String(rawValue).trim() }
  }

  if (key === 'defaultTaskProfile') {
    const lower = String(rawValue).trim().toLowerCase()
    if (lower === 'work' || /(办公|工作)/.test(lower)) return { ok: true, value: 'work' }
    if (lower === 'code' || /(研发|代码|编程|开发)/.test(lower)) return { ok: true, value: 'code' }
    if (VALID_TASK_PROFILES.has(lower)) return { ok: true, value: lower }
    return {
      ok: false,
      error: `默认工作模式仅支持 work（办公）或 code（研发），收到无效值：${String(rawValue)}。`
    }
  }

  if (key === 'webSearchEnabled' || key === 'memoryAutomationEnabled') {
    if (typeof rawValue === 'boolean') return { ok: true, value: rawValue }
    const lower = String(rawValue).trim().toLowerCase()
    if (
      ['true', '1', 'on', 'yes', 'enable', 'enabled'].includes(lower) ||
      /(开启|打开|启用|开)/.test(lower)
    ) {
      return { ok: true, value: true }
    }
    if (
      ['false', '0', 'off', 'no', 'disable', 'disabled'].includes(lower) ||
      /(关闭|禁用|停用|关)/.test(lower)
    ) {
      return { ok: true, value: false }
    }
    return { ok: false, error: `配置项「${key}」仅支持布尔值（true/false 或 开启/关闭）。` }
  }

  return { ok: true, value: String(rawValue).trim() }
}

function defaultSettingValueForUndo(key: string): unknown {
  if (key === 'language') return 'zh'
  if (key === 'theme') return 'system'
  if (key === 'themePreset') return 'connected'
  if (key === 'fontSize') return 16
  if (key === 'defaultTaskProfile') return 'work'
  if (key === 'webSearchEnabled') return false
  if (key === 'memoryAutomationEnabled') return true
  if (key === 'systemProxyBypassRules') return 'localhost,127.0.0.1,<local>'
  return ''
}

function formatSettingDisplay(value: unknown): string {
  if (value === undefined || value === null || value === '') return '默认/空'
  if (typeof value === 'boolean') return value ? '开启' : '关闭'
  return String(value)
}

export interface ButlerToolExecution {
  handled: boolean
  text: string
  pendingAction?: PendingButlerAction
  configDraft?: ButlerConfigDraft
}

export interface ButlerConfigToolDeps {
  confirmStore?: ButlerActionConfirmStore
  draftStore?: ButlerConfigDraftStore
  readSettings?: () => Record<string, unknown>
  mergeSettings?: (patch: Record<string, unknown>) => Promise<void>
  applyProxy?: (proxyUrl: string, bypassRules?: string) => Promise<void>
  updateTrayLanguage?: (language: string) => void
  broadcastSettingsApplied?: (payload: ButlerSettingsAppliedPayload) => void
  getProvidersSnapshot?: () => {
    providers: Array<{
      id: string
      name: string
      builtinId?: string
      type?: string
      baseUrl?: string
      enabled?: boolean
      hasSecret?: boolean
      apiKey?: string
      modelIds?: string[]
      models?: Array<{ id: string; name?: string; enabled?: boolean }>
    }>
    activeProviderId?: string | null
    activeModelId?: string | null
  }
  listMcpServers?: () => Promise<
    Array<{ id: string; name: string; transport?: string; enabled?: boolean; command?: string }>
  >
  updateMcpServer?: (
    id: string,
    patch: { enabled?: boolean }
  ) => Promise<{ success: boolean; error?: string }>
  readSyncStatus?: () => Promise<{
    enabled: boolean
    provider?: string
    lastSyncAt?: number | null
    meshOnlineCount?: number
  }>
  toggleSync?: (enabled: boolean) => Promise<void>
  listCronJobs?: () => Promise<
    Array<{
      id: string
      name: string
      enabled: boolean
      schedule?: string
      nextRunAt?: number | null
    }>
  >
  toggleCronJob?: (jobId: string, enabled: boolean) => Promise<boolean>
}

const TOOL_LABELS: Record<string, string> = {
  file_read: '读取文件',
  file_list: '列出目录',
  file_write: '写入文件',
  file_edit: '编辑文件',
  file_glob: '按模式查找文件',
  file_grep: '搜索文件内容',
  run_shell: '执行命令',
  run_shell_powershell: '执行 PowerShell 命令',
  web_search: '联网搜索',
  web_fetch: '读取网页',
  settings_get: '查询应用配置',
  settings_update: '修改应用配置',
  provider_list: '查看模型服务商',
  provider_diagnose: '诊断模型服务商',
  provider_prepare_config: '准备模型服务商配置卡',
  mcp_list: '查看 MCP 服务',
  mcp_toggle: '启停 MCP 服务',
  sync_status: '查看同步与 Mesh 状态',
  sync_toggle: '开关账号同步',
  cron_list: '查看定时任务',
  cron_toggle: '启停定时任务',
  memory_list: '查看记忆',
  task_list: '查看任务列表'
}

export function containsToolCallMarkup(text: string | undefined | null): boolean {
  if (!text) return false
  return TOOL_CALL_OPEN_RE.test(text) || TOOL_CALL_CLOSE_RE.test(text) || TOOL_XML_TAG_RE.test(text)
}

// Matches "<tool_call>" / "</tool_call>" both literally and HTML-escaped ("&lt;tool_call&gt;").
const TOOL_CALL_OPEN_RE = /(?:<|&lt;)\s*tool_call\s*(?:>|&gt;)/i
const TOOL_CALL_CLOSE_RE = /(?:<|&lt;)\s*\/\s*tool_call\s*(?:>|&gt;)/i
const TOOL_CALL_BLOCK_RE =
  /(?:<|&lt;)\s*tool_call\s*(?:>|&gt;)[\s\S]*?(?:(?:<|&lt;)\s*\/\s*tool_call\s*(?:>|&gt;)|$)/gi
const TOOL_CALL_ANY_TAG_RE = /(?:<|&lt;)\s*\/?\s*tool_call\s*(?:>|&gt;)/gi
const TOOL_XML_TAG_RE =
  /(?:<|&lt;)\s*\/?\s*(?:tool_name|parameters?|arguments?|command|cmd)\s*(?:>|&gt;)/i

/**
 * Removes tool-call markup from text that may be shown to the user: JSON-style
 * "<tool_call>{...}</tool_call>", XML-style "<tool_call><tool_name>bash</tool_name>...</tool_call>",
 * HTML-escaped variants, unterminated blocks and stray inner XML tags.
 */
export function stripToolCallMarkup(text: string): string {
  return text
    .replace(TOOL_CALL_BLOCK_RE, '')
    .replace(TOOL_CALL_ANY_TAG_RE, '')
    .replace(
      /(?:<|&lt;)\s*\/?\s*(?:tool_name|parameters?|arguments?|command|cmd)\s*(?:>|&gt;)[^\n]*/gi,
      ''
    )
    .replace(/```(?:xml|json)?\s*```/gi, '')
    .trim()
}

export interface ParsedButlerToolCall {
  name: string
  args: Record<string, unknown>
}

function decodeEntities(text: string): string {
  return text
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&amp;/gi, '&')
}

function xmlTagValue(body: string, tag: string): string | null {
  const re = new RegExp('<' + tag + '\\s*>([\\s\\S]*?)<\\/\\s*' + tag + '\\s*>', 'i')
  const match = re.exec(body)
  return match ? match[1].trim() : null
}

function xmlParams(body: string): Record<string, unknown> {
  const args: Record<string, unknown> = {}
  const container = xmlTagValue(body, 'parameters') ?? xmlTagValue(body, 'parameter') ?? body
  const re = /<([A-Za-z_][\w-]*)\s*>([\s\S]*?)<\/\s*\1\s*>/g
  let match: RegExpExecArray | null
  while ((match = re.exec(container))) {
    const key = match[1].toLowerCase()
    if (key === 'tool_name') continue
    args[key] = match[2].trim()
  }
  return args
}

const SHELL_TOOL_NAMES = new Set([
  'bash',
  'sh',
  'shell',
  'run_shell',
  'run_shell_powershell',
  'powershell',
  'terminal',
  'execute_command'
])

/** Maps a shell command the model wanted to run onto a safe read-only butler tool, if possible. */
export function mapShellCommandToButlerTool(command: string): ParsedButlerToolCall | null {
  const cmd = command.trim()
  if (!cmd) return null
  if (
    /(^|[\s;&|(])(rm|del|rmdir|mv|move|cp|copy|sudo|curl|wget|chmod|kill|shutdown)\b/i.test(cmd)
  ) {
    return null
  }
  const readMatch =
    /(?:^|[\s;&|(])(?:cat|type|gc|get-content|head|tail|more|bat)\s+(?:-[A-Za-z]+\s+)*(?:"([^"]+)"|'([^']+)'|([^\s;&|<>]+))/i.exec(
      cmd
    )
  if (readMatch) {
    const file = (readMatch[1] ?? readMatch[2] ?? readMatch[3] ?? '').trim()
    return { name: 'file_read', args: file ? { path: file } : {} }
  }
  if (/(?:^|[\s;&|(])(?:ls|dir|gci|get-childitem|tree)\b/i.test(cmd)) {
    const listMatch =
      /(?:^|[\s;&|(])(?:ls|dir|gci|get-childitem|tree)\s+(?:-[A-Za-z/]+\s+)*(?:"([^"]+)"|'([^']+)'|([^\s;&|<>-][^\s;&|<>]*))/i.exec(
        cmd
      )
    const dir = (listMatch?.[1] ?? listMatch?.[2] ?? listMatch?.[3] ?? '').trim()
    return { name: 'file_list', args: dir && dir !== '.' ? { path: dir } : {} }
  }
  if (/(?:^|[\s;&|(])pwd\b/i.test(cmd)) return { name: 'file_list', args: {} }
  return null
}

/**
 * Extracts tool calls from model output in either the router JSON format
 * "<tool_call>{"name":...,"arguments":{...}}</tool_call>" or the XML format used by generic
 * agent prompts "<tool_call><tool_name>bash</tool_name><parameters><command>...</command></parameters></tool_call>".
 * Shell-style calls (bash / run_shell / powershell) are mapped to file_list / file_read when safe.
 */
export function parseButlerToolCalls(text: string): ParsedButlerToolCall[] {
  if (!text) return []
  const decoded = decodeEntities(text)
  const calls: ParsedButlerToolCall[] = []
  const blockRe = /<tool_call\s*>([\s\S]*?)(?:<\/\s*tool_call\s*>|$)/gi
  let block: RegExpExecArray | null
  while ((block = blockRe.exec(decoded))) {
    const body = block[1].trim()
    if (!body) continue
    let name: string | null = null
    let args: Record<string, unknown> = {}
    if (body.startsWith('{')) {
      try {
        const parsed = JSON.parse(body) as { name?: unknown; arguments?: unknown }
        if (typeof parsed.name === 'string') name = parsed.name
        if (
          parsed.arguments &&
          typeof parsed.arguments === 'object' &&
          !Array.isArray(parsed.arguments)
        ) {
          args = parsed.arguments as Record<string, unknown>
        }
      } catch {
        // fall through to XML parsing
      }
    }
    if (!name) {
      name = xmlTagValue(body, 'tool_name') ?? xmlTagValue(body, 'name')
      if (name) args = xmlParams(body)
    }
    if (!name) continue
    const normalized = name.trim().toLowerCase()
    if (SHELL_TOOL_NAMES.has(normalized)) {
      const command = pickString(args, ['command', 'cmd', 'script', 'input']) ?? ''
      calls.push(mapShellCommandToButlerTool(command) ?? { name: 'run_shell', args })
      continue
    }
    calls.push({ name: normalized, args })
  }
  return calls
}

const FILE_NAME_RE = /(?:[\w.@-]+[\\/])*[\w.@-]+\.[A-Za-z][A-Za-z0-9]{0,7}\b/

/**
 * Deterministic routing for read-only workspace requests (QA Case B), so they are executed by
 * the host even when the local engine is stopped or a model emits unsupported tool-call formats.
 */
export function detectButlerWorkspaceIntent(prompt: string): ParsedButlerToolCall | null {
  const text = prompt.trim()
  if (!text || text.length > 300) return null
  if (
    /(删除|移除|写入|修改|编辑|创建|新建|重命名|移动|复制|运行|执行|\bdelete\b|\bremove\b|\bwrite\b|\bedit\b|\brename\b)/i.test(
      text
    )
  ) {
    return null
  }
  const wantsRead =
    /(读取|读一下|读出|查看|打开|显示|看看|看一下|展示|输出).{0,40}内容|(?:read|show|print|display|cat)\b.{0,60}(?:content|file)/i.test(
      text
    ) || /(文件|file).{0,6}内容/i.test(text)
  const fileMatch = FILE_NAME_RE.exec(text.replace(/https?:\/\/\S+/gi, ''))
  if (wantsRead && fileMatch) {
    return { name: 'file_read', args: { path: fileMatch[0] } }
  }
  const wantsList =
    /(列出|列举|显示|查看|看看|看一下|有哪些|有什么).{0,30}(文件|目录|文件夹)|(目录|文件夹|工作区|workspace|directory|folder).{0,20}(有哪些|有什么|列表|下的文件)|(?:list|show)\b.{0,30}(?:files|directory|folder|workspace)/i.test(
      text
    )
  if (wantsList && !wantsRead) {
    return { name: 'file_list', args: {} }
  }
  return null
}

function pickString(args: Record<string, unknown> | undefined, keys: string[]): string | null {
  if (!args) return null
  for (const key of keys) {
    const value = args[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return null
}

function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function resolveTarget(workspace: string, requested: string | null): string | null {
  const root = path.resolve(workspace)
  const target = requested ? path.resolve(root, requested) : root
  return isInside(root, target) ? target : null
}

export function getButlerToolLabel(toolName: string): string {
  return TOOL_LABELS[toolName] ?? toolName
}

function describeTool(toolName: string): string {
  return getButlerToolLabel(toolName)
}

const SYSTEM_WRITE_INTENT_RE =
  /(修改|改成|改为|切换|设置成|设为|开启|打开|关闭|停用|启用|暂停|删除|移除|新增|添加|接入|换个|换成|绑定|导入|下载|取消|帮我配|配置一个|配置一下|配置\s*(?:deepseek|openai|anthropic|claude|qwen|通义|千问|moonshot|kimi|ollama|gemini|siliconflow|硅基|智谱|glm|火山|豆包|openrouter|minimax|自定义)|\b(?:set|change|switch|update|enable|disable|toggle|add|create|delete|remove|configure|setup)\b)/i

export interface ButlerReadOnlySystemIntent {
  toolName:
    | 'provider_list'
    | 'provider_diagnose'
    | 'settings_get'
    | 'mcp_list'
    | 'sync_status'
    | 'cron_list'
  args: Record<string, unknown>
  skillId: string
}

/**
 * Deterministic fast-path for high-frequency read-only system status & configuration queries.
 * Guarantees accurate live reads even with lightweight 0.5B models, while respecting
 * user-disabled skills and never intercepting write/setup intents.
 */
export function detectButlerReadOnlySystemIntent(
  prompt: string,
  enabledSkillIds?: ReadonlySet<string>
): ButlerReadOnlySystemIntent | null {
  const text = prompt.trim()
  if (!text || text.length > 240) return null
  if (SYSTEM_WRITE_INTENT_RE.test(text)) return null

  const isAllowed = (skillId: string): boolean => !enabledSkillIds || enabledSkillIds.has(skillId)

  // 1. Provider diagnostics
  if (
    isAllowed('provider-diagnostics') &&
    /(诊断|排查|检查|为什么|连不上|不可用|报错|异常).{0,20}(服务商|模型商|模型|provider|api)|(服务商|模型商|模型|provider).{0,12}(诊断|排查|连不上|不可用|健康)/i.test(
      text
    )
  ) {
    return { toolName: 'provider_diagnose', args: {}, skillId: 'provider-diagnostics' }
  }

  // 2. Provider & available models list
  if (
    isAllowed('provider-diagnostics') &&
    /(有哪些|了哪些|有什么|什么|可以用哪些|可用|列出|查看|看看|看一下|当前|已经?配置|现有|目前).{0,20}(模型配置|模型服务商|服务商|模型商|模型|默认模型|provider)|(模型配置|模型服务商|服务商|模型列表|可用模型|默认模型).{0,12}(有哪些|了哪些|有什么|是什么|列表|状态|情况)|\b(?:list|show|what)\b.{0,24}\b(?:models?|providers?)\b/i.test(
      text
    )
  ) {
    return { toolName: 'provider_list', args: {}, skillId: 'provider-diagnostics' }
  }

  // 3. MCP list / status
  if (
    isAllowed('mcp-diagnostics') &&
    /\bmcp\b/i.test(text) &&
    /(有哪些|有什么|列出|查看|看看|看一下|状态|列表|连不上|排查|检查|诊断|情况|list|status|check)/i.test(
      text
    )
  ) {
    return { toolName: 'mcp_list', args: {}, skillId: 'mcp-diagnostics' }
  }

  // 4. Cron jobs list
  if (
    isAllowed('cron-task-manage') &&
    /(定时任务|计划任务|后台任务|\bcron\b)/i.test(text) &&
    /(有哪些|有什么|列出|查看|看看|看一下|列表|状态|运行|情况|list|status)/i.test(text)
  ) {
    return { toolName: 'cron_list', args: {}, skillId: 'cron-task-manage' }
  }

  // 5. Sync / Mesh status
  if (
    isAllowed('sync-and-mesh-status') &&
    /(账号同步|云同步|多端同步|同步状态|\bsync\b|\bmesh\b|在线节点)/i.test(text) &&
    /(状态|查看|看看|看一下|是否|有没有|在线|情况|节点|status|check)/i.test(text)
  ) {
    return { toolName: 'sync_status', args: {}, skillId: 'sync-and-mesh-status' }
  }

  // 6. Basic app settings read
  if (
    isAllowed('app-settings-config') &&
    /(当前|现在|查看|看看|看一下|我的|目前).{0,16}(应用配置|系统配置|软件设置|应用设置|基础配置|设置|语言|主题|配色|字号|字体大小|代理|默认目录|项目目录|工作模式|联网搜索|自动记忆)|(语言|主题|代理|默认目录|项目目录|字号|工作模式).{0,10}(是什么|怎么样|多少|配置)/i.test(
      text
    )
  ) {
    return { toolName: 'settings_get', args: {}, skillId: 'app-settings-config' }
  }

  return null
}

async function defaultReadSettings(): Promise<Record<string, unknown>> {
  const mod = await import('../ipc/settings-handlers')
  return mod.readPersistedSettingsState()
}

async function defaultMergeSettings(patch: Record<string, unknown>): Promise<void> {
  const mod = await import('../ipc/settings-handlers')
  await mod.mergePersistedSettingsState({ set: patch, remove: [] })
}

async function defaultApplyProxy(proxyUrl: string, bypassRules?: string): Promise<void> {
  const mod = await import('../ipc/settings-handlers')
  await mod.applySystemProxy(proxyUrl, bypassRules)
}

async function defaultUpdateTrayLanguage(language: string): Promise<void> {
  try {
    const mod = await import('../bootstrap/tray-and-lifecycle')
    mod.updateAppTrayLanguage(language)
  } catch {
    // Non-Electron test environment or tray not initialized
  }
}

async function defaultBroadcastSettingsApplied(
  payload: ButlerSettingsAppliedPayload
): Promise<void> {
  try {
    const { BrowserWindow } = await import('electron')
    if (typeof BrowserWindow?.getAllWindows !== 'function') return
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue
      try {
        win.webContents.send(IPC.LOCAL_LLM_SETTINGS_APPLIED, payload)
      } catch {
        // Window may be closing
      }
    }
  } catch {
    // Non-Electron test environment
  }
}

async function defaultGetProvidersSnapshot(): Promise<
  ReturnType<NonNullable<ButlerConfigToolDeps['getProvidersSnapshot']>>
> {
  const mod = await import('../providers/provider-main-store')
  let snap = mod.getProviderMainMirrorSnapshot()
  if (snap.providers.length === 0) {
    try {
      const { readConfig } = await import('../ipc/secure-key-store')
      await readConfig()
      snap = mod.getProviderMainMirrorSnapshot()
    } catch {
      // Ignore hydration failure in isolated test environments
    }
  }
  const { getProviderSecretStore } = await import('../providers/provider-secret-store')
  const secretStore = getProviderSecretStore()
  const providers = await Promise.all(
    snap.providers.map(async (p) => {
      let hasSecret = Boolean(p.hasSecret)
      if (!hasSecret) {
        try {
          hasSecret = Boolean(await secretStore.get(p.id))
        } catch {
          hasSecret = false
        }
      }
      return {
        id: p.id,
        name: p.name,
        ...(p.builtinId ? { builtinId: p.builtinId } : {}),
        type: p.type,
        baseUrl: p.baseUrl,
        enabled: p.enabled,
        hasSecret,
        modelIds: p.modelIds
      }
    })
  )
  return {
    providers,
    activeProviderId: snap.activeProviderId,
    activeModelId: snap.activeModelId
  }
}

async function defaultListMcpServers(): Promise<
  Array<{ id: string; name: string; transport?: string; enabled?: boolean; command?: string }>
> {
  const { McpConfigStore } = await import('../mcp/mcp-config-store')
  const store = new McpConfigStore()
  const servers = await store.list()
  return servers.map((s) => ({
    id: s.id,
    name: s.name,
    transport: s.transport,
    enabled: s.enabled,
    command: s.command
  }))
}

async function defaultUpdateMcpServer(
  id: string,
  patch: { enabled?: boolean }
): Promise<{ success: boolean; error?: string }> {
  const { McpConfigStore } = await import('../mcp/mcp-config-store')
  const store = new McpConfigStore()
  return await store.update(id, patch)
}

async function defaultReadSyncStatus(): Promise<{
  enabled: boolean
  provider?: string
  lastSyncAt?: number | null
  meshOnlineCount?: number
}> {
  try {
    const { readSyncConfig } = await import('../sync/sync-config')
    const cfg = readSyncConfig() as unknown as Record<string, unknown>
    const settings = await defaultReadSettings()
    return {
      enabled: Boolean(cfg?.enabled ?? settings.accountSyncEnabled ?? false),
      provider: typeof cfg?.provider === 'string' ? cfg.provider : 'account-e2ee',
      lastSyncAt: typeof cfg?.lastSyncAt === 'number' ? cfg.lastSyncAt : null
    }
  } catch {
    const settings = await defaultReadSettings()
    return {
      enabled: Boolean(settings.accountSyncEnabled ?? false),
      provider: 'account-e2ee',
      lastSyncAt: null
    }
  }
}

async function defaultToggleSync(enabled: boolean): Promise<void> {
  await defaultMergeSettings({ accountSyncEnabled: enabled })
}

async function defaultListCronJobs(): Promise<
  Array<{
    id: string
    name: string
    enabled: boolean
    schedule?: string
    nextRunAt?: number | null
  }>
> {
  const { listCronJobs } = await import('../db/cron-dao')
  const rows = await listCronJobs({ workspaceId: 'local-personal' })
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    enabled: Boolean(row.enabled),
    schedule:
      typeof row.schedule_expr === 'string'
        ? row.schedule_expr
        : typeof row.schedule_kind === 'string'
          ? row.schedule_kind
          : undefined,
    nextRunAt: null
  }))
}

async function defaultToggleCronJob(jobId: string, enabled: boolean): Promise<boolean> {
  const { getCronJob, updateCronJob } = await import('../db/cron-dao')
  const { cancelJob, scheduleJob } = await import('../cron/cron-scheduler')
  const row = await getCronJob(jobId, 'local-personal')
  if (!row) return false
  const updated = { ...row, enabled: enabled ? 1 : 0, updated_at: Date.now() }
  await updateCronJob(updated, 'local-personal')
  if (enabled) scheduleJob(updated)
  else cancelJob(updated.id)
  return true
}

function sanitizeBaseUrlHost(raw?: string): string {
  if (!raw?.trim()) return '未配置端点'
  try {
    const parsed = new URL(raw.trim())
    return `${parsed.protocol}//${parsed.host}`
  } catch {
    return '端点格式无效'
  }
}

function pickBoolean(args: Record<string, unknown> | undefined, keys: string[]): boolean | null {
  if (!args) return null
  for (const key of keys) {
    const val = args[key]
    if (typeof val === 'boolean') return val
    if (val === 'true' || val === '1' || val === 'on' || val === 'enable') return true
    if (val === 'false' || val === '0' || val === 'off' || val === 'disable') return false
  }
  return null
}

export async function executeButlerLocalTool(
  toolName: string,
  toolArgs: Record<string, unknown> | undefined,
  workspace: string,
  deps: ButlerConfigToolDeps = {}
): Promise<ButlerToolExecution> {
  const confirmStore = deps.confirmStore ?? getButlerActionConfirmStore()
  const root = path.resolve(workspace)
  if (toolName === 'file_list') {
    const requested = pickString(toolArgs, ['path', 'dir', 'directory', 'folder'])
    const target = resolveTarget(root, requested)
    if (!target) {
      return {
        handled: true,
        text: '为安全起见，小欧助理只会列出当前工作区（' + root + '）内的目录。'
      }
    }
    try {
      const entries = await fs.promises.readdir(target, { withFileTypes: true })
      const sorted = entries
        .filter((entry) => entry.name !== '.git')
        .sort((a, b) => {
          if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1
          return a.name.localeCompare(b.name, 'zh-CN')
        })
      const lines = sorted
        .slice(0, MAX_LIST_ENTRIES)
        .map((entry) => (entry.isDirectory() ? '- [目录] ' + entry.name : '- ' + entry.name))
      const more =
        sorted.length > MAX_LIST_ENTRIES
          ? '\n… 其余 ' + (sorted.length - MAX_LIST_ENTRIES) + ' 项未显示'
          : ''
      return {
        handled: true,
        text:
          '目录 ' +
          target +
          ' 共 ' +
          sorted.length +
          ' 项：\n' +
          (lines.length ? lines.join('\n') : '（空目录）') +
          more
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      return {
        handled: true,
        text:
          '无法列出目录 ' +
          target +
          '：' +
          (code === 'ENOENT' ? '目录不存在' : code === 'ENOTDIR' ? '该路径不是目录' : '读取失败')
      }
    }
  }

  if (toolName === 'file_read') {
    const requested = pickString(toolArgs, ['path', 'file', 'file_path', 'filePath'])
    if (!requested) {
      return {
        handled: true,
        text: '本地模型识别为「读取文件」，但没有给出文件路径，请说明要读取哪个文件。'
      }
    }
    const target = resolveTarget(root, requested)
    if (!target) {
      return {
        handled: true,
        text: '为安全起见，小欧助理只会读取当前工作区（' + root + '）内的文件。'
      }
    }
    if (/(^|[\\/])\.env(\..*)?$/i.test(target) || /\.(pem|key|p12|pfx)$/i.test(target)) {
      return { handled: true, text: '该文件可能包含密钥或凭据，小欧助理不会在对话中读取它。' }
    }
    try {
      const stat = await fs.promises.stat(target)
      if (!stat.isFile()) return { handled: true, text: target + ' 不是文件。' }
      const handle = await fs.promises.open(target, 'r')
      try {
        const length = Math.min(stat.size, MAX_READ_BYTES)
        const buffer = Buffer.alloc(length)
        await handle.read(buffer, 0, length, 0)
        const truncated = stat.size > MAX_READ_BYTES ? '\n… 文件较大，仅显示前 16 KB' : ''
        return {
          handled: true,
          text: '文件 ' + target + ' 的内容：\n\n' + buffer.toString('utf8') + truncated
        }
      } finally {
        await handle.close()
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      return {
        handled: true,
        text: '无法读取文件 ' + target + '：' + (code === 'ENOENT' ? '文件不存在' : '读取失败')
      }
    }
  }

  if (toolName === 'settings_get') {
    const settings = deps.readSettings ? deps.readSettings() : await defaultReadSettings()
    const requestedKeys = Array.isArray(toolArgs?.keys)
      ? toolArgs!.keys.filter((k): k is string => typeof k === 'string')
      : [...SETTINGS_WHITELIST]
    const blocked = requestedKeys.filter((k) => !SETTINGS_WHITELIST.has(k))
    const allowed = requestedKeys.filter((k) => SETTINGS_WHITELIST.has(k))
    const lines = allowed.map((key) => {
      const val = settings[key]
      const label = SETTING_LABELS[key] ? `${SETTING_LABELS[key]} (${key})` : key
      const display =
        val === undefined || val === null || val === ''
          ? '（未设置 / 默认）'
          : typeof val === 'boolean'
            ? val
              ? '已开启'
              : '已关闭'
            : String(val)
      return `- ${label}: ${redactBriefingSecrets(display)}`
    })
    if (blocked.length > 0) {
      lines.push(`（已自动忽略非白名单敏感字段：${blocked.join(', ')}）`)
    }
    return {
      handled: true,
      text: `当前应用基础配置：\n${lines.join('\n')}\n\n如需修改任意一项（例如「切换成深色模式」「把语言改成英文」），直接告诉我即可。`
    }
  }

  if (toolName === 'settings_update') {
    const rawPatch: Record<string, unknown> = {}
    if (toolArgs?.patch && typeof toolArgs.patch === 'object' && !Array.isArray(toolArgs.patch)) {
      Object.assign(rawPatch, toolArgs.patch as Record<string, unknown>)
    } else {
      const key = pickString(toolArgs, ['key', 'setting', 'name'])
      if (!key) {
        return {
          handled: true,
          text: `安全拦截：未指定要修改的配置项。仅支持白名单配置：${[...SETTINGS_WHITELIST].join('、')}。`
        }
      }
      rawPatch[key] = toolArgs?.value
    }

    const entries = Object.entries(rawPatch)
    if (entries.length === 0) {
      return {
        handled: true,
        text: `未提供任何可修改的配置项。支持白名单配置：${[...SETTINGS_WHITELIST].join('、')}。`
      }
    }

    const blockedKeys = entries.map(([k]) => k).filter((k) => !SETTINGS_WHITELIST.has(k))
    if (blockedKeys.length > 0) {
      return {
        handled: true,
        text: `安全拦截：不允许通过小欧助理修改配置项「${blockedKeys.join('、')}」。仅支持白名单配置：${[...SETTINGS_WHITELIST].join('、')}。`
      }
    }

    const normalizedPatch: Record<string, unknown> = {}
    for (const [k, v] of entries) {
      const normalized = normalizeButlerSettingValue(k, v)
      if (!normalized.ok) {
        return { handled: true, text: normalized.error }
      }
      normalizedPatch[k] = normalized.value
    }

    const current = deps.readSettings ? deps.readSettings() : await defaultReadSettings()
    const changedKeys = Object.keys(normalizedPatch)
    const undoPatch: Record<string, unknown> = {}
    const beforeParts: string[] = []
    const afterParts: string[] = []
    let riskLevel: ButlerSkillRisk = 'low'

    for (const k of changedKeys) {
      if (!LOW_RISK_SETTINGS.has(k)) riskLevel = 'medium'
      const prevRaw = current[k]
      undoPatch[k] =
        prevRaw === undefined || prevRaw === null ? defaultSettingValueForUndo(k) : prevRaw
      const label = SETTING_LABELS[k] ?? k
      beforeParts.push(`${label} = ${formatSettingDisplay(prevRaw)}`)
      afterParts.push(`${label} = ${formatSettingDisplay(normalizedPatch[k])}`)
    }

    const title =
      changedKeys.length === 1
        ? `修改${SETTING_LABELS[changedKeys[0]] ?? changedKeys[0]}`
        : `批量修改 ${changedKeys.length} 项应用配置`
    const summary =
      changedKeys.length === 1
        ? `将「${SETTING_LABELS[changedKeys[0]] ?? changedKeys[0]}」从「${formatSettingDisplay(current[changedKeys[0]])}」修改为「${formatSettingDisplay(normalizedPatch[changedKeys[0]])}」`
        : `将同时更新：${changedKeys.map((k) => SETTING_LABELS[k] ?? k).join('、')}`

    const pendingAction = confirmStore.createPendingAction(
      {
        toolName: 'settings_update',
        title,
        summary,
        beforeSummary: beforeParts.join('；'),
        afterSummary: afterParts.join('；'),
        args: { patch: normalizedPatch },
        riskLevel,
        undoPatch
      },
      async () => {
        const mergeFn = deps.mergeSettings ?? defaultMergeSettings
        await mergeFn(normalizedPatch)
        if (
          Object.prototype.hasOwnProperty.call(normalizedPatch, 'systemProxyUrl') ||
          Object.prototype.hasOwnProperty.call(normalizedPatch, 'systemProxyBypassRules')
        ) {
          const applyFn = deps.applyProxy ?? defaultApplyProxy
          const nextProxy = Object.prototype.hasOwnProperty.call(normalizedPatch, 'systemProxyUrl')
            ? String(normalizedPatch.systemProxyUrl ?? '')
            : typeof current.systemProxyUrl === 'string'
              ? current.systemProxyUrl
              : ''
          const nextBypass = Object.prototype.hasOwnProperty.call(
            normalizedPatch,
            'systemProxyBypassRules'
          )
            ? String(normalizedPatch.systemProxyBypassRules ?? '')
            : typeof current.systemProxyBypassRules === 'string'
              ? current.systemProxyBypassRules
              : undefined
          await applyFn(nextProxy, nextBypass)
        }
        if (typeof normalizedPatch.language === 'string') {
          if (deps.updateTrayLanguage) {
            deps.updateTrayLanguage(normalizedPatch.language)
          } else {
            await defaultUpdateTrayLanguage(normalizedPatch.language)
          }
        }
        const appliedPayload: ButlerSettingsAppliedPayload = {
          patch: normalizedPatch,
          source: 'butler',
          appliedAt: Date.now()
        }
        if (deps.broadcastSettingsApplied) {
          deps.broadcastSettingsApplied(appliedPayload)
        } else {
          await defaultBroadcastSettingsApplied(appliedPayload)
        }
        return {
          ok: true,
          text:
            changedKeys.length === 1
              ? `已将${SETTING_LABELS[changedKeys[0]] ?? changedKeys[0]}更新为「${formatSettingDisplay(normalizedPatch[changedKeys[0]])}」并实时生效。`
              : `已更新 ${changedKeys.length} 项应用配置并实时生效：${afterParts.join('；')}。`
        }
      }
    )

    return {
      handled: true,
      pendingAction,
      text: `已生成配置变更预览：${summary}。点击下方确认按钮后将立即生效。`
    }
  }

  if (toolName === 'provider_list' || toolName === 'provider_diagnose') {
    const snap = deps.getProvidersSnapshot
      ? deps.getProvidersSnapshot()
      : await defaultGetProvidersSnapshot()
    if (!snap.providers || snap.providers.length === 0) {
      return {
        handled: true,
        text: '当前尚未配置任何云端模型服务商（已脱敏检查）。你可以直接说「帮我配置 DeepSeek」或「帮我配置 Ollama」，我来一步步带你完成配置。'
      }
    }

    const filterName = pickString(toolArgs, ['providerName', 'name', 'provider'])?.toLowerCase()
    const targetProviders = filterName
      ? snap.providers.filter(
          (p) =>
            p.name.toLowerCase().includes(filterName) || p.id.toLowerCase().includes(filterName)
        )
      : snap.providers

    const hasKeyOf = (p: (typeof targetProviders)[number]): boolean =>
      Boolean(p.hasSecret || (p.apiKey && p.apiKey.trim()))
    const isEnabledOf = (p: (typeof targetProviders)[number]): boolean => p.enabled !== false

    const sortedProviders = [...targetProviders].sort((a, b) => {
      const score = (p: (typeof targetProviders)[number]): number =>
        (p.id === snap.activeProviderId ? 8 : 0) + (isEnabledOf(p) ? 4 : 0) + (hasKeyOf(p) ? 2 : 0)
      return score(b) - score(a)
    })

    const formatLine = (p: (typeof targetProviders)[number]): string => {
      const enabledText = isEnabledOf(p) ? '已启用' : '已停用'
      const hasKey = hasKeyOf(p)
      const modelIds = Array.isArray(p.modelIds)
        ? p.modelIds.filter(Boolean)
        : Array.isArray(p.models)
          ? p.models
              .filter((m) => m && m.enabled !== false)
              .map((m) => m.id)
              .filter(Boolean)
          : []
      const isDefault = p.id === snap.activeProviderId ? ' [默认]' : ''
      const host = sanitizeBaseUrlHost(p.baseUrl)
      const modelsPreview =
        modelIds.length > 0
          ? ` · 模型: ${modelIds.slice(0, 6).join(', ')}${modelIds.length > 6 ? ` 等共 ${modelIds.length} 个` : ''}`
          : ' · 暂无启用模型'
      const diag =
        toolName === 'provider_diagnose'
          ? ` · 凭据:${hasKey ? '已配置(已脱敏)' : '未配置'} · 端点:${host}`
          : ` · 凭据:${hasKey ? '已配置' : '未配置'}`
      return `- ${p.name}${isDefault}（${p.type ?? 'openai-chat'}，${enabledText}${diag}${modelsPreview}）`
    }

    const activeOrConfigured = sortedProviders.filter((p) => isEnabledOf(p) || hasKeyOf(p))
    const inactiveUnconfiguredCount = sortedProviders.length - activeOrConfigured.length
    const shouldCompactInactive =
      !filterName && toolName === 'provider_list' && inactiveUnconfiguredCount > 3

    const lines = shouldCompactInactive
      ? [
          ...(activeOrConfigured.length > 0
            ? activeOrConfigured.map(formatLine)
            : ['- 暂无已启用或已配置凭据的服务商']),
          `- 其余 ${inactiveUnconfiguredCount} 个预置服务商当前均为停用且未配置凭据`
        ]
      : sortedProviders.map(formatLine)

    const enabledCount = targetProviders.filter(isEnabledOf).length
    const header =
      toolName === 'provider_diagnose'
        ? `模型服务商健康诊断（共 ${targetProviders.length} 个，已启用 ${enabledCount} 个，敏感凭据已脱敏）：`
        : `当前模型服务商与可用模型（共 ${targetProviders.length} 个服务商，已启用 ${enabledCount} 个，默认模型：${snap.activeModelId ?? '未设置'}）：`
    const footer =
      toolName === 'provider_diagnose'
        ? '\n\n如需修复或补充某个服务商配置，直接告诉我服务商名称即可。'
        : '\n\n如需新增服务商、补填 API Key 或切换默认模型，直接告诉我即可（支持多轮对话引导）。'
    return {
      handled: true,
      text: `${header}\n${lines.join('\n')}${footer}`
    }
  }

  if (toolName === 'provider_prepare_config') {
    const draftStore = deps.draftStore ?? getButlerConfigDraftStore()
    const draftId = pickString(toolArgs, ['draftId', 'draft_id'])
    const existingDraft = draftId ? draftStore.getDraft(draftId) : null
    const providerQuery =
      pickString(toolArgs, ['providerQuery', 'provider', 'providerName', 'name', 'presetId']) ??
      existingDraft?.presetId ??
      ''
    const preset = matchProviderPreset(providerQuery)

    const snap = deps.getProvidersSnapshot
      ? deps.getProvidersSnapshot()
      : await defaultGetProvidersSnapshot()
    const existingProvider = snap.providers.find(
      (p) =>
        (preset.id !== 'custom' && p.id.toLowerCase() === preset.id.toLowerCase()) ||
        (preset.id !== 'custom' && p.builtinId?.toLowerCase() === preset.id.toLowerCase()) ||
        (preset.id !== 'custom' && p.name.toLowerCase().includes(preset.id.toLowerCase())) ||
        (providerQuery && p.name.toLowerCase() === providerQuery.toLowerCase())
    )

    const prevFieldValue = (key: string): string | undefined => {
      const f = existingDraft?.fields.find((item) => item.key === key)
      return typeof f?.value === 'string' && f.value.trim() ? f.value.trim() : undefined
    }

    const argDisplayName = pickString(toolArgs, ['displayName', 'display_name'])
    const argBaseUrl = pickString(toolArgs, ['baseUrl', 'base_url', 'endpoint', 'url'])
    const argModelId = pickString(toolArgs, ['modelId', 'model_id', 'model'])
    const argSetAsDefault = pickBoolean(toolArgs, ['setAsDefault', 'set_as_default', 'default'])

    const displayName =
      argDisplayName ??
      prevFieldValue('displayName') ??
      existingProvider?.name ??
      (preset.id === 'custom' ? providerQuery || '自定义服务商' : preset.displayName)
    const baseUrl =
      argBaseUrl ?? prevFieldValue('baseUrl') ?? existingProvider?.baseUrl ?? preset.baseUrl
    const modelId =
      argModelId ??
      prevFieldValue('modelId') ??
      existingProvider?.modelIds?.[0] ??
      preset.defaultModelId
    const hasExistingSecret = Boolean(existingProvider?.hasSecret)
    const setAsDefault = argSetAsDefault ?? existingDraft?.setAsDefault ?? true

    const fields: ButlerDraftField[] = [
      {
        key: 'displayName',
        label: '显示名称',
        type: 'text',
        value: displayName,
        required: true,
        autoFilled: !argDisplayName && !prevFieldValue('displayName') && Boolean(displayName),
        missing: !displayName,
        placeholder: preset.displayName
      },
      {
        key: 'baseUrl',
        label: '接口地址 (Base URL)',
        type: 'url',
        value: baseUrl,
        required: true,
        autoFilled: !argBaseUrl && !prevFieldValue('baseUrl') && Boolean(baseUrl),
        missing: !baseUrl,
        placeholder: preset.baseUrl || 'https://api.example.com/v1'
      },
      {
        key: 'modelId',
        label: '默认模型 ID',
        type: 'text',
        value: modelId,
        required: true,
        autoFilled: !argModelId && !prevFieldValue('modelId') && Boolean(modelId),
        missing: !modelId,
        placeholder: preset.defaultModelId || 'model-name',
        ...(preset.recommendedModels.length > 0 ? { options: preset.recommendedModels } : {})
      },
      {
        key: 'apiKey',
        label: 'API Key',
        type: 'secret',
        required: preset.requiresApiKey && !hasExistingSecret,
        autoFilled: false,
        missing: preset.requiresApiKey && !hasExistingSecret,
        configured: hasExistingSecret,
        placeholder: hasExistingSecret
          ? '已配置（留空保持不变）'
          : (preset.apiKeyPlaceholder ?? 'sk-...')
      }
    ]

    const configDraft = draftStore.createOrUpdateDraft({
      ...(existingDraft ? { draftId: existingDraft.draftId } : {}),
      kind: 'provider',
      title: existingProvider ? `更新 ${displayName} 配置` : `配置 ${displayName}`,
      presetId: preset.id,
      protocol: preset.protocol,
      ...(existingProvider ? { existingProviderId: existingProvider.id } : {}),
      setAsDefault,
      requiresApiKey: preset.requiresApiKey,
      fields
    })

    const autoFilledCount = fields.filter((f) => f.autoFilled).length
    const missingLabels = fields.filter((f) => f.required && f.missing).map((f) => f.label)
    const text =
      missingLabels.length > 0
        ? `已为你准备好「${displayName}」配置卡（自动预填 ${autoFilledCount} 项），只需在下方安全卡片中补填：${missingLabels.join('、')}，然后点击「测试连接」并「保存并启用」。API Key 仅直写主进程加密凭据库，不会进入对话记录。`
        : preset.requiresApiKey
          ? `已为你更新「${displayName}」配置卡（模型：${modelId || '未设置'}），可直接点击下方「测试连接」并「保存并启用」。`
          : `已为你准备好本地服务商「${displayName}」（无需 API Key，默认模型：${modelId}），可直接点击下方「测试连接」并「保存并启用」。`

    return {
      handled: true,
      configDraft,
      text
    }
  }

  if (toolName === 'mcp_list') {
    const servers = deps.listMcpServers
      ? await deps.listMcpServers()
      : await defaultListMcpServers()
    if (servers.length === 0) {
      return {
        handled: true,
        text: '当前尚未配置任何 MCP 服务器。可在「设置 → MCP」中添加外部工具服务。'
      }
    }
    const lines = servers.map(
      (s) =>
        `- ${s.name}（ID: ${s.id}，类型: ${s.transport ?? 'stdio'}，状态: ${s.enabled === false ? '已停用' : '已启用'}）`
    )
    return {
      handled: true,
      text: `已配置 ${servers.length} 个 MCP 服务：\n${lines.join('\n')}`
    }
  }

  if (toolName === 'mcp_toggle') {
    const serverName = pickString(toolArgs, ['serverName', 'name', 'serverId', 'id'])
    const enabled = pickBoolean(toolArgs, ['enabled', 'enable', 'active'])
    if (!serverName || enabled === null) {
      return {
        handled: true,
        text: '请明确指定要启停的 MCP 服务名称（serverName）以及目标状态（enabled: true/false）。'
      }
    }
    const servers = deps.listMcpServers
      ? await deps.listMcpServers()
      : await defaultListMcpServers()
    const target = servers.find(
      (s) =>
        s.id.toLowerCase() === serverName.toLowerCase() ||
        s.name.toLowerCase() === serverName.toLowerCase() ||
        s.name.toLowerCase().includes(serverName.toLowerCase())
    )
    if (!target) {
      return { handled: true, text: `未找到名为「${serverName}」的 MCP 服务。` }
    }
    const beforeState = target.enabled === false ? '已停用' : '已启用'
    const afterState = enabled ? '已启用' : '已停用'
    const pendingAction = confirmStore.createPendingAction(
      {
        toolName: 'mcp_toggle',
        title: `${enabled ? '启用' : '停用'} MCP 服务：${target.name}`,
        summary: `将 MCP 服务「${target.name}」从「${beforeState}」切换为「${afterState}」`,
        beforeSummary: `${target.name}: ${beforeState}`,
        afterSummary: `${target.name}: ${afterState}`,
        args: { serverId: target.id, serverName: target.name, enabled }
      },
      async () => {
        const updateFn = deps.updateMcpServer ?? defaultUpdateMcpServer
        const res = await updateFn(target.id, { enabled })
        if (!res.success) {
          return { ok: false, text: `更新 MCP 服务失败：${res.error ?? '未知错误'}` }
        }
        return {
          ok: true,
          text: `已${enabled ? '启用' : '停用'} MCP 服务「${target.name}」。`
        }
      }
    )

    return {
      handled: true,
      pendingAction,
      text: `已生成 MCP 服务变更预览：将「${target.name}」切换为${afterState}。请点击下方「确认执行」后生效。`
    }
  }

  if (toolName === 'sync_status') {
    const status = deps.readSyncStatus ? await deps.readSyncStatus() : await defaultReadSyncStatus()
    const lastSync = status.lastSyncAt
      ? new Date(status.lastSyncAt).toLocaleString('zh-CN')
      : '尚无记录'
    const meshPart =
      typeof status.meshOnlineCount === 'number'
        ? `\n- Mesh 在线节点数：${status.meshOnlineCount}`
        : ''
    return {
      handled: true,
      text:
        `账号同步与 Mesh 状态摘要（已脱敏）：\n` +
        `- E2EE 账号同步：${status.enabled ? '已开启' : '未开启'}\n` +
        `- 同步通道：${status.provider ?? 'account-e2ee'}\n` +
        `- 最近同步时间：${lastSync}` +
        meshPart
    }
  }

  if (toolName === 'sync_toggle') {
    const enabled = pickBoolean(toolArgs, ['enabled', 'enable', 'active'])
    if (enabled === null) {
      return { handled: true, text: '请明确说明需要开启还是关闭账号同步（enabled: true/false）。' }
    }
    const status = deps.readSyncStatus ? await deps.readSyncStatus() : await defaultReadSyncStatus()
    const beforeState = status.enabled ? '已开启' : '未开启'
    const afterState = enabled ? '已开启' : '未开启'
    const pendingAction = confirmStore.createPendingAction(
      {
        toolName: 'sync_toggle',
        title: `${enabled ? '开启' : '关闭'} E2EE 账号同步`,
        summary: `将 E2EE 账号同步状态从「${beforeState}」切换为「${afterState}」`,
        beforeSummary: `账号同步: ${beforeState}`,
        afterSummary: `账号同步: ${afterState}`,
        args: { enabled }
      },
      async () => {
        const toggleFn = deps.toggleSync ?? defaultToggleSync
        await toggleFn(enabled)
        return {
          ok: true,
          text: `已${enabled ? '开启' : '关闭'} E2EE 账号同步。`
        }
      }
    )
    return {
      handled: true,
      pendingAction,
      text: `已生成同步状态变更预览：将 E2EE 账号同步切换为「${afterState}」。请点击下方「确认执行」后生效。`
    }
  }

  if (toolName === 'cron_list') {
    const jobs = deps.listCronJobs ? await deps.listCronJobs() : await defaultListCronJobs()
    if (jobs.length === 0) {
      return { handled: true, text: '当前没有配置任何后台定时任务。' }
    }
    const lines = jobs.map(
      (j) =>
        `- ${j.name}（ID: ${j.id}，状态: ${j.enabled ? '已启用' : '已暂停'}${j.schedule ? `，计划: ${j.schedule}` : ''}）`
    )
    return {
      handled: true,
      text: `后台定时任务列表（共 ${jobs.length} 个）：\n${lines.join('\n')}`
    }
  }

  if (toolName === 'cron_toggle') {
    const jobQuery = pickString(toolArgs, ['jobId', 'id', 'jobName', 'name'])
    const enabled = pickBoolean(toolArgs, ['enabled', 'enable', 'active'])
    if (!jobQuery || enabled === null) {
      return {
        handled: true,
        text: '请提供要启停的定时任务 ID 或名称以及目标状态（enabled: true/false）。'
      }
    }
    const jobs = deps.listCronJobs ? await deps.listCronJobs() : await defaultListCronJobs()
    const target = jobs.find(
      (j) =>
        j.id.toLowerCase() === jobQuery.toLowerCase() ||
        j.name.toLowerCase() === jobQuery.toLowerCase() ||
        j.name.toLowerCase().includes(jobQuery.toLowerCase())
    )
    if (!target) {
      return { handled: true, text: `未找到匹配「${jobQuery}」的定时任务。` }
    }
    const beforeState = target.enabled ? '已启用' : '已暂停'
    const afterState = enabled ? '已启用' : '已暂停'
    const pendingAction = confirmStore.createPendingAction(
      {
        toolName: 'cron_toggle',
        title: `${enabled ? '启用' : '暂停'}定时任务：${target.name}`,
        summary: `将定时任务「${target.name}」从「${beforeState}」切换为「${afterState}」`,
        beforeSummary: `${target.name}: ${beforeState}`,
        afterSummary: `${target.name}: ${afterState}`,
        args: { jobId: target.id, jobName: target.name, enabled }
      },
      async () => {
        const toggleFn = deps.toggleCronJob ?? defaultToggleCronJob
        const ok = await toggleFn(target.id, enabled)
        if (!ok) return { ok: false, text: `未能更新定时任务「${target.name}」。` }
        return { ok: true, text: `已${enabled ? '启用' : '暂停'}定时任务「${target.name}」。` }
      }
    )
    return {
      handled: true,
      pendingAction,
      text: `已生成定时任务变更预览：将「${target.name}」切换为${afterState}。请点击下方「确认执行」后生效。`
    }
  }

  const known = KNOWN_TOOLS.has(toolName)
  return {
    handled: false,
    text: known
      ? '本地模型将这个请求识别为「' +
        describeTool(toolName) +
        '」（' +
        toolName +
        '）。小欧助理目前不会直接执行该操作，请在主对话中使用对应功能。'
      : '本地模型返回了无法识别的操作，请换一种说法再试。'
  }
}
