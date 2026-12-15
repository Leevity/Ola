import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RunJournal } from '../../src/runtime/storage/run-journal'
import { RunScheduler, type RunExecutor } from '../../src/runtime/scheduler/run-scheduler'
import { createLocalShellCommandTool } from '../../src/runtime/tools/local-shell-command'
import { ToolExecutor } from '../../src/runtime/tools/tool-executor'
import { RuntimeError, type RunEvent, type RunSpec } from '../../src/shared/runtime/contracts'

const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn()
})
export const spec = (id: string, session = id): RunSpec => ({
  runId: id,
  taskId: id,
  requestId: id,
  traceId: id,
  workspaceId: 'local-personal',
  sessionId: session,
  environmentId: 'local',
  modelSource: { kind: 'local', providerId: 'lan', modelId: 'qwen' },
  prompt: 'hello',
  unattended: true
})
async function setup(
  execute: RunExecutor,
  authorize: (run: RunSpec) => Promise<void> = async () => undefined
) {
  const dir = await mkdtemp(join(tmpdir(), 'ola-runtime-test-'))
  cleanup.push(() => rm(dir, { recursive: true, force: true }))
  const journal = new RunJournal(join(dir, 'runs.db'))
  cleanup.push(() => journal.close())
  const scheduler = new RunScheduler(journal, execute, authorize)
  cleanup.push(() => scheduler.stop())
  await scheduler.initialize()
  return { journal, scheduler, dir }
}
function gate() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

