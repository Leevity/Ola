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
  return Boolean(text && /<\/?tool_call>/i.test(text))
}

/** Removes tool-call markup (and bare router JSON) from text that may be shown to the user. */
export function stripToolCallMarkup(text: string): string {
  return text
    .replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, '')
    .replace(/<\/?tool_call>/gi, '')
    .trim()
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
