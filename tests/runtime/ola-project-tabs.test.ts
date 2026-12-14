import { describe, expect, it } from 'vitest'
import {
  clampLeftSidebarWidth,
  LEFT_SIDEBAR_DEFAULT_WIDTH,
  LEFT_SIDEBAR_MAX_WIDTH,
  LEFT_SIDEBAR_MIN_WIDTH
} from '../../src/renderer/src/components/layout/right-panel-defs'
import {
  closeProjectGroup,
  closeSessionInProjectGroup,
  computeVisibleProjectTabs,
  cycleSessionInProjectGroup,
  deriveOpenProjectsFromSessionTabs,
  getVisibleSessionTabsForProject,
  PROJECT_TAB_MAX_WIDTH,
  projectKeyOf,
  selectProjectNextSession,
  TITLEBAR_MIN_DRAG_SPACE,
  type ScopedSessionMeta
} from '../../src/renderer/src/lib/workbench/project-session-tabs'

function makeSessionMap(entries: ScopedSessionMeta[]): Map<string, ScopedSessionMeta> {
  return new Map(entries.map((item) => [item.id, item]))
}

describe('Two-level project and session tabs', () => {
  it('uses the compact sidebar default and clamps resized widths', () => {
    expect(LEFT_SIDEBAR_DEFAULT_WIDTH).toBe(248)
    expect(LEFT_SIDEBAR_MIN_WIDTH).toBe(224)
    expect(clampLeftSidebarWidth(0)).toBe(224)
    expect(clampLeftSidebarWidth(248)).toBe(248)
    expect(clampLeftSidebarWidth(999)).toBe(LEFT_SIDEBAR_MAX_WIDTH)
  })

  const sessions = makeSessionMap([
    { id: 'a1', projectId: 'proj-a', updatedAt: 10 },
    { id: 'a2', projectId: 'proj-a', updatedAt: 20 },
    { id: 'b1', projectId: 'proj-b', updatedAt: 30 },
    { id: 'u1', projectId: null, updatedAt: 40 }
  ])
  const opened = ['a1', 'b1', 'a2', 'u1']

  it('derives open project order from legacy flat tabs without cross-project bleed', () => {
    const derived = deriveOpenProjectsFromSessionTabs(opened, sessions, 'a2')
    expect(derived.order).toEqual(['project:proj-a', 'project:proj-b', 'unfiled'])
    expect(derived.lastSession['project:proj-a']).toBe('a2')

    expect(getVisibleSessionTabsForProject(opened, sessions, 'project:proj-a')).toEqual([
      'a1',
      'a2'
    ])
    expect(getVisibleSessionTabsForProject(opened, sessions, 'project:proj-b')).toEqual(['b1'])
    expect(getVisibleSessionTabsForProject(opened, sessions, 'unfiled')).toEqual(['u1'])
  })

  it('restores last session when switching projects and stays in-group on close', () => {
    const openProjects = deriveOpenProjectsFromSessionTabs(opened, sessions, 'a1')
    expect(selectProjectNextSession(openProjects, opened, sessions, 'project:proj-a')).toBe('a1')
    expect(selectProjectNextSession(openProjects, opened, sessions, 'project:proj-b')).toBe('b1')
    expect(selectProjectNextSession(openProjects, opened, sessions, 'project:empty')).toBeNull()

    // Closing a1 activates sibling a2 in proj-a
    const closeA1 = closeSessionInProjectGroup(opened, sessions, 'project:proj-a', 'a1', 'a1')
    expect(closeA1.nextActiveSessionId).toBe('a2')

    // Closing the only tab b1 in proj-b stays in proj-b empty state (null), never jumps to proj-a
    const closeB1 = closeSessionInProjectGroup(opened, sessions, 'project:proj-b', 'b1', 'b1')
    expect(closeB1.nextActiveSessionId).toBeNull()
    expect(closeB1.nextOpenedIds).toEqual(['a1', 'a2', 'u1'])
  })

  it('closes a project group without affecting other groups and cycles within current project', () => {
    const openProjects = deriveOpenProjectsFromSessionTabs(opened, sessions, 'a2')
    const closed = closeProjectGroup(
      openProjects,
      opened,
      sessions,
      'project:proj-a',
      'project:proj-a'
    )
    expect(closed.nextOpenProjects.order).toEqual(['project:proj-b', 'unfiled'])
    expect(closed.nextOpenedIds).toEqual(['b1', 'u1'])
    expect(closed.nextActiveProjectKey).toBe('project:proj-b')

    expect(cycleSessionInProjectGroup(['a1', 'a2'], 'a1', 1)).toBe('a2')
    expect(cycleSessionInProjectGroup(['a1', 'a2'], 'a2', 1)).toBe('a1')
    expect(cycleSessionInProjectGroup(['a1', 'a2'], 'a1', -1)).toBe('a2')
  })

  it('enforces max tab width, >=48px drag space, and keeps active project visible on overflow', () => {
    expect(PROJECT_TAB_MAX_WIDTH).toBe(168)
    expect(TITLEBAR_MIN_DRAG_SPACE).toBe(48)

    const order = [
      projectKeyOf('p1'),
      projectKeyOf('p2'),
      projectKeyOf('p3'),
      projectKeyOf('p4')
    ]
    const result = computeVisibleProjectTabs(order, 'project:p4', 320, 128, 48)
    expect(result.visible).toContain('project:p4')
    expect(result.visible.length).toBe(2)
    expect(result.overflow.length).toBe(2)
  })
})
