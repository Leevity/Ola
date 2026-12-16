import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'

const exec = promisify(execFile)

it('authenticates via device link, selects team workspace/model, and runs --print through managed gateway', async () => {
  await exec(process.execPath, ['scripts/build-ts-runtime.mjs'])
  const cli = resolve('out/runtime/cli.mjs')
  const dataDir = await mkdtemp(join(tmpdir(), 'ola-cli-auth-'))

  let pollCount = 0
  let receivedPublicKey = ''
  let ticketIssued = 0
  let gatewayAuthHeader = ''
  let loggedOut = false

  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      const bodyText = Buffer.concat(chunks).toString('utf8')
      const body = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : {}
      const url = req.url ?? '/'

      if (url === '/api/oauth/device/start' && req.method === 'POST') {
        receivedPublicKey = String(body.publicKey ?? '')
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            deviceCode: 'dev-code-123',
            userCode: 'ABCD-EFGH',
            verificationUri: 'http://127.0.0.1/auth/device',
            verificationUriComplete: 'http://127.0.0.1/auth/device?user_code=ABCD-EFGH',
            expiresIn: 600,
            interval: 1
          })
        )
        return
      }
      if (url === '/api/oauth/device/token' && req.method === 'POST') {
        pollCount++
        if (pollCount === 1) {
          res.writeHead(400, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ code: 'authorization_pending', error: 'pending' }))
          return
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            accessToken: 'ola-jwt-access-token',
            tokenType: 'Bearer',
            expiresIn: 86400,
            accountId: 'acc-1',
            email: 'dev@ola.test',
            displayName: 'Dev User',
            deviceId: 'dev-cli-1',
            nodeId: 'node-dev-cli-1'
          })
        )
        return
      }
      if (url === '/api/account/workspaces' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            workspaces: [
              { id: 'local-personal', kind: 'personal', name: 'Personal', role: 'owner' },
              { id: 'team-alpha', kind: 'team', name: 'Alpha Team', role: 'member' }
            ]
          })
        )
        return
      }
      if (url === '/api/account/workspaces/team-alpha/model-resources' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            resources: [
              {
                id: 'res-gpt-4o',
                model: 'gpt-4o',
                providerName: 'openai',
                displayName: 'GPT-4o',
                enabled: true,
                isDefault: true,
                protocol: 'openai-chat'
              }
            ]
          })
        )
        return
      }
      if (url === '/api/account/model-access-ticket' && req.method === 'POST') {
        ticketIssued++
        expect(body.workspaceId).toBe('team-alpha')
        expect(body.resourceId).toBe('res-gpt-4o')
        expect(body.deviceId).toBe('dev-cli-1')
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            ticket: 'short-lived-model-ticket',
            expiresAt: Math.floor(Date.now() / 1000) + 300
          })
        )
        return
      }
      if (url === '/v1/chat/completions' && req.method === 'POST') {
        gatewayAuthHeader = String(req.headers.authorization ?? '')
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.end('data: {"choices":[{"delta":{"content":"managed ok"}}]}\n\ndata: [DONE]\n\n')
        return
      }
      if (url === '/api/devices/dev-cli-1/heartbeat' && req.method === 'POST') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ device: { id: 'dev-cli-1', isOnline: true } }))
        return
      }
      if (url === '/api/auth/logout' && req.method === 'POST') {
        loggedOut = true
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ success: true }))
        return
      }
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: `unexpected ${req.method} ${url}` }))
    })
  })

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as { port: number }).port
  const baseUrl = `http://127.0.0.1:${port}`

  try {
    const versionRes = await exec(process.execPath, [cli, '--version'])
    expect(versionRes.stdout.trim()).toBe('1.0.9')

    const loginRes = await exec(process.execPath, [
      cli,
      'login',
      '--server',
      baseUrl,
      '--no-browser',
      '--poll-ms',
      '250',
      '--data-dir',
      dataDir
    ])
    expect(loginRes.stdout).toContain(
      'Verification URL: http://127.0.0.1/auth/device?user_code=ABCD-EFGH'
    )
    expect(loginRes.stdout).toContain('User Code: ABCD-EFGH')
    expect(loginRes.stdout).toContain('"nodeId": "node-dev-cli-1"')
    expect(Buffer.from(receivedPublicKey, 'base64url').length).toBe(32)

    if (process.platform !== 'win32') {
      const authFileMode = (await stat(join(dataDir, 'cli-auth.json'))).mode & 0o777
      expect(authFileMode).toBe(0o600)
    }

    const whoamiRes = await exec(process.execPath, [cli, 'whoami', '--data-dir', dataDir])
    expect(JSON.parse(whoamiRes.stdout).email).toBe('dev@ola.test')

    await exec(process.execPath, [cli, 'workspace', 'use', 'team-alpha', '--data-dir', dataDir])
    await exec(process.execPath, [cli, 'model', 'use', 'res-gpt-4o', '--data-dir', dataDir])

    const printRes = await exec(process.execPath, [cli, '--print', 'hello', '--data-dir', dataDir])
    expect(printRes.stdout.trim()).toBe('managed ok')
    expect(ticketIssued).toBe(1)
    expect(gatewayAuthHeader).toBe('Bearer short-lived-model-ticket')

    const hbRes = await exec(process.execPath, [cli, 'node', 'heartbeat', '--data-dir', dataDir])
    expect(JSON.parse(hbRes.stdout).ok).toBe(true)

    await exec(process.execPath, [cli, 'logout', '--data-dir', dataDir])
    expect(loggedOut).toBe(true)
    await expect(readFile(join(dataDir, 'cli-auth.json'), 'utf8')).rejects.toThrow()
  } finally {
    await new Promise<void>((r) => server.close(() => r()))
    await rm(dataDir, { recursive: true, force: true })
  }
}, 20000)
