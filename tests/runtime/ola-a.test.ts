import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  SURFACE_LOADING_DELAY_MS,
  createDelayedVisibilityController,
  handleSurfaceActionKeyDown,
  resolveSurfaceView
} from '../../src/renderer/src/components/ui/surface-state-model'

describe('Task A surface state model', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('resolves loading branch before and after 150ms visibility threshold', () => {
    expect(resolveSurfaceView({ kind: 'loading', label: 'Skills' }, false)).toEqual({
      kind: 'hidden',
      ariaBusy: true,
      label: 'Skills'
    })

    expect(resolveSurfaceView({ kind: 'loading', label: 'Skills' }, true)).toEqual({
      kind: 'skeleton',
      ariaBusy: true,
      label: 'Skills'
    })
  })

  it('resolves empty and error branches with optional recovery actions', () => {
    const action = vi.fn()
    const retry = vi.fn()

    expect(
      resolveSurfaceView(
        { kind: 'empty', title: 'No items', detail: 'Create one to get started.' },
        false
      )
    ).toEqual({
      kind: 'empty',
      ariaBusy: false,
      title: 'No items',
      detail: 'Create one to get started.',
      hasAction: false
    })

    expect(
      resolveSurfaceView(
        { kind: 'empty', title: 'No items', detail: 'Create one to get started.', action },
        false
      )
    ).toEqual({
      kind: 'empty',
      ariaBusy: false,
      title: 'No items',
      detail: 'Create one to get started.',
      hasAction: true
    })

    expect(
      resolveSurfaceView(
        { kind: 'error', title: 'Load failed', detail: 'Check network connection.' },
        false
      )
    ).toEqual({
      kind: 'error',
      ariaBusy: false,
      title: 'Load failed',
      detail: 'Check network connection.',
      hasRetry: false
    })

    expect(
      resolveSurfaceView(
        { kind: 'error', title: 'Load failed', detail: 'Check network connection.', retry },
        false
      )
    ).toEqual({
      kind: 'error',
      ariaBusy: false,
      title: 'Load failed',
      detail: 'Check network connection.',
      hasRetry: true
    })
  })

  it('reveals loading skeleton only after 150ms and cancels cleanly on dispose', () => {
    vi.useFakeTimers()
    const changes: boolean[] = []
    const controller = createDelayedVisibilityController(SURFACE_LOADING_DELAY_MS, (visible) => {
      changes.push(visible)
    })

    controller.start()
    expect(changes).toEqual([false])

    vi.advanceTimersByTime(149)
    expect(changes).toEqual([false])

    vi.advanceTimersByTime(1)
    expect(changes).toEqual([false, true])

    const cancelledChanges: boolean[] = []
    const earlyDisposed = createDelayedVisibilityController(SURFACE_LOADING_DELAY_MS, (visible) => {
      cancelledChanges.push(visible)
    })
    earlyDisposed.start()
    vi.advanceTimersByTime(50)
    earlyDisposed.dispose()
    vi.advanceTimersByTime(200)
    expect(cancelledChanges).toEqual([false])
  })

  it('triggers retry or action on Enter and Space keys only', () => {
    const retry = vi.fn()

    expect(handleSurfaceActionKeyDown('Enter', retry)).toBe(true)
    expect(handleSurfaceActionKeyDown(' ', retry)).toBe(true)
    expect(handleSurfaceActionKeyDown('Escape', retry)).toBe(false)
    expect(handleSurfaceActionKeyDown('Tab', retry)).toBe(false)
    expect(handleSurfaceActionKeyDown('Enter', undefined)).toBe(false)
    expect(retry).toHaveBeenCalledTimes(2)
  })
})
