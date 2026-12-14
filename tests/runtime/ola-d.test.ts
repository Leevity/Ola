import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { BusinessRepository } from '../../src/runtime/storage/business-repository'
import { migrateBusinessSchema } from '../../src/runtime/storage/business-schema.mjs'
import { authorizeMessageSearchWorkspace } from '../../src/main/ipc/message-search-workspace'
import {
  HISTORY_QUERY_MAX_CODE_POINTS,
  HISTORY_SNIPPET_MAX_CODE_POINTS,
  buildSnippetAroundMatch,
  extractVisibleMessageText,
  normalizeHistoryQuery,
  sanitizeHistorySnippet,
  type HistoryHit
} from '../../src/shared/message-search'

const tempDirs: string[] = []
const repos: BusinessRepository[] = []

function createTempRepo(): { repo: BusinessRepository; dbPath: string } {
  const dir = mkdtempSync(join(tmpdir(), 'ola-d-search-'))
  tempDirs.push(dir)
  const dbPath = join(dir, 'business.db')
  const db = new DatabaseSync(dbPath)
  migrateBusinessSchema(db, { direct: true })
  db.close()
  const repo = new BusinessRepository({ path: dbPath, mode: 'direct' })
  repos.push(repo)
  return { repo, dbPath }
}

function measurePercentile(sortedMs: number[], percentile: number): number {
  if (sortedMs.length === 0) return 0
  const index = Math.min(
    sortedMs.length - 1,
    Math.max(0, Math.ceil((percentile / 100) * sortedMs.length) - 1)
  )
  return sortedMs[index]
}

