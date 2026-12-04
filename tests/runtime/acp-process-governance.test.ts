import { AgentApp, ndJsonStream } from '@agentclientprotocol/sdk'
import { EventEmitter } from 'node:events'
import { Readable, Writable, PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => {
  const closedListeners: Array<() => void> = []
  const ownerWindow = {
    webContents: { id: 1 },
    isDestroyed: () => false,
    once(event: string, listener: () => void) {
      if (event === 'closed') closedListeners.push(listener)
    },
    emit(event: string) {
      if (event === 'closed') {
        for (const listener of closedListeners.splice(0)) listener()
      }
    },
    removeAllListeners() {
      closedListeners.length = 0
    }
  }
  return {
    events: [] as Array<{ type: string; sessionId: string; status?: string; reason?: string }>,
    spawnCalls: [] as Array<{ command: string; args: string[]; options: Record<string, unknown> }>,
    resumedSessionIds: [] as string[],
    promptDeferreds: [] as Array<() => void>,
    nextSessionCounter: 1,
    nextPid: 90001,
    ownerWindow,
    spawn: vi.fn()
  }
})

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', getVersion: () => '1.0.8' },
  BrowserWindow: {
    fromWebContents: (sender: unknown) =>
      sender === state.ownerWindow.webContents ? state.ownerWindow : null
  }
}))
vi.mock('node:child_process', () => ({ spawn: (...args: unknown[]) => state.spawn(...args) }))
vi.mock('../../src/main/db/usage-events-dao', () => ({ addUsageEvent: vi.fn() }))
vi.mock('../../src/main/db/projects-dao', () => ({ getProject: vi.fn().mockResolvedValue(null) }))
vi.mock('../../src/main/window-ipc', () => ({
  getRegisteredWindowWorkspace: () => 'workspace-1',
  safeSendMessagePackToWindow: (_window: unknown, _channel: string, event: unknown) => {
    state.events.push(event as (typeof state.events)[number])
  }
}))
vi.mock('../../src/main/acp/agent-scanner', () => ({
  readAgentScanCache: async () => ({
    scannedAt: Date.now(),
    entries: {
      'test-agent': {
        found: true,
        executablePath: '/fake/test-agent',
        version: '1.2.3',
        fingerprint: 'test'
      }
    }
  })
}))
vi.mock('../../src/main/acp/catalog-loader', () => ({
  loadAgentCatalog: () => [
    {
      schemaVersion: 1,
      id: 'test-agent',
      name: 'Test agent',
      verified: true,
      detect: { executables: ['test-agent'], versionArgs: ['--version'], versionRegex: '.*' },
      capabilities: {
        supportsAcp: true,
        supportsResume: true,
        supportsModelSelect: false,
        supportsEffort: false,
        supportsAdditionalDirs: false,
        supportsMcpConfig: false
      },
      acp: { mode: 'native', args: ['--acp'], dialectId: 'default' }
    }
  ]
}))
vi.mock('../../src/main/ipc/shell-environment', () => ({ buildShellEnvironment: () => ({}) }))
vi.mock('../../src/main/ipc/mcp-handlers', () => ({
  getAcpMcpServerConfigs: async () => []
}))
vi.mock('../../src/main/providers/provider-main-store', () => ({
  resolveMainProviderModel: () => null,
  resolveMainProviderSecret: async () => null
}))

import { AcpSessionManager } from '../../src/main/acp/acp-session-manager'

function makeFakeProcess(holdPrompts = false) {
  const pid = state.nextPid++
  const child = Object.assign(new EventEmitter(), {
    pid,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn((signal: string) => {
      child.stdin.end()
      child.stdout.end()
      child.stderr.end()
      child.emit('exit', null, signal)
      return true
    })
  })
  const agent = new AgentApp()
  agent.onRequest('initialize', () => ({ protocolVersion: 1 }))
  agent.onRequest('session/new', () => ({ sessionId: `remote-${state.nextSessionCounter++}` }))
  agent.onRequest('session/resume', ({ params }) => {
    state.resumedSessionIds.push(params.sessionId)
    return {}
  })
  agent.onRequest('session/close', () => ({}))
  agent.onRequest('session/prompt', async () => {
    if (holdPrompts) {
      await new Promise<void>((resolve) => {
        state.promptDeferreds.push(resolve)
      })
    }
    return { stopReason: 'end_turn' }
  })
  agent.connect(
    ndJsonStream(
      Writable.toWeb(child.stdout) as WritableStream<Uint8Array>,
      Readable.toWeb(child.stdin) as ReadableStream<Uint8Array>
    )
  )
  queueMicrotask(() => child.emit('spawn'))
  return child
}

