import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolContext } from '../../src/runtime/tools/tool-executor'
import type { RunSpec } from '../../src/shared/runtime/contracts'

const mockSpawn = vi.fn()
const mockResolveExternalAcpAgent = vi.fn()
const mockGetAcpMcpServerConfigs = vi.fn()
const mockMaterializeAcpMcpConfig = vi.fn()
const mockRemoveAcpMcpConfig = vi.fn()
const mockKillProcessTree = vi.fn()

let notificationHandler: ((event: { params: Record<string, unknown> }) => void) | null = null
let permissionHandler:
  | ((event: { params: Record<string, unknown> }) => Promise<Record<string, unknown>>)
  | null = null
const mockAgentRequest = vi.fn()
const mockConnectionClose = vi.fn()

vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.0' }
}))
vi.mock('node:child_process', () => ({
  spawn: (...args: unknown[]) => mockSpawn(...args)
}))
vi.mock('@agentclientprotocol/sdk', () => ({
  ndJsonStream: () => ({}),
  ClientApp: class {
    onNotification(method: string, handler: (event: { params: Record<string, unknown> }) => void) {
      if (method === 'session/update') notificationHandler = handler
    }
    onRequest(
      method: string,
      handler: (event: { params: Record<string, unknown> }) => Promise<Record<string, unknown>>
    ) {
      if (method === 'session/request_permission') permissionHandler = handler
    }
    connect() {
      return {
        agent: { request: (...args: unknown[]) => mockAgentRequest(...args) },
        close: () => mockConnectionClose()
      }
    }
  }
}))
vi.mock('../../src/main/acp/acp-config-store', () => ({
  resolveExternalAcpAgent: (...args: unknown[]) => mockResolveExternalAcpAgent(...args)
}))
vi.mock('../../src/main/ipc/mcp-handlers', () => ({
  getAcpMcpServerConfigs: (...args: unknown[]) => mockGetAcpMcpServerConfigs(...args)
}))
vi.mock('../../src/main/ipc/shell-environment', () => ({
  buildShellEnvironment: () => ({})
}))
vi.mock('../../src/main/lib/ola-data-root', () => ({
  olaDataRoot: () => '/tmp/ola-test-data'
}))
vi.mock('../../src/main/acp/mcp-config-file', () => ({
  materializeAcpMcpConfig: (...args: unknown[]) => mockMaterializeAcpMcpConfig(...args),
  removeAcpMcpConfig: (...args: unknown[]) => mockRemoveAcpMcpConfig(...args)
}))
vi.mock('../../src/main/acp/process-tree', () => ({
  killProcessTree: (...args: unknown[]) => mockKillProcessTree(...args)
}))

import { runExternalAcpDelegation } from '../../src/main/acp/acp-delegation-runner'

function createFakeChild() {
  const child = new EventEmitter() as EventEmitter & {
    stdin: PassThrough
    stdout: PassThrough
    stderr: PassThrough
  }
  child.stdin = new PassThrough()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  return child
}

function makeContext(overrides: Partial<ToolContext> = {}): ToolContext {
  const run: RunSpec = {
    runId: 'run-1',
    taskId: 'task-1',
    requestId: 'req-1',
    traceId: 'trace-1',
    sessionId: 'sess-1',
    workspaceId: 'local-personal',
    environmentId: 'local',
    conversationMode: 'acp',
    modelSource: { kind: 'local', providerId: 'p', modelId: 'm' },
    prompt: 'test',
    unattended: false
  }
  return {
    run,
    signal: new AbortController().signal,
    ...overrides
  }
}

