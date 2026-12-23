/**
 * Executes safe, read-only System Butler tool routes returned by the local routing model.
 *
 * The local 0.5B router emits "<tool_call>{\"name\":...,\"arguments\":{...}}</tool_call>".
 * Previously that raw text was surfaced to the user. This module turns supported routes
 * (directory listing / file reading inside the current workspace) into readable results and
 * guarantees raw tool-call markup is never shown.
 */

import fs from 'node:fs'
import path from 'node:path'
import { ROUTER_TOOLS } from '../../shared/local-llm/router-contract'

const KNOWN_TOOLS = new Set(ROUTER_TOOLS.map((tool) => tool.function.name))
const MAX_LIST_ENTRIES = 200
const MAX_READ_BYTES = 16 * 1024

export interface ButlerToolExecution {
  handled: boolean
  text: string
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
  cron_list: '查看定时任务',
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

function describeTool(toolName: string): string {
  return TOOL_LABELS[toolName] ?? toolName
}

export async function executeButlerLocalTool(
  toolName: string,
  toolArgs: Record<string, unknown> | undefined,
  workspace: string
): Promise<ButlerToolExecution> {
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
