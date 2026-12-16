import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { materializeAcpMcpConfig, removeAcpMcpConfig } from '../../src/main/acp/mcp-config-file'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

describe('ACP MCP configuration file', () => {
  it('merges selected MCP servers into one private config and removes it on cleanup', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ola-acp-mcp-'))
    tempDirs.push(root)
    const sessionId = '12345678-1234-4234-8234-123456789abc'
    const path = await materializeAcpMcpConfig(root, sessionId, [
      {
        type: 'stdio',
        name: 'local',
        command: 'node',
        args: ['server.js'],
        env: [{ name: 'TOKEN', value: 'secret-value' }]
      },
      {
        type: 'http',
        name: 'local',
        url: 'https://mcp.example.test',
        headers: [{ name: 'Authorization', value: 'Bearer secret-header' }]
      }
    ])
    const mode = (await stat(path)).mode & 0o777
    const config = JSON.parse(await readFile(path, 'utf8')) as {
      mcpServers: Record<string, Record<string, unknown>>
    }

    if (process.platform !== 'win32') expect(mode).toBe(0o600)
    expect(config.mcpServers.local).toEqual({
      command: 'node',
      args: ['server.js'],
      env: { TOKEN: 'secret-value' }
    })
    expect(config.mcpServers['local-2']).toEqual({
      url: 'https://mcp.example.test',
      headers: { Authorization: 'Bearer secret-header' }
    })
    await removeAcpMcpConfig(path)
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects unsafe identifiers and oversized configurations before writing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ola-acp-mcp-'))
    tempDirs.push(root)
    await expect(materializeAcpMcpConfig(root, '../escape', [])).rejects.toThrow(
      'Invalid ACP session identifier'
    )
    await expect(
      materializeAcpMcpConfig(
        root,
        '12345678-1234-4234-8234-123456789abc',
        Array.from({ length: 129 }, () => ({ type: 'stdio', name: 'x', command: 'x' }))
      )
    ).rejects.toThrow('Too many MCP servers')
  })
})
