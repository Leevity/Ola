import type { ActiveSurface, ChatView, NavItem } from '@renderer/stores/ui-store'

export type EntryKind = 'surface' | 'view' | 'window' | 'dialog' | 'panel' | 'action'
export type EntryOwner = 'space' | 'project' | 'session' | 'app'
export type ToolLibraryGroup = 'tasksAndContent' | 'capabilities' | 'connections'
export type B0Decision = 'keep' | 'hide' | 'delete'

export interface NavigationEntry {
  id: string
  kind: EntryKind
  owner: EntryOwner
  commandId?: string
  aliases: readonly string[]
  surface?: ActiveSurface
  view?: ChatView
  toolLibraryGroup?: ToolLibraryGroup
  b0Decision?: B0Decision
  retired?: boolean
}

export interface ReturnTarget {
  workspaceId: string
  projectId: string | null
  sessionId: string | null
  pane: 'primary' | 'secondary'
  view: ChatView
}

/**
 * B0 decisions for the standalone capabilities:
 * - tasks, resources, draw, translate, capabilities, personalization, remote: keep in Tool Library
 * - externalAgent: hidden offline
 * - petStudio: removed from Tool Library (accessible from Settings)
 */
export const B0_DECISIONS: Readonly<Record<string, B0Decision>> = {
  tasks: 'keep',
  resources: 'keep',
  draw: 'keep',
  translate: 'keep',
  capabilities: 'keep',
  personalization: 'keep',
  remote: 'keep',
  externalAgent: 'hide',
  petStudio: 'delete'
}

export const NAVIGATION_ENTRIES: readonly NavigationEntry[] = [
  // Primary chat workspace views
  {
    id: 'workspace/home',
    kind: 'view',
    owner: 'space',
    surface: 'workspace',
    view: 'home',
    aliases: ['chat', 'workspace', 'home']
  },
  {
    id: 'workspace/project',
    kind: 'view',
    owner: 'project',
    surface: 'workspace',
    view: 'project',
    aliases: ['project']
  },
  {
    id: 'workspace/session',
    kind: 'view',
    owner: 'session',
    surface: 'workspace',
    view: 'session',
    aliases: ['session']
  },
  {
    id: 'workspace/archive',
    kind: 'view',
    owner: 'project',
    surface: 'workspace',
    view: 'archive',
    aliases: ['archive']
  },
  {
    id: 'workspace/channels',
    kind: 'view',
    owner: 'project',
    surface: 'workspace',
    view: 'channels',
    aliases: ['channels']
  },
  {
    id: 'workspace/git',
    kind: 'view',
    owner: 'project',
    surface: 'workspace',
    view: 'git',
    aliases: ['git']
  },

  // Full-page tools in Tool Library (B0 kept)
  {
    id: 'tasks',
    kind: 'surface',
    owner: 'space',
    commandId: 'workspace.open-tasks',
    surface: 'tasks',
    toolLibraryGroup: 'tasksAndContent',
    b0Decision: B0_DECISIONS.tasks,
    aliases: ['tasks', 'automation']
  },
  {
    id: 'resources',
    kind: 'surface',
    owner: 'space',
    commandId: 'workspace.open-resources',
    surface: 'resources',
    toolLibraryGroup: 'tasksAndContent',
    b0Decision: B0_DECISIONS.resources,
    aliases: ['resources']
  },
  {
    id: 'draw',
    kind: 'surface',
    owner: 'space',
    commandId: 'workspace.open-draw',
    surface: 'draw',
    toolLibraryGroup: 'tasksAndContent',
    b0Decision: B0_DECISIONS.draw,
    aliases: ['draw', 'image']
  },
  {
    id: 'translate',
    kind: 'surface',
    owner: 'space',
    commandId: 'workspace.open-translate',
    surface: 'translate',
    toolLibraryGroup: 'tasksAndContent',
    b0Decision: B0_DECISIONS.translate,
    aliases: ['translate', 'translation']
  },
  {
    id: 'capabilities',
    kind: 'surface',
    owner: 'space',
    commandId: 'workspace.open-skills',
    surface: 'capabilities',
    toolLibraryGroup: 'capabilities',
    b0Decision: B0_DECISIONS.capabilities,
    aliases: ['capabilities', 'skills']
  },
  {
    id: 'personalization',
    kind: 'surface',
    owner: 'space',
    commandId: 'workspace.open-souls',
    surface: 'personalization',
    toolLibraryGroup: 'capabilities',
    b0Decision: B0_DECISIONS.personalization,
    aliases: ['personalization', 'souls']
  },
  {
    id: 'petStudio',
    kind: 'surface',
    owner: 'app',
    commandId: 'workspace.open-pet-studio',
    surface: 'petStudio',
    b0Decision: B0_DECISIONS.petStudio,
    aliases: ['petStudio', 'pet-studio', 'pet']
  },
  {
    id: 'remote',
    kind: 'window',
    owner: 'app',
    commandId: 'workspace.open-remote',
    toolLibraryGroup: 'connections',
    b0Decision: B0_DECISIONS.remote,
    aliases: ['remote']
  },
  {
    id: 'externalAgent',
    kind: 'dialog',
    owner: 'app',
    toolLibraryGroup: 'connections',
    b0Decision: B0_DECISIONS.externalAgent,
    aliases: ['externalAgent', 'external-agent', 'acp-sessions']
  },

  // App-level surfaces
  {
    id: 'settings',
    kind: 'surface',
    owner: 'app',
    commandId: 'workspace.open-settings',
    surface: 'settings',
    aliases: ['settings', 'preferences']
  },
  {
    id: 'account',
    kind: 'surface',
    owner: 'app',
    surface: 'account',
    aliases: ['account']
  },
  {
    id: 'usage',
    kind: 'surface',
    owner: 'app',
    surface: 'usage',
    aliases: ['usage', 'analytics']
  },

  // Retired surface (Task D)
  {
    id: 'data',
    kind: 'surface',
    owner: 'space',
    retired: true,
    aliases: ['data', 'sync']
  }
] as const

