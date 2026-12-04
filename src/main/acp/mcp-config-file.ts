import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

type AcpMcpServer = {
  type: 'stdio' | 'sse' | 'http'
  name: string
  command?: string
  args?: string[]
  env?: Array<{ name: string; value: string }>
  url?: string
  headers?: Array<{ name: string; value: string }>
}

function uniqueName(name: string, used: Set<string>): string {
  const base = name.trim() || 'mcp-server'
  let candidate = base
  let suffix = 2
  while (used.has(candidate)) candidate = `${base}-${suffix++}`
  used.add(candidate)
  return candidate
}

export async function materializeAcpMcpConfig(
  userDataPath: string,
  sessionId: string,
  input: unknown[]
): Promise<string> {
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) throw new Error('Invalid ACP session identifier')
  if (input.length > 128) throw new Error('Too many MCP servers for one ACP session')
  const mcpServers: Record<string, Record<string, unknown>> = {}
  const usedNames = new Set<string>()
  for (const value of input) {
    if (!value || typeof value !== 'object') continue
    const server = value as AcpMcpServer
    if (typeof server.name !== 'string') continue
    const name = uniqueName(server.name, usedNames)
    if (server.type === 'stdio' && typeof server.command === 'string') {
      mcpServers[name] = {
        command: server.command,
        args: Array.isArray(server.args) ? server.args : [],
        env: Object.fromEntries(
          (server.env ?? []).filter((item) => item?.name).map(({ name, value }) => [name, value])
        )
      }
    } else if (
      (server.type === 'sse' || server.type === 'http') &&
      typeof server.url === 'string'
    ) {
      mcpServers[name] = {
        url: server.url,
        ...(server.type === 'sse' ? { type: 'sse' } : {}),
        headers: Object.fromEntries(
          (server.headers ?? [])
            .filter((item) => item?.name)
            .map(({ name, value }) => [name, value])
        )
      }
    }
  }
  const contents = JSON.stringify({ mcpServers })
  if (Buffer.byteLength(contents, 'utf8') > 1_048_576) {
    throw new Error('MCP configuration exceeds the one MiB ACP limit')
  }
  const directory = join(userDataPath, 'tmp')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const filePath = join(directory, `acp-mcp-${sessionId}.json`)
  await writeFile(filePath, contents, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
  return filePath
}

export async function removeAcpMcpConfig(filePath: string | undefined): Promise<void> {
  if (filePath) await rm(filePath, { force: true })
}
