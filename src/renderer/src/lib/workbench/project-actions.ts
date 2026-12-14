export type ProjectActionId =
  | 'open'
  | 'new-session'
  | 'rename'
  | 'bind-folder'
  | 'reveal-folder'
  | 'archive'
  | 'channels'
  | 'git'
  | 'results'
  | 'wiki'
  | 'codegraph'
  | 'export'
  | 'clear-sessions'
  | 'toggle-pin'
  | 'delete'

export interface ProjectActionCapabilities {
  hasWorkingFolder: boolean
  isSshProject: boolean
  hasGitRepo?: boolean
  hasSessions: boolean
  isPinned: boolean
  canDelete: boolean
}

export interface ProjectActionDescriptor {
  id: ProjectActionId
  group: 'primary' | 'tools' | 'manage' | 'danger'
  visible: boolean
  disabled?: boolean
}

/**
 * Shared project action availability matrix reused by project tab menus,
 * context menus, and project pickers so actions are defined once.
 */
export function getProjectActionDescriptors(
  capabilities: ProjectActionCapabilities
): readonly ProjectActionDescriptor[] {
  return [
    { id: 'open', group: 'primary', visible: true },
    { id: 'new-session', group: 'primary', visible: true },
    { id: 'rename', group: 'manage', visible: true },
    { id: 'bind-folder', group: 'manage', visible: !capabilities.isSshProject },
    {
      id: 'reveal-folder',
      group: 'manage',
      visible: capabilities.hasWorkingFolder && !capabilities.isSshProject
    },
    { id: 'archive', group: 'tools', visible: true },
    { id: 'channels', group: 'tools', visible: true },
    {
      id: 'git',
      group: 'tools',
      visible: capabilities.hasWorkingFolder && !capabilities.isSshProject
    },
    { id: 'results', group: 'tools', visible: true },
    { id: 'wiki', group: 'tools', visible: true },
    { id: 'codegraph', group: 'tools', visible: true },
    {
      id: 'export',
      group: 'manage',
      visible: capabilities.hasSessions
    },
    {
      id: 'toggle-pin',
      group: 'manage',
      visible: true
    },
    {
      id: 'clear-sessions',
      group: 'danger',
      visible: capabilities.hasSessions
    },
    {
      id: 'delete',
      group: 'danger',
      visible: capabilities.canDelete
    }
  ]
}
