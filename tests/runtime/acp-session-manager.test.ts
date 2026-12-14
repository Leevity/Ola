import { AgentApp, ndJsonStream } from '@agentclientprotocol/sdk'
import { EventEmitter } from 'node:events'
import { PassThrough, Readable, Writable } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  addUsageEvent: vi.fn(),
  events: [] as unknown[],
  usageNotifications: [] as unknown[],
  getProject: vi.fn(),
  spawn: vi.fn(),
  configureAgent: null as ((agent: unknown) => void) | null,
  webContents: { id: 1 },
  ownerWindow: {
    webContents: { id: 1 },
    isDestroyed: () => false
  }
}))
state.ownerWindow.webContents = state.webContents

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', getVersion: () => '1.0.8' },
  BrowserWindow: {
    fromWebContents: (sender: unknown) => (sender === state.webContents ? state.ownerWindow : null)
  }
}))
vi.mock('node:child_process', () => ({ spawn: (...args: unknown[]) => state.spawn(...args) }))
vi.mock('../../src/main/db/usage-events-dao', () => ({ addUsageEvent: state.addUsageEvent }))
vi.mock('../../src/main/db/projects-dao', () => ({ getProject: state.getProject }))
vi.mock('../../src/main/window-ipc', () => ({
  getRegisteredWindowWorkspace: () => 'workspace-1',
  safeSendMessagePackToWindow: (_window: unknown, _channel: string, event: unknown) =>
    state.events.push(event),
  safeSendMessagePackToWorkspaceWindows: (
    workspaceId: string,
    channel: string,
    payload: unknown
  ) => state.usageNotifications.push({ workspaceId, channel, payload })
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
        supportsResume: false,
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

function makeFakeProcess(): EventEmitter & {
  stdin: PassThrough
  stdout: PassThrough
  stderr: PassThrough
  kill: ReturnType<typeof vi.fn>
} {
  const child = Object.assign(new EventEmitter(), {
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
  state.configureAgent?.(agent)
  agent.connect(
    ndJsonStream(
      Writable.toWeb(child.stdout) as WritableStream<Uint8Array>,
      Readable.toWeb(child.stdin) as ReadableStream<Uint8Array>
    )
  )
  queueMicrotask(() => child.emit('spawn'))
  return child
}

describe('ACP session manager', () => {
  beforeEach(() => {
    state.events = []
    state.usageNotifications = []
    state.addUsageEvent.mockReset().mockResolvedValue(undefined)
    state.getProject.mockReset().mockResolvedValue(null)
    state.spawn.mockReset().mockImplementation(() => makeFakeProcess())
    state.configureAgent = (rawAgent) => {
      const agent = rawAgent as AgentApp
      agent.onRequest('initialize', () => ({ protocolVersion: 1 }))
      agent.onRequest('session/new', () => ({ sessionId: 'agent-session-1' }))
      agent.onRequest('session/close', () => ({}))
      agent.onRequest('session/prompt', async ({ params, client }) => {
        await client.notify('session/update', {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: 'usage_update',
            used: 42,
            size: 128,
            _meta: { input_tokens: 12, output_tokens: 7, cached_read_tokens: 3 }
          }
        })
        await client.notify('session/update', {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            messageId: 'message-1',
            content: { type: 'text', text: 'hello from ACP' }
          }
        })
        const permission = await client.request('session/request_permission', {
          sessionId: params.sessionId,
          toolCall: {
            toolCallId: 'call-1',
            name: 'Bash',
            title: 'Run command',
            status: 'pending'
          },
          options: [
            { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
            { optionId: 'reject', name: 'Reject', kind: 'reject_once' }
          ]
        })
        expect(permission.outcome).toEqual({ outcome: 'selected', optionId: 'allow' })
        return { stopReason: 'end_turn' }
      })
    }
  })

  it('creates an owned session, bridges approval and usage, and cleans up', async () => {
    const manager = new AcpSessionManager()
    const event = { sender: state.webContents } as never
    const { sessionId } = await manager.create(
      {
        workspaceId: 'workspace-1',
        agentId: 'test-agent',
        cwd: process.cwd(),
        permissionMode: 'standard'
      },
      event
    )

    expect(manager.assertOwner(sessionId, event)).toBeUndefined()
    expect(() => manager.assertOwner(sessionId, { sender: { id: 2 } } as never)).toThrow(
      'ACP session owner mismatch'
    )

    const prompting = manager.prompt(sessionId, 'Say hello')
    await vi.waitFor(() => {
      expect(
        state.events.some((item) => (item as { type?: string }).type === 'acp:permission_request')
      ).toBe(true)
    })
    const permissionEvent = state.events.find(
      (item) => (item as { type?: string }).type === 'acp:permission_request'
    ) as { request: { requestId: string } }
    expect(manager.respond(sessionId, permissionEvent.request.requestId, 'allow_once')).toEqual({
      success: true
    })
    await expect(prompting).resolves.toEqual({ success: true })

    expect(state.events).toContainEqual(
      expect.objectContaining({ type: 'acp:delta', text: 'hello from ACP', channel: 'text' })
    )
    expect(state.events).toContainEqual(
      expect.objectContaining({ type: 'acp:turn_done', stopReason: 'end_turn' })
    )
    expect(state.addUsageEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        workspace_id: 'workspace-1',
        session_id: sessionId,
        source_kind: 'external-acp:test-agent',
        input_tokens: 12,
        output_tokens: 7,
        cache_read_tokens: 3,
        context_tokens: 42
      })
    )
    await expect(manager.close(sessionId)).resolves.toEqual({ success: true })
    expect(state.spawn.mock.results[0].value.kill).toHaveBeenCalledWith('SIGTERM')
  })

  it('notifies the workspace only after the usage event finished persisting', async () => {
    // The release handle is assigned inside the promise executor, which TypeScript cannot see
    // from here, so it starts as a no-op instead of a nullable value that narrows to never.
    let releaseWrite: () => void = () => undefined
    state.addUsageEvent.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          releaseWrite = () => resolve()
        })
    )

    const manager = new AcpSessionManager()
    const { sessionId } = await manager.create(
      {
        workspaceId: 'workspace-1',
        agentId: 'test-agent',
        cwd: process.cwd(),
        permissionMode: 'standard'
      },
      { sender: state.webContents } as never
    )

    const prompting = manager.prompt(sessionId, 'Say hello')
    await vi.waitFor(() => {
      expect(
        state.events.some((item) => (item as { type?: string }).type === 'acp:permission_request')
      ).toBe(true)
    })
    const permissionEvent = state.events.find(
      (item) => (item as { type?: string }).type === 'acp:permission_request'
    ) as { request: { requestId: string } }
    manager.respond(sessionId, permissionEvent.request.requestId, 'allow_once')

    // The write is in flight: a status row must not be told to refresh a total that is not
    // durable yet.
    await vi.waitFor(() => expect(state.addUsageEvent).toHaveBeenCalled())
    expect(state.usageNotifications).toHaveLength(0)

    releaseWrite()
    await expect(prompting).resolves.toEqual({ success: true })
    await vi.waitFor(() => expect(state.usageNotifications).toHaveLength(1))
    expect(state.usageNotifications[0]).toEqual({
      workspaceId: 'workspace-1',
      channel: 'usage:session-recorded',
      payload: { workspaceId: 'workspace-1', sessionId }
    })

    await manager.close(sessionId)
  })

  it('disconnects and settles pending approval when the ACP process exits', async () => {
    const manager = new AcpSessionManager()
    const { sessionId } = await manager.create(
      {
        workspaceId: 'workspace-1',
        agentId: 'test-agent',
        cwd: process.cwd(),
        permissionMode: 'standard'
      },
      { sender: state.webContents } as never
    )

    const prompting = manager.prompt(sessionId, 'Run a command').catch((error: unknown) => error)
    await vi.waitFor(() => {
      expect(
        state.events.some((item) => (item as { type?: string }).type === 'acp:permission_request')
      ).toBe(true)
    })

    const child = state.spawn.mock.results[0].value as unknown as {
      kill: (signal: string) => boolean
    }
    child.kill('SIGKILL')
    const error = await prompting

    expect(error).toBeInstanceOf(Error)
    expect(
      state.events.some(
        (item) =>
          (item as { type?: string; status?: string }).type === 'acp:status' &&
          (item as { status?: string }).status === 'disconnected'
      )
    ).toBe(true)
    expect(state.addUsageEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        session_id: sessionId,
        source_kind: 'external-acp:test-agent',
        input_tokens: 12,
        output_tokens: 7
      })
    )
    await manager.close(sessionId)
  })

  it('rejects concurrent prompt calls while a turn is already running', async () => {
    const manager = new AcpSessionManager()
    const { sessionId } = await manager.create(
      {
        workspaceId: 'workspace-1',
        agentId: 'test-agent',
        cwd: process.cwd(),
        permissionMode: 'standard'
      },
      { sender: state.webContents } as never
    )

    const firstPrompt = manager.prompt(sessionId, 'First turn').catch(() => undefined)
    await vi.waitFor(() => {
      expect(
        state.events.some((item) => (item as { type?: string }).type === 'acp:permission_request')
      ).toBe(true)
    })

    await expect(manager.prompt(sessionId, 'Concurrent turn')).rejects.toThrow(
      'ACP session is busy'
    )

    await manager.close(sessionId)
    await firstPrompt
  })
})
