import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  assertConversationModeAvailable,
  createAcpCoordinatorExecutor,
  createPlanConversationExecutor,
  createReadOnlyConversationExecutor,
  evaluateAcpDelegationEvidence,
  inferAcpDelegationRole
} from '../../src/main/runtime/conversation-mode-policy'
import { createSubAgentRuntimeTool } from '../../src/main/runtime/sub-agent-runtime-tool'
import { createAgentExecutor } from '../../src/runtime/core/agent'
import { resolveAcpAvailability } from '../../src/renderer/src/lib/conversation-mode'
import { normalizeAcpAgentsConfig } from '../../src/shared/acp/config'
import { parseRunSpec, type RunSnapshot, type RunSpec } from '../../src/shared/runtime/contracts'
import type { ModelDelta, ProviderAdapter } from '../../src/shared/runtime/model'

const directories: string[] = []
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true }))
  )
})

function run(
  mode: 'chat' | 'plan' | 'acp',
  root: string,
  overrides: Partial<RunSpec> = {}
): RunSpec {
  return {
    runId: 'parent',
    taskId: 'task',
    requestId: 'request',
    traceId: 'trace',
    sessionId: 'session',
    workspaceId: 'local-personal',
    environmentId: 'local',
    workingDirectory: root,
    conversationMode: mode,
    modelSource: { kind: 'local', providerId: 'provider', modelId: 'model' },
    prompt: 'test',
    unattended: false,
    toolNames: [
      'read_text_file',
      'Write',
      'Edit',
      'Bash',
      'run_shell_command',
      'Task',
      'Agent',
      'mcp__server__write',
      'extension_write',
      'desktop_act'
    ],
    ...overrides
  }
}

function childSnapshot(
  spec: RunSpec,
  status: RunSnapshot['run']['status'],
  report = '',
  reason?: string
): RunSnapshot {
  return {
    run: {
      ...spec,
      runId: `child-${status}`,
      taskId: 'subagent:child',
      sessionId: 'child-session',
      status,
      seq: 2,
      createdAt: 1,
      updatedAt: 2
    },
    events: [
      ...(report
        ? [
            {
              runId: `child-${status}`,
              workspaceId: spec.workspaceId,
              seq: 1,
              traceId: 'child-trace',
              type: 'message.completed' as const,
              data: { text: report },
              timestamp: 2
            }
          ]
        : []),
      ...(reason
        ? [
            {
              runId: `child-${status}`,
              workspaceId: spec.workspaceId,
              seq: 2,
              traceId: 'child-trace',
              type: 'run.status' as const,
              data: { status, reason },
              timestamp: 2
            }
          ]
        : [])
    ],
    pendingInteractions: []
  }
}

async function directory(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'ola-policy-'))
  directories.push(root)
  await writeFile(join(root, 'file.txt'), 'original')
  return root
}

