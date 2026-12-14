import { describe, expect, it } from 'vitest'
import {
  LocalPtyAgentProvider,
  type LocalPtyManagerLike,
  type MonotonicTerminalRecord
} from '../../src/main/remote/agents/local-pty-provider'
import type { AgentProviderContext } from '../../src/main/remote/agents/agent-session-types'

const ctx: AgentProviderContext = {
  accountId: 'acc-1',
  sourceNodeId: 'node-m1',
  targetNodeId: 'node-d1',
  connectionId: 'conn-1',
  grantId: 'grant-1',
  allowedActions: new Set(['terminal.read', 'terminal.input', 'terminal.resize'])
}

function createMockPtyManager(): {
  manager: LocalPtyManagerLike
  emitOutput: (id: string, data: string) => void
  emitExit: (id: string, exitCode: number) => void
  records: Map<string, MonotonicTerminalRecord>
  killed: string[]
} {
  const MAX_BYTES = 64 * 1024
  const records = new Map<string, MonotonicTerminalRecord>()
  const outputListeners = new Set<(ev: { id: string; seq: number; data: string }) => void>()
  const exitListeners = new Set<(ev: { id: string; exitCode: number }) => void>()
  const killed: string[] = []

  const seed = (id: string, workspaceId: string) => {
    records.set(id, {
      id,
      workspaceId,
      title: `Shell ${id}`,
      shell: '/bin/zsh',
      cwd: '/tmp',
      cols: 80,
      rows: 24,
      createdAt: Date.now(),
      nextSeq: 1,
      firstAvailableSeq: 1,
      buffer: []
    })
  }
  seed('term-shared', 'ws-1')
  seed('term-private', 'ws-1')

  return {
    records,
    killed,
    emitOutput: (id, data) => {
      const rec = records.get(id)!
      const chunk = { seq: rec.nextSeq++, data }
      rec.buffer.push(chunk)
      let bytes = rec.buffer.reduce((acc, c) => acc + Buffer.byteLength(c.data, 'utf8'), 0)
      while (bytes > MAX_BYTES && rec.buffer.length > 0) {
        const dropped = rec.buffer.shift()!
        bytes -= Buffer.byteLength(dropped.data, 'utf8')
      }
      rec.firstAvailableSeq = rec.buffer.length > 0 ? rec.buffer[0].seq : rec.nextSeq
      outputListeners.forEach((l) => l({ id, ...chunk }))
    },
    emitExit: (id, exitCode) => {
      const rec = records.get(id)!
      rec.exitCode = exitCode
      exitListeners.forEach((l) => l({ id, exitCode }))
    },
    manager: {
      list: (ws) => [...records.values()].filter((r) => !ws || r.workspaceId === ws),
      get: (id) => records.get(id),
      input: (id) => {
        const rec = records.get(id)
        if (!rec) return { success: false, error: 'not found' }
        if (rec.exitCode !== undefined) return { success: false, error: 'exited' }
        return { success: true }
      },
      resize: (id) => {
        const rec = records.get(id)
        if (!rec) return { success: false, error: 'not found' }
        if (rec.exitCode !== undefined) return { success: false, error: 'exited' }
        return { success: true }
      },
      onOutput: (cb) => {
        outputListeners.add(cb)
        return () => outputListeners.delete(cb)
      },
      onExit: (cb) => {
        exitListeners.add(cb)
        return () => exitListeners.delete(cb)
      }
    }
  }
}

describe('LocalPtyAgentProvider & monotonic seq replay (T06)', () => {
  it('shares only explicitly opted-in terminals, preserves monotonic seq across >64KiB eviction, and blocks writes after exit', async () => {
    const mock = createMockPtyManager()
    let writeEnabled = true
    const provider = new LocalPtyAgentProvider({
      nodeId: 'node-d1',
      manager: mock.manager,
      isTerminalShared: (term) => term.id === 'term-shared',
      isWriteEnabled: () => writeEnabled
    })

    // Only shared terminal is visible
    const listed = provider.listSessions(ctx)
    expect(listed.map((s) => s.sessionId)).toEqual(['term-shared'])

    const attachment = await provider.attach(ctx, 'term-shared')
    const seenSeqs: number[] = []
    const seenTypes: string[] = []
    attachment.subscribe((ev) => {
      if (ev.seq !== undefined) seenSeqs.push(ev.seq)
      seenTypes.push(ev.eventType)
    })

    // Normal UTF-8 multibyte output
    mock.emitOutput('term-shared', '你好世界\n')
    // Single chunk > 64 KiB evicts entire buffer; next seq must STILL advance monotonically!
    mock.emitOutput('term-shared', 'A'.repeat(70 * 1024))
    mock.emitOutput('term-shared', 'tail-after-eviction\n')

    expect(seenSeqs).toEqual([1, 2, 3])
    const replay = await attachment.getEventsAfter!(0)
    expect(replay.firstAvailableSeq).toBe(3)
    expect(replay.highWaterSeq).toBe(3)
    expect(replay.events.map((e) => e.seq)).toEqual([3])

    // Write works before exit
    const writeRes = await provider.terminalInput(ctx, 'term-shared', 'echo ok\n')
    expect(writeRes.acceptedBytes).toBe(8)

    // Exit emits terminal.exited after output and blocks subsequent writes
    mock.emitExit('term-shared', 0)
    expect(seenTypes.at(-1)).toBe('terminal.exited')
    await expect(provider.terminalInput(ctx, 'term-shared', 'ls\n')).rejects.toMatchObject({
      code: 'SESSION_EXITED'
    })

    // Detach never kills PTY
    attachment.detach()
    expect(mock.killed).toEqual([])

    // Write disabled blocks writes cleanly
    writeEnabled = false
    await expect(provider.terminalInput(ctx, 'term-shared', 'ls\n')).rejects.toMatchObject({
      code: 'CAPABILITY_DENIED'
    })
  })
})
