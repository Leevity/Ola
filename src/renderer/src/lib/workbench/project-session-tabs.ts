export type ProjectKey = 'unfiled' | `project:${string}`

export interface OpenProjects {
  order: ProjectKey[]
  lastSession: Partial<Record<ProjectKey, string>>
}

export type OpenProjectsBySpace = Record<string, OpenProjects>

export interface ScopedSessionMeta {
  id: string
  projectId?: string | null
  updatedAt?: number
}

export const PROJECT_TAB_MAX_WIDTH = 168
export const TITLEBAR_MIN_DRAG_SPACE = 48

export function projectKeyOf(projectId?: string | null): ProjectKey {
  return projectId ? `project:${projectId}` : 'unfiled'
}

export function projectIdFromKey(key: ProjectKey): string | null {
  return key === 'unfiled' ? null : key.slice('project:'.length)
}

export function deriveOpenProjectsFromSessionTabs(
  openedSessionIds: readonly string[],
  sessionById: ReadonlyMap<string, ScopedSessionMeta>,
  activeSessionId?: string | null
): OpenProjects {
  const order: ProjectKey[] = []
  const seen = new Set<ProjectKey>()
  const lastSession: Partial<Record<ProjectKey, string>> = {}

  for (const sessionId of openedSessionIds) {
    const meta = sessionById.get(sessionId)
    if (!meta) continue
    const key = projectKeyOf(meta.projectId)
    if (!seen.has(key)) {
      seen.add(key)
      order.push(key)
    }
    lastSession[key] = sessionId
  }

  if (activeSessionId) {
    const activeMeta = sessionById.get(activeSessionId)
    if (activeMeta) {
      const key = projectKeyOf(activeMeta.projectId)
      if (!seen.has(key)) {
        seen.add(key)
        order.push(key)
      }
      lastSession[key] = activeSessionId
    }
  }

  if (order.length === 0) {
    order.push('unfiled')
  }

  return { order, lastSession }
}

export function getVisibleSessionTabsForProject(
  openedSessionIds: readonly string[],
  sessionById: ReadonlyMap<string, ScopedSessionMeta>,
  currentProjectKey: ProjectKey
): string[] {
  return openedSessionIds.filter((id) => {
    const meta = sessionById.get(id)
    if (!meta) return false
    return projectKeyOf(meta.projectId) === currentProjectKey
  })
}

export function selectProjectNextSession(
  openProjects: OpenProjects,
  openedSessionIds: readonly string[],
  sessionById: ReadonlyMap<string, ScopedSessionMeta>,
  targetProjectKey: ProjectKey
): string | null {
  const groupTabs = getVisibleSessionTabsForProject(openedSessionIds, sessionById, targetProjectKey)
  const remembered = openProjects.lastSession[targetProjectKey]
  if (remembered && groupTabs.includes(remembered)) {
    return remembered
  }
  if (groupTabs.length > 0) {
    return groupTabs[groupTabs.length - 1]
  }
  return null
}

export function closeSessionInProjectGroup(
  openedSessionIds: readonly string[],
  sessionById: ReadonlyMap<string, ScopedSessionMeta>,
  currentProjectKey: ProjectKey,
  closingSessionId: string,
  activeSessionId: string | null
): {
  nextOpenedIds: string[]
  nextActiveSessionId: string | null
} {
  const groupBefore = getVisibleSessionTabsForProject(
    openedSessionIds,
    sessionById,
    currentProjectKey
  )
  const closingGroupIndex = groupBefore.indexOf(closingSessionId)
  const nextOpenedIds = openedSessionIds.filter((id) => id !== closingSessionId)

  if (activeSessionId !== closingSessionId) {
    return { nextOpenedIds, nextActiveSessionId: activeSessionId }
  }

  const groupAfter = groupBefore.filter((id) => id !== closingSessionId)
  if (groupAfter.length === 0) {
    // Stay in the same project group's empty state; never jump to another project.
    return { nextOpenedIds, nextActiveSessionId: null }
  }

  const nextIndex = Math.min(Math.max(closingGroupIndex, 0), groupAfter.length - 1)
  return {
    nextOpenedIds,
    nextActiveSessionId: groupAfter[nextIndex]
  }
}

