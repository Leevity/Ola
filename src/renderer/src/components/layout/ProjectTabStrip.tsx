import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, Folder, FolderPlus, Plus, X } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@renderer/components/ui/dropdown-menu'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@renderer/components/ui/context-menu'
import {
  getProjectActionDescriptors,
  type ProjectActionCapabilities,
  type ProjectActionId
} from '@renderer/lib/workbench/project-actions'
import { cn } from '@renderer/lib/utils'
import {
  computeVisibleProjectTabs,
  PROJECT_TAB_MAX_WIDTH,
  TITLEBAR_MIN_DRAG_SPACE,
  type ProjectKey
} from '@renderer/lib/workbench/project-session-tabs'

export interface ProjectTabItem {
  key: ProjectKey
  projectId: string | null
  name: string
  path?: string | null
  hasAttention?: boolean
  isRunning?: boolean
  capabilities?: ProjectActionCapabilities
}

interface ProjectTabStripProps {
  openProjects: readonly ProjectTabItem[]
  allProjects: readonly ProjectTabItem[]
  activeKey: ProjectKey
  onSelectProject: (key: ProjectKey) => void
  onCloseProject: (key: ProjectKey) => void
  onCreateProject?: () => void
  onProjectAction?: (key: ProjectKey, actionId: ProjectActionId) => void
  className?: string
}

