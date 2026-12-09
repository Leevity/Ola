import { execFile, spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'

const exec = promisify(execFile)

it('speaks pure NDJSON ACP JSON-RPC 2.0 over stdio for initialize, session/new, and session/prompt', async () => {
  await exec(process.execPath, ['scripts/build-ts-runtime.mjs'])
  const modelServer = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end('data: {"choices":[{"delta":{"content":"hello from acp"}}]}\n\ndata: [DONE]\n\n')
  })
  await new Promise<void>((r) => modelServer.listen(0, '127.0.0.1', r))
  const port = (modelServer.address() as { port: number }).port

  const child = spawn(
    process.execPath,
    [
      resolve('out/runtime/cli.mjs'),
      '--acp',
      '--base-url',
      `http://127.0.0.1:${port}/v1`,
      '--model',
      'mock-acp'
    ],
    { stdio: ['pipe', 'pipe', 'pipe'] }
  )

  const messages: Array<Record<string, unknown>> = []
  let stderr = ''
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8')
  })
  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity })
  rl.on('line', (line) => {
    // Every single stdout line must be valid JSON-RPC (never stray logs)
    const parsed = JSON.parse(line) as Record<string, unknown>
    expect(parsed.jsonrpc).toBe('2.0')
    messages.push(parsed)
  })

  const waitForResponse = async (id: number): Promise<Record<string, unknown>> => {
    await expect.poll(() => messages.some((m) => m.id === id)).toBe(true)
    return messages.find((m) => m.id === id) as Record<string, unknown>
  }

  try {
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`
    )
    const initRes = await waitForResponse(1)
    const initResult = initRes.result as {
      protocolVersion: number
      agentInfo: { name: string }
    }
    expect(initResult.protocolVersion).toBe(1)
    expect(initResult.agentInfo.name).toBe('ola-cli')

    child.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: process.cwd() } })}\n`
    )
    const newRes = await waitForResponse(2)
    const sessionId = (newRes.result as { sessionId: string }).sessionId
    expect(sessionId).toBeTruthy()

    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'session/prompt',
        params: {
          sessionId,
          prompt: [{ type: 'text', text: 'say hi' }]
        }
      })}\n`
    )
    const promptRes = await waitForResponse(3)
    expect((promptRes.result as { stopReason: string }).stopReason).toBe('end_turn')

    const chunks = messages.filter(
      (m) =>
        m.method === 'session/update' &&
        (m.params as { update?: { sessionUpdate?: string } })?.update?.sessionUpdate ===
          'agent_message_chunk'
    )
    const combinedText = chunks
      .map(
        (m) =>
          (m.params as { update?: { content?: { text?: string } } })?.update?.content?.text ?? ''
      )
      .join('')
    expect(combinedText).toBe('hello from acp')
    expect(stderr).not.toContain('invalid JSON-RPC')
  } finally {
    child.stdin.end()
    child.kill('SIGTERM')
    await new Promise<void>((r) => modelServer.close(() => r()))
  }
}, 20000)
