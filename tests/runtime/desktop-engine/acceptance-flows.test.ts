import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveCronAgentDefinition } from '../../../src/main/cron/cron-agent-definition'
import { createTsCronRunSpec } from '../../../src/main/cron/ts-cron-agent-background'
import {
  DesktopEngineService,
  getDesktopEngineService
} from '../../../src/main/desktop-engine/engine'
import { inspectDesktopMutationPolicy } from '../../../src/main/runtime/runtime-tool-authorization'
import { normalizeRuntimeApprovalRequest } from '../../../src/renderer/src/lib/ipc/runtime-approval-protocol'
import { RunScheduler } from '../../../src/runtime/scheduler/run-scheduler'
import { RunJournal } from '../../../src/runtime/storage/run-journal'
import type { RunSpec } from '../../../src/shared/runtime/contracts'

function makeRun(overrides: Partial<RunSpec> = {}): RunSpec {
  return {
    runId: 'run-accept-1',
    sessionId: 'session-accept-1',
    taskId: 'task-accept-1',
    workspaceId: 'local-personal',
    conversationMode: 'execute',
    modelSource: { kind: 'local', providerId: 'p1', modelId: 'm1' },
    prompt: 'test',
    ...overrides
  } as RunSpec
}

describe('Desktop Automation Flows 1-9 Acceptance Fixes', () => {
  afterEach(() => {
    getDesktopEngineService().updateConfig({
      executionMode: 'background',
      driveConsentGranted: false,
      captureMode: 'screen',
      privateTargetApp: null
    })
  })

  it('Flow 3: inspectDesktopMutationPolicy flags Cmd+Q with penetratesAutoApprove and rm -rf as Hard Deny', () => {
    const run = makeRun({ conversationMode: 'execute' })

    const cmdQ = inspectDesktopMutationPolicy(run, 'desktop_act', {
      steps: [{ kind: 'press_key', keys: ['cmd', 'q'] }]
    })
    expect(cmdQ.decision).toBe('confirm')
    expect(cmdQ.penetratesAutoApprove).toBe(true)
    expect(cmdQ.reason.toLowerCase()).toContain('cmd+q')

    const rmRf = inspectDesktopMutationPolicy(run, 'desktop_act', {
      steps: [{ kind: 'type_text', text: 'rm -rf /tmp/ola_fake_test_dir' }]
    })
    expect(rmRf.decision).toBe('deny')
    expect(rmRf.reason.toLowerCase()).toContain('dangerous shell text')
  })

  it('Flow 3: normalizeRuntimeApprovalRequest preserves penetratesAutoApprove and reason', () => {
    const normalized = normalizeRuntimeApprovalRequest({
      runId: 'run-1',
      sessionId: 'session-1',
      toolCall: {
        id: 'call-cmd-q',
        name: 'desktop_act',
        input: { steps: [{ kind: 'press_key', keys: ['cmd', 'q'] }] },
        reason: 'quits or closes: cmd+q',
        penetratesAutoApprove: true
      }
    })
    expect(normalized).not.toBeNull()
    expect(normalized?.penetratesAutoApprove).toBe(true)
    expect(normalized?.reason).toBe('quits or closes: cmd+q')
    expect(normalized?.toolCall.id).toBe('call-cmd-q')

    // Missing id must still be rejected
    expect(
      normalizeRuntimeApprovalRequest({
        runId: 'run-1',
        toolCall: { name: 'desktop_act', command: 'press cmd+q' }
      })
    ).toBeNull()
  })

  it('Flow 2/3: observe awaits ax.elements update and recordPolicyDenyAudit records redacted deny entries', async () => {
    const engine = new DesktopEngineService()
    const bridge = engine.getBridgeForTesting()

    // Simulate connected bridge and delayed ax.elements response
    vi.spyOn(bridge, 'isConnected', 'get').mockReturnValue(true)
    vi.spyOn(bridge, 'getLatestFrame').mockReturnValue(null)
    const fakeElements = [{ id: 1, role: 'AXTextArea', title: 'Notes Editor', value: '' }]
    let currentAx: { app?: string; elements: typeof fakeElements; truncated: boolean } = {
      app: undefined,
      elements: [],
      truncated: false
    }
    vi.spyOn(bridge, 'getLatestAxElements').mockImplementation(() => currentAx)
    vi.spyOn(bridge, 'sendAxQuery').mockImplementation(() => {
      setTimeout(() => {
        currentAx = { app: 'Notes', elements: fakeElements, truncated: false }
        bridge.emit('ax.elements', currentAx)
      }, 15)
      return 'ax-query-test-1'
    })

    const observed = await engine.observe({ includeFrame: false })
    expect(observed.ok).toBe(true)
    expect(observed.frontmostApp).toBe('Notes')
    expect(observed.elements).toHaveLength(1)

    engine.recordPolicyDenyAudit(
      'desktop_act',
      'type_text (29 chars)',
      'dangerous shell text',
      'deny'
    )
    const latest = engine.getAuditLog()[0]
    expect(latest.tool).toBe('desktop_act')
    expect(latest.decision).toBe('deny')
    expect(latest.reason).toContain('dangerous shell text')
    expect(latest.actionSummary).not.toContain('rm -rf')

    // Pre-approved permit is one-shot per runId
    engine.grantPreApprovedAction('run-perm-1')
    expect(engine.consumePreApprovedAction('run-perm-1')).toBe(true)
    expect(engine.consumePreApprovedAction('run-perm-1')).toBe(false)
  })

  it('Flow 6: RunScheduler bubbles synchronous nested subagent interactions to parent run', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ola-scheduler-bubble-'))
    const journal = new RunJournal(join(dir, 'journal.db'))
    const requestedOnRunIds: string[] = []
    let scheduler!: RunScheduler

    scheduler = new RunScheduler(
      journal,
      async (run, context) => {
        if (run.taskId === 'parent-acp') {
          const childSnapshot = await context.runNested!({
            runId: 'child-subagent-1',
            taskId: 'subagent:worker-1',
            requestId: 'req-child-1',
            traceId: 'trace-child-1',
            sessionId: 'child-session-1',
            workspaceId: 'local-personal',
            environmentId: 'local',
            conversationMode: 'acp',
            unattended: false,
            modelSource: { kind: 'local', providerId: 'p1', modelId: 'm1' },
            prompt: 'press cmd+w'
          })
          expect(childSnapshot.run.status).toBe('completed')
          return
        }
        // Child subagent requests Cmd+W approval
        const reply = await context.requestInteraction({
          interactionId: 'tool-approval:cmd-w-1',
          kind: 'tool-approval',
          payload: {
            id: 'cmd-w-1',
            name: 'desktop_act',
            input: { steps: [{ kind: 'press_key', keys: ['cmd', 'w'] }] },
            penetratesAutoApprove: true
          },
          version: '1'
        })
        expect(reply).toEqual({ approved: false, reason: 'User denied permission' })
      },
      async () => undefined,
      4
    )

    try {
      await scheduler.initialize()
      scheduler.onEvent((event) => {
        if (event.type === 'interaction.requested') {
          requestedOnRunIds.push(event.runId)
          void scheduler.respondInteraction(
            event.runId,
            event.workspaceId,
            'tool-approval:cmd-w-1',
            { approved: false, reason: 'User denied permission' }
          )
        }
      })

      await scheduler.submit({
        runId: 'parent-run-1',
        taskId: 'parent-acp',
        requestId: 'req-parent-1',
        traceId: 'trace-parent-1',
        sessionId: 'parent-session-1',
        workspaceId: 'local-personal',
        environmentId: 'local',
        conversationMode: 'acp',
        unattended: false,
        modelSource: { kind: 'local', providerId: 'p1', modelId: 'm1' },
        prompt: 'delegate desktop tasks'
      })

      for (let i = 0; i < 60; i++) {
        const snap = await journal.snapshot('parent-run-1', 'local-personal')
        if (snap?.run.status === 'completed' || snap?.run.status === 'failed') {
          expect(snap.run.status).toBe('completed')
          break
        }
        await new Promise((r) => setTimeout(r, 25))
      }

      expect(requestedOnRunIds).toEqual(['parent-run-1'])
    } finally {
      await scheduler.stop()
      await journal.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('Flow 8: CronAgent definition exposes desktop_observe/act/guide/stop (unattended) and excludes desktop_open', async () => {
    const agentDef = await resolveCronAgentDefinition()
    const spec = createTsCronRunSpec(
      {
        jobId: 'cron-desktop-1',
        name: 'Desktop Check',
        prompt: 'Observe frontmost app',
        modelSource: { kind: 'local', providerId: 'p1', modelId: 'm1' }
      },
      'run-cron-1',
      agentDef
    )
    expect(spec.unattended).toBe(true)
    expect(spec.toolNames).toContain('desktop_observe')
    expect(spec.toolNames).toContain('desktop_act')
    expect(spec.toolNames).toContain('desktop_guide')
    expect(spec.toolNames).toContain('desktop_stop')
    expect(spec.toolNames).not.toContain('desktop_open')

    const trialSpec = createTsCronRunSpec(
      {
        jobId: 'cron-desktop-trial',
        name: 'Desktop Trial',
        prompt: 'Observe frontmost app',
        trialRun: true,
        modelSource: { kind: 'local', providerId: 'p1', modelId: 'm1' }
      },
      'run-cron-trial',
      agentDef
    )
    expect(trialSpec.toolNames).toContain('desktop_observe')
    expect(trialSpec.toolNames).not.toContain('desktop_act')
  })
})