export function ProjectTabStrip({
  openProjects,
  allProjects,
  activeKey,
  onSelectProject,
  onCloseProject,
  onCreateProject,
  onProjectAction,
  className
}: ProjectTabStripProps): React.JSX.Element {
  const { t } = useTranslation('layout')
  const containerRef = React.useRef<HTMLDivElement>(null)
  const [containerWidth, setContainerWidth] = React.useState(640)
  const [overflowQuery, setOverflowQuery] = React.useState('')

  React.useEffect(() => {
    const node = containerRef.current
    if (!node || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (entry) {
        setContainerWidth(entry.contentRect.width)
      }
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  const itemByKey = React.useMemo(() => {
    const map = new Map<ProjectKey, ProjectTabItem>()
    for (const item of openProjects) map.set(item.key, item)
    for (const item of allProjects) {
      if (!map.has(item.key)) map.set(item.key, item)
    }
    return map
  }, [openProjects, allProjects])

  const order = React.useMemo(() => openProjects.map((p) => p.key), [openProjects])
  const { visible, overflow } = React.useMemo(
    () =>
      computeVisibleProjectTabs(
        order,
        activeKey,
        Math.max(180, containerWidth - 64),
        128,
        TITLEBAR_MIN_DRAG_SPACE
      ),
    [order, activeKey, containerWidth]
  )

  const unopenedProjects = React.useMemo(() => {
    const openSet = new Set(order)
    return allProjects.filter((p) => !openSet.has(p.key))
  }, [allProjects, order])

  const filteredOverflow = React.useMemo(() => {
    const q = overflowQuery.trim().toLowerCase()
    const list = overflow
      .map((k) => itemByKey.get(k))
      .filter((item): item is ProjectTabItem => Boolean(item))
    if (!q) return list
    return list.filter(
      (item) => item.name.toLowerCase().includes(q) || (item.path ?? '').toLowerCase().includes(q)
    )
  }, [overflow, itemByKey, overflowQuery])

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    if (visible.length < 2) return
    const idx = visible.indexOf(activeKey)
    if (idx < 0) return
    event.preventDefault()
    const delta = event.key === 'ArrowRight' ? 1 : -1
    const nextKey = visible[(idx + delta + visible.length) % visible.length]
    if (nextKey) onSelectProject(nextKey)
  }

  return (
    <div
      ref={containerRef}
      role="tablist"
      aria-label={t('projectTabs.ariaLabel', { defaultValue: 'Open projects' })}
      onKeyDown={handleKeyDown}
      className={cn('flex h-10 min-w-0 flex-1 items-center gap-0.5', className)}
    >
      <div className="titlebar-no-drag flex min-w-0 items-center gap-0.5">
        {visible.map((key) => {
          const item = itemByKey.get(key)
          if (!item) return null
          const selected = key === activeKey
          const tooltip = item.path ? `${item.name}\n${item.path}` : item.name
          const actionLabels: Record<string, string> = {
            open: t('projectActions.open', { defaultValue: 'Open' }),
            'new-session': t('projectActions.newSession', { defaultValue: 'New conversation' }),
            rename: t('projectActions.rename', { defaultValue: 'Rename' }),
            'bind-folder': t('projectActions.bindFolder', { defaultValue: 'Bind folder' }),
            'reveal-folder': t('projectActions.revealFolder', { defaultValue: 'Show in folder' }),
            archive: t('sidebar.projectArchive', { defaultValue: 'Archive' }),
            channels: t('sidebar.projectChannels', { defaultValue: 'Channels' }),
            git: t('sidebar.projectGit', { defaultValue: 'Git' }),
            results: t('workspaceHome.results', { defaultValue: 'Execution results' }),
            wiki: t('workspaceHome.wiki', { defaultValue: 'Wiki' }),
            codegraph: t('workspaceHome.codegraph', { defaultValue: 'Code graph' }),
            export: t('projectActions.export', { defaultValue: 'Export' }),
            'clear-sessions': t('projectActions.clearSessions', {
              defaultValue: 'Clear conversations'
            }),
            'toggle-pin': t('projectActions.togglePin', { defaultValue: 'Toggle pin' }),
            delete: t('projectActions.delete', { defaultValue: 'Delete' })
          }
          const actions =
            onProjectAction && item.projectId && item.capabilities
              ? getProjectActionDescriptors(item.capabilities).filter(
                  (descriptor) => descriptor.visible
                )
              : []
          return (
            <ContextMenu key={key}>
              <ContextMenuTrigger asChild>
                <div
                  role="tab"
                  aria-selected={selected}
                  title={tooltip}
                  style={{ maxWidth: `${PROJECT_TAB_MAX_WIDTH}px` }}
                  className={cn(
                    'group relative flex h-8 shrink-0 items-center gap-1.5 rounded-[6px] px-2.5 text-[13px] leading-[20px] transition-colors',
                    selected
                      ? 'font-medium text-foreground'
                      : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground'
                  )}
                >
                  <button
                    type="button"
                    onClick={() => onSelectProject(key)}
                    className="flex min-w-0 items-center gap-1.5 text-left"
                  >
                    {item.projectId && <Folder className="size-3.5 shrink-0 opacity-75" />}
                    <span className="truncate">{item.name}</span>
                    {item.hasAttention && (
                      <span
                        aria-hidden="true"
                        className="size-1.5 shrink-0 rounded-full bg-amber-500"
                      />
                    )}
                  </button>
                  {order.length > 0 && (
                    <button
                      type="button"
                      aria-label={t('projectTabs.closeProject', {
                        defaultValue: 'Close project tab'
                      })}
                      onClick={(e) => {
                        e.stopPropagation()
                        onCloseProject(key)
                      }}
                      className="ml-0.5 flex size-4 shrink-0 items-center justify-center rounded opacity-0 transition-opacity hover:bg-accent group-hover:opacity-100"
                    >
                      <X className="size-3" />
                    </button>
                  )}
                  {selected && (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-x-2.5 bottom-0 h-[2px] rounded-full bg-primary"
                    />
                  )}
                </div>
              </ContextMenuTrigger>
              {actions.length > 0 && (
                <ContextMenuContent className="w-52">
                  {actions.map((descriptor, index) => (
                    <React.Fragment key={descriptor.id}>
                      {index > 0 && actions[index - 1]?.group !== descriptor.group ? (
                        <ContextMenuSeparator />
                      ) : null}
                      <ContextMenuItem
                        disabled={descriptor.disabled}
                        onSelect={() => onProjectAction?.(key, descriptor.id)}
                      >
                        {actionLabels[descriptor.id] ?? descriptor.id}
                      </ContextMenuItem>
                    </React.Fragment>
                  ))}
                </ContextMenuContent>
              )}
            </ContextMenu>
          )
        })}

        {overflow.length > 0 && (
          <DropdownMenu onOpenChange={(open) => !open && setOverflowQuery('')}>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={t('projectTabs.moreProjects', { defaultValue: 'More open projects' })}
                className="flex h-7 items-center gap-1 rounded-[6px] px-1.5 text-[12px] text-muted-foreground hover:bg-accent/50 hover:text-foreground"
              >
                <span>+{overflow.length}</span>
                <ChevronDown className="size-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-60 p-1.5">
              <input
                type="text"
                value={overflowQuery}
                onChange={(e) => setOverflowQuery(e.target.value)}
                placeholder={t('projectTabs.searchProjects', { defaultValue: 'Filter projects…' })}
                className="mb-1.5 h-7 w-full rounded-[6px] border border-border/70 bg-background px-2 text-[12px] outline-none focus:border-primary"
              />
              {filteredOverflow.map((item) => (
                <DropdownMenuItem
                  key={item.key}
                  onSelect={() => onSelectProject(item.key)}
                  title={item.path ?? item.name}
                >
                  <Folder className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate">{item.name}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={t('projectTabs.openOrCreate', { defaultValue: 'Open or create project' })}
              className="flex size-7 items-center justify-center rounded-[6px] text-muted-foreground hover:bg-accent/50 hover:text-foreground"
            >
              <Plus className="size-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-64">
            {unopenedProjects.length > 0 && (
              <>
                <DropdownMenuLabel className="text-[11px] font-medium text-muted-foreground">
                  {t('projectTabs.recentProjects', { defaultValue: 'Recent projects' })}
                </DropdownMenuLabel>
                <div className="max-h-72 overflow-y-auto">
                  {unopenedProjects.map((item) => (
                    <DropdownMenuItem
                      key={item.key}
                      onSelect={() => onSelectProject(item.key)}
                      title={item.path ?? item.name}
                      className="items-start gap-2 py-1.5"
                    >
                      <Folder className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-xs font-medium">{item.name}</span>
                        {item.path ? (
                          <span className="block truncate text-[10px] text-muted-foreground">
                            {item.path}
                          </span>
                        ) : null}
                      </span>
                    </DropdownMenuItem>
                  ))}
                </div>
              </>
            )}
            {unopenedProjects.length > 0 && onCreateProject && <DropdownMenuSeparator />}
            {onCreateProject && (
              <DropdownMenuItem onSelect={onCreateProject}>
                <FolderPlus className="size-3.5 shrink-0" />
                <span>
                  {t('projectTabs.newProjectFromFolder', {
                    defaultValue: 'Select folder for new project…'
                  })}
                </span>
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* Continuous ≥48px draggable window region (no transparent overlays allowed) */}
      <div
        aria-hidden="true"
        className="titlebar-drag h-full flex-1"
        style={{ minWidth: `${TITLEBAR_MIN_DRAG_SPACE}px` }}
      />
    </div>
  )
}
