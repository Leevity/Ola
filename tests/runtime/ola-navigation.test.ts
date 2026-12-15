import { describe, expect, it } from 'vitest'
import {
  B0_DECISIONS,
  formatShortcutForPlatform,
  getVisibleToolLibraryEntries,
  isFullPageToolSurface,
  isHiddenB0Entry,
  normalizeLegacySurface,
  resolveLegacyNavItem,
  resolveNavigationEntry,
  resolveReturnTarget
} from '../../src/renderer/src/lib/workbench/navigation-model'
import { getProjectActionDescriptors } from '../../src/renderer/src/lib/workbench/project-actions'
import {
  LEFT_SIDEBAR_DEFAULT_WIDTH,
  LEFT_SIDEBAR_MIN_WIDTH,
  clampLeftSidebarWidth
} from '../../src/renderer/src/components/layout/right-panel-defs'
import { WORKBENCH_DEFAULT_LEFT_WIDTH } from '../../src/renderer/src/components/layout/workbench-layout'

describe('Phase 1 navigation model and B0 decisions', () => {
  it('keeps the sidebar default and minimum widths consistent with the workbench', () => {
    expect(LEFT_SIDEBAR_DEFAULT_WIDTH).toBe(248)
    expect(LEFT_SIDEBAR_DEFAULT_WIDTH).toBe(WORKBENCH_DEFAULT_LEFT_WIDTH)
    expect(LEFT_SIDEBAR_MIN_WIDTH).toBe(224)
    expect(clampLeftSidebarWidth(0)).toBe(224)
  })

  it('exposes only B0-kept entries in Tool Library and hides externalAgent', () => {
    expect(B0_DECISIONS.externalAgent).toBe('hide')
    expect(isHiddenB0Entry('externalAgent')).toBe(true)
    expect(isHiddenB0Entry('acp-sessions')).toBe(true)

    const visibleIds = getVisibleToolLibraryEntries().map((entry) => entry.id)
    expect(visibleIds).toEqual(
      expect.arrayContaining([
        'tasks',
        'resources',
        'draw',
        'translate',
        'capabilities',
        'personalization',
        'remote'
      ])
    )
    expect(visibleIds).not.toContain('petStudio')
    expect(visibleIds).not.toContain('externalAgent')
    expect(visibleIds).not.toContain('data')
  })

  it('normalizes retired sync/data surfaces back to workspace with retired flag', () => {
    expect(normalizeLegacySurface('data')).toEqual({ surface: 'workspace', retired: true })
    expect(normalizeLegacySurface('sync')).toEqual({ surface: 'workspace', retired: true })
    expect(normalizeLegacySurface('unknown-surface')).toEqual({
      surface: 'workspace',
      retired: false
    })
    expect(resolveLegacyNavItem('sync')).toMatchObject({
      surface: 'workspace',
      retired: true
    })
    expect(resolveLegacyNavItem('remote')).toMatchObject({
      kind: 'window',
      surface: 'workspace'
    })
  })

  it('identifies full-page tool surfaces and resolves aliases consistently', () => {
    expect(isFullPageToolSurface('tasks')).toBe(true)
    expect(isFullPageToolSurface('resources')).toBe(true)
    expect(isFullPageToolSurface('workspace')).toBe(false)
    expect(isFullPageToolSurface('settings')).toBe(false)
    expect(resolveNavigationEntry('skills')?.id).toBe('capabilities')
    expect(resolveNavigationEntry('souls')?.id).toBe('personalization')
  })

  it('resolves return target with session -> project -> space home fallback', () => {
    const validSessionIds = new Set(['s1'])
    const validProjectIds = new Set(['p1'])

    expect(
      resolveReturnTarget(
        {
          workspaceId: 'ws-1',
          projectId: 'p1',
          sessionId: 's1',
          pane: 'secondary',
          view: 'session'
        },
        { workspaceId: 'ws-1', validSessionIds, validProjectIds }
      )
    ).toEqual({
      workspaceId: 'ws-1',
      projectId: 'p1',
      sessionId: 's1',
      pane: 'secondary',
      view: 'session'
    })

    // Deleted session falls back to its project
    expect(
      resolveReturnTarget(
        {
          workspaceId: 'ws-1',
          projectId: 'p1',
          sessionId: 'deleted-session',
          pane: 'primary',
          view: 'session'
        },
        { workspaceId: 'ws-1', validSessionIds, validProjectIds }
      )
    ).toEqual({
      workspaceId: 'ws-1',
      projectId: 'p1',
      sessionId: null,
      pane: 'primary',
      view: 'project'
    })

    // Different workspace clears old return target
    expect(
      resolveReturnTarget(
        {
          workspaceId: 'ws-old',
          projectId: 'p1',
          sessionId: 's1',
          pane: 'primary',
          view: 'session'
        },
        { workspaceId: 'ws-new', validSessionIds, validProjectIds }
      )
    ).toEqual({
      workspaceId: 'ws-new',
      projectId: null,
      sessionId: null,
      pane: 'primary',
      view: 'home'
    })
  })

  it('formats platform shortcuts and gates shared project actions by capability', () => {
    expect(formatShortcutForPlatform('Mod+K', 'darwin')).toBe('⌘K')
    expect(formatShortcutForPlatform('Mod+K', 'win32')).toBe('Ctrl+K')

    const sshActions = getProjectActionDescriptors({
      hasWorkingFolder: true,
      isSshProject: true,
      hasSessions: true,
      isPinned: false,
      canDelete: true
    })
    expect(sshActions.find((a) => a.id === 'git')?.visible).toBe(false)
    expect(sshActions.find((a) => a.id === 'reveal-folder')?.visible).toBe(false)

    const localActions = getProjectActionDescriptors({
      hasWorkingFolder: true,
      isSshProject: false,
      hasSessions: true,
      isPinned: false,
      canDelete: true
    })
    expect(localActions.find((a) => a.id === 'git')?.visible).toBe(true)
    expect(localActions.find((a) => a.id === 'reveal-folder')?.visible).toBe(true)
  })
})
