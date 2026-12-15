import { describe, expect, it } from 'vitest'
import {
  DEFAULT_AUDIT_RETENTION_MS,
  RemoteAgentAuditLog,
  redactAuditSummary
} from '../../src/main/remote/agents/agent-audit'

describe('remote-agent audit & privacy center (T24)', () => {
  it('redacts secrets, tokens, and bounds summary length', () => {
    const redacted = redactAuditSummary(
      'Run tool with api_key=sk-1234567890abcdef and Bearer eyJhbGciOi.payload.sig'
    )
    expect(redacted).not.toContain('sk-1234567890abcdef')
    expect(redacted).not.toContain('eyJhbGciOi')
    expect(redacted).toContain('[REDACTED]')

    const long = redactAuditSummary('x'.repeat(300))
    expect(long.length).toBeLessThanOrEqual(160)
  })

  it('supports filtering by nodeId/sessionId/action and links runId/requestId', () => {
    const log = new RemoteAgentAuditLog()
    log.record({
      requestId: 'req-1',
      actorDeviceId: 'mobile-1',
      targetDeviceId: 'desktop-1',
      sessionId: 'as-1',
      runId: 'run-1',
      action: 'agent.prompt',
      decision: 'allowed',
      summary: 'Prompt dispatched',
      timestamp: '2026-12-14T10:00:00Z'
    })
    log.record({
      requestId: 'req-2',
      actorDeviceId: 'mobile-1',
      targetDeviceId: 'desktop-2',
      sessionId: 'as-2',
      action: 'agent.approval.resolve',
      decision: 'denied',
      summary: 'Denied shell execution',
      timestamp: '2026-12-14T10:05:00Z'
    })

    const byNode = log.query({ nodeId: 'desktop-1' })
    expect(byNode.items).toHaveLength(1)
    expect(byNode.items[0].runId).toBe('run-1')
    expect(byNode.items[0].requestId).toBe('req-1')

    const byAction = log.query({ action: 'agent.approval.resolve' })
    expect(byAction.items).toHaveLength(1)
    expect(byAction.items[0].decision).toBe('denied')
  })

  it('prunes entries older than 30-day retention and supports clear()', () => {
    const clock = Date.parse('2026-12-14T12:00:00Z')
    const log = new RemoteAgentAuditLog({ now: () => clock })
    log.record({
      requestId: 'req-old',
      actorDeviceId: 'mobile-1',
      targetDeviceId: 'desktop-1',
      action: 'agent.session.attach',
      decision: 'allowed',
      summary: 'Attached session',
      timestamp: new Date(clock - DEFAULT_AUDIT_RETENTION_MS - 1000).toISOString()
    })
    log.record({
      requestId: 'req-fresh',
      actorDeviceId: 'mobile-1',
      targetDeviceId: 'desktop-1',
      action: 'agent.session.attach',
      decision: 'allowed',
      summary: 'Attached fresh',
      timestamp: new Date(clock).toISOString()
    })

    const result = log.query()
    expect(result.items).toHaveLength(1)
    expect(result.items[0].requestId).toBe('req-fresh')

    expect(log.clear()).toBe(1)
    expect(log.size).toBe(0)
  })

  it('isolates audit entries and clear() by accountId', () => {
    const log = new RemoteAgentAuditLog()
    log.record({
      accountId: 'acc-A',
      requestId: 'req-a',
      actorDeviceId: 'mob-a',
      targetDeviceId: 'desk-a',
      action: 'agent.prompt',
      decision: 'allowed',
      summary: 'Account A prompt'
    })
    log.record({
      accountId: 'acc-B',
      requestId: 'req-b',
      actorDeviceId: 'mob-b',
      targetDeviceId: 'desk-b',
      action: 'agent.prompt',
      decision: 'allowed',
      summary: 'Account B prompt'
    })

    expect(log.query({ accountId: 'acc-A' }).items).toHaveLength(1)
    expect(log.query({ accountId: 'acc-A' }).items[0].requestId).toBe('req-a')
    expect(log.clear('acc-A')).toBe(1)
    expect(log.query({ accountId: 'acc-A' }).items).toHaveLength(0)
    expect(log.query({ accountId: 'acc-B' }).items).toHaveLength(1)
  })
})
