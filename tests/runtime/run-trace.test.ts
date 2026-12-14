import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { RunTraceStore } from '../../src/runtime/core/run-trace'

describe('RunTraceStore diagnostics (A17/A18)', () => {
  it('records runs and spans with durations, links requestId, and redacts secrets', () => {
    let clock = Date.parse('2026-12-14T12:00:00Z')
    const store = new RunTraceStore({ maxRuns: 5, now: () => clock })

    store.startRun({ runId: 'run-1', sessionId: 'sess-1', requestId: 'req-42' })
    const span = store.startSpan({
      runId: 'run-1',
      kind: 'tool',
      name: 'shell.exec',
      requestId: 'req-42',
      metadata: {
        apiKey: 'sk-supersecret123456',
        command: 'echo token=my-secret-value',
        exitCode: 0
      }
    })

    clock += 250
    store.endSpan('run-1', span.spanId, 'ok', { bytes: 128 })
    clock += 50
    const completed = store.endRun('run-1', 'ok')

    expect(completed?.durationMs).toBe(300)
    expect(completed?.spans).toHaveLength(1)
    expect(completed?.spans[0].durationMs).toBe(250)
    expect(completed?.spans[0].metadata?.apiKey).toBe('[REDACTED]')
    expect(String(completed?.spans[0].metadata?.command)).not.toContain('my-secret-value')
    expect(completed?.spans[0].metadata?.bytes).toBe(128)

    const linked = store.findByRequestId('req-42')
    expect(linked).toHaveLength(1)
    expect(linked[0].runId).toBe('run-1')

    const exported = store.exportRedactedJson('run-1')
    expect(exported).toContain('ola-run-trace/v1')
    expect(exported).not.toContain('sk-supersecret123456')
  })

  it('bounds stored runs via ring buffer eviction', () => {
    const store = new RunTraceStore({ maxRuns: 5 })
    for (let i = 1; i <= 8; i++) {
      store.startRun({ runId: `run-${i}` })
    }
    const list = store.listRuns(20)
    expect(list).toHaveLength(5)
    expect(store.getRun('run-1')).toBeUndefined()
    expect(store.getRun('run-8')).toBeDefined()
  })

  it('enforces zero Electron/Main/Renderer imports inside src/runtime/core/run-trace.ts', () => {
    const source = readFileSync(
      resolve(__dirname, '../../src/runtime/core/run-trace.ts'),
      'utf8'
    )
    expect(source).not.toMatch(/from\s+['"]electron['"]/)
    expect(source).not.toMatch(/from\s+['"][^'"]*\/main\//)
    expect(source).not.toMatch(/from\s+['"][^'"]*\/renderer\//)
  })
})
