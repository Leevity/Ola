import * as React from 'react'
import { useTranslation } from 'react-i18next'
import {
  Blocks,
  CalendarClock,
  ExternalLink,
  FolderKanban,
  Languages,
  Palette,
  Radio,
  Sparkles,
  UserRound,
  Wand2
} from 'lucide-react'
import {
  Popover,
  PopoverContent,
  PopoverTrigger
} from '@renderer/components/ui/popover'
import { cn } from '@renderer/lib/utils'
import {
  getVisibleToolLibraryEntries,
  type NavigationEntry,
  type ToolLibraryGroup
} from '@renderer/lib/workbench/navigation-model'
import { useUIStore } from '@renderer/stores/ui-store'

interface ToolLibraryProps {
  compact?: boolean
  onOpenRemoteWindow?: () => void
  className?: string
}

const GROUP_ORDER: readonly ToolLibraryGroup[] = [
  'tasksAndContent',
  'capabilities',
  'connections'
]

function renderEntryIcon(id: string): React.JSX.Element {
  const cls = 'size-4 shrink-0 text-muted-foreground'
  switch (id) {
    case 'tasks':
      return <CalendarClock className={cls} />
    case 'resources':
      return <FolderKanban className={cls} />
    case 'draw':
      return <Palette className={cls} />
    case 'translate':
      return <Languages className={cls} />
    case 'capabilities':
      return <Wand2 className={cls} />
    case 'personalization':
      return <UserRound className={cls} />
    case 'petStudio':
      return <Sparkles className={cls} />
    case 'remote':
      return <Radio className={cls} />
    default:
      return <Blocks className={cls} />
  }
}

export function ToolLibrary({
  compact = false,
  onOpenRemoteWindow,
  className
}: ToolLibraryProps): React.JSX.Element | null {
  const { t } = useTranslation('layout')
  const [open, setOpen] = React.useState(false)
  const triggerRef = React.useRef<HTMLButtonElement>(null)
  const activeSurface = useUIStore((s) => s.activeSurface)

  const entries = React.useMemo(() => getVisibleToolLibraryEntries(), [])

  const grouped = React.useMemo(() => {
    const map = new Map<ToolLibraryGroup, NavigationEntry[]>()
    for (const group of GROUP_ORDER) {
      map.set(group, [])
    }
    for (const entry of entries) {
      if (entry.toolLibraryGroup) {
        map.get(entry.toolLibraryGroup)?.push(entry)
      }
    }
    return map
  }, [entries])

  if (entries.length === 0) return null

  const getGroupLabel = (group: ToolLibraryGroup): string => {
    switch (group) {
      case 'tasksAndContent':
        return t('toolLibrary.groups.tasksAndContent', { defaultValue: 'Tasks & Content' })
      case 'capabilities':
        return t('toolLibrary.groups.capabilities', { defaultValue: 'Capabilities' })
      case 'connections':
        return t('toolLibrary.groups.connections', { defaultValue: 'Connections' })
    }
  }

  const getEntryLabel = (id: string): string => {
    switch (id) {
      case 'tasks':
        return t('toolLibrary.items.tasks', { defaultValue: 'Tasks & Automation' })
      case 'resources':
        return t('navRail.resources', { defaultValue: 'Resources' })
      case 'draw':
        return t('navRail.draw', { defaultValue: 'Draw' })
      case 'translate':
        return t('navRail.translate', { defaultValue: 'Translate' })
      case 'capabilities':
        return t('navRail.skills', { defaultValue: 'Skills' })
      case 'personalization':
        return t('navRail.souls', { defaultValue: 'Personas' })
      case 'petStudio':
        return t('toolLibrary.items.petStudio', { defaultValue: 'Pet Studio' })
      case 'remote':
        return t('navRail.remote', { defaultValue: 'Remote' })
      default:
        return id
    }
  }

  const handleSelectEntry = (entry: NavigationEntry): void => {
    setOpen(false)
    const ui = useUIStore.getState()
    switch (entry.id) {
      case 'tasks':
        ui.openTasksPage()
        break
      case 'resources':
        ui.openResourcesPage()
        break
      case 'draw':
        ui.openDrawPage()
        break
      case 'translate':
        ui.openTranslatePage()
        break
      case 'capabilities':
        ui.openSkillsPage()
        break
      case 'personalization':
        ui.openSoulsPage()
        break
      case 'petStudio':
        ui.openPetStudioPage()
        break
      case 'remote':
        onOpenRemoteWindow?.()
        break
    }
  }

  const hasActiveTool = entries.some((entry) => entry.surface && entry.surface === activeSurface)

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          ref={triggerRef}
          type="button"
          data-testid="tool-library-trigger"
          className={cn(
            'flex h-8 w-full items-center gap-2 rounded-[6px] px-2.5 text-[13px] leading-[20px] font-medium transition-colors',
            hasActiveTool
              ? 'bg-accent/70 text-foreground'
              : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
            compact && 'justify-center px-0',
            className
          )}
          aria-label={t('toolLibrary.title', { defaultValue: 'Tools' })}
        >
          <Blocks className="size-4 shrink-0" />
          {!compact && (
            <span className="truncate">{t('toolLibrary.title', { defaultValue: 'Tools' })}</span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="right"
        align="start"
        sideOffset={8}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          triggerRef.current?.focus()
        }}
        className="w-[248px] rounded-[10px] border border-border/70 bg-popover p-2 shadow-lg"
      >
        <div className="space-y-2.5">
          {GROUP_ORDER.map((group) => {
            const items = grouped.get(group) ?? []
            if (items.length === 0) return null
            return (
              <div key={group} className="space-y-0.5">
                <div className="px-2 py-1 text-[11px] font-medium tracking-wide text-muted-foreground">
                  {getGroupLabel(group)}
                </div>
                {items.map((entry) => {
                  const isActive = Boolean(entry.surface && entry.surface === activeSurface)
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      onClick={() => handleSelectEntry(entry)}
                      className={cn(
                        'flex h-8 w-full items-center gap-2 rounded-[6px] px-2 text-left text-[13px] leading-[20px] transition-colors',
                        isActive
                          ? 'bg-accent text-foreground font-medium'
                          : 'text-foreground/90 hover:bg-accent/60'
                      )}
                    >
                      {renderEntryIcon(entry.id)}
                      <span className="min-w-0 flex-1 truncate">{getEntryLabel(entry.id)}</span>
                      {entry.kind === 'window' && (
                        <ExternalLink className="size-3.5 shrink-0 text-muted-foreground/70" />
                      )}
                    </button>
                  )
                })}
              </div>
            )
          })}
        </div>
      </PopoverContent>
    </Popover>
  )
}