describe('Task D message search contract, visibility filtering & temp SQLite behavior', () => {
  afterEach(async () => {
    while (repos.length > 0) {
      const repo = repos.pop()
      if (repo) await repo.close().catch(() => undefined)
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()
      if (dir) rmSync(dir, { recursive: true, force: true })
    }
  })

  it('validates Unicode code point limits and sanitizes legacy snippets', () => {
    expect(normalizeHistoryQuery('   ')).toBe('')
    expect(normalizeHistoryQuery('  hello  ')).toBe('hello')

    const exactly128Emoji = '🚀'.repeat(HISTORY_QUERY_MAX_CODE_POINTS)
    expect(normalizeHistoryQuery(exactly128Emoji)).toBe(exactly128Emoji)

    const tooLongEmoji = '🚀'.repeat(HISTORY_QUERY_MAX_CODE_POINTS + 1)
    expect(() => normalizeHistoryQuery(tooLongEmoji)).toThrow('HISTORY_QUERY_TOO_LONG')

    const longVisible = `${'前缀'.repeat(60)}关键词🚀${'后缀'.repeat(60)}`
    const snippet = buildSnippetAroundMatch(longVisible, '关键词🚀')
    expect(Array.from(snippet).length).toBeLessThanOrEqual(HISTORY_SNIPPET_MAX_CODE_POINTS)
    expect(snippet).toContain('关键词🚀')

    const legacyJsonSnippet = JSON.stringify([
      { type: 'thinking', text: 'secret reasoning' },
      { type: 'text', text: 'visible needle in legacy snippet' }
    ])
    expect(sanitizeHistorySnippet(legacyJsonSnippet, 'needle')).toBe(
      'visible needle in legacy snippet'
    )
    expect(
      extractVisibleMessageText({ role: 'assistant', content: '[{"type":"text","text":"broken' })
    ).toBeNull()
  })

  it('searches real SQLite across CJK, English, quotes, LIKE wildcards, emoji, tied sort_order and hidden rows', async () => {
    const { repo } = createTempRepo()

    for (const [id, workspaceId] of [
      ['s-cjk', 'local-personal'],
      ['s-special', 'local-personal'],
      ['s-tie', 'local-personal'],
      ['s-hidden', 'local-personal'],
      ['s-empty', 'local-personal'],
      ['s-other', 'team-other']
    ] as const) {
      await repo.createSession({
        id,
        title: id,
        mode: 'chat',
        workspaceId,
        createdAt: 1,
        updatedAt: 1
      })
    }

    await repo.upsertMessage({
      id: 'm-cjk-json-escaped',
      sessionId: 's-cjk',
      workspaceId: 'local-personal',
      role: 'assistant',
      content:
        '[{"type":"text","text":"\\u4e2d\\u6587\\u641c\\u7d22 \\"quoted\\" \\ud83d\\ude80"}]',
      createdAt: 1,
      updatedAt: 1,
      sortOrder: 0
    })

    await repo.upsertMessage({
      id: 'm-special-1',
      sessionId: 's-special',
      workspaceId: 'local-personal',
      role: 'user',
      content: JSON.stringify([{ type: 'text', text: 'literal 100%_done\\path "alpha"' }]),
      createdAt: 1,
      updatedAt: 1,
      sortOrder: 0
    })

    // Tied sort_order: id 'm-tie-a' must deterministically beat 'm-tie-b'
    await repo.upsertMessage({
      id: 'm-tie-b',
      sessionId: 's-tie',
      workspaceId: 'local-personal',
      role: 'assistant',
      content: 'tiebreak second',
      createdAt: 2,
      updatedAt: 2,
      sortOrder: 5
    })
    await repo.upsertMessage({
      id: 'm-tie-a',
      sessionId: 's-tie',
      workspaceId: 'local-personal',
      role: 'assistant',
      content: 'tiebreak first',
      createdAt: 1,
      updatedAt: 1,
      sortOrder: 5
    })

    // Hidden rows before visible hit in the same session
    await repo.upsertMessage({
      id: 'm-hidden-compact',
      sessionId: 's-hidden',
      workspaceId: 'local-personal',
      role: 'assistant',
      content: 'needle inside compact summary',
      meta: JSON.stringify({ compactSummary: { version: 1 } }),
      createdAt: 1,
      updatedAt: 1,
      sortOrder: 0
    })
    await repo.upsertMessage({
      id: 'm-hidden-tool',
      sessionId: 's-hidden',
      workspaceId: 'local-personal',
      role: 'assistant',
      content: JSON.stringify([
        { type: 'tool_use', id: 'tu-1', name: 'bash', input: { command: 'echo needle' } },
        { type: 'thinking', text: 'needle in thinking' }
      ]),
      createdAt: 2,
      updatedAt: 2,
      sortOrder: 1
    })
    await repo.upsertMessage({
      id: 'm-hidden-system',
      sessionId: 's-hidden',
      workspaceId: 'local-personal',
      role: 'user',
      content: '<system>needle in system</system>',
      createdAt: 3,
      updatedAt: 3,
      sortOrder: 2
    })
    await repo.upsertMessage({
      id: 'm-visible-after-hidden',
      sessionId: 's-hidden',
      workspaceId: 'local-personal',
      role: 'assistant',
      content: JSON.stringify([{ type: 'text', text: 'final visible needle' }]),
      createdAt: 4,
      updatedAt: 4,
      sortOrder: 3
    })

    // Cross-workspace message that must never leak into local-personal
    await repo.upsertMessage({
      id: 'm-other-ws',
      sessionId: 's-other',
      workspaceId: 'team-other',
      role: 'user',
      content: 'visible needle in team-other',
      createdAt: 1,
      updatedAt: 1,
      sortOrder: 0
    })

    const cjkHits = await repo.searchMessageContent<HistoryHit>('中文搜索', 'local-personal', 20)
    expect(cjkHits).toEqual([
      {
        session_id: 's-cjk',
        message_id: 'm-cjk-json-escaped',
        sort_order: 0,
        snippet: '中文搜索 "quoted" 🚀'
      }
    ])

    const wildcardHits = await repo.searchMessageContent<HistoryHit>(
      '100%_done\\path "alpha"',
      'local-personal',
      20
    )
    expect(wildcardHits).toHaveLength(1)
    expect(wildcardHits[0]).toMatchObject({
      session_id: 's-special',
      message_id: 'm-special-1',
      sort_order: 0
    })

    const tieHits = await repo.searchMessageContent<HistoryHit>('tiebreak', 'local-personal', 20)
    expect(tieHits).toEqual([
      {
        session_id: 's-tie',
        message_id: 'm-tie-a',
        sort_order: 5,
        snippet: 'tiebreak first'
      }
    ])

    const hiddenSkippedHits = await repo.searchMessageContent<HistoryHit>(
      'needle',
      'local-personal',
      20
    )
    expect(hiddenSkippedHits).toEqual([
      {
        session_id: 's-hidden',
        message_id: 'm-visible-after-hidden',
        sort_order: 3,
        snippet: 'final visible needle'
      }
    ])

    // Cross-workspace & revoked authorization guard
    expect(await repo.searchMessageContent<HistoryHit>('100%_done', 'team-other', 20)).toEqual([])
    await expect(
      authorizeMessageSearchWorkspace('team-revoked', async () => new Set(['team-other']))
    ).rejects.toThrow('message-search-workspace-unavailable')

    // Legacy hit without message_id / sort_order remains readable after sanitization
    const legacyHit: HistoryHit = {
      session_id: 's-legacy',
      snippet: sanitizeHistorySnippet('legacy plain response', 'legacy')
    }
    expect(legacyHit).toEqual({ session_id: 's-legacy', snippet: 'legacy plain response' })
  })

  it('meets performance budget (<300ms p95 at 10k rows) and records 10k/100k metrics without blocking writes', async () => {
    const { repo, dbPath } = createTempRepo()

    const seedRows = (totalRows: number): void => {
      const db = new DatabaseSync(dbPath)
      db.exec('BEGIN')
      const insertSession = db.prepare(
        `INSERT OR IGNORE INTO sessions (id, title, mode, created_at, updated_at, message_count, workspace_id)
         VALUES (?, ?, 'chat', 1, 1, 0, 'local-personal')`
      )
      const insertMessage = db.prepare(
        `INSERT OR REPLACE INTO messages (id, session_id, role, content, meta, created_at, usage, sort_order)
         VALUES (?, ?, ?, ?, NULL, ?, NULL, ?)`
      )
      const sessionCount = 197
      for (let s = 0; s < sessionCount; s += 1) {
        insertSession.run(`bench-s-${String(s).padStart(3, '0')}`, `Session ${s}`)
      }
      for (let i = 0; i < totalRows; i += 1) {
        const s = i % sessionCount
        const sortOrder = Math.floor(i / sessionCount)
        const isHit = i % 250 === 249
        const content = isHit
          ? `Benchmark message #${i} containing targetKeyword for locator validation`
          : `Routine log entry #${i} padding payload for realistic desktop history size`
        insertMessage.run(
          `bench-m-${String(i).padStart(6, '0')}`,
          `bench-s-${String(s).padStart(3, '0')}`,
          i % 2 === 0 ? 'user' : 'assistant',
          JSON.stringify([{ type: 'text', text: content }]),
          i,
          sortOrder
        )
      }
      db.exec('COMMIT')
      db.close()
    }

    // Wait for the repository worker to finish opening and migrating the database before seeding.
    await repo.searchMessageContent<HistoryHit>('initialization', 'local-personal', 1)

    // 10,000 rows benchmark + concurrent write latency
    seedRows(10_000)
    const latencies10k: number[] = []
    let lastPayload10k = 0
    for (let run = 0; run < 10; run += 1) {
      const started = performance.now()
      const hits = await repo.searchMessageContent<HistoryHit>(
        'targetKeyword',
        'local-personal',
        20
      )
      latencies10k.push(performance.now() - started)
      lastPayload10k = Buffer.byteLength(JSON.stringify(hits), 'utf8')
      expect(hits.length).toBe(20)
    }

    const writeStart = performance.now()
    const [concurrentHits, writeOk] = await Promise.all([
      repo.searchMessageContent<HistoryHit>('targetKeyword', 'local-personal', 20),
      repo.upsertMessage({
        id: 'bench-concurrent-write',
        sessionId: 'bench-s-000',
        workspaceId: 'local-personal',
        role: 'user',
        content: 'concurrent write check',
        createdAt: 999_999,
        updatedAt: 999_999,
        sortOrder: 999_999
      })
    ])
    const concurrentWriteLatencyMs = performance.now() - writeStart
    expect(writeOk).toBe(true)
    expect(concurrentHits.length).toBe(20)

    const p95_10k = measurePercentile(
      [...latencies10k].sort((a, b) => a - b),
      95
    )

    // 100,000 rows benchmark
    seedRows(100_000)
    const latencies100k: number[] = []
    let lastPayload100k = 0
    for (let run = 0; run < 5; run += 1) {
      const started = performance.now()
      const hits = await repo.searchMessageContent<HistoryHit>(
        'targetKeyword',
        'local-personal',
        20
      )
      latencies100k.push(performance.now() - started)
      lastPayload100k = Buffer.byteLength(JSON.stringify(hits), 'utf8')
      expect(hits.length).toBe(20)
    }
    const p95_100k = measurePercentile(
      [...latencies100k].sort((a, b) => a - b),
      95
    )

    console.info(
      '[Task D Benchmark]',
      JSON.stringify({
        p95_10k_ms: Number(p95_10k.toFixed(2)),
        payload_10k_bytes: lastPayload10k,
        concurrent_write_ms: Number(concurrentWriteLatencyMs.toFixed(2)),
        p95_100k_ms: Number(p95_100k.toFixed(2)),
        payload_100k_bytes: lastPayload100k
      })
    )

    expect(p95_10k).toBeLessThan(300)
  }, 30_000)
})
