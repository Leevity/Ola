import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RunJournal } from '../../src/runtime/storage/run-journal'
import { RunScheduler } from '../../src/runtime/scheduler/run-scheduler'
import { LocalModelTransport } from '../../src/runtime/providers/transport'
import { chatCodec } from '../../src/runtime/providers/chat-codec'
import {
  RuntimeError,
  parseRunSpec,
  sanitizeUpstreamReason,
  type RunSpec
} from '../../src/shared/runtime/contracts'

const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn()
})

const spec = (id: string): RunSpec => ({
  runId: id,
  taskId: id,
  requestId: id,
  traceId: id,
  workspaceId: 'local-personal',
  sessionId: id,
  environmentId: 'local',
  modelSource: { kind: 'local', providerId: 'lan', modelId: 'qwen' },
  prompt: 'hello',
  unattended: true
})

describe('upstream failure reason pass-through', () => {
  it('redacts credentials, folds control characters and bounds the reason', () => {
    expect(sanitizeUpstreamReason('  upstream   said\nno  ')).toBe('upstream said no')
    expect(sanitizeUpstreamReason('key sk-abcdefgh12345678 rejected')).toBe(
      'key [redacted] rejected'
    )
    expect(sanitizeUpstreamReason('authorization: Bearer abcdefgh.12345678')).toBe('[redacted]')
    expect(sanitizeUpstreamReason('api_key=secret-value')).toBe('[redacted]')
    expect(sanitizeUpstreamReason('invalid "client_secret": "sensitive value"')).toBe(
      'invalid "[redacted]'
    )
    expect(sanitizeUpstreamReason('token rejected: eyJabc.abcdef.abcd')).toBe(
      'token rejected: [redacted]'
    )
    expect(sanitizeUpstreamReason('a'.repeat(300))).toBe(`${'a'.repeat(240)}…`)
    expect(sanitizeUpstreamReason('   ')).toBeUndefined()
    expect(sanitizeUpstreamReason(undefined)).toBeUndefined()
    expect(sanitizeUpstreamReason(42)).toBeUndefined()
  })

  it('carries the provider message and status out of a failed model request', async () => {
    const run = parseRunSpec(spec('transport-reason'))
    const transport = new LocalModelTransport(
      async () => ({
        protocol: 'openai-chat' as const,
        model: 'model',
        baseUrl: 'https://example.test',
        apiKey: 'secret'
      }),
      async () =>
        new Response(
          JSON.stringify({ error: { message: 'invalid api key sk-abcdefgh12345678' } }),
          { status: 401, headers: { 'content-type': 'application/json' } }
        )
    )
    const failure = await transport
      .request(
        run,
        { protocol: 'openai-chat', model: 'model' },
        { endpoint: 'chat/completions', body: {} },
        new AbortController().signal
      )
      .catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(RuntimeError)
    const runtimeError = failure as RuntimeError
    expect(runtimeError.code).toBe('PROVIDER_AUTH_REQUIRED')
    expect(runtimeError.upstreamStatus).toBe(401)
    expect(runtimeError.upstreamReason).toBe('invalid api key [redacted]')
  })

  it('captures a chat-completions error frame even when the HTTP stream opened successfully', async () => {
    const frame = { error: { message: 'upstream rejected sk-abcdefgh12345678' } }
    const deltas = chatCodec.decode(
      new Response(`data: ${JSON.stringify(frame)}\n\n`),
      {
        run: parseRunSpec(spec('chat-stream-error')),
        messages: [],
        tools: [],
        signal: new AbortController().signal
      },
      { protocol: 'openai-chat', model: 'model' }
    )
    await expect(deltas[Symbol.asyncIterator]().next()).rejects.toMatchObject({
      code: 'PROVIDER_REQUEST_FAILED',
      upstreamReason: 'upstream rejected [redacted]'
    })
  })

  it('persists the reason and status on the failed run status event', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ola-upstream-reason-'))
    cleanup.push(() => rm(dir, { recursive: true, force: true }))
    const journal = new RunJournal(join(dir, 'runs.db'))
    cleanup.push(() => journal.close())
    const scheduler = new RunScheduler(
      journal,
      async () => {
        throw new RuntimeError(
          'PROVIDER_REQUEST_FAILED',
          undefined,
          502,
          'upstream gateway is unavailable'
        )
      },
      async () => undefined
    )
    cleanup.push(() => scheduler.stop())
    await scheduler.initialize()
    await scheduler.submit(spec('reason-run'))
    await expect
      .poll(async () => (await journal.snapshot('reason-run', 'local-personal'))?.run.status)
      .toBe('failed')
    const snapshot = await journal.snapshot('reason-run', 'local-personal')
    const terminal = snapshot?.events.at(-1)
    expect(terminal?.type).toBe('run.status')
    expect(terminal?.data).toEqual({
      status: 'failed',
      reason: 'PROVIDER_REQUEST_FAILED',
      upstreamStatus: 502,
      upstreamReason: 'upstream gateway is unavailable'
    })
  })

  it('keeps a plain error usable by sanitizing its own message', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ola-upstream-plain-'))
    cleanup.push(() => rm(dir, { recursive: true, force: true }))
    const journal = new RunJournal(join(dir, 'runs.db'))
    cleanup.push(() => journal.close())
    const scheduler = new RunScheduler(
      journal,
      async () => {
        throw new Error('tool exploded\nwith detail')
      },
      async () => undefined
    )
    cleanup.push(() => scheduler.stop())
    await scheduler.initialize()
    await scheduler.submit(spec('plain-run'))
    await expect
      .poll(async () => (await journal.snapshot('plain-run', 'local-personal'))?.run.status)
      .toBe('failed')
    const snapshot = await journal.snapshot('plain-run', 'local-personal')
    expect(snapshot?.events.at(-1)?.data).toEqual({
      status: 'failed',
      reason: 'EXECUTION_FAILED',
      upstreamReason: 'tool exploded with detail'
    })
  })
})
