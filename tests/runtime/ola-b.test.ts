import { describe, expect, it } from 'vitest'
import {
  getTitleBarToolPriority,
  project,
  resolveActiveDrawer,
  resolveVisibleSplitPane,
  shouldHideSingleTabStrip
} from '../../src/renderer/src/components/layout/workbench-layout'

describe('Task B workbench layout projection', () => {
  it('projects left and right placements around exact boundary widths ±1', () => {
    const left = 248
    const right = 344
    // Continuous surface has no shell overhead.
    // Left inline threshold: 520 + 248 = 768
    // Right inline threshold (with left open): 520 + 248 + 344 = 1112
    expect(
      project({ width: 767, left, right, split: false, leftOpen: true, rightOpen: true })
    ).toEqual({
      left: 'drawer',
      right: 'drawer',
      onePaneVisible: false
    })

    expect(
      project({ width: 768, left, right, split: false, leftOpen: true, rightOpen: true })
    ).toEqual({
      left: 'inline',
      right: 'drawer',
      onePaneVisible: false
    })

    expect(
      project({ width: 1111, left, right, split: false, leftOpen: true, rightOpen: true })
    ).toEqual({
      left: 'inline',
      right: 'drawer',
      onePaneVisible: false
    })

    expect(
      project({ width: 1112, left, right, split: false, leftOpen: true, rightOpen: true })
    ).toEqual({
      left: 'inline',
      right: 'inline',
      onePaneVisible: false
    })
  })

  it('respects manual closed states without overwriting persisted openness', () => {
    expect(
      project({
        width: 640,
        left: 248,
        right: 344,
        split: false,
        leftOpen: false,
        rightOpen: false
      })
    ).toEqual({
      left: 'closed',
      right: 'closed',
      onePaneVisible: false
    })

    // Closing left lets right fit inline earlier: 520 + 0 + 344 = 864
    expect(
      project({ width: 864, left: 248, right: 344, split: false, leftOpen: false, rightOpen: true })
    ).toEqual({
      left: 'closed',
      right: 'inline',
      onePaneVisible: false
    })
  })

  it('projects onePaneVisible at split boundary ±1 and switches panes without clearing split', () => {
    // Split min = 2 * 420 + 8 = 848, with no shell overhead.
    expect(
      project({ width: 847, left: 248, right: 344, split: true, leftOpen: true, rightOpen: true })
    ).toEqual({
      left: 'drawer',
      right: 'drawer',
      onePaneVisible: true
    })

    expect(
      project({ width: 848, left: 248, right: 344, split: true, leftOpen: false, rightOpen: false })
    ).toEqual({
      left: 'closed',
      right: 'closed',
      onePaneVisible: false
    })

    expect(resolveVisibleSplitPane(true, 'primary')).toEqual({
      showPrimary: true,
      showSecondary: false
    })
    expect(resolveVisibleSplitPane(true, 'secondary')).toEqual({
      showPrimary: false,
      showSecondary: true
    })
    expect(resolveVisibleSplitPane(false, 'primary')).toEqual({
      showPrimary: true,
      showSecondary: true
    })
  })

  it('clears transient drawer state when widening back to inline or closing', () => {
    const narrow = project({
      width: 700,
      left: 248,
      right: 344,
      split: false,
      leftOpen: true,
      rightOpen: true
    })
    expect(resolveActiveDrawer('left', narrow)).toBe('left')
    expect(resolveActiveDrawer('right', narrow)).toBe('right')

    const widened = project({
      width: 1200,
      left: 248,
      right: 344,
      split: false,
      leftOpen: true,
      rightOpen: true
    })
    expect(resolveActiveDrawer('left', widened)).toBeNull()
    expect(resolveActiveDrawer('right', widened)).toBeNull()

    const closed = project({
      width: 700,
      left: 248,
      right: 344,
      split: false,
      leftOpen: false,
      rightOpen: false
    })
    expect(resolveActiveDrawer('left', closed)).toBeNull()
    expect(resolveActiveDrawer('right', closed)).toBeNull()
  })

  it('hides single tab strip only when equivalent actions exist and shows multi/split strips', () => {
    expect(
      shouldHideSingleTabStrip({
        tabCount: 1,
        isSplit: false,
        chatView: 'session',
        hasEquivalentEntries: true
      })
    ).toBe(true)

    expect(
      shouldHideSingleTabStrip({
        tabCount: 1,
        isSplit: false,
        chatView: 'session',
        hasEquivalentEntries: false
      })
    ).toBe(false)

    expect(
      shouldHideSingleTabStrip({
        tabCount: 2,
        isSplit: false,
        chatView: 'session',
        hasEquivalentEntries: true
      })
    ).toBe(false)

    expect(
      shouldHideSingleTabStrip({
        tabCount: 1,
        isSplit: true,
        chatView: 'session',
        hasEquivalentEntries: true
      })
    ).toBe(false)
  })

  it('prioritizes titlebar tools by mode and taskProfile without removing capabilities', () => {
    expect(getTitleBarToolPriority('chat', 'work').primaryTools).toEqual(['inspector'])
    expect(getTitleBarToolPriority('clarify', 'code').primaryTools).toEqual(['inspector'])
    expect(getTitleBarToolPriority('execute', 'work').primaryTools).toEqual([
      'files',
      'execution',
      'inspector'
    ])
    expect(getTitleBarToolPriority('execute', 'code').primaryTools).toEqual([
      'files',
      'review',
      'terminal',
      'inspector'
    ])
  })
})
