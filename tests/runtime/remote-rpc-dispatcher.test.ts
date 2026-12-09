import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createLocalWorkspaceAdapter,
  RemoteRpcDispatcher,
  type AcpAdapter,
  type TerminalAdapter
} from '../../src/main/remote/rpc-dispatcher'
import {
  OLA_REMOTE_RPC_VERSION,
  type RemoteRpcMessage
} from '../../src/shared/remote-terminal-protocol'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('RemoteRpcDispatcher', () => {
  it('handles terminal list, lastSeq incremental attach replay, input, resize, and live output', async () => {
    let outputListener: ((event: { id: string; seq: number; data: string }) => void) | null = null
    let exitListener: ((event: { id: string; exitCode: number }) => void) | null = null
    const inputs: Array<{ id: string; data: string }> = []
    const resizes: Array<{ id: string; cols: number; rows: number }> = []
    const sent: RemoteRpcMessage[] = []

    const terminal: TerminalAdapter = {
      list: () => [
        {
          id: 'term-1',
          workspaceId: 'local-personal',
          title: 'zsh',
          cwd: '/tmp',
          shell: '/bin/zsh',
          cols: 80,
          rows: 24,
          exited: false
        }
      ],
      getSnapshot: (id) =>
        id === 'term-1'
          ? {
              terminal: {
                id: 'term-1',
                workspaceId: 'local-personal',
                title: 'zsh',
                cwd: '/tmp',
                shell: '/bin/zsh',
                cols: 80,
                rows: 24,
                exited: false
              },
              buffer: [
                { seq: 1, data: 'old-1\n' },
                { seq: 2, data: 'old-2\n' },
                { seq: 3, data: 'new-3\n' }
              ]
            }
          : undefined,
      input: (id, data) => {
        inputs.push({ id, data })
        return { success: true }
      },
      resize: (id, cols, rows) => {
        resizes.push({ id, cols, rows })
        return { success: true }
      },
      onOutput: (listener) => {
        outputListener = listener
        return () => {
          outputListener = null
        }
      },
      onExit: (listener) => {
        exitListener = listener
        return () => {
          exitListener = null
        }
      }
    }

    const acp: AcpAdapter = {
      getSnapshot: () => ({
        sessionId: 'default',
        title: 'Test Agent',
        status: 'idle',
        seq: 0,
        entries: [],
        pendingApproval: null
      }),
      prompt: () => ({ sessionId: 'default' }),
      cancel: () => undefined,
      respond: () => undefined,
      onUpdate: () => () => undefined
    }

    const dispatcher = new RemoteRpcDispatcher({
      terminal,
      acp,
      workspace: createLocalWorkspaceAdapter(() => []),
      send: (_sessionId, msg) => sent.push(msg)
    })

    await dispatcher.dispatch('sess-1', {
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'terminal.list',
      requestId: 'req-1'
    })
    expect(sent[0]).toMatchObject({ kind: 'terminal.list.ok', requestId: 'req-1' })

    sent.length = 0
    await dispatcher.dispatch('sess-1', {
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'terminal.attach',
      terminalId: 'term-1',
      lastSeq: 1
    })
    expect(sent).toEqual([
      {
        version: OLA_REMOTE_RPC_VERSION,
        kind: 'terminal.output',
        terminalId: 'term-1',
        seq: 2,
        data: 'old-2\n'
      },
      {
        version: OLA_REMOTE_RPC_VERSION,
        kind: 'terminal.output',
        terminalId: 'term-1',
        seq: 3,
        data: 'new-3\n'
      }
    ])

    outputListener!({ id: 'term-1', seq: 4, data: 'live-4\n' })
    expect(sent[2]).toEqual({
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'terminal.output',
      terminalId: 'term-1',
      seq: 4,
      data: 'live-4\n'
    })

    await dispatcher.dispatch('sess-1', {
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'terminal.input',
      terminalId: 'term-1',
      data: 'pwd\n'
    })
    await dispatcher.dispatch('sess-1', {
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'terminal.resize',
      terminalId: 'term-1',
      cols: 120,
      rows: 40
    })
    expect(inputs).toEqual([{ id: 'term-1', data: 'pwd\n' }])
    expect(resizes).toEqual([{ id: 'term-1', cols: 120, rows: 40 }])

    exitListener!({ id: 'term-1', exitCode: 0 })
    expect(sent.at(-1)).toEqual({
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'terminal.exit',
      terminalId: 'term-1',
      exitCode: 0
    })

    dispatcher.closeSession('sess-1')
    const countBefore = sent.length
    outputListener!({ id: 'term-1', seq: 5, data: 'ignored' })
    expect(sent.length).toBe(countBefore)
    dispatcher.dispose()
  })

  it('handles ACP attach, prompt, update broadcast, and approval respond', async () => {
    let updateListener:
      | ((update: Parameters<Parameters<AcpAdapter['onUpdate']>[0]>[0]) => void)
      | null = null
    const prompts: Array<{ sessionId: string; text: string }> = []
    const responses: Array<{ requestId: string; approved: boolean }> = []
    const sent: RemoteRpcMessage[] = []

    const acp: AcpAdapter = {
      getSnapshot: () => ({
        sessionId: 'default',
        title: 'Ola Agent',
        status: 'waiting_approval',
        seq: 3,
        entries: [{ id: 'e1', role: 'user', text: 'check repo', timestamp: 1 }],
        pendingApproval: { requestId: 'apr-1', toolName: 'shell_command', summary: 'ls' }
      }),
      prompt: (sessionId, text) => {
        prompts.push({ sessionId, text })
        return { sessionId }
      },
      cancel: () => undefined,
      respond: (requestId, approved) => {
        responses.push({ requestId, approved })
      },
      onUpdate: (listener) => {
        updateListener = listener
        return () => {
          updateListener = null
        }
      }
    }

    const dispatcher = new RemoteRpcDispatcher({
      terminal: {
        list: () => [],
        getSnapshot: () => undefined,
        input: () => ({ success: true }),
        resize: () => ({ success: true }),
        onOutput: () => () => undefined,
        onExit: () => () => undefined
      },
      acp,
      workspace: createLocalWorkspaceAdapter(() => []),
      send: (_sessionId, msg) => sent.push(msg)
    })

    await dispatcher.dispatch('sess-acp', {
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'acp.attach',
      sessionId: 'default'
    })
    expect(sent[0]).toMatchObject({
      kind: 'acp.snapshot',
      snapshot: { sessionId: 'default', pendingApproval: { requestId: 'apr-1' } }
    })

    await dispatcher.dispatch('sess-acp', {
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'acp.prompt',
      sessionId: 'default',
      text: 'run git status'
    })
    expect(prompts).toEqual([{ sessionId: 'default', text: 'run git status' }])

    updateListener!({
      sessionId: 'default',
      seq: 4,
      text: 'working...',
      status: 'working',
      pendingApproval: null
    })
    expect(sent.at(-1)).toMatchObject({ kind: 'acp.update', seq: 4, text: 'working...' })

    await dispatcher.dispatch('sess-acp', {
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'acp.respond',
      requestId: 'apr-1',
      approved: true
    })
    expect(responses).toEqual([{ requestId: 'apr-1', approved: true }])
    dispatcher.dispose()
  })

  it('reads workspace files inside root and rejects path traversal escapes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ola-rpc-ws-'))
    tempDirs.push(root)
    mkdirSync(join(root, 'src'))
    writeFileSync(join(root, 'src', 'hello.txt'), 'hello world', 'utf8')

    const sent: RemoteRpcMessage[] = []
    const dispatcher = new RemoteRpcDispatcher({
      terminal: {
        list: () => [],
        getSnapshot: () => undefined,
        input: () => ({ success: true }),
        resize: () => ({ success: true }),
        onOutput: () => () => undefined,
        onExit: () => () => undefined
      },
      acp: {
        getSnapshot: () => ({
          sessionId: 'default',
          title: 'Agent',
          status: 'idle',
          seq: 0,
          entries: []
        }),
        prompt: () => ({ sessionId: 'default' }),
        cancel: () => undefined,
        respond: () => undefined,
        onUpdate: () => () => undefined
      },
      workspace: createLocalWorkspaceAdapter(() => [{ id: 'p1', name: 'Demo', rootPath: root }]),
      send: (_sessionId, msg) => sent.push(msg)
    })

    await dispatcher.dispatch('sess-ws', {
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'workspace.files',
      requestId: 'ws-1',
      path: 'src/hello.txt'
    })
    expect(sent[0]).toMatchObject({
      kind: 'workspace.files.ok',
      requestId: 'ws-1',
      kindType: 'file',
      content: 'hello world'
    })

    await dispatcher.dispatch('sess-ws', {
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'workspace.files',
      requestId: 'ws-bad',
      path: '../../etc/passwd'
    })
    expect(sent[1]).toMatchObject({
      kind: 'rpc.error',
      requestId: 'ws-bad',
      code: 'RPC_FAILED'
    })

    await dispatcher.dispatch('sess-ws', {
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'workspace.files',
      requestId: 'ws-abs-bad',
      path: '/etc/passwd'
    })
    expect(sent[2]).toMatchObject({
      kind: 'rpc.error',
      requestId: 'ws-abs-bad',
      code: 'RPC_FAILED'
    })
    dispatcher.dispose()
  })
})
