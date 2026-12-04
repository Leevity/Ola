import { ClientApp, ndJsonStream } from '@agentclientprotocol/sdk'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'

const targets = [
  {
    id: 'claude-agent-acp-adapter',
    command: 'npx',
    args: ['-y', '--package=@agentclientprotocol/claude-agent-acp', '--', 'claude-agent-acp']
  },
  {
    id: 'gemini',
    command: process.env.GEMINI_BIN || 'npx',
    args: process.env.GEMINI_BIN
      ? [process.env.GEMINI_ACP_FLAG || '--experimental-acp']
      : ['-y', '@google/gemini-cli', '--experimental-acp']
  },
  {
    id: 'codex-acp-adapter',
    command: 'npx',
    args: ['-y', '@agentclientprotocol/codex-acp']
  }
]

async function smoke(target) {
  const cwd = await mkdtemp(join(tmpdir(), `ola-acp-${target.id}-`))
  const child = spawn(target.command, target.args, {
    cwd,
    env: process.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: false
  })
  const stderr = []
  child.stderr.on('data', (chunk) => stderr.push(chunk.toString().slice(0, 1000)))
  const spawned = new Promise((resolve, reject) => {
    child.once('spawn', resolve)
    child.once('error', reject)
  })
  let connection
  try {
    await Promise.race([
      spawned,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('process spawn timed out')), 10_000)
      )
    ])
    const stream = ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout))
    connection = new ClientApp({ name: 'Ola ACP integration smoke' }).connect(stream)
    await connection.agent.request(
      'initialize',
      {
        protocolVersion: 1,
        clientInfo: { name: 'Ola ACP smoke', version: '1.0.8' },
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }
      },
      { cancellationSignal: AbortSignal.timeout(20_000), stopWaitingOnCancel: true }
    )
    const session = await connection.agent.request(
      'session/new',
      {
        cwd,
        mcpServers: []
      },
      { cancellationSignal: AbortSignal.timeout(20_000), stopWaitingOnCancel: true }
    )
    await connection.agent
      .request(
        'session/close',
        { sessionId: session.sessionId },
        {
          cancellationSignal: AbortSignal.timeout(5_000),
          stopWaitingOnCancel: true
        }
      )
      .catch(() => undefined)
    process.stdout.write(`${target.id}: initialize + session/new passed\n`)
    return true
  } catch (error) {
    process.stderr.write(
      `${target.id}: ${error instanceof Error ? error.message : String(error)}\n`
    )
    if (stderr.length) process.stderr.write(stderr.join(''))
    return false
  } finally {
    connection?.close()
    child.kill('SIGTERM')
    await rm(cwd, { recursive: true, force: true })
  }
}

const selectedTargets = process.env.ACP_TARGET
  ? targets.filter((target) => target.id === process.env.ACP_TARGET)
  : targets
let passed = selectedTargets.length > 0
for (const target of selectedTargets) passed = (await smoke(target)) && passed
if (!passed) process.exitCode = 1
