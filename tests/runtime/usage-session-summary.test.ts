import { afterEach, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { BusinessRepository } from '../../src/runtime/storage/business-repository'
import {
  createSessionUsageRequestTracker,
  mapSessionUsageRow,
  sessionUsageKey,
  shouldApplySessionUsageResult,
  type SessionUsageSummaryRow
} from '../../src/renderer/src/lib/session-usage-summary'

let repository: BusinessRepository | undefined
let root: string | undefined

afterEach(async () => {
  await repository?.close()
  if (root) await rm(root, { recursive: true, force: true })
  repository = undefined
  root = undefined
})

async function openRepository(): Promise<BusinessRepository> {
  root = await mkdtemp(join(tmpdir(), 'ola-session-usage-'))
  repository = new BusinessRepository({ path: join(root, 'data.db'), mode: 'direct' })
  return repository
}

/** Usage events are bound to an existing session, so the fixtures create them first. */
async function seedSessions(repo: BusinessRepository, ids: string[]): Promise<void> {
  for (const [index, id] of ids.entries()) {
    await repo.createSession({
      id,
      title: id,
      mode: 'chat',
      createdAt: 1_000 + index,
      updatedAt: 1_000 + index,
      workspaceId: 'team-a'
    })
  }
}

it('aggregates every persisted event of one session, including repeats of one message', async () => {
  const repo = await openRepository()
  await seedSessions(repo, ['session-a', 'session-b'])
  // `input_tokens` is the whole prompt for a provider that already reports its cached part
  // inside it, so the stored billable column is what the status row must count.
  await repo.addUsageEvent({
    id: 'usage-1',
    workspace_id: 'team-a',
    created_at: 1_000,
    source_kind: 'chat',
    session_id: 'session-a',
    message_id: 'message-1',
    input_tokens: 4_000,
    billable_input_tokens: 1_000,
    output_tokens: 200,
    cache_read_tokens: 3_000,
    cache_creation_tokens: 500,
    total_cost_usd: 0.25,
    total_ms: 2_000,
    tps: 40,
    request_finished_at: 1_000
  })
  // A second model request inside the same assistant message must still be counted: the
  // single source of truth is the usage event id, never the message id.
  await repo.addUsageEvent({
    id: 'usage-2',
    workspace_id: 'team-a',
    created_at: 2_000,
    source_kind: 'chat',
    session_id: 'session-a',
    message_id: 'message-1',
    input_tokens: 900,
    billable_input_tokens: 400,
    output_tokens: 100,
    cache_read_tokens: 500,
    cache_creation_tokens: 0,
    total_cost_usd: null,
    total_ms: 1_000,
    tps: 25,
    request_finished_at: 2_000
  })
  // Another session in the same workspace must never leak into this aggregate.
  await repo.addUsageEvent({
    id: 'usage-other-session',
    workspace_id: 'team-a',
    created_at: 3_000,
    source_kind: 'chat',
    session_id: 'session-b',
    input_tokens: 9_999,
    output_tokens: 9_999,
    total_cost_usd: 9,
    total_ms: 1_000,
    tps: 999,
    request_finished_at: 3_000
  })

  const row = await repo.sessionUsageSummary<SessionUsageSummaryRow>({
    workspaceId: 'team-a',
    sessionId: 'session-a'
  })

  expect(row).toMatchObject({
    request_count: 2,
    input_tokens: 1_400,
    output_tokens: 300,
    cache_read_tokens: 3_500,
    cache_creation_tokens: 500,
    priced_requests: 1,
    known_cost_usd: 0.25,
    unpriced_requests: 1,
    latest_tps: 25
  })

  const summary = mapSessionUsageRow(row)
  expect(summary.requestCount).toBe(2)
  // The cached part of a prompt is never added to the input total a second time.
  expect(summary.cacheHitRate).toBeCloseTo(3_500 / 4_900, 10)
  // A partly priced session reports the known part only; it is never a complete total.
  expect(summary.knownCostUsd).toBe(0.25)
  expect(summary.unpricedRequests).toBe(1)
  expect(summary.latestTps).toBe(25)
})

it('falls back to the raw columns for an event written without a billable column', async () => {
  const repo = await openRepository()
  await seedSessions(repo, ['session-a'])
  await repo.addUsageEvent({
    id: 'usage-legacy',
    workspace_id: 'team-a',
    created_at: 1_000,
    source_kind: 'acp',
    session_id: 'session-a',
    input_tokens: 1_000,
    output_tokens: 10,
    cache_read_tokens: 300,
    cache_creation_tokens: 100,
    total_ms: 1_000,
    tps: 10,
    request_finished_at: 1_000
  })

  const row = await repo.sessionUsageSummary<SessionUsageSummaryRow>({
    workspaceId: 'team-a',
    sessionId: 'session-a'
  })
  expect(row?.input_tokens).toBe(600)
  expect(mapSessionUsageRow(row).cacheHitRate).toBeCloseTo(300 / 900, 10)
})

it('reports an empty session without inventing a ratio, a speed or a cost', async () => {
  const repo = await openRepository()
  const row = await repo.sessionUsageSummary<SessionUsageSummaryRow>({
    workspaceId: 'team-a',
    sessionId: 'session-empty'
  })

  expect(row).toMatchObject({
    request_count: 0,
    input_tokens: 0,
    output_tokens: 0,
    cache_read_tokens: 0,
    cache_creation_tokens: 0,
    priced_requests: 0,
    known_cost_usd: 0,
    unpriced_requests: 0,
    latest_tps: null
  })

  const summary = mapSessionUsageRow(row)
  expect(summary.cacheHitRate).toBeNull()
  expect(summary.latestTps).toBeNull()
  expect(summary.knownCostUsd).toBeNull()
})

it('keeps a speed unknown when no finished request recorded its own duration', async () => {
  const repo = await openRepository()
  await seedSessions(repo, ['session-a'])
  await repo.addUsageEvent({
    id: 'usage-no-duration',
    workspace_id: 'team-a',
    created_at: 1_000,
    source_kind: 'chat',
    session_id: 'session-a',
    input_tokens: 10,
    output_tokens: 10,
    tps: 120,
    total_ms: null,
    request_finished_at: 1_000
  })
  await repo.addUsageEvent({
    id: 'usage-zero-duration',
    workspace_id: 'team-a',
    created_at: 2_000,
    source_kind: 'chat',
    session_id: 'session-a',
    input_tokens: 10,
    output_tokens: 10,
    tps: 240,
    total_ms: 0,
    request_finished_at: 2_000
  })

  const row = await repo.sessionUsageSummary<SessionUsageSummaryRow>({
    workspaceId: 'team-a',
    sessionId: 'session-a'
  })
  expect(row?.latest_tps).toBeNull()
  expect(mapSessionUsageRow(row).latestTps).toBeNull()
})

it('never aggregates another workspace through the same session id', async () => {
  const repo = await openRepository()
  await seedSessions(repo, ['session-shared-id'])
  await repo.addUsageEvent({
    id: 'usage-team-a',
    workspace_id: 'team-a',
    created_at: 1_000,
    source_kind: 'chat',
    session_id: 'session-shared-id',
    input_tokens: 700,
    output_tokens: 300,
    total_cost_usd: 1.5,
    total_ms: 1_000,
    tps: 30,
    request_finished_at: 1_000
  })

  const foreign = await repo.sessionUsageSummary<SessionUsageSummaryRow>({
    workspaceId: 'team-b',
    sessionId: 'session-shared-id'
  })
  expect(foreign).toMatchObject({ request_count: 0, input_tokens: 0, latest_tps: null })
  expect(mapSessionUsageRow(foreign).knownCostUsd).toBeNull()
})

it('refuses a late answer for another session and a stale answer for the same one', () => {
  const tracker = createSessionUsageRequestTracker()
  const keyA = sessionUsageKey('team-a', 'session-a')
  const keyB = sessionUsageKey('team-a', 'session-b')
  const versionA = tracker.next(keyA)

  expect(
    shouldApplySessionUsageResult({
      activeKey: keyA,
      resultKey: keyA,
      activeVersion: tracker.current(keyA),
      resultVersion: versionA
    })
  ).toBe(true)

  // The pane switched to B while A was still in flight: A's answer must not paint B.
  const versionB = tracker.next(keyB)
  expect(
    shouldApplySessionUsageResult({
      activeKey: keyB,
      resultKey: keyA,
      activeVersion: tracker.current(keyB),
      resultVersion: versionA
    })
  ).toBe(false)

  // A newer request for the same key supersedes the older one.
  const newerVersionA = tracker.next(keyA)
  expect(
    shouldApplySessionUsageResult({
      activeKey: keyA,
      resultKey: keyA,
      activeVersion: tracker.current(keyA),
      resultVersion: versionA
    })
  ).toBe(false)
  expect(
    shouldApplySessionUsageResult({
      activeKey: keyA,
      resultKey: keyA,
      activeVersion: tracker.current(keyA),
      resultVersion: newerVersionA
    })
  ).toBe(true)
  expect(versionB).toBe(1)
})
