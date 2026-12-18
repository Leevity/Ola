import { afterEach, describe, expect, it } from 'vitest'
import {
  DesktopEngineService,
  formatHudActionLabel
} from '../../../src/main/desktop-engine/engine'
import type { DesktopHudSnapshot } from '../../../src/shared/desktop-automation'

describe('Desktop Control HUD state tracking (hud-state)', () => {
  const engines: DesktopEngineService[] = []

  afterEach(async () => {
    while (engines.length > 0) {
      await engines.pop()?.shutdown()
    }
  })

  it('tracks beginHudStep / finishHudStep, caps exposed recentSteps at 5, and redacts typed plaintext', () => {
    const engine = new DesktopEngineService({
      binaryOptions: { platform: 'darwin', arch: 'arm64' },
      idleSleepMs: 0
    })
    engines.push(engine)

    const events: DesktopHudSnapshot[] = []
    engine.on('hud-state-changed', (snap: DesktopHudSnapshot) => events.push(snap))

    const secretLabel = formatHudActionLabel('desktop_act', {
      steps: [{ kind: 'type_text', text: 'super-secret-password-123' }]
    })
    expect(secretLabel).not.toContain('super-secret-password-123')
    expect(secretLabel).toContain('25')

    const elementSecretLabel = formatHudActionLabel('desktop_act', {
      steps: [{ kind: 'type_element', elementId: 3, text: 'my-token' }]
    })
    expect(elementSecretLabel).not.toContain('my-token')
    expect(elementSecretLabel).toContain('8')

    for (let i = 1; i <= 7; i++) {
      const id = engine.beginHudStep({
        runId: 'run-hud-1',
        workspaceId: 'ws-1',
        tool: i === 1 ? 'desktop_open' : 'desktop_act',
        targetApp: 'Google Chrome',
        label: i === 2 ? secretLabel : `Step ${i}`
      })
      engine.finishHudStep(id, i === 6 ? 'failed' : 'done')
    }

    const snap = engine.getHudSnapshot()
    expect(snap.visible).toBe(true)
    expect(snap.status).toBe('running')
    expect(snap.activeRunId).toBe('run-hud-1')
    expect(snap.activeWorkspaceId).toBe('ws-1')
    expect(snap.targetApp).toBe('Google Chrome')
    expect(snap.stepCount).toBe(7)
    expect(snap.startedAt).toBeTypeOf('number')
    expect(snap.recentSteps).toHaveLength(5)
    expect(snap.recentSteps[0].index).toBe(3)
    expect(snap.recentSteps[4].index).toBe(7)
    expect(snap.recentSteps[3].status).toBe('failed')
    expect(events.length).toBeGreaterThanOrEqual(7)
  })

  it('transitions pauseForUser -> resumeFromUserPause -> stopExecution and hides on endHudSession', () => {
    const engine = new DesktopEngineService({
      binaryOptions: { platform: 'darwin', arch: 'arm64' },
      idleSleepMs: 0
    })
    engines.push(engine)

    const statuses: string[] = []
    engine.on('hud-state-changed', (snap: DesktopHudSnapshot) => {
      statuses.push(`${snap.visible}:${snap.status}`)
    })

    engine.beginHudStep({
      runId: 'run-hud-2',
      workspaceId: 'ws-1',
      tool: 'desktop_observe',
      targetApp: 'Notes',
      label: formatHudActionLabel('desktop_observe', { targetApp: 'Notes' })
    })
    expect(engine.getHudSnapshot().status).toBe('running')

    engine.pauseForUser('user clicked HUD pause')
    let snap = engine.getHudSnapshot()
    expect(snap.visible).toBe(true)
    expect(snap.status).toBe('paused')
    expect(snap.pauseReason).toBe('user clicked HUD pause')
    expect(snap.recentSteps[0].status).toBe('paused')

    engine.resumeFromUserPause()
    snap = engine.getHudSnapshot()
    expect(snap.visible).toBe(true)
    expect(snap.status).toBe('running')
    expect(snap.pauseReason).toBeNull()

    engine.stopExecution('hud stop')
    snap = engine.getHudSnapshot()
    expect(snap.status).toBe('stopping')

    // Wrong runId does not end active session
    engine.endHudSession('other-run-id')
    expect(engine.getHudSnapshot().visible).toBe(true)

    // Matching runId hides HUD immediately when delayMs=0
    engine.endHudSession('run-hud-2', 0)
    snap = engine.getHudSnapshot()
    expect(snap.visible).toBe(false)
    expect(snap.status).toBe('idle')
    expect(snap.recentSteps).toEqual([])
    expect(statuses).toContain('true:paused')
    expect(statuses).toContain('true:stopping')
    expect(statuses).toContain('false:idle')
  })
})