describe('ACP multi-process and orphan governance', () => {
  const managers: AcpSessionManager[] = []
  let killSpy: ReturnType<typeof vi.spyOn>
  const killedTreePids: Array<{ pid: number; signal: string }> = []

  beforeEach(() => {
    state.events = []
    state.spawnCalls = []
    state.resumedSessionIds = []
    state.promptDeferreds = []
    state.nextSessionCounter = 1
    state.nextPid = 90001
    killedTreePids.length = 0
    state.ownerWindow.removeAllListeners()
    state.spawn
      .mockReset()
      .mockImplementation((command: string, args: string[], options: Record<string, unknown>) => {
        state.spawnCalls.push({ command, args, options })
        return makeFakeProcess(false)
      })
    killSpy = vi.spyOn(process, 'kill').mockImplementation(((
      pid: number,
      signal?: NodeJS.Signals | number
    ) => {
      killedTreePids.push({ pid, signal: String(signal ?? 'SIGTERM') })
      return true
    }) as typeof process.kill)
  })

  afterEach(async () => {
    killSpy.mockRestore()
    await Promise.all(managers.splice(0).map((manager) => manager.disposeAll()))
  })

  it('evicts the oldest idle session into hibernation when concurrency cap is reached and throws if all slots are busy', async () => {
    let holdPrompts = true
    state.spawn.mockImplementation(
      (command: string, args: string[], options: Record<string, unknown>) => {
        state.spawnCalls.push({ command, args, options })
        return makeFakeProcess(holdPrompts)
      }
    )

    const manager = new AcpSessionManager({
      maxConcurrentSessions: 2,
      idleTimeoutMs: 60_000,
      idleSweepIntervalMs: 0
    })
    managers.push(manager)
    const ipcEvent = { sender: state.ownerWindow.webContents } as never

    const first = await manager.create(
      { workspaceId: 'workspace-1', agentId: 'test-agent', cwd: process.cwd() },
      ipcEvent
    )
    const second = await manager.create(
      { workspaceId: 'workspace-1', agentId: 'test-agent', cwd: process.cwd() },
      ipcEvent
    )

    // 3rd session hibernates the oldest idle session (first) cleanly.
    const third = await manager.create(
      { workspaceId: 'workspace-1', agentId: 'test-agent', cwd: process.cwd() },
      ipcEvent
    )
    expect(manager.getGovernanceSnapshot()).toEqual({ activeCount: 2, hibernatedCount: 1 })
    expect(
      state.events.some(
        (event) =>
          event.sessionId === first.sessionId &&
          event.type === 'acp:status' &&
          event.status === 'hibernated' &&
          event.reason === 'capacity_evicted'
      )
    ).toBe(true)

    // Make both active sessions busy; 4th create must reject.
    const p2 = manager.prompt(second.sessionId, 'run 2')
    const p3 = manager.prompt(third.sessionId, 'run 3')
    await new Promise((resolve) => setTimeout(resolve, 10))
    await expect(
      manager.create(
        { workspaceId: 'workspace-1', agentId: 'test-agent', cwd: process.cwd() },
        ipcEvent
      )
    ).rejects.toThrow('Maximum concurrent ACP sessions reached')

    holdPrompts = false
    for (const done of state.promptDeferreds.splice(0)) done()
    await Promise.all([p2, p3])
  })

  it('sweeps idle sessions into hibernation and cold-resumes via session/resume on prompt()', async () => {
    const manager = new AcpSessionManager({
      maxConcurrentSessions: 4,
      idleTimeoutMs: 500,
      idleSweepIntervalMs: 0
    })
    managers.push(manager)
    const ipcEvent = { sender: state.ownerWindow.webContents } as never

    const { sessionId } = await manager.create(
      { workspaceId: 'workspace-1', agentId: 'test-agent', cwd: process.cwd() },
      ipcEvent
    )
    expect(manager.getGovernanceSnapshot()).toEqual({ activeCount: 1, hibernatedCount: 0 })

    const swept = await manager.sweepIdleSessions(Date.now() + 1_000)
    expect(swept).toEqual([sessionId])
    expect(manager.getGovernanceSnapshot()).toEqual({ activeCount: 0, hibernatedCount: 1 })

    // Sending a prompt wakes the hibernated session seamlessly with session/resume.
    const result = await manager.prompt(sessionId, 'continue work')
    expect(result).toEqual({ success: true })
    expect(state.resumedSessionIds).toEqual(['remote-1'])
    expect(manager.getGovernanceSnapshot()).toEqual({ activeCount: 1, hibernatedCount: 0 })
  })

  it('kills entire process groups synchronously on disposeAllSync and tears down on window close', async () => {
    const manager = new AcpSessionManager({
      maxConcurrentSessions: 4,
      idleTimeoutMs: 60_000,
      idleSweepIntervalMs: 0
    })
    managers.push(manager)
    const ipcEvent = { sender: state.ownerWindow.webContents } as never

    await manager.create(
      { workspaceId: 'workspace-1', agentId: 'test-agent', cwd: process.cwd() },
      ipcEvent
    )
    state.ownerWindow.emit('closed')
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(manager.getGovernanceSnapshot()).toEqual({ activeCount: 0, hibernatedCount: 0 })

    await manager.create(
      { workspaceId: 'workspace-1', agentId: 'test-agent', cwd: process.cwd() },
      ipcEvent
    )
    manager.disposeAllSync()
    expect(manager.getGovernanceSnapshot()).toEqual({ activeCount: 0, hibernatedCount: 0 })
    if (process.platform !== 'win32') {
      expect(killedTreePids.some((entry) => entry.pid < 0 && entry.signal === 'SIGKILL')).toBe(true)
    }
  })
})