const ENTRY_BY_ID_OR_ALIAS = new Map<string, NavigationEntry>()
for (const entry of NAVIGATION_ENTRIES) {
  ENTRY_BY_ID_OR_ALIAS.set(entry.id, entry)
  for (const alias of entry.aliases) {
    if (!ENTRY_BY_ID_OR_ALIAS.has(alias)) {
      ENTRY_BY_ID_OR_ALIAS.set(alias, entry)
    }
  }
}

export const FULL_PAGE_TOOL_SURFACES: ReadonlySet<ActiveSurface> = new Set<ActiveSurface>([
  'tasks',
  'resources',
  'draw',
  'translate',
  'capabilities',
  'personalization',
  'petStudio',
  'usage'
])

export function isFullPageToolSurface(surface: ActiveSurface): boolean {
  return FULL_PAGE_TOOL_SURFACES.has(surface)
}

export function resolveNavigationEntry(idOrAlias: string): NavigationEntry | null {
  return ENTRY_BY_ID_OR_ALIAS.get(idOrAlias) ?? null
}

export function isToolLibraryEntryVisible(entry: NavigationEntry): boolean {
  return Boolean(entry.toolLibraryGroup) && entry.b0Decision === 'keep' && !entry.retired
}

export function getVisibleToolLibraryEntries(): readonly NavigationEntry[] {
  return NAVIGATION_ENTRIES.filter(isToolLibraryEntryVisible)
}

export function isHiddenB0Entry(idOrAlias: string): boolean {
  const entry = resolveNavigationEntry(idOrAlias)
  return Boolean(entry && entry.b0Decision === 'hide')
}

export function normalizeLegacySurface(surface: unknown): {
  surface: ActiveSurface
  retired: boolean
} {
  if (surface === 'data' || surface === 'sync') {
    return { surface: 'workspace', retired: true }
  }
  const validSurfaces: readonly ActiveSurface[] = [
    'workspace',
    'settings',
    'account',
    'tasks',
    'capabilities',
    'personalization',
    'resources',
    'draw',
    'translate',
    'usage',
    'petStudio'
  ]
  if (typeof surface === 'string' && (validSurfaces as readonly string[]).includes(surface)) {
    return { surface: surface as ActiveSurface, retired: false }
  }
  return { surface: 'workspace', retired: false }
}

export function resolveLegacyNavItem(navItem: NavItem | string): {
  kind: EntryKind
  surface: ActiveSurface
  view?: ChatView
  retired?: boolean
} {
  switch (navItem) {
    case 'sync':
    case 'data':
      return { kind: 'surface', surface: 'workspace', view: 'home', retired: true }
    case 'remote':
      return { kind: 'window', surface: 'workspace' }
    case 'channels':
      return { kind: 'view', surface: 'workspace', view: 'channels' }
    case 'resources':
      return { kind: 'surface', surface: 'resources' }
    case 'skills':
    case 'capabilities':
      return { kind: 'surface', surface: 'capabilities' }
    case 'souls':
    case 'personalization':
      return { kind: 'surface', surface: 'personalization' }
    case 'draw':
      return { kind: 'surface', surface: 'draw' }
    case 'translate':
      return { kind: 'surface', surface: 'translate' }
    case 'tasks':
      return { kind: 'surface', surface: 'tasks' }
    default:
      return { kind: 'view', surface: 'workspace', view: 'home' }
  }
}

export function resolveReturnTarget(
  target: ReturnTarget | null | undefined,
  context: {
    workspaceId: string
    validSessionIds: ReadonlySet<string>
    validProjectIds: ReadonlySet<string>
  }
): ReturnTarget {
  if (!target || target.workspaceId !== context.workspaceId) {
    return {
      workspaceId: context.workspaceId,
      projectId: null,
      sessionId: null,
      pane: 'primary',
      view: 'home'
    }
  }

  if (target.sessionId && context.validSessionIds.has(target.sessionId)) {
    const validProjectId =
      target.projectId && context.validProjectIds.has(target.projectId) ? target.projectId : null
    return {
      workspaceId: context.workspaceId,
      projectId: validProjectId,
      sessionId: target.sessionId,
      pane: target.pane,
      view: 'session'
    }
  }

  if (target.projectId && context.validProjectIds.has(target.projectId)) {
    return {
      workspaceId: context.workspaceId,
      projectId: target.projectId,
      sessionId: null,
      pane: target.pane,
      view: 'project'
    }
  }

  return {
    workspaceId: context.workspaceId,
    projectId: null,
    sessionId: null,
    pane: 'primary',
    view: 'home'
  }
}

export function isMacPlatform(platform?: string): boolean {
  if (typeof platform === 'string') {
    return /mac|darwin/i.test(platform)
  }
  if (typeof navigator !== 'undefined' && typeof navigator.platform === 'string') {
    return /mac/i.test(navigator.platform)
  }
  return false
}

export function formatShortcutForPlatform(shortcut: string, platform?: string): string {
  const isMac = isMacPlatform(platform)
  if (!isMac) {
    return shortcut.replace(/\bMod\+/g, 'Ctrl+')
  }
  return shortcut
    .replace(/\bMod\+/g, '⌘')
    .replace(/\bCtrl\+/g, '⌘')
    .replace(/\bShift\+/g, '⇧')
    .replace(/\bAlt\+/g, '⌥')
}