describe('runExternalAcpDelegation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    notificationHandler = null
    permissionHandler = null
    mockGetAcpMcpServerConfigs.mockResolvedValue([])
    mockMaterializeAcpMcpConfig.mockResolvedValue('/tmp/ola-test-data/mcp-1.json')
    mockRemoveAcpMcpConfig.mockResolvedValue(undefined)
    mockResolveExternalAcpAgent.mockResolvedValue({
      id: 'codex',
      name: 'Codex CLI',
      enabled: true,
      command: 'codex',
      args: ['--acp'],
      permissionMode: 'read-only',
      mcpServerIds: ['srv-1'],
      supportsMcpConfig: true,
      mcpConfigFlag: '--mcp-config'
    })
  })

  it('streams agent_message_chunk progress and cleans up MCP config on completion', async () => {
    const child = createFakeChild()
    mockSpawn.mockReturnValue(child)
    mockGetAcpMcpServerConfigs.mockResolvedValue([{ id: 'srv-1', name: 'S1' }])

    mockAgentRequest.mockImplementation(async (method: string) => {
      if (method === 'initialize') return {}
      if (method === 'session/new') return { sessionId: 'acp-sess-1' }
      if (method === 'session/prompt') {
        notificationHandler?.({
          params: {
            sessionId: 'acp-sess-1',
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { text: 'Hello from external ACP' }
            }
          }
        })
        notificationHandler?.({
          params: {
            sessionId: 'acp-sess-1',
            update: {
              sessionUpdate: 'tool_call',
              title: 'Run tests',
              status: 'running'
            }
          }
        })
        return {}
      }
      return {}
    })

    const progressEvents: Array<Record<string, unknown>> = []
    const result = await runExternalAcpDelegation({
      agentId: 'codex',
      prompt: 'Analyze repo',
      context: makeContext({
        emitProgress: (payload) => progressEvents.push(payload)
      })
    })

    expect(result).toMatchObject({
      agentId: 'codex',
      agentName: 'Codex CLI',
      status: 'completed',
      report: 'Hello from external ACP'
    })
    expect(progressEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          backend: 'external-acp',
          agentId: 'codex',
          kind: 'delta',
          text: 'Hello from external ACP'
        }),
        expect.objectContaining({
          backend: 'external-acp',
          agentId: 'codex',
          kind: 'tool_call',
          title: 'Run tests',
          status: 'running'
        })
      ])
    )
    expect(mockConnectionClose).toHaveBeenCalledTimes(1)
    expect(mockKillProcessTree).toHaveBeenCalledWith(child, 'SIGTERM')
    expect(mockRemoveAcpMcpConfig).toHaveBeenCalledWith('/tmp/ola-test-data/mcp-1.json')
  })

  it('fails fast with ACP_CLI_NOT_FOUND on ENOENT spawn error', async () => {
    const child = createFakeChild()
    mockSpawn.mockReturnValue(child)
    mockAgentRequest.mockImplementation(() => new Promise(() => {}))

    const promise = runExternalAcpDelegation({
      agentId: 'codex',
      prompt: 'Check',
      context: makeContext()
    })

    await vi.waitFor(() => expect(mockSpawn).toHaveBeenCalled())
    const err = Object.assign(new Error('spawn codex ENOENT'), { code: 'ENOENT' })
    child.emit('error', err)

    const result = await promise
    expect(result.status).toBe('failed')
    expect(result.reason).toContain('ACP_CLI_NOT_FOUND: codex')
    expect(mockKillProcessTree).toHaveBeenCalledWith(child, 'SIGTERM')
  })

  it('cancels cleanly on AbortSignal and rejects permission requests in read-only mode', async () => {
    const child = createFakeChild()
    mockSpawn.mockReturnValue(child)
    const controller = new AbortController()

    mockAgentRequest.mockImplementation(async (method: string) => {
      if (method === 'initialize') return {}
      if (method === 'session/new') return { sessionId: 'acp-sess-2' }
      if (method === 'session/prompt') {
        const perm = await permissionHandler?.({
          params: {
            sessionId: 'acp-sess-2',
            toolCall: { name: 'Bash' },
            options: [
              { optionId: 'allow', kind: 'allow_once' },
              { optionId: 'deny', kind: 'reject_once' }
            ]
          }
        })
        expect(perm).toEqual({ outcome: { outcome: 'selected', optionId: 'deny' } })
        controller.abort()
        throw new Error('aborted')
      }
      return {}
    })

    const result = await runExternalAcpDelegation({
      agentId: 'codex',
      prompt: 'Run command',
      context: makeContext({ signal: controller.signal })
    })

    expect(result).toMatchObject({
      status: 'cancelled',
      reason: 'RUN_CANCELLED'
    })
    expect(mockKillProcessTree).toHaveBeenCalledWith(child, 'SIGTERM')
  })
})
