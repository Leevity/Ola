import { execFile, spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'

const exec = promisify(execFile)

it('reports environment and auth readiness in doctor command', async () => {
  await exec(process.execPath, ['scripts/build-ts-runtime.mjs'])
  const cli = resolve('out/runtime/cli.mjs')
  const dataDir = await mkdtemp(join(tmpdir(), 'ola-cli-doctor-'))
  try {
    const res = await exec(process.execPath, [cli, 'doctor', '--data-dir', dataDir])
    const report = JSON.parse(res.stdout) as {
      version: string
      loggedIn: boolean
      dataDirectory: string
    }
    expect(report.version).toBe('1.0.9')
    expect(report.loggedIn).toBe(false)
    expect(report.dataDirectory).toBe(resolve(dataDir))
  } finally {
    await rm(dataDir, { recursive: true, force: true })
  }
}, 15000)

it('runs interactive chat session with slash commands and multi-turn streaming', async () => {
  await exec(process.execPath, ['scripts/build-ts-runtime.mjs'])
  const cli = resolve('out/runtime/cli.mjs')
  const dataDir = await mkdtemp(join(tmpdir(), 'ola-cli-chat-'))
  const modelServer = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end('data: {"choices":[{"delta":{"content":"interactive reply"}}]}\n\ndata: [DONE]\n\n')
  })
  await new Promise<void>((r) => modelServer.listen(0, '127.0.0.1', r))
  const port = (modelServer.address() as { port: number }).port

  try {
    const child = spawn(
      process.execPath,
      [
        cli,
        'chat',
        '--base-url',
        `http://127.0.0.1:${port}/v1`,
        '--model',
        'mock-chat',
        '--data-dir',
        dataDir
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] }
    )
    let stdout = ''
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })

    child.stdin.write('/status\n')
    child.stdin.write('hello interactive\n')
    await expect.poll(() => stdout.includes('interactive reply')).toBe(true)
    child.stdin.write('/clear\n')
    child.stdin.write('/exit\n')

    const exitCode = await new Promise<number | null>((resolveExit) => {
      child.once('exit', (code) => resolveExit(code))
    })
    expect(exitCode).toBe(0)
    expect(stdout).toContain('Ola CLI v1.0.9')
    expect(stdout).toContain('interactive reply')
    expect(stdout).toContain('Conversation history cleared.')
  } finally {
    await new Promise<void>((r) => modelServer.close(() => r()))
    await rm(dataDir, { recursive: true, force: true })
  }
}, 15000)