describe('durable scheduler', () => {
  it('retains an interactive conversation mode in the run snapshot', async () => {
    const { journal, scheduler } = await setup(async () => undefined)
    await scheduler.submit({ ...spec('mode-run'), unattended: false, conversationMode: 'plan' })
    await expect
      .poll(async () => (await journal.snapshot('mode-run', 'local-personal'))?.run.status)
      .toBe('completed')
    expect((await journal.snapshot('mode-run', 'local-personal'))?.run.conversationMode).toBe(
      'plan'
    )
  })

  it('persists a verified shell output from a real tool execution', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'ola-shell-journal-'))
    cleanup.push(() => rm(workspace, { recursive: true, force: true }))
    const tool = new ToolExecutor([createLocalShellCommandTool(workspace)], async () => true)
    const { journal, scheduler } = await setup(async (run, context) => {
      await tool.executeAll(
        [
          {
            id: 'shell-output',
            name: 'run_shell_command',
            input: {
              command:
                process.platform === 'win32'
                  ? 'echo ready>result.txt'
                  : 'printf ready > result.txt',
              outputFiles: ['result.txt']
            }
          }
        ],
        { run, signal: context.signal },
        context.emit
      )
    })
    await scheduler.submit(spec('shell-artifact-run'))
    await expect
      .poll(
        async () => (await journal.snapshot('shell-artifact-run', 'local-personal'))?.run.status
      )
      .toBe('completed')
    expect(await journal.artifacts('local-personal', 50, 0, 'shell-artifact-run')).toEqual([
      expect.objectContaining({
        runId: 'shell-artifact-run',
        data: expect.objectContaining({
          toolCallId: 'shell-output',
          path: await realpath(join(workspace, 'result.txt')),
          operation: 'create'
        })
      })
    ])
  })

  it('lists confirmed artifact events across completed runs within one workspace', async () => {
    const { journal, scheduler } = await setup(async (_run, context) => {
      await context.emit('artifact.registered', {
        toolCallId: 'write-1',
        kind: 'file',
        path: '/workspace/report.md',
        transport: 'local',
        operation: 'create'
      })
    })
    await scheduler.submit(spec('artifact-run'))
    await expect
      .poll(async () => (await journal.snapshot('artifact-run', 'local-personal'))?.run.status)
      .toBe('completed')
    expect(await journal.artifacts('local-personal')).toEqual([
      expect.objectContaining({
        runId: 'artifact-run',
        sessionId: 'artifact-run',
        status: 'completed',
        data: expect.objectContaining({ path: '/workspace/report.md' })
      })
    ])
    expect(await journal.artifacts('other-workspace')).toEqual([])
    await scheduler.submit(spec('another-artifact-run'))
    await expect
      .poll(
        async () => (await journal.snapshot('another-artifact-run', 'local-personal'))?.run.status
      )
      .toBe('completed')
    expect(await journal.artifacts('local-personal', 50, 0, 'artifact-run')).toEqual([
      expect.objectContaining({ runId: 'artifact-run' })
    ])
    expect(await journal.artifacts('local-personal', 50, 0, 'missing-run')).toEqual([])
  })
  it('persists an explicit business task link in run lists and snapshots', async () => {
    const { journal, scheduler } = await setup(async () => undefined)
    await scheduler.submit({
      ...spec('linked-run', 'task-session'),
      businessTaskId: 'business-task-1',
      businessTaskTitle: 'Original task name'
    })
    await expect
      .poll(async () => (await journal.snapshot('linked-run', 'local-personal'))?.run.status)
      .toBe('completed')
    expect(await journal.list('local-personal')).toEqual([
      expect.objectContaining({
        runId: 'linked-run',
        businessTaskId: 'business-task-1',
        businessTaskTitle: 'Original task name'
      })
    ])
  })
  it('does not let a persisted session ID acquire a second workspace owner', async () => {
    const { journal, scheduler } = await setup(async () => undefined)
    await scheduler.submit(spec('personal-run', 'shared-session'))
    await expect(
      scheduler.submit({ ...spec('team-run', 'shared-session'), workspaceId: 'team-a' })
    ).rejects.toThrow('SESSION_WORKSPACE_MISMATCH')
    expect(await journal.snapshot('team-run', 'team-a')).toBeNull()
  })
  it('runs draft optimization alongside one chat turn without starting the next chat turn', async () => {
    const releaseChat = gate()
    const { journal, scheduler } = await setup(async (run) => {
      if (run.runId === 'first') await releaseChat.promise
    })
    const status = async (runId: string) =>
      (await journal.snapshot(runId, 'local-personal'))?.run.status
    try {
      await scheduler.submit(spec('first', 'chat'))
      await scheduler.submit(spec('second', 'chat'))
      await scheduler.submit({
        ...spec('optimizer', 'chat'),
        unattended: false,
        toolNames: ['WriteOptimizedPrompts']
      })
      await expect.poll(() => status('optimizer')).toBe('completed')
      expect(await status('first')).toBe('running')
      expect(await status('second')).toBe('queued')
    } finally {
      releaseChat.resolve()
    }
    await expect.poll(() => status('second')).toBe('completed')
  })

  it('runs a nested task in an independent session and returns its durable snapshot', async () => {
    const { journal, scheduler } = await setup(async (run, context) => {
      if (run.runId === 'parent') {
        const child = await context.runNested?.({
          ...spec('child', 'child-session'),
          taskId: 'subagent:child',
          prompt: 'child work',
          unattended: false
        })
        expect(child?.run.status).toBe('completed')
        await context.emit('message.completed', { text: 'parent received child' })
        return
      }
      await context.emit('message.completed', { text: 'child report' })
    })
    await scheduler.submit({ ...spec('parent', 'parent-session'), unattended: false })
    await expect
      .poll(async () => (await journal.snapshot('parent', 'local-personal'))?.run.status)
      .toBe('completed')
    await expect
      .poll(async () => (await journal.snapshot('child', 'local-personal'))?.run.status)
      .toBe('completed')
    expect(
      (await journal.snapshot('child', 'local-personal'))?.events.some(
        (event) => event.type === 'message.completed'
      )
    ).toBe(true)
  })

  it('does not create a nested run when the parent signal is already cancelled', async () => {
    const entered = gate()
    const proceed = gate()
    const rejected = gate()
    let rejection: unknown
    const { journal, scheduler } = await setup(async (run, context) => {
      if (run.runId !== 'parent') return
      entered.resolve()
      await proceed.promise
      try {
        await context.runNested?.(spec('child'))
      } catch (error) {
        rejection = error
        rejected.resolve()
        throw error
      }
    })
    try {
      await scheduler.submit(spec('parent'))
      await entered.promise
      await scheduler.cancel('parent', 'local-personal')
      proceed.resolve()
      await rejected.promise
      expect(rejection).toMatchObject({ code: 'RUN_CANCELLED' })
      expect(await journal.snapshot('child', 'local-personal')).toBeNull()
    } finally {
      proceed.resolve()
    }
  })

  it('does not create a nested run when the parent is cancelled during authorization', async () => {
    const checking = gate()
    const releaseCheck = gate()
    const rejected = gate()
    let rejection: unknown
    let parentSignal: AbortSignal | undefined
    const { journal, scheduler } = await setup(
      async (run, context) => {
        if (run.runId !== 'parent') return
        parentSignal = context.signal
        try {
          await context.runNested?.(spec('child'))
        } catch (error) {
          rejection = error
          rejected.resolve()
          throw error
        }
      },
      async (run) => {
        if (run.runId === 'child') {
          checking.resolve()
          await releaseCheck.promise
        }
      }
    )
    try {
      await scheduler.submit(spec('parent'))
      await checking.promise
      const wrongWorkspace = scheduler.cancel('parent', 'other-workspace').catch((error) => error)
      expect(parentSignal?.aborted).toBe(false)
      const cancellation = scheduler.cancel('parent', 'local-personal')
      expect(parentSignal?.aborted).toBe(true)
      releaseCheck.resolve()
      expect(await wrongWorkspace).toMatchObject({ code: 'RUN_NOT_FOUND' })
      await cancellation
      await rejected.promise
      expect(rejection).toMatchObject({ code: 'RUN_CANCELLED' })
      expect(await journal.snapshot('child', 'local-personal')).toBeNull()
    } finally {
      releaseCheck.resolve()
    }
  })

  it('cancels a newly created child without starting it if the parent aborts during creation', async () => {
    const created = gate()
    const releaseCreate = gate()
    const rejected = gate()
    const entered: string[] = []
    let rejection: unknown
    const { journal, scheduler } = await setup(async (run, context) => {
      entered.push(run.runId)
      if (run.runId !== 'parent') return
      try {
        await context.runNested?.(spec('child'))
      } catch (error) {
        rejection = error
        rejected.resolve()
        throw error
      }
    })
    const childEvents: RunEvent[] = []
    scheduler.onEvent((event) => {
      if (event.runId === 'child') childEvents.push(event)
    })
    const create = journal.create.bind(journal)
    vi.spyOn(journal, 'create').mockImplementation(async (run) => {
      const result = await create(run)
      if (run.runId === 'child') {
        created.resolve()
        await releaseCreate.promise
      }
      return result
    })
    try {
      await scheduler.submit({ ...spec('parent'), workspaceId: 'team-a' })
      await created.promise
      scheduler.revokeUnavailableWorkspaces(new Set())
      releaseCreate.resolve()
      await rejected.promise
      expect(rejection).toMatchObject({ code: 'WORKSPACE_FORBIDDEN' })
      const child = await journal.snapshot('child', 'local-personal')
      expect(child?.run.status).toBe('cancelled')
      expect(childEvents).toEqual(child?.events)
      expect(childEvents.map((event) => event.data)).toEqual([
        { status: 'queued' },
        { status: 'cancelled' }
      ])
      expect(entered).not.toContain('child')
    } finally {
      releaseCreate.resolve()
    }
  })

  it('publishes child events once if the parent aborts while reading the initial snapshot', async () => {
    const reading = gate()
    const releaseRead = gate()
    const rejected = gate()
    const entered: string[] = []
    const { journal, scheduler } = await setup(async (run, context) => {
      entered.push(run.runId)
      if (run.runId !== 'parent') return
      try {
        await context.runNested?.(spec('child'))
      } catch (error) {
        rejected.resolve()
        throw error
      }
    })
    const childEvents: RunEvent[] = []
    scheduler.onEvent((event) => {
      if (event.runId === 'child') childEvents.push(event)
    })
    const snapshot = journal.snapshot.bind(journal)
    vi.spyOn(journal, 'snapshot').mockImplementation(async (runId, workspaceId) => {
      const result = await snapshot(runId, workspaceId)
      if (runId === 'child') {
        reading.resolve()
        await releaseRead.promise
      }
      return result
    })
    try {
      await scheduler.submit({ ...spec('parent'), workspaceId: 'team-a' })
      await reading.promise
      scheduler.revokeUnavailableWorkspaces(new Set())
      releaseRead.resolve()
      await rejected.promise
      const child = await journal.snapshot('child', 'local-personal')
      expect(child?.run.status).toBe('cancelled')
      expect(childEvents).toEqual(child?.events)
      expect(childEvents.map((event) => event.data)).toEqual([
        { status: 'queued' },
        { status: 'cancelled' }
      ])
      expect(entered).not.toContain('child')
    } finally {
      releaseRead.resolve()
    }
  })

  it('rejects an existing nested run without cancelling or taking ownership of it', async () => {
    const childStarted = gate()
    const releaseChild = gate()
    const rejected = gate()
    let rejection: unknown
    const { journal, scheduler } = await setup(async (run, context) => {
      if (run.runId === 'child') {
        childStarted.resolve()
        await releaseChild.promise
      } else {
        try {
          await context.runNested?.(spec('child'))
        } catch (error) {
          rejection = error
          rejected.resolve()
        }
        await new Promise<void>((resolve) => {
          if (context.signal.aborted) resolve()
          else context.signal.addEventListener('abort', () => resolve(), { once: true })
        })
      }
    })
    try {
      await scheduler.submit(spec('child'))
      await childStarted.promise
      await scheduler.submit(spec('parent'))
      await rejected.promise
      expect(rejection).toMatchObject({ code: 'NESTED_RUN_ALREADY_EXISTS' })
      await scheduler.cancel('parent', 'local-personal')
      expect((await journal.snapshot('child', 'local-personal'))?.run.status).toBe('running')
      releaseChild.resolve()
      await expect
        .poll(async () => (await journal.snapshot('child', 'local-personal'))?.run.status)
        .toBe('completed')
    } finally {
      releaseChild.resolve()
    }
  })

  it('does not cancel an existing child when its parent aborts during duplicate submission', async () => {
    const childStarted = gate()
    const releaseChild = gate()
    const duplicateFound = gate()
    const releaseDuplicate = gate()
    const rejected = gate()
    let rejection: unknown
    const { journal, scheduler } = await setup(async (run, context) => {
      if (run.runId === 'child') {
        childStarted.resolve()
        await releaseChild.promise
      } else {
        try {
          await context.runNested?.(spec('child'))
        } catch (error) {
          rejection = error
          rejected.resolve()
          throw error
        }
      }
    })
    const create = journal.create.bind(journal)
    vi.spyOn(journal, 'create').mockImplementation(async (run) => {
      const result = await create(run)
      if (run.runId === 'child' && !result.created) {
        duplicateFound.resolve()
        await releaseDuplicate.promise
      }
      return result
    })
    try {
      await scheduler.submit(spec('child'))
      await childStarted.promise
      await scheduler.submit({ ...spec('parent'), workspaceId: 'team-a' })
      await duplicateFound.promise
      scheduler.revokeUnavailableWorkspaces(new Set())
      releaseDuplicate.resolve()
      await rejected.promise
      expect(rejection).toMatchObject({ code: 'WORKSPACE_FORBIDDEN' })
      expect((await journal.snapshot('child', 'local-personal'))?.run.status).toBe('running')
      releaseChild.resolve()
      await expect
        .poll(async () => (await journal.snapshot('child', 'local-personal'))?.run.status)
        .toBe('completed')
    } finally {
      releaseDuplicate.resolve()
      releaseChild.resolve()
    }
  })

  it('cancels a child and rejects the parent while a child snapshot is pending', async () => {
    const reading = gate()
    const releaseRead = gate()
    const rejected = gate()
    let rejection: unknown
    let childReads = 0
    const { journal, scheduler } = await setup(async (run, context) => {
      if (run.runId === 'parent') {
        try {
          await context.runNested?.(spec('child'))
        } catch (error) {
          rejection = error
          rejected.resolve()
          throw error
        }
      } else {
        await new Promise<void>((resolve) => {
          if (context.signal.aborted) resolve()
          else context.signal.addEventListener('abort', () => resolve(), { once: true })
        })
      }
    })
    const snapshot = journal.snapshot.bind(journal)
    vi.spyOn(journal, 'snapshot').mockImplementation(async (runId, workspaceId) => {
      if (runId === 'child' && ++childReads === 2) {
        reading.resolve()
        await releaseRead.promise
      }
      return snapshot(runId, workspaceId)
    })
    try {
      await scheduler.submit(spec('parent'))
      await reading.promise
      await scheduler.cancel('parent', 'local-personal')
      await rejected.promise
      expect(rejection).toMatchObject({ code: 'RUN_CANCELLED' })
      await expect
        .poll(async () => (await journal.snapshot('child', 'local-personal'))?.run.status)
        .toBe('cancelled')
    } finally {
      releaseRead.resolve()
    }
  })

  it('cancels a child while the parent is waiting between snapshots', async () => {
    const waiting = gate()
    const rejected = gate()
    let rejection: unknown
    const { journal, scheduler } = await setup(async (run, context) => {
      if (run.runId === 'parent') {
        const addListener = context.signal.addEventListener.bind(context.signal)
        let listeners = 0
        vi.spyOn(context.signal, 'addEventListener').mockImplementation(
          (type, listener, options) => {
            if (type === 'abort' && ++listeners === 2) waiting.resolve()
            return addListener(type, listener, options)
          }
        )
        try {
          await context.runNested?.(spec('child'))
        } catch (error) {
          rejection = error
          rejected.resolve()
          throw error
        }
      } else {
        await new Promise<void>((resolve) => {
          if (context.signal.aborted) resolve()
          else context.signal.addEventListener('abort', () => resolve(), { once: true })
        })
      }
    })
    await scheduler.submit(spec('parent'))
    await waiting.promise
    await scheduler.cancel('parent', 'local-personal')
    await rejected.promise
    expect(rejection).toMatchObject({ code: 'RUN_CANCELLED' })
    await expect
      .poll(async () => (await journal.snapshot('child', 'local-personal'))?.run.status)
      .toBe('cancelled')
  })

  it('rejects cancellation even when a terminal child snapshot is in flight', async () => {
    const terminalRead = gate()
    const releaseRead = gate()
    const rejected = gate()
    let rejection: unknown
    const { journal, scheduler } = await setup(async (run, context) => {
      if (run.runId === 'parent') {
        try {
          await context.runNested?.(spec('child'))
        } catch (error) {
          rejection = error
          rejected.resolve()
          throw error
        }
      }
    })
    const cancel = vi.spyOn(scheduler, 'cancel')
    const snapshot = journal.snapshot.bind(journal)
    let intercept = true
    vi.spyOn(journal, 'snapshot').mockImplementation(async (runId, workspaceId) => {
      const result = await snapshot(runId, workspaceId)
      if (runId === 'child' && result?.run.status === 'completed' && intercept) {
        intercept = false
        terminalRead.resolve()
        await releaseRead.promise
      }
      return result
    })
    try {
      await scheduler.submit(spec('parent'))
      await terminalRead.promise
      await scheduler.cancel('parent', 'local-personal')
      await rejected.promise
      expect(rejection).toMatchObject({ code: 'RUN_CANCELLED' })
      expect(cancel).toHaveBeenCalledWith('child', 'local-personal')
    } finally {
      releaseRead.resolve()
    }
  })

  it('removes the nested wait abort listener after polling completes', async () => {
    const listening = gate()
    const releaseChild = gate()
    let added: ReturnType<typeof vi.spyOn> | undefined
    let removed: ReturnType<typeof vi.spyOn> | undefined
    const { journal, scheduler } = await setup(async (run, context) => {
      if (run.runId === 'parent') {
        const addListener = context.signal.addEventListener.bind(context.signal)
        added = vi.spyOn(context.signal, 'addEventListener')
        removed = vi.spyOn(context.signal, 'removeEventListener')
        added.mockImplementation((type, listener, options) => {
          listening.resolve()
          return addListener(type, listener, options)
        })
        await context.runNested?.(spec('child'))
      } else {
        await releaseChild.promise
      }
    })
    try {
      await scheduler.submit(spec('parent'))
      await listening.promise
      releaseChild.resolve()
      await expect
        .poll(async () => (await journal.snapshot('parent', 'local-personal'))?.run.status)
        .toBe('completed')
      expect(added).toHaveBeenCalledWith('abort', expect.any(Function), { once: true })
      for (const [, listener] of added?.mock.calls ?? []) {
        expect(removed).toHaveBeenCalledWith('abort', listener)
      }
    } finally {
      releaseChild.resolve()
    }
  })

  it('projects a background nested run exactly once after terminal transition', async () => {
    let projected: string | undefined
    let resolveProjection!: () => void
    const projection = new Promise<void>((resolve) => {
      resolveProjection = resolve
    })
    const { journal, scheduler } = await setup(async (run, context) => {
      if (run.runId === 'parent') {
        await context.submitNested?.(
          { ...spec('background-child', 'background-session'), prompt: 'background work' },
          async (snapshot) => {
            projected = snapshot.run.status
            resolveProjection()
          }
        )
        return
      }
      await context.emit('message.completed', { text: 'background report' })
    })
    await scheduler.submit(spec('parent', 'parent-session'))
    await projection
    expect(projected).toBe('completed')
    expect((await journal.snapshot('background-child', 'local-personal'))?.run.status).toBe(
      'completed'
    )
  })

  it('cancels active and queued team runs on directory revocation without cancelling personal work', async () => {
    const entered: string[] = []
    const { journal, scheduler } = await setup(async (run, context) => {
      entered.push(run.runId)
      if (run.runId === 'active-team') {
        await new Promise<void>((resolve) => {
          if (context.signal.aborted) resolve()
          else context.signal.addEventListener('abort', () => resolve(), { once: true })
        })
        context.signal.throwIfAborted()
      }
    })
    await scheduler.submit({ ...spec('active-team', 'same'), workspaceId: 'team-a' })
    await scheduler.submit({ ...spec('queued-team', 'same'), workspaceId: 'team-a' })
    await scheduler.submit(spec('personal'))
    await expect.poll(() => entered).toContain('active-team')
    scheduler.revokeUnavailableWorkspaces(new Set())
    await expect
      .poll(async () => (await journal.snapshot('active-team', 'team-a'))?.run.status)
      .toBe('cancelled')
    await expect
      .poll(async () => (await journal.snapshot('queued-team', 'team-a'))?.run.status)
      .toBe('cancelled')
    await expect
      .poll(async () => (await journal.snapshot('personal', 'local-personal'))?.run.status)
      .toBe('completed')
    expect(entered).not.toContain('queued-team')
  })
  it('rechecks authorization before a queued run executes', async () => {
    const release = gate()
    const entered: string[] = []
    let secondAuthorized = true
    const { journal, scheduler } = await setup(
      async (run) => {
        entered.push(run.runId)
        if (run.runId === 'first') await release.promise
      },
      async (run) => {
        if (run.runId === 'second' && !secondAuthorized)
          throw new RuntimeError('WORKSPACE_FORBIDDEN')
      }
    )
    await scheduler.submit(spec('first', 'same'))
    await scheduler.submit(spec('second', 'same'))
    await expect.poll(() => entered).toContain('first')
    secondAuthorized = false
    release.resolve()
    await expect
      .poll(async () => (await journal.snapshot('second', 'local-personal'))?.run.status)
      .toBe('failed')
    expect(entered).toEqual(['first'])
  })
  it('serializes a session, starts other sessions, replays after client detach and survives subscriber failure', async () => {
    const release = gate()
    const entered: string[] = []
    const { journal, scheduler } = await setup(async (run, context) => {
      entered.push(run.runId)
      await context.emit('message.delta', { text: run.runId })
      if (run.runId === 'a') await release.promise
    })
    scheduler.onEvent(() => {
      throw new Error('broken UI')
    })
    await scheduler.submit(spec('a', 'same'))
    await scheduler.submit(spec('b', 'same'))
    await scheduler.submit(spec('c', 'other'))
    await expect.poll(() => entered).toContain('c')
    expect(entered).not.toContain('b')
    release.resolve()
    await expect
      .poll(async () => (await journal.snapshot('b', 'local-personal'))?.run.status)
      .toBe('completed')
    const replay = await journal.snapshot('a', 'local-personal')
    expect(replay?.events.map((event) => event.seq)).toEqual([1, 2, 3, 4])
    expect(await journal.snapshot('a', 'another-team')).toBeNull()
  })
  it('deduplicates submission and prevents conflicting retries', async () => {
    let calls = 0
    const { journal, scheduler } = await setup(async () => {
      calls++
    })
    const input = {
      ...spec('a'),
      promptImages: [{ mimeType: 'image/png' as const, data: 'aGVsbG8=' }],
      history: [
        { role: 'system' as const, text: 'Use concise answers.' },
        { role: 'user' as const, text: 'Earlier question' },
        { role: 'assistant' as const, text: 'Earlier answer' }
      ]
    }
    await Promise.all([scheduler.submit(input), scheduler.submit(input)])
    await expect
      .poll(async () => (await journal.snapshot('a', 'local-personal'))?.run.status)
      .toBe('completed')
    expect(calls).toBe(1)
    expect((await journal.list('local-personal'))[0]).not.toHaveProperty('prompt')
    expect((await journal.list('local-personal'))[0]).not.toHaveProperty('history')
    expect((await journal.list('local-personal'))[0]).not.toHaveProperty('modelOptions')
    expect((await journal.list('local-personal'))[0]).not.toHaveProperty('promptImages')
    expect((await journal.snapshot('a', 'local-personal'))?.run.history).toEqual(input.history)
    await expect(scheduler.submit({ ...spec('a'), prompt: 'different' })).rejects.toThrow(
      'REQUEST_CONFLICT'
    )
  })
  it('rejects malformed or oversized text history at the scheduler boundary', async () => {
    const { scheduler } = await setup(async () => undefined)
    await expect(
      scheduler.submit({ ...spec('malformed'), history: [{ role: 'tool', text: 'forbidden' }] })
    ).rejects.toThrow('INVALID_RUN')
    await expect(
      scheduler.submit({
        ...spec('oversized'),
        history: Array.from({ length: 129 }, () => ({ role: 'user', text: 'too many' }))
      })
    ).rejects.toThrow('INVALID_RUN')
  })
  it('cancels queued and active work without leaking ownership', async () => {
    const { journal, scheduler } = await setup(async (_run, { signal }) => {
      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve()
        else signal.addEventListener('abort', () => resolve(), { once: true })
      })
    })
    await scheduler.submit(spec('a', 'same'))
    await scheduler.submit(spec('b', 'same'))
    await expect(scheduler.switchWorkspace('team', new Set(['team']))).rejects.toThrow(
      'WORKSPACE_BUSY'
    )
    await expect(scheduler.cancel('a', 'team')).rejects.toThrow('RUN_NOT_FOUND')
    await scheduler.cancel('b', 'local-personal')
    await scheduler.cancel('a', 'local-personal')
    await expect
      .poll(async () => (await journal.snapshot('a', 'local-personal'))?.run.status)
      .toBe('cancelled')
    expect((await journal.snapshot('b', 'local-personal'))?.run.status).toBe('cancelled')
    await expect
      .poll(() =>
        scheduler.switchWorkspace('team', new Set(['team'])).then(
          () => true,
          () => false
        )
      )
      .toBe(true)
  })
  it('waits for all runs in a session to settle before session deletion can continue', async () => {
    const { journal, scheduler } = await setup(async (_run, { signal }) => {
      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve()
        else signal.addEventListener('abort', () => resolve(), { once: true })
      })
    })
    await scheduler.submit(spec('session-run-a', 'shared-session'))
    await scheduler.submit(spec('session-run-b', 'shared-session'))
    await scheduler.submit(spec('other-session-run', 'other-session'))

    await scheduler.cancelSessionRuns('local-personal', 'shared-session')

    expect((await journal.snapshot('session-run-a', 'local-personal'))?.run.status).toBe(
      'cancelled'
    )
    expect((await journal.snapshot('session-run-b', 'local-personal'))?.run.status).toBe(
      'cancelled'
    )
    expect((await journal.snapshot('other-session-run', 'local-personal'))?.run.status).toBe(
      'running'
    )
    await scheduler.cancel('other-session-run', 'local-personal')
  })
  it('records interruption rather than repeating effects after restart', async () => {
    const { journal } = await setup(async () => undefined)
    await journal.create(spec('unfinished'))
    await journal.transition('unfinished', 'local-personal', ['queued'], 'running')
    await journal.append('unfinished', 'local-personal', 'tool.started', { effect: 'write' })
    await journal.recover()
    const snapshot = await journal.snapshot('unfinished', 'local-personal')
    expect(snapshot?.run.status).toBe('interrupted')
    expect(snapshot?.events.at(-1)?.data).toEqual({
      status: 'interrupted',
      reason: 'RUNTIME_RESTARTED_REVIEW_SIDE_EFFECTS'
    })
    expect(await journal.recover()).toEqual([])
  })
  it('persists an interaction, restores the running state after a response, and scopes it to its workspace', async () => {
    const received: unknown[] = []
    const { journal, scheduler } = await setup(async (_run, context) => {
      received.push(
        await context.requestInteraction({
          interactionId: 'approve-1',
          kind: 'tool-approval',
          payload: { tool: 'write_file' },
          version: 'plan-3'
        })
      )
      await context.emit('answer.applied', { ok: true })
    })
    await scheduler.submit({ ...spec('interactive'), unattended: false })
    await expect
      .poll(async () => (await journal.snapshot('interactive', 'local-personal'))?.run.status)
      .toBe('waiting_interaction')
    const waiting = await journal.snapshot('interactive', 'local-personal')
    expect(waiting?.pendingInteractions).toEqual([
      expect.objectContaining({
        interactionId: 'approve-1',
        kind: 'tool-approval',
        version: 'plan-3'
      })
    ])
    await expect(
      scheduler.respondInteraction('interactive', 'another-workspace', 'approve-1', {
        approved: true
      })
    ).rejects.toThrow('RUN_NOT_FOUND')
    await scheduler.respondInteraction('interactive', 'local-personal', 'approve-1', {
      approved: true
    })
    await expect
      .poll(async () => (await journal.snapshot('interactive', 'local-personal'))?.run.status)
      .toBe('completed')
    expect(received).toEqual([{ approved: true }])
    expect((await journal.snapshot('interactive', 'local-personal'))?.pendingInteractions).toEqual(
      []
    )
  })
  it('persists a Browser UI interaction and resumes with the renderer result', async () => {
    const received: unknown[] = []
    const { journal, scheduler } = await setup(async (_run, context) => {
      received.push(
        await context.requestInteraction({
          interactionId: 'browser-call-1',
          kind: 'browser-tool',
          payload: { sessionId: 'session-1', toolName: 'BrowserNavigate' },
          version: '1'
        })
      )
    })
    await scheduler.submit({ ...spec('browser-interactive'), unattended: false })
    await expect
      .poll(
        async () => (await journal.snapshot('browser-interactive', 'local-personal'))?.run.status
      )
      .toBe('waiting_interaction')
    expect(
      (await journal.snapshot('browser-interactive', 'local-personal'))?.pendingInteractions
    ).toMatchObject([{ kind: 'browser-tool', interactionId: 'browser-call-1' }])
    await scheduler.respondInteraction('browser-interactive', 'local-personal', 'browser-call-1', {
      browserToolResult: { success: true }
    })
    await expect
      .poll(
        async () => (await journal.snapshot('browser-interactive', 'local-personal'))?.run.status
      )
      .toBe('completed')
    expect(received).toEqual([{ browserToolResult: { success: true } }])
  })
  it('rejects a team approval after its offline authorization is revoked', async () => {
    const received: unknown[] = []
    let authorized = true
    const { journal, scheduler } = await setup(
      async (_run, context) => {
        received.push(
          await context.requestInteraction({
            interactionId: 'team-approval',
            kind: 'tool-approval',
            payload: { tool: 'write_file' }
          })
        )
      },
      async (run) => {
        if (run.workspaceId === 'team-a' && !authorized)
          throw new RuntimeError('WORKSPACE_FORBIDDEN')
      }
    )
    await scheduler.submit({
      ...spec('team-interactive'),
      workspaceId: 'team-a',
      unattended: false
    })
    await expect
      .poll(async () => (await journal.snapshot('team-interactive', 'team-a'))?.run.status)
      .toBe('waiting_interaction')
    authorized = false
    await expect(
      scheduler.respondInteraction('team-interactive', 'team-a', 'team-approval', {
        approved: true
      })
    ).rejects.toThrow('WORKSPACE_FORBIDDEN')
    expect(
      (await journal.snapshot('team-interactive', 'team-a'))?.pendingInteractions
    ).toHaveLength(1)
    expect(received).toEqual([])
    scheduler.revokeUnavailableWorkspaces(new Set())
    await expect
      .poll(async () => (await journal.snapshot('team-interactive', 'team-a'))?.run.status)
      .toBe('cancelled')
  })
  it('cannot apply approval when revocation aborts an in-flight authorization check', async () => {
    const checking = gate()
    const releaseCheck = gate()
    let pauseApprovalCheck = false
    const received: unknown[] = []
    const { journal, scheduler } = await setup(
      async (_run, context) => {
        received.push(
          await context.requestInteraction({
            interactionId: 'team-approval',
            kind: 'tool-approval',
            payload: { tool: 'write_file' }
          })
        )
      },
      async () => {
        if (!pauseApprovalCheck) return
        checking.resolve()
        await releaseCheck.promise
      }
    )
    await scheduler.submit({
      ...spec('team-approval-race'),
      workspaceId: 'team-a',
      unattended: false
    })
    await expect
      .poll(async () => (await journal.snapshot('team-approval-race', 'team-a'))?.run.status)
      .toBe('waiting_interaction')
    pauseApprovalCheck = true
    const pending = scheduler.respondInteraction('team-approval-race', 'team-a', 'team-approval', {
      approved: true
    })
    await checking.promise
    scheduler.revokeUnavailableWorkspaces(new Set())
    releaseCheck.resolve()
    await expect(pending).rejects.toThrow('WORKSPACE_FORBIDDEN')
    await expect
      .poll(async () => (await journal.snapshot('team-approval-race', 'team-a'))?.run.status)
      .toBe('cancelled')
    expect(received).toEqual([])
  })
  it('redacts secret-bearing interaction fields before persisting them for renderer replay', async () => {
    const { journal, scheduler } = await setup(async (_run, context) => {
      await context.requestInteraction({
        interactionId: 'redacted-approval',
        kind: 'tool-approval',
        payload: {
          id: 'write',
          name: 'write_text_file',
          input: { path: 'safe.txt', apiKey: 'must-not-persist' },
          authorization: 'Bearer must-not-persist'
        }
      })
    })
    await scheduler.submit({ ...spec('redacted-interaction'), unattended: false })
    await expect
      .poll(
        async () => (await journal.snapshot('redacted-interaction', 'local-personal'))?.run.status
      )
      .toBe('waiting_interaction')
    expect(
      (await journal.snapshot('redacted-interaction', 'local-personal'))?.pendingInteractions[0]
        ?.payload
    ).toEqual({
      id: 'write',
      name: 'write_text_file',
      input: { path: 'safe.txt', apiKey: '[REDACTED]' },
      authorization: '[REDACTED]'
    })
    await scheduler.cancel('redacted-interaction', 'local-personal')
  })
  it('fails unattended interactions and cancels a pending interactive run without leaving a waiter', async () => {
    const { journal, scheduler } = await setup(async (_run, context) => {
      await context.requestInteraction({
        interactionId: 'need-answer',
        kind: 'question',
        payload: {}
      })
    })
    await scheduler.submit(spec('unattended'))
    await expect
      .poll(async () => (await journal.snapshot('unattended', 'local-personal'))?.run.status)
      .toBe('failed')
    expect(
      (await journal.snapshot('unattended', 'local-personal'))?.events.at(-1)?.data
    ).toMatchObject({
      reason: 'UNATTENDED_INTERACTION_REQUIRED'
    })

    await scheduler.submit({ ...spec('cancel-interaction'), unattended: false })
    await expect
      .poll(
        async () => (await journal.snapshot('cancel-interaction', 'local-personal'))?.run.status
      )
      .toBe('waiting_interaction')
    await scheduler.cancel('cancel-interaction', 'local-personal')
    await expect
      .poll(
        async () => (await journal.snapshot('cancel-interaction', 'local-personal'))?.run.status
      )
      .toBe('cancelled')
    expect(
      (await journal.snapshot('cancel-interaction', 'local-personal'))?.pendingInteractions
    ).toEqual([])
    await expect(
      scheduler.respondInteraction('cancel-interaction', 'local-personal', 'need-answer', {})
    ).rejects.toThrow('INTERACTION_NOT_PENDING')
  })
})