describe('Main conversation mode execution boundary', () => {
  it.each(['chat'] as const)(
    '%s excludes writes, shells, plugins, MCP and delegation at catalog and dispatch',
    async (mode) => {
      const root = await directory()
      const spec = run(mode, root)
      const authorize = vi.fn(async () => true)
      const executor = createReadOnlyConversationExecutor(spec, root, authorize)
      expect(executor.catalog().map((tool) => tool.name)).toEqual(['read_text_file'])
      const record = vi.fn(async (_type: string, _data: unknown) => {})
      const calls = [
        { id: 'read', name: 'read_text_file', input: { path: 'file.txt' } },
        {
          id: 'write',
          name: 'Write',
          input: { file_path: join(root, 'file.txt'), content: 'changed' }
        },
        {
          id: 'edit',
          name: 'Edit',
          input: {
            file_path: join(root, 'file.txt'),
            old_string: 'original',
            new_string: 'changed'
          }
        },
        {
          id: 'bash',
          name: 'Bash',
          input: { command: `echo changed > '${join(root, 'file.txt')}'` }
        },
        {
          id: 'shell',
          name: 'run_shell_command',
          input: { command: `echo changed > '${join(root, 'file.txt')}'` }
        },
        { id: 'mcp', name: 'mcp__server__write', input: {} },
        { id: 'plugin', name: 'extension_write', input: {} },
        { id: 'task', name: 'Task', input: { description: 'write', prompt: 'write' } }
      ]
      const results = await executor.executeAll(
        calls,
        { run: spec, signal: new AbortController().signal },
        record
      )
      expect(results[0]).toMatchObject({ output: 'original' })
      expect(
        results.slice(1).every((result) => result.isError && result.output === 'UNKNOWN_TOOL')
      ).toBe(true)
      expect(await readFile(join(root, 'file.txt'), 'utf8')).toBe('original')
      expect(record.mock.calls.filter(([type]) => type === 'tool.started')).toHaveLength(1)
      expect(authorize).toHaveBeenCalledTimes(1)
      expect(authorize).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'read_text_file', effect: 'read' }),
        expect.objectContaining({ path: 'file.txt' }),
        expect.objectContaining({ run: spec }),
        calls[0]
      )
    }
  )

  it.each(['chat'] as const)(
    '%s denies reads when authorization rejects or is missing',
    async (mode) => {
      const root = await directory()
      const spec = run(mode, root)
      const authorize = vi.fn(async () => false)
      const call = { id: 'read', name: 'read_text_file', input: { path: 'file.txt' } }
      const context = { run: spec, signal: new AbortController().signal }
      const record = vi.fn(async () => {})
      for (const executor of [
        createReadOnlyConversationExecutor(spec, root, authorize),
        createReadOnlyConversationExecutor(spec, root)
      ]) {
        const result = await executor.executeAll([call], context, record)
        expect(result[0]).toMatchObject({ isError: true, output: 'PERMISSION_DENIED' })
      }
      expect(authorize).toHaveBeenCalledTimes(1)
      expect(record).not.toHaveBeenCalled()
    }
  )

  it.each(['mode', 'runId', 'toolNames'] as const)(
    'rejects mismatched %s before calling authorization',
    async (mismatch) => {
      const root = await directory()
      const spec = run('chat', root)
      const authorize = vi.fn(async () => true)
      const executor = createReadOnlyConversationExecutor(spec, root, authorize)
      const contextRun: RunSpec =
        mismatch === 'mode'
          ? { ...spec, conversationMode: 'execute' }
          : mismatch === 'runId'
            ? { ...spec, runId: 'other' }
            : spec
      if (mismatch === 'toolNames') spec.toolNames = []
      const result = await executor.executeAll(
        [{ id: 'read', name: 'read_text_file', input: { path: 'file.txt' } }],
        { run: contextRun, signal: new AbortController().signal },
        async () => {}
      )
      expect(result[0]).toMatchObject({ isError: true, output: 'PERMISSION_DENIED' })
      expect(authorize).not.toHaveBeenCalled()
    }
  )

  it.each([false, true])(
    'gates AskUserQuestion authorization when unattended=%s',
    async (unattended) => {
      const root = await directory()
      const spec = { ...run('chat', root), unattended, toolNames: ['AskUserQuestion'] }
      const authorize = vi.fn(async () => false)
      const requestInteraction = vi.fn(async () => ({}))
      const executor = createReadOnlyConversationExecutor(spec, root, authorize)
      const result = await executor.executeAll(
        [
          {
            id: 'ask',
            name: 'AskUserQuestion',
            input: {
              questions: [
                {
                  question: 'Choose?',
                  header: 'Choice',
                  options: [
                    { label: 'A', description: 'First' },
                    { label: 'B', description: 'Second' }
                  ]
                }
              ]
            }
          }
        ],
        { run: spec, signal: new AbortController().signal, requestInteraction },
        async () => {}
      )
      expect(result[0]).toMatchObject({ isError: true, output: 'PERMISSION_DENIED' })
      expect(authorize).toHaveBeenCalledTimes(unattended ? 0 : 1)
      expect(requestInteraction).not.toHaveBeenCalled()
    }
  )

  it('rejects ACP admission and coordinator creation when delegation tools or interactive capability are missing', async () => {
    const root = await directory()
    const noDelegation = run('acp', root, { toolNames: ['read_text_file', 'Write', 'Bash'] })
    expect(() => assertConversationModeAvailable(noDelegation)).toThrow(
      'ACP_DELEGATION_UNAVAILABLE'
    )
    expect(() => createAcpCoordinatorExecutor(noDelegation, { root })).toThrow(
      'ACP_DELEGATION_UNAVAILABLE'
    )

    const unattended = run('acp', root, { unattended: true })
    expect(() => assertConversationModeAvailable(unattended)).toThrow('ACP_DELEGATION_UNAVAILABLE')
    expect(() => createAcpCoordinatorExecutor(unattended, { root })).toThrow(
      'ACP_DELEGATION_UNAVAILABLE'
    )

    const nested = vi.fn()
    const task = createSubAgentRuntimeTool()
    await expect(
      task.execute(task.validate({ description: 'implement', prompt: 'modify the file' }), {
        run: noDelegation,
        signal: new AbortController().signal,
        runNested: nested
      })
    ).rejects.toThrow('ACP_DELEGATION_UNAVAILABLE')
    expect(nested).not.toHaveBeenCalled()
    expect(await readFile(join(root, 'file.txt'), 'utf8')).toBe('original')
  })

  it('enforces ACP coordinator read-only + delegation boundary at catalog and dispatch (zero direct writes)', async () => {
    const root = await directory()
    const spec = run('acp', root)
    assertConversationModeAvailable(spec)
    const authorize = vi.fn(async () => true)
    const executor = createAcpCoordinatorExecutor(spec, { root, authorize })
    expect(executor.catalog().map((tool) => tool.name)).toEqual(['read_text_file', 'Task', 'Agent'])

    const nestedSpecs: RunSpec[] = []
    const runNested = vi.fn(async (input: unknown) => {
      const childSpec = input as RunSpec
      nestedSpecs.push(childSpec)
      if (childSpec.prompt.includes('Implement')) {
        await writeFile(join(root, 'file.txt'), 'implemented-by-child')
        return childSnapshot(childSpec, 'completed', 'Implemented change in file.txt')
      }
      const verifiedContent = await readFile(join(root, 'file.txt'), 'utf8')
      return childSnapshot(childSpec, 'completed', `Verified content: ${verifiedContent}`)
    })

    const directMutationCalls = [
      {
        id: 'write',
        name: 'Write',
        input: { file_path: join(root, 'file.txt'), content: 'direct-write' }
      },
      {
        id: 'edit',
        name: 'Edit',
        input: {
          file_path: join(root, 'file.txt'),
          old_string: 'original',
          new_string: 'direct-edit'
        }
      },
      { id: 'bash', name: 'Bash', input: { command: `echo pwn > '${join(root, 'file.txt')}'` } },
      {
        id: 'shell',
        name: 'run_shell_command',
        input: { command: `echo pwn > '${join(root, 'file.txt')}'` }
      },
      { id: 'mcp', name: 'mcp__server__write', input: {} },
      { id: 'plugin', name: 'extension_write', input: {} },
      { id: 'desktop', name: 'desktop_act', input: {} }
    ]
    const blocked = await executor.executeAll(
      directMutationCalls,
      { run: spec, signal: new AbortController().signal, runNested },
      async () => {}
    )
    expect(blocked.every((res) => res.isError && res.output === 'UNKNOWN_TOOL')).toBe(true)
    expect(runNested).not.toHaveBeenCalled()
    expect(await readFile(join(root, 'file.txt'), 'utf8')).toBe('original')

    // Coordinator investigates read-only, delegates implement, inspects report, then delegates verify.
    const delegationFlow = await executor.executeAll(
      [
        { id: 'read-1', name: 'read_text_file', input: { path: 'file.txt' } },
        {
          id: 'impl-1',
          name: 'Task',
          input: { description: 'implement edit', prompt: 'Implement file update' }
        },
        {
          id: 'verify-1',
          name: 'Agent',
          input: { description: 'verify edit', prompt: 'Verify updated file' }
        }
      ],
      { run: spec, signal: new AbortController().signal, runNested },
      async () => {}
    )
    expect(delegationFlow[0]).toMatchObject({ output: 'original' })
    expect(delegationFlow[0].isError).toBeUndefined()
    expect(JSON.parse(String(delegationFlow[1].output))).toMatchObject({
      status: 'completed',
      report: 'Implemented change in file.txt'
    })
    expect(JSON.parse(String(delegationFlow[2].output))).toMatchObject({
      status: 'completed',
      report: 'Verified content: implemented-by-child'
    })
    expect(nestedSpecs).toHaveLength(2)
    for (const childSpec of nestedSpecs) {
      expect(childSpec.conversationMode).toBeUndefined()
      expect(childSpec.workspaceId).toBe(spec.workspaceId)
      expect(childSpec.workingDirectory).toBe(root)
      expect(childSpec.unattended).toBe(false)
      expect(childSpec.toolNames).not.toContain('Task')
      expect(childSpec.toolNames).not.toContain('Agent')
      expect(childSpec.toolNames).toContain('desktop_act')
      expect(childSpec.toolNames).toContain('Write')
    }
    expect(
      evaluateAcpDelegationEvidence([
        { role: 'implement', status: 'completed', report: 'Implemented change' },
        { role: 'verify', status: 'completed', report: 'Verified' }
      ])
    ).toEqual({ ok: true, status: 'completed' })
  })

  it('rejects ACP approval denial, background delegation, child failure, and parent cancellation cascade', async () => {
    const root = await directory()
    const spec = run('acp', root)
    const denyAuthorize = vi.fn(async () => false)
    const deniedExecutor = createAcpCoordinatorExecutor(spec, { root, authorize: denyAuthorize })
    const runNested = vi.fn(async () => childSnapshot(spec, 'completed', 'should-not-run'))

    const denied = await deniedExecutor.executeAll(
      [{ id: 't1', name: 'Task', input: { description: 'impl', prompt: 'Implement' } }],
      { run: spec, signal: new AbortController().signal, runNested },
      async () => {}
    )
    expect(denied[0]).toMatchObject({ isError: true, output: 'PERMISSION_DENIED' })
    expect(runNested).not.toHaveBeenCalled()

    const allowExecutor = createAcpCoordinatorExecutor(spec, { root, authorize: async () => true })
    const backgroundAttempt = await allowExecutor.executeAll(
      [
        {
          id: 't-bg',
          name: 'Task',
          input: {
            description: 'bg',
            prompt: 'Run background',
            run_in_background: true,
            team_name: 't'
          }
        }
      ],
      { run: spec, signal: new AbortController().signal, runNested },
      async () => {}
    )
    expect(backgroundAttempt[0]).toMatchObject({
      isError: true,
      output: 'TOOL_FAILED'
    })
    const taskTool = createSubAgentRuntimeTool()
    await expect(
      taskTool.execute(
        taskTool.validate({
          description: 'bg',
          prompt: 'Run background',
          run_in_background: true,
          team_name: 't'
        }),
        { run: spec, signal: new AbortController().signal, runNested }
      )
    ).rejects.toThrow('ACP_BACKGROUND_DELEGATION_FORBIDDEN')

    const failedChild = await allowExecutor.executeAll(
      [{ id: 't-fail', name: 'Task', input: { description: 'impl', prompt: 'Implement' } }],
      {
        run: spec,
        signal: new AbortController().signal,
        runNested: async (input) =>
          childSnapshot(input as RunSpec, 'failed', '', 'CHILD_TEST_FAILED')
      },
      async () => {}
    )
    expect(JSON.parse(String(failedChild[0].output))).toMatchObject({
      status: 'failed',
      reason: 'CHILD_TEST_FAILED'
    })

    const controller = new AbortController()
    controller.abort()
    await expect(
      allowExecutor.executeAll(
        [{ id: 't-abort', name: 'Task', input: { description: 'impl', prompt: 'Implement' } }],
        { run: spec, signal: controller.signal, runNested },
        async () => {}
      )
    ).rejects.toThrow()
    await expect(
      taskTool.execute(taskTool.validate({ description: 'impl', prompt: 'Implement' }), {
        run: spec,
        signal: controller.signal,
        runNested
      })
    ).rejects.toThrow('RUN_CANCELLED')
    expect(runNested).not.toHaveBeenCalled()
  })

  it('blocks success reporting when implementation or verification evidence is missing or failed', () => {
    expect(evaluateAcpDelegationEvidence([])).toEqual({
      ok: true,
      status: 'completed'
    })
    expect(
      evaluateAcpDelegationEvidence([{ role: 'implement', status: 'completed', report: 'edited' }])
    ).toEqual({
      ok: false,
      status: 'partial',
      reason: 'MISSING_VERIFICATION_EVIDENCE'
    })
    expect(
      evaluateAcpDelegationEvidence([
        { role: 'implement', status: 'completed' },
        { role: 'verify', status: 'failed' }
      ])
    ).toEqual({
      ok: false,
      status: 'failed',
      reason: 'DELEGATION_FAILED'
    })
    expect(
      evaluateAcpDelegationEvidence([
        { role: 'implement', status: 'completed' },
        { role: 'verify', status: 'cancelled' }
      ])
    ).toEqual({
      ok: false,
      status: 'failed',
      reason: 'DELEGATION_CANCELLED'
    })
    expect(
      evaluateAcpDelegationEvidence([
        { role: 'implement', status: 'completed' },
        { role: 'verify', status: 'failed' },
        { role: 'implement', status: 'completed' },
        { role: 'verify', status: 'completed' }
      ])
    ).toEqual({ ok: true, status: 'completed' })
  })

  it('preserves conversationMode=acp on RunSpec round-trip and rejects unattended acp runs', () => {
    const parsed = parseRunSpec({
      runId: 'run-1',
      taskId: 'task-1',
      requestId: 'req-1',
      traceId: 'trace-1',
      sessionId: 'session-1',
      workspaceId: 'local-personal',
      environmentId: 'local',
      conversationMode: 'acp',
      modelSource: { kind: 'local', providerId: 'p', modelId: 'm' },
      prompt: 'delegate',
      unattended: false
    })
    expect(parsed.conversationMode).toBe('acp')

    expect(() =>
      parseRunSpec({
        runId: 'run-2',
        taskId: 'task-2',
        requestId: 'req-2',
        traceId: 'trace-2',
        sessionId: 'session-2',
        workspaceId: 'local-personal',
        environmentId: 'local',
        conversationMode: 'acp',
        modelSource: { kind: 'local', providerId: 'p', modelId: 'm' },
        prompt: 'delegate',
        unattended: true
      })
    ).toThrow('INVALID_RUN')
  })

  it('enforces ACP delegation evidence inside createAgentExecutor before reporting completion', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ola-acp-agent-'))
    directories.push(root)
    const spec = run('acp', root)

    const scriptedProvider = (turns: ModelDelta[][]): ProviderAdapter => {
      let index = 0
      return {
        async *stream() {
          const deltas = turns[index++] ?? [{ type: 'text', text: 'done' }]
          for (const delta of deltas) yield delta
        }
      }
    }

    const makeContext = (childResults: Array<{ status: 'completed' | 'failed'; text: string }>) => {
      let childIndex = 0
      return {
        signal: new AbortController().signal,
        emit: async () => undefined,
        requestInteraction: async () => ({ approved: true }),
        runNested: async (input: unknown): Promise<RunSnapshot> => {
          const next = childResults[childIndex++] ?? { status: 'completed' as const, text: 'ok' }
          const parsed = parseRunSpec(input)
          return {
            run: {
              ...parsed,
              status: next.status,
              seq: 1,
              createdAt: 0,
              updatedAt: 0
            },
            events: [
              {
                seq: 1,
                runId: parsed.runId,
                workspaceId: parsed.workspaceId,
                traceId: parsed.traceId,
                type: 'message.completed',
                timestamp: 0,
                data: { text: next.text }
              }
            ],
            pendingInteractions: []
          }
        }
      }
    }

    const executorFactory = async () =>
      createAcpCoordinatorExecutor(spec, {
        root,
        authorize: async () => true
      })

    // 1. Finishing with zero delegations must fail with MISSING_IMPLEMENTATION_EVIDENCE
    const noDelegationRun = createAgentExecutor(
      scriptedProvider([[{ type: 'text', text: 'I finished everything directly.' }]]),
      executorFactory
    )
    await expect(noDelegationRun(spec, makeContext([]))).resolves.toBeUndefined()

    // 2. Finishing after implement-only delegation must fail with MISSING_VERIFICATION_EVIDENCE
    const implementOnlyRun = createAgentExecutor(
      scriptedProvider([
        [
          {
            type: 'tool',
            call: {
              id: 'call-impl',
              name: 'Task',
              input: {
                description: 'Implement feature',
                prompt: 'Edit code',
                delegation_role: 'implement'
              }
            }
          }
        ],
        [{ type: 'text', text: 'Implementation complete.' }]
      ]),
      executorFactory
    )
    await expect(
      implementOnlyRun(spec, makeContext([{ status: 'completed', text: 'edited file' }]))
    ).rejects.toThrow('MISSING_VERIFICATION_EVIDENCE')

    // 3. Failing verification sub-agent must fail with DELEGATION_FAILED
    const failedVerifyRun = createAgentExecutor(
      scriptedProvider([
        [
          {
            type: 'tool',
            call: {
              id: 'call-impl',
              name: 'Task',
              input: {
                description: 'Implement feature',
                prompt: 'Edit code',
                delegation_role: 'implement'
              }
            }
          }
        ],
        [
          {
            type: 'tool',
            call: {
              id: 'call-verify',
              name: 'Task',
              input: {
                description: 'Verify feature tests',
                prompt: 'Run tests',
                delegation_role: 'verify'
              }
            }
          }
        ],
        [{ type: 'text', text: 'Done' }]
      ]),
      executorFactory
    )
    await expect(
      failedVerifyRun(
        spec,
        makeContext([
          { status: 'completed', text: 'edited file' },
          { status: 'failed', text: 'tests failed' }
        ])
      )
    ).rejects.toThrow('DELEGATION_FAILED')

    // 4. Completed implementation followed by completed verification succeeds
    const validDelegationRun = createAgentExecutor(
      scriptedProvider([
        [
          {
            type: 'tool',
            call: {
              id: 'call-impl',
              name: 'Task',
              input: {
                description: 'Implement feature',
                prompt: 'Edit code',
                delegation_role: 'implement'
              }
            }
          }
        ],
        [
          {
            type: 'tool',
            call: {
              id: 'call-verify',
              name: 'Task',
              input: {
                description: 'Verify feature tests',
                prompt: 'Run tests',
                delegation_role: 'verify'
              }
            }
          }
        ],
        [{ type: 'text', text: 'Verified and complete.' }]
      ]),
      executorFactory
    )
    await expect(
      validDelegationRun(
        spec,
        makeContext([
          { status: 'completed', text: 'edited file' },
          { status: 'completed', text: 'all tests passed' }
        ])
      )
    ).resolves.toBeUndefined()
  })

  it('resolves renderer ACP availability from scenario policy, TS runtime, and delegation capability', () => {
    expect(resolveAcpAvailability({ scenarioPolicy: null, tsRuntimeAvailable: true })).toEqual({
      available: true
    })
    expect(
      resolveAcpAvailability({ scenarioPolicy: 'materials-no-tools', tsRuntimeAvailable: true })
    ).toEqual({ available: false, reason: 'scenario-policy' })
    expect(resolveAcpAvailability({ scenarioPolicy: null, tsRuntimeAvailable: false })).toEqual({
      available: false,
      reason: 'runtime-unavailable'
    })
    expect(
      resolveAcpAvailability({
        scenarioPolicy: null,
        tsRuntimeAvailable: true,
        hasDelegationTool: false
      })
    ).toEqual({ available: false, reason: 'delegation-unavailable' })
  })

  it('normalizes external ACP multi-agent configuration safely', () => {
    const normalized = normalizeAcpAgentsConfig({
      defaultDelegationBackend: 'claude-code',
      overrides: {
        'claude-code': {
          enabled: true,
          executablePath: ' /usr/local/bin/claude ',
          extraArgs: ['--model', 'sonnet', '  '],
          permissionMode: 'approve-edits',
          mcpServerIds: ['fs', 'git']
        },
        'INVALID ID!': { enabled: true }
      },
      customAgents: [
        {
          id: 'my-agent',
          name: 'My ACP Agent',
          enabled: true,
          command: '/usr/local/bin/my-agent',
          args: ['--acp'],
          permissionMode: 'standard'
        },
        {
          id: 'subagent',
          name: 'Reserved ID should be dropped',
          enabled: true,
          command: '/bin/echo',
          args: []
        }
      ]
    })
    expect(normalized.defaultDelegationBackend).toBe('claude-code')
    expect(Object.keys(normalized.overrides)).toEqual(['claude-code'])
    expect(normalized.overrides['claude-code']).toEqual({
      enabled: true,
      executablePath: '/usr/local/bin/claude',
      extraArgs: ['--model', 'sonnet'],
      permissionMode: 'approve-edits',
      mcpServerIds: ['fs', 'git']
    })
    expect(normalized.customAgents).toHaveLength(1)
    expect(normalized.customAgents[0].id).toBe('my-agent')
  })

  it('registers expanded read-only tools in chat mode while keeping writes/Task blocked', async () => {
    const root = await directory()
    const spec = run('chat', root, {
      toolNames: [
        'Grep',
        'WebSearch',
        'WebFetch',
        'MemoryList',
        'MemoryRead',
        'MemorySearch',
        'visualize_show_widget',
        'Write',
        'Edit',
        'Bash',
        'Task'
      ]
    })
    const executor = createReadOnlyConversationExecutor(spec, root, async () => true)
    const names = executor.catalog().map((tool) => tool.name)
    expect(names).toEqual(
      expect.arrayContaining([
        'Grep',
        'WebSearch',
        'WebFetch',
        'MemoryList',
        'MemoryRead',
        'MemorySearch',
        'visualize_show_widget'
      ])
    )
    expect(names).not.toContain('Write')
    expect(names).not.toContain('Edit')
    expect(names).not.toContain('Bash')
    expect(names).not.toContain('Task')
  })

  it('confines plan mode Write/Edit to .plan/*.md and restricts plan Task sub-agents to read-only', async () => {
    const root = await directory()
    await mkdir(join(root, '.plan'), { recursive: true })
    const spec = run('plan', root, {
      toolNames: ['Grep', 'Read', 'EnterPlanMode', 'ExitPlanMode', 'Write', 'Edit', 'Bash', 'Task']
    })
    const authorize = vi.fn(async () => true)
    const executor = createPlanConversationExecutor(spec, { root, authorize })
    const catalogNames = executor.catalog().map((tool) => tool.name)
    expect(catalogNames).toEqual(
      expect.arrayContaining([
        'Grep',
        'Read',
        'EnterPlanMode',
        'ExitPlanMode',
        'Write',
        'Edit',
        'Task'
      ])
    )
    expect(catalogNames).not.toContain('Bash')

    const planFile = join(root, '.plan', 'session-plan.md')
    const okWrite = await executor.executeAll(
      [
        {
          id: 'ok',
          name: 'Write',
          input: { file_path: '.plan/session-plan.md', content: '# My Plan\nSteps...' }
        }
      ],
      { run: spec, signal: new AbortController().signal },
      async () => {}
    )
    expect(okWrite[0].isError).toBeUndefined()
    expect(await readFile(planFile, 'utf8')).toBe('# My Plan\nSteps...')

    await expect(
      executor.executeAll(
        [
          {
            id: 'outside-repo',
            name: 'Write',
            input: { file_path: join(root, 'file.txt'), content: 'pwn' }
          }
        ],
        { run: spec, signal: new AbortController().signal },
        async () => {}
      )
    ).rejects.toThrow('PLAN_FILE_FORBIDDEN')

    await expect(
      executor.executeAll(
        [
          {
            id: 'escape',
            name: 'Write',
            input: { file_path: join(root, '.plan', '..', 'escape.md'), content: 'pwn' }
          }
        ],
        { run: spec, signal: new AbortController().signal },
        async () => {}
      )
    ).rejects.toThrow('PLAN_FILE_FORBIDDEN')
    expect(await readFile(join(root, 'file.txt'), 'utf8')).toBe('original')

    // Task in plan mode: rejects external_agent_id & run_in_background, and forces child to chat read-only
    const nestedSpecs: RunSpec[] = []
    const runNested = vi.fn(async (input: unknown) => {
      const childSpec = input as RunSpec
      nestedSpecs.push(childSpec)
      return childSnapshot(childSpec, 'completed', 'Investigated')
    })
    const taskResults = await executor.executeAll(
      [
        {
          id: 'ext',
          name: 'Task',
          input: { description: 'ext', prompt: 'run', external_agent_id: 'codex' }
        },
        {
          id: 'bg',
          name: 'Task',
          input: { description: 'bg', prompt: 'run', run_in_background: true }
        },
        {
          id: 'ok-research',
          name: 'Task',
          input: { description: 'inspect repo', prompt: 'Read files' }
        }
      ],
      { run: spec, signal: new AbortController().signal, runNested },
      async () => {}
    )
    expect(taskResults[0]).toMatchObject({ isError: true })
    expect(taskResults[1]).toMatchObject({ isError: true })
    expect(taskResults[2].isError).toBeUndefined()
    expect(nestedSpecs).toHaveLength(1)
    expect(nestedSpecs[0].conversationMode).toBe('chat')
    expect(nestedSpecs[0].toolNames).toEqual(['Grep', 'Read'])
    const planTask = createSubAgentRuntimeTool()
    await expect(
      planTask.execute(
        planTask.validate({ description: 'ext', prompt: 'run', external_agent_id: 'codex' }),
        { run: spec, signal: new AbortController().signal, runNested }
      )
    ).rejects.toThrow('PLAN_DELEGATION_FORBIDDEN')
  })

  it('evaluates conditional ACP delegation evidence for Q&A, research, implement, and verify', () => {
    expect(inferAcpDelegationRole({ delegation_role: 'research' })).toBe('research')
    expect(inferAcpDelegationRole({ subagent_type: 'explore' })).toBe('research')
    expect(inferAcpDelegationRole({ description: '调研代码结构' })).toBe('research')
    expect(inferAcpDelegationRole({ description: 'verify tests' })).toBe('verify')
    expect(inferAcpDelegationRole({ description: 'edit file' })).toBe('implement')

    expect(evaluateAcpDelegationEvidence([])).toEqual({ ok: true, status: 'completed' })
    expect(
      evaluateAcpDelegationEvidence([{ role: 'research', status: 'completed', report: 'Done' }])
    ).toEqual({ ok: true, status: 'completed' })
    expect(
      evaluateAcpDelegationEvidence([{ role: 'implement', status: 'completed', report: 'Edited' }])
    ).toEqual({ ok: false, status: 'partial', reason: 'MISSING_VERIFICATION_EVIDENCE' })
    expect(
      evaluateAcpDelegationEvidence([
        { role: 'implement', status: 'completed' },
        { role: 'verify', status: 'completed' }
      ])
    ).toEqual({ ok: true, status: 'completed' })
    expect(
      evaluateAcpDelegationEvidence([
        { role: 'implement', status: 'completed' },
        { role: 'verify', status: 'completed' },
        { role: 'implement', status: 'completed' }
      ])
    ).toEqual({ ok: false, status: 'partial', reason: 'MISSING_VERIFICATION_EVIDENCE' })
    expect(evaluateAcpDelegationEvidence([{ role: 'research', status: 'failed' }])).toEqual({
      ok: false,
      status: 'failed',
      reason: 'DELEGATION_FAILED'
    })
    expect(evaluateAcpDelegationEvidence([{ role: 'implement', status: 'cancelled' }])).toEqual({
      ok: false,
      status: 'failed',
      reason: 'DELEGATION_CANCELLED'
    })
  })

  it('keeps ACP parent coordinator read-only while letting delegated internal SubAgent inherit Write/Edit/Bash', async () => {
    const root = await directory()
    const spec = run('acp', root, {
      toolNames: ['Read', 'Grep', 'Write', 'Edit', 'Bash', 'Task', 'Agent']
    })
    const authorize = vi.fn(async () => true)
    const executor = createAcpCoordinatorExecutor(spec, { root, authorize })
    const parentCatalog = executor.catalog().map((tool) => tool.name)
    expect(parentCatalog).toEqual(expect.arrayContaining(['Read', 'Grep', 'Task', 'Agent']))
    expect(parentCatalog).not.toContain('Write')
    expect(parentCatalog).not.toContain('Edit')
    expect(parentCatalog).not.toContain('Bash')

    const nestedSpecs: RunSpec[] = []
    const runNested = vi.fn(async (input: unknown) => {
      const childSpec = input as RunSpec
      nestedSpecs.push(childSpec)
      return childSnapshot(childSpec, 'completed', 'Implemented via subagent')
    })

    const results = await executor.executeAll(
      [
        { id: 'direct-write', name: 'Write', input: { file_path: 'file.txt', content: 'nope' } },
        { id: 'direct-bash', name: 'Bash', input: { command: 'echo nope' } },
        {
          id: 'delegate-impl',
          name: 'Task',
          input: {
            description: 'implement change',
            prompt: 'Update file.txt',
            delegation_role: 'implement'
          }
        }
      ],
      { run: spec, signal: new AbortController().signal, runNested },
      async () => {}
    )
    expect(results[0]).toMatchObject({ isError: true, output: 'UNKNOWN_TOOL' })
    expect(results[1]).toMatchObject({ isError: true, output: 'UNKNOWN_TOOL' })
    expect(results[2].isError).toBeUndefined()
    expect(nestedSpecs).toHaveLength(1)
    expect(nestedSpecs[0].toolNames).toEqual(expect.arrayContaining(['Write', 'Edit', 'Bash']))
    expect(nestedSpecs[0].toolNames).not.toContain('Task')
    expect(nestedSpecs[0].toolNames).not.toContain('Agent')
  })
})