export function closeProjectGroup(
  openProjects: OpenProjects,
  openedSessionIds: readonly string[],
  sessionById: ReadonlyMap<string, ScopedSessionMeta>,
  closingProjectKey: ProjectKey,
  activeProjectKey: ProjectKey
): {
  nextOpenProjects: OpenProjects
  nextOpenedIds: string[]
  nextActiveProjectKey: ProjectKey
} {
  const nextOpenedIds = openedSessionIds.filter((id) => {
    const meta = sessionById.get(id)
    if (!meta) return false
    return projectKeyOf(meta.projectId) !== closingProjectKey
  })

  const closingIndex = openProjects.order.indexOf(closingProjectKey)
  const nextOrder = openProjects.order.filter((key) => key !== closingProjectKey)
  if (nextOrder.length === 0) {
    nextOrder.push('unfiled')
  }

  const nextLastSession = { ...openProjects.lastSession }
  delete nextLastSession[closingProjectKey]

  let nextActiveProjectKey = activeProjectKey
  if (activeProjectKey === closingProjectKey) {
    const fallbackIndex = Math.min(Math.max(closingIndex, 0), nextOrder.length - 1)
    nextActiveProjectKey = nextOrder[fallbackIndex] ?? 'unfiled'
  }

  return {
    nextOpenProjects: {
      order: nextOrder,
      lastSession: nextLastSession
    },
    nextOpenedIds,
    nextActiveProjectKey
  }
}

export function cycleSessionInProjectGroup(
  visibleSessionIds: readonly string[],
  activeSessionId: string | null,
  direction: 1 | -1
): string | null {
  if (visibleSessionIds.length === 0) return null
  if (visibleSessionIds.length === 1) return visibleSessionIds[0]
  const currentIndex = activeSessionId ? visibleSessionIds.indexOf(activeSessionId) : -1
  if (currentIndex < 0) {
    return direction === 1 ? visibleSessionIds[0] : visibleSessionIds[visibleSessionIds.length - 1]
  }
  const nextIndex = (currentIndex + direction + visibleSessionIds.length) % visibleSessionIds.length
  return visibleSessionIds[nextIndex]
}

export function computeVisibleProjectTabs(
  order: readonly ProjectKey[],
  activeKey: ProjectKey,
  availableWidth: number,
  estimatedTabWidth = 128,
  minDragSpace = TITLEBAR_MIN_DRAG_SPACE
): {
  visible: ProjectKey[]
  overflow: ProjectKey[]
} {
  if (order.length === 0) return { visible: [], overflow: [] }
  const usableWidth = Math.max(0, availableWidth - minDragSpace)
  const maxTabs = Math.max(
    1,
    Math.floor(usableWidth / Math.min(estimatedTabWidth, PROJECT_TAB_MAX_WIDTH))
  )

  if (order.length <= maxTabs) {
    return { visible: [...order], overflow: [] }
  }

  const visible: ProjectKey[] = []
  const overflow: ProjectKey[] = []
  const activeInOrder = order.includes(activeKey)

  for (const key of order) {
    if (visible.length < maxTabs) {
      visible.push(key)
    } else {
      overflow.push(key)
    }
  }

  if (activeInOrder && !visible.includes(activeKey)) {
    const displaced = visible.pop()
    visible.push(activeKey)
    const activeOverflowIdx = overflow.indexOf(activeKey)
    if (activeOverflowIdx >= 0) {
      overflow.splice(activeOverflowIdx, 1)
    }
    if (displaced) {
      overflow.unshift(displaced)
    }
  }

  return { visible, overflow }
}
