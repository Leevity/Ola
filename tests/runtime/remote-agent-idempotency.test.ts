import { describe, expect, it } from 'vitest'
import {
  AgentRequestLedger,
  buildIdempotencyKey,
  computeActionDigest
} from '../../src/main/remote/agents/agent-request-ledger'

describe('AgentRequestLedger & atomic approvals (T08)', () => {
  it('executes duplicate prompt at most once and rejects same key with different payload', async () => {
    const ledger = new AgentRequestLedger()
    let calls = 0
    const key = buildIdempotencyKey({
      accountId: 'acc-1',
      sourceNodeId: 'm1',
      targetNodeId: 'd1',
      requestId: 'req-1'
    })
    const digestA = computeActionDigest('agent.prompt', { sessionId: 's1', text: 'hello' })
    const digestB = computeActionDigest('agent.prompt', { sessionId: 's1', text: 'different' })

    const first = await ledger.executeOnce(key, digestA, async () => {
      calls += 1
      return { result: { ok: true }, runId: 'run-1' }
    })
    expect(first.deduplicated).toBe(false)
    expect(first.entry.runId).toBe('run-1')

    const second = await ledger.executeOnce(key, digestA, async () => {
      calls += 1
      return { result: { ok: true }, runId: 'run-2' }
    })
    expect(second.deduplicated).toBe(true)
    expect(second.entry.runId).toBe('run-1')
    expect(calls).toBe(1)

    await expect(
      ledger.executeOnce(key, digestB, async () => ({ result: { ok: true } }))
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' })
  })

  it('guarantees atomic single-decision approval resolution under concurrent calls', async () => {
    const ledger = new AgentRequestLedger()
    let providerCalls = 0
    const runOne = () =>
      ledger.resolveApprovalOnce(
        { sessionId: 's1', approvalId: 'appr-1', revision: 1, decision: 'approve' },
        async () => {
          providerCalls += 1
          await new Promise((r) => setTimeout(r, 10))
          return { resolvedAt: '2026-12-14T10:00:00Z' }
        }
      )

    const [a, b] = await Promise.allSettled([runOne(), runOne()])
    const fulfilled = [a, b].filter((r) => r.status === 'fulfilled')
    const rejected = [a, b].filter((r) => r.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect(providerCalls).toBe(1)
  })
})
