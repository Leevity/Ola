export const WORKBENCH_DEFAULT_LEFT_WIDTH = 248
export const WORKBENCH_DEFAULT_RIGHT_WIDTH = 344

export type LayoutInput = {
  width: number
  left: number
  right: number
  split: boolean
  leftOpen: boolean
  rightOpen: boolean
}

export type Placement = 'inline' | 'drawer' | 'closed'

export type LayoutProjection = {
  left: Placement
  right: Placement
  onePaneVisible: boolean
}

export type DrawerSide = 'left' | 'right' | null
export type SplitPaneFocus = 'primary' | 'secondary'

export function project(x: LayoutInput): LayoutProjection {
  const min = x.split ? 2 * 420 + 8 : 520
  // The workbench is one continuous surface: no 8px outer padding to subtract anymore.
  const available = x.width
  const left = x.leftOpen ? x.left : 0
  const right: Placement = !x.rightOpen
    ? 'closed'
    : available >= min + left + x.right
      ? 'inline'
      : 'drawer'
  return {
    right,
    left: (!x.leftOpen ? 'closed' : available >= min + left ? 'inline' : 'drawer') as Placement,
    onePaneVisible: x.split && available < min
  }
}

export function resolveActiveDrawer(drawer: DrawerSide, projection: LayoutProjection): DrawerSide {
  if (drawer === 'left' && projection.left !== 'drawer') return null
  if (drawer === 'right' && projection.right !== 'drawer') return null
  return drawer
}

export function resolveVisibleSplitPane(
  onePaneVisible: boolean,
  focusedPane: SplitPaneFocus
): { showPrimary: boolean; showSecondary: boolean } {
  if (!onePaneVisible) {
    return { showPrimary: true, showSecondary: true }
  }
  return {
    showPrimary: focusedPane === 'primary',
    showSecondary: focusedPane === 'secondary'
  }
}

export function shouldHideSingleTabStrip(options: {
  tabCount: number
  isSplit: boolean
  chatView: string
  hasEquivalentEntries: boolean
}): boolean {
  if (options.isSplit) return false
  if (options.tabCount > 1) return false
  if (options.tabCount === 0) return true
  return options.chatView === 'session' && options.hasEquivalentEntries
}

export type TitleBarToolPriority = {
  primaryTools: readonly ('files' | 'execution' | 'review' | 'terminal' | 'inspector')[]
  overflowTools: readonly ('files' | 'execution' | 'review' | 'terminal')[]
}

export function getTitleBarToolPriority(
  mode: 'chat' | 'clarify' | 'execute',
  taskProfile: 'work' | 'code' | null
): TitleBarToolPriority {
  if (mode === 'chat' || mode === 'clarify') {
    return {
      primaryTools: ['inspector'],
      overflowTools: ['files', 'execution', 'terminal']
    }
  }
  if (taskProfile === 'code') {
    return {
      primaryTools: ['files', 'review', 'terminal', 'inspector'],
      overflowTools: ['execution']
    }
  }
  return {
    primaryTools: ['files', 'execution', 'inspector'],
    overflowTools: ['terminal']
  }
}
