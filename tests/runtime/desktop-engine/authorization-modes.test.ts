import { afterEach, describe, expect, it } from 'vitest'
import {
  isAuthorizedDesktopRuntimeTool,
  isDeniedDesktopRuntimeTool
} from '../../../src/main/runtime/runtime-tool-authorization'
import {
  DesktopEngineService,
  getDesktopEngineService
} from '../../../src/main/desktop-engine/engine'
import type { RunSpec } from '../../../src/shared/runtime/contracts'

function makeRun(overrides: Partial<RunSpec> = {}): RunSpec {
  return {
    runId: 'run-1',
    sessionId: 'session-1',
    taskId: 'task-1',
    workspaceId: 'local-personal',
    conversationMode: 'execute',
    modelSource: { kind: 'local', providerId: 'p1', modelId: 'm1' },
    prompt: 'test',
    ...overrides
  } as RunSpec
}

describe('Phase 2 DesktopEngine 5-mode ConversationMode gating & ACP serial lock', () => {
  const readObserve = { name: 'desktop_observe', effect: 'read' as const }
  const readGuide = { name: 'desktop_guide', effect: 'read' as const }
  const readStop = { name: 'desktop_stop', effect: 'read' as const }
  const writeAct = { name: 'desktop_act', effect: 'write' as const }
  const writeOpen = { name: 'desktop_open', effect: 'write' as const }

  afterEach(() => {
    getDesktopEngineService().updateConfig({
      executionMode: 'background',
      driveConsentGranted: false
    })
  })

  it('allows read-only tools in chat and plan modes while hard-denying write tools', () => {
    for (const mode of ['chat', 'plan'] as const) {
      const run = makeRun({ conversationMode: mode })
      expect(isDeniedDesktopRuntimeTool({ run, tool: readObserve, input: {} })).toBe(false)
      expect(isDeniedDesktopRuntimeTool({ run, tool: readGuide, input: {} })).toBe(false)
      expect(isDeniedDesktopRuntimeTool({ run, tool: readStop, input: {} })).toBe(false)
      expect(isAuthorizedDesktopRuntimeTool({ run, tool: readObserve, input: {} })).toBe(true)

      expect(isDeniedDesktopRuntimeTool({ run, tool: writeAct, input: {} })).toBe(true)
      expect(isDeniedDesktopRuntimeTool({ run, tool: writeOpen, input: {} })).toBe(true)
      expect(isAuthorizedDesktopRuntimeTool({ run, tool: writeAct, input: {} })).toBe(false)
    }
  })

  it('denies desktop_act/desktop_open in acp coordinator while allowing in acp subagent with approval', () => {
    const coordinatorRun = makeRun({ conversationMode: 'acp', taskId: 'task-main' })
    expect(isDeniedDesktopRuntimeTool({ run: coordinatorRun, tool: writeAct, input: {} })).toBe(
      true
    )
    expect(isDeniedDesktopRuntimeTool({ run: coordinatorRun, tool: writeOpen, input: {} })).toBe(
      true
    )
    expect(isDeniedDesktopRuntimeTool({ run: coordinatorRun, tool: readObserve, input: {} })).toBe(
      false
    )

    const subagentRun = makeRun({ conversationMode: 'acp', taskId: 'subagent:worker-1' })
    expect(
      isDeniedDesktopRuntimeTool({
        run: subagentRun,
        tool: writeAct,
        input: { steps: [{ kind: 'wait', ms: 100 }] }
      })
    ).toBe(false)
    expect(
      isAuthorizedDesktopRuntimeTool({
        run: subagentRun,
        tool: writeAct,
        input: { steps: [{ kind: 'press_key', keys: ['cmd', 'q'] }] }
      })
    ).toBe(false)
  })

  it('enforces unattended Fail-Closed for drive mode, desktop_open, and non-fast-path desktop_act', () => {
    const engine = getDesktopEngineService()
    engine.updateConfig({ driveConsentGranted: true, executionMode: 'drive' })
    const unattendedRun = makeRun({ conversationMode: 'execute', unattended: true })

    expect(
      isDeniedDesktopRuntimeTool({
        run: unattendedRun,
        tool: writeAct,
        input: { steps: [{ kind: 'click', x: 10, y: 20 }] }
      })
    ).toBe(true)
    expect(
      isDeniedDesktopRuntimeTool({
        run: unattendedRun,
        tool: writeOpen,
        input: { target: 'Safari' }
      })
    ).toBe(true)
    expect(
      isAuthorizedDesktopRuntimeTool({
        run: unattendedRun,
        tool: writeAct,
        input: { steps: [{ kind: 'click', x: 10, y: 20 }] }
      })
    ).toBe(false)

    // Read-only observe remains allowed
    expect(isDeniedDesktopRuntimeTool({ run: unattendedRun, tool: readObserve, input: {} })).toBe(
      false
    )
  })

  it('makes Level 1 Hard Deny (rm -rf) and Level 2 Close/Quit (Cmd+Q) fail closed in execute and code modes', () => {
    const engine = getDesktopEngineService()
    engine.updateConfig({ driveConsentGranted: true, executionMode: 'drive' })

    for (const mode of ['execute', 'code'] as const) {
      const run = makeRun({ conversationMode: mode })

      // Level 1 Hard Deny: rm -rf is hard-denied
      expect(
        isDeniedDesktopRuntimeTool({
          run,
          tool: writeAct,
          input: { steps: [{ kind: 'type_text', text: 'rm -rf /tmp/test' }] }
        })
      ).toBe(true)
      expect(
        isAuthorizedDesktopRuntimeTool({
          run,
          tool: writeAct,
          input: { steps: [{ kind: 'type_text', text: 'rm -rf /tmp/test' }] }
        })
      ).toBe(false)

      // Level 2 Close/Quit shortcut: Cmd+Q is never auto-authorized
      expect(
        isAuthorizedDesktopRuntimeTool({
          run,
          tool: writeAct,
          input: { steps: [{ kind: 'press_key', keys: ['cmd', 'q'] }] }
        })
      ).toBe(false)
    }
  })

  it('serializes concurrent ACP desktop execution via global mutex', async () => {
    const engine = new DesktopEngineService()
    const order: string[] = []
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })

    const task1 = engine.withAcpExecutionLock(async () => {
      order.push('start-1')
      await firstGate
      order.push('end-1')
      return 'one'
    })

    await new Promise((r) => setTimeout(r, 10))

    const task2 = engine.withAcpExecutionLock(async () => {
      order.push('start-2')
      order.push('end-2')
      return 'two'
    })

    await new Promise((r) => setTimeout(r, 10))
    expect(order).toEqual(['start-1'])

    releaseFirst()
    const [r1, r2] = await Promise.all([task1, task2])
    expect(r1).toBe('one')
    expect(r2).toBe('two')
    expect(order).toEqual(['start-1', 'end-1', 'start-2', 'end-2'])
  })
})
