import { useEffect, useMemo, useState } from 'react'
import {
  ArrowLeft,
  Brain,
  Code2,
  Command,
  Compass,
  Eye,
  FileText,
  Loader2,
  MessageSquare,
  Network,
  Pencil,
  Plus,
  Save,
  Search,
  Zap
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { cn } from '@renderer/lib/utils'
import { useUIStore } from '@renderer/stores/ui-store'
import {
  useResourcesStore,
  type ManagedResourceItem,
  type ResourceKind
} from '@renderer/stores/resources-store'
import { Badge } from '@renderer/components/ui/badge'
import { Button } from '@renderer/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@renderer/components/ui/dialog'
import { Input } from '@renderer/components/ui/input'
import {
  RESOURCE_CONVERSATION_MODES,
  resourceMatchesMode,
  type ResourceConversationMode
} from '@renderer/lib/agent/sub-agents/profile'

type ResourceKindOption = {
  value: ResourceKind
  icon: React.ReactNode
}

type ModeFilter = 'all' | ResourceConversationMode
type ResourceTranslator = (key: string, options?: Record<string, unknown>) => string

const workspaceTemplates = [
  {
    id: 'AGENTS.md',
    scope: 'project',
    modes: ['execute', 'code', 'plan', 'acp'] as ResourceConversationMode[]
  },
  {
    id: 'SOUL.md',
    scope: 'global-project',
    modes: ['chat', 'execute', 'code', 'plan', 'acp'] as ResourceConversationMode[]
  },
  {
    id: 'USER.md',
    scope: 'global-project',
    modes: ['chat', 'execute', 'code', 'plan', 'acp'] as ResourceConversationMode[]
  },
  {
    id: 'MEMORY.md',
    scope: 'global-project',
    modes: ['chat', 'execute', 'code', 'plan', 'acp'] as ResourceConversationMode[]
  }
] as const

const resourceKindOptions: ResourceKindOption[] = [
  { value: 'agents', icon: <Brain className="size-4" /> },
  { value: 'commands', icon: <Command className="size-4" /> }
]

const MODE_META: Record<
  ResourceConversationMode,
  {
    icon: React.ReactNode
    pillClass: string
    defaultLabel: string
    defaultDesc: string
  }
> = {
  chat: {
    icon: <MessageSquare className="size-3.5" />,
    pillClass: 'border-sky-500/25 bg-sky-500/10 text-sky-700 dark:text-sky-300',
    defaultLabel: 'Chat',
    defaultDesc: 'Answers and explains without modifying files.'
  },
  execute: {
    icon: <Zap className="size-3.5" />,
    pillClass: 'border-amber-500/25 bg-amber-500/10 text-amber-700 dark:text-amber-300',
    defaultLabel: 'Execute',
    defaultDesc: 'General tasks, research, documents, and workflows with approvals.'
  },
  code: {
    icon: <Code2 className="size-3.5" />,
    pillClass: 'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
    defaultLabel: 'Code',
    defaultDesc: 'Code edits, diffs, verification, and Git workflows.'
  },
  plan: {
    icon: <Compass className="size-3.5" />,
    pillClass: 'border-violet-500/25 bg-violet-500/10 text-violet-700 dark:text-violet-300',
    defaultLabel: 'Plan',
    defaultDesc: 'Research, clarify, and produce a reviewable plan before editing.'
  },
  acp: {
    icon: <Network className="size-3.5" />,
    pillClass: 'border-rose-500/25 bg-rose-500/10 text-rose-700 dark:text-rose-300',
    defaultLabel: 'ACP (Delegate)',
    defaultDesc: 'Main agent stays read-only and delegates implementation to subagents.'
  }
}

function getModeLabel(t: ResourceTranslator, mode: ResourceConversationMode): string {
  return t(`resourcesPage.modes.${mode}.label`, { defaultValue: MODE_META[mode].defaultLabel })
}

function getModeDesc(t: ResourceTranslator, mode: ResourceConversationMode): string {
  return t(`resourcesPage.modes.${mode}.desc`, { defaultValue: MODE_META[mode].defaultDesc })
}

function SourceBadge({
  source,
  t
}: {
  source: ManagedResourceItem['source']
  t: ResourceTranslator
}): React.JSX.Element {
  return (
    <Badge variant={source === 'bundled' ? 'outline' : 'secondary'} className="text-[10px]">
      {source === 'bundled'
        ? t('resourcesPage.source.bundled', { defaultValue: 'Built-in' })
        : source === 'overridden'
          ? t('resourcesPage.source.overridden', { defaultValue: 'Overridden' })
          : t('resourcesPage.source.user', { defaultValue: 'Custom' })}
    </Badge>
  )
}

function ModeBadges({
  modes,
  t,
  max = 3
}: {
  modes: ResourceConversationMode[]
  t: ResourceTranslator
  max?: number
}): React.JSX.Element {
  const visible = modes.slice(0, max)
  const overflow = modes.length - visible.length
  return (
    <div className="flex flex-wrap items-center gap-1">
      {visible.map((mode) => (
        <span
          key={mode}
          className={cn(
            'inline-flex items-center rounded-md border px-1.5 py-0.5 text-[10px] font-medium leading-none',
            MODE_META[mode].pillClass
          )}
        >
          {getModeLabel(t, mode)}
        </span>
      ))}
      {overflow > 0 ? (
        <span className="inline-flex items-center rounded-md border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground leading-none">
          +{overflow}
        </span>
      ) : null}
    </div>
  )
}

function TemplatePanel({
  t,
  modeFilter
}: {
  t: ResourceTranslator
  modeFilter: ModeFilter
}): React.JSX.Element {
  const visibleTemplates =
    modeFilter === 'all'
      ? workspaceTemplates
      : workspaceTemplates.filter((tpl) => tpl.modes.includes(modeFilter))

  return (
    <div className="min-w-0 flex-1 overflow-y-auto p-6">
      <div className="mx-auto max-w-4xl space-y-6">
        <div>
          <h2 className="text-base font-semibold">
            {t('resourcesPage.templates.title', { defaultValue: 'Workspace templates' })}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {t('resourcesPage.templates.subtitle', {
              defaultValue:
                'These files define Agent working boundaries, personality, user preferences, and long-term context across conversation modes.'
            })}
          </p>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            {visibleTemplates.map((template) => (
              <div key={template.id} className="rounded-xl border bg-background p-4">
                <div className="flex items-start gap-3">
                  <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                    <FileText className="size-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold">{template.id}</h3>
                      <Badge variant="outline" className="text-[10px]">
                        {t(`resourcesPage.templates.scope.${template.scope}`, {
                          defaultValue:
                            template.scope === 'project' ? 'Project' : 'Global / project'
                        })}
                      </Badge>
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                      {t(`resourcesPage.templates.items.${template.id}.description`, {
                        defaultValue: 'A long-lived workspace configuration file.'
                      })}
                    </p>
                    <div className="mt-3">
                      <ModeBadges modes={template.modes} t={t} max={5} />
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-xl border bg-muted/15 p-4">
          <h3 className="text-xs font-semibold text-foreground">
            {t('resourcesPage.templates.modesGuideTitle', {
              defaultValue: 'Current conversation modes & resource roles'
            })}
          </h3>
          <div className="mt-3 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {RESOURCE_CONVERSATION_MODES.map((mode) => (
              <div
                key={mode}
                className="flex items-start gap-2.5 rounded-lg border bg-background/80 p-3"
              >
                <div className="mt-0.5 text-muted-foreground">{MODE_META[mode].icon}</div>
                <div className="min-w-0">
                  <div className="text-xs font-medium text-foreground">
                    {getModeLabel(t, mode)}
                  </div>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
                    {getModeDesc(t, mode)}
                  </p>
                </div>
              </div>
            ))}
          </div>
          <p className="mt-3 text-xs text-muted-foreground">
            <strong className="font-medium text-foreground">
              {t('resourcesPage.templates.mappingTitle', { defaultValue: 'Capability boundaries' })}
              :{' '}
            </strong>
            {t('resourcesPage.templates.mapping', {
              defaultValue:
                'SubAgents are delegated execution roles, Commands are shortcut workflows, Skills are specialized capabilities, and Templates are long-lived workspace rules.'
            })}
          </p>
        </div>
      </div>
    </div>
  )
}

function getResourceName(t: ResourceTranslator, item: ManagedResourceItem): string {
  return t(`resourcesPage.items.${item.kind}.${item.name}.name`, { defaultValue: item.name })
}

function getResourceDescription(t: ResourceTranslator, item: ManagedResourceItem): string {
  return t(`resourcesPage.items.${item.kind}.${item.name}.description`, {
    defaultValue:
      item.description || t('resourcesPage.noDescription', { defaultValue: 'No summary available' })
  })
}

export function ResourcesPage(): React.JSX.Element {
  const { t } = useTranslation('layout')
  const activeKind = useResourcesStore((s) => s.activeKind)
  const searchQuery = useResourcesStore((s) => s.searchQuery)
  const agents = useResourcesStore((s) => s.agents)
  const commands = useResourcesStore((s) => s.commands)
  const selectedIds = useResourcesStore((s) => s.selectedIds)
  const selectedResource = useResourcesStore((s) => s.selectedResource)
  const editing = useResourcesStore((s) => s.editing)
  const draftContent = useResourcesStore((s) => s.draftContent)
  const listLoading = useResourcesStore((s) => s.listLoading)
  const detailLoading = useResourcesStore((s) => s.detailLoading)
  const saving = useResourcesStore((s) => s.saving)
  const listError = useResourcesStore((s) => s.listError)
  const error = useResourcesStore((s) => s.error)
  const loadAll = useResourcesStore((s) => s.loadAll)
  const setActiveKind = useResourcesStore((s) => s.setActiveKind)
  const setSearchQuery = useResourcesStore((s) => s.setSearchQuery)
  const selectResource = useResourcesStore((s) => s.selectResource)
  const setEditing = useResourcesStore((s) => s.setEditing)
  const setDraftContent = useResourcesStore((s) => s.setDraftContent)
  const createCommand = useResourcesStore((s) => s.createCommand)
  const saveSelected = useResourcesStore((s) => s.saveSelected)
  const [createDialogOpen, setCreateDialogOpen] = useState(false)
  const [newCommandName, setNewCommandName] = useState('')
  const [modeFilter, setModeFilter] = useState<ModeFilter>('all')
  const [showTemplates, setShowTemplates] = useState(false)

  const currentItems = activeKind === 'agents' ? agents : commands
  const currentSelectedId = selectedIds[activeKind]

  const filteredItems = useMemo(() => {
    const query = searchQuery.trim().toLowerCase()
    const modeItems =
      modeFilter === 'all'
        ? currentItems
        : currentItems.filter((item) => resourceMatchesMode(item.profileMeta, modeFilter))

    if (!query) return modeItems

    return modeItems.filter((item) => {
      const haystack =
        `${getResourceName(t, item)}\n${getResourceDescription(t, item)}\n${item.name}\n${item.description}\n${item.path}`.toLowerCase()
      return haystack.includes(query)
    })
  }, [currentItems, modeFilter, searchQuery, t])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  useEffect(() => {
    if (showTemplates) return
    if (filteredItems.length === 0) {
      if (currentSelectedId !== null) {
        void selectResource(null, activeKind)
      }
      return
    }

    const selectionStillVisible = filteredItems.some((item) => item.id === currentSelectedId)
    if (!currentSelectedId || !selectionStillVisible) {
      void selectResource(filteredItems[0].id, activeKind)
      return
    }

    if (detailLoading || error) return

    if (
      !selectedResource ||
      selectedResource.kind !== activeKind ||
      selectedResource.id !== currentSelectedId
    ) {
      void selectResource(currentSelectedId, activeKind)
    }
  }, [
    activeKind,
    filteredItems,
    currentSelectedId,
    detailLoading,
    error,
    selectedResource,
    selectResource,
    showTemplates
  ])

  const handleSave = async (): Promise<void> => {
    const result = await saveSelected()
    toast[result.success ? 'success' : 'error'](
      result.success
        ? t('resourcesPage.saved', { defaultValue: 'Saved' })
        : result.error || t('resourcesPage.saveFailed', { defaultValue: 'Save failed' })
    )
  }

  const handleCreateCommand = async (): Promise<void> => {
    const name = newCommandName.trim()
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
      toast.error(
        t('resourcesPage.invalidCommandName', {
          defaultValue: 'Use lowercase letters, numbers, and hyphens for the command name.'
        })
      )
      return
    }
    const result = await createCommand(name)
    toast[result.success ? 'success' : 'error'](
      result.success
        ? t('resourcesPage.commandCreated', { defaultValue: 'Command created' })
        : result.error ||
            t('resourcesPage.commandCreateFailed', { defaultValue: 'Failed to create command' })
    )

    if (!result.success) return

    setCreateDialogOpen(false)
    setNewCommandName('')
  }

  const filterTabs: ModeFilter[] = ['all', ...RESOURCE_CONVERSATION_MODES]

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-3 border-b px-4 py-2.5 shrink-0">
        <button
          onClick={() => useUIStore.getState().closeResourcesPage()}
          aria-label={t('resourcesPage.back', { defaultValue: 'Back' })}
          className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
        >
          <ArrowLeft className="size-4" />
        </button>
        <div>
          <h1 className="text-sm font-semibold">
            {t('resourcesPage.title', { defaultValue: 'Resources' })}
          </h1>
          <p className="text-xs text-muted-foreground">
            {t('resourcesPage.subtitle', {
              defaultValue:
                'Manage SubAgents, Commands, and workspace templates aligned with conversation modes'
            })}
          </p>
        </div>
        <div className="flex-1" />
        {!showTemplates && activeKind === 'commands' ? (
          <Button
            variant="outline"
            size="sm"
            className="h-8 gap-1.5 text-xs"
            onClick={() => setCreateDialogOpen(true)}
          >
            <Plus className="size-3.5" />
            {t('resourcesPage.addCommand', { defaultValue: 'Add command' })}
          </Button>
        ) : null}
        <div className="relative w-64">
          <Search className="absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            aria-label={t('resourcesPage.searchPlaceholder', {
              defaultValue: 'Search name, summary or path'
            })}
            placeholder={t('resourcesPage.searchPlaceholder', {
              defaultValue: 'Search name, summary or path'
            })}
            className="h-8 pl-8 text-xs"
          />
        </div>
      </div>

      <div
        className="flex flex-wrap items-center gap-1 border-b px-4 py-2 shrink-0"
        role="tablist"
      >
        {filterTabs.map((filter) => {
          const count =
            showTemplates
              ? filter === 'all'
                ? workspaceTemplates.length
                : workspaceTemplates.filter((tpl) => tpl.modes.includes(filter)).length
              : filter === 'all'
                ? currentItems.length
                : currentItems.filter((item) => resourceMatchesMode(item.profileMeta, filter))
                    .length
          return (
            <button
              key={filter}
              type="button"
              role="tab"
              aria-selected={modeFilter === filter}
              onClick={() => setModeFilter(filter)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors',
                modeFilter === filter
                  ? 'bg-primary/10 text-primary'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground'
              )}
            >
              {filter !== 'all' ? MODE_META[filter].icon : null}
              <span>
                {filter === 'all'
                  ? t('resourcesPage.all', { defaultValue: 'All' })
                  : getModeLabel(t, filter)}
              </span>
              <span className="text-[10px] opacity-65">{count}</span>
            </button>
          )
        })}
      </div>

      <Dialog
        open={createDialogOpen}
        onOpenChange={(open) => {
          setCreateDialogOpen(open)
          if (!open) setNewCommandName('')
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {t('resourcesPage.addCommand', { defaultValue: 'Add command' })}
            </DialogTitle>
            <DialogDescription>
              {t('resourcesPage.addCommandDesc', {
                defaultValue:
                  'Please enter a kebab-case command name. After creation, it will be written to the user command directory and enter edit mode.'
              })}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <label
              htmlFor="resource-command-name"
              className="text-xs font-medium text-foreground/80"
            >
              {t('resourcesPage.commandName', { defaultValue: 'Command name' })}
            </label>
            <Input
              id="resource-command-name"
              value={newCommandName}
              onChange={(event) => setNewCommandName(event.target.value)}
              placeholder={t('resourcesPage.commandNamePlaceholder', {
                defaultValue: 'e.g. project-review'
              })}
              className="text-sm"
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !saving) {
                  event.preventDefault()
                  void handleCreateCommand()
                }
              }}
            />
            <p className="text-[11px] text-muted-foreground">
              {t('resourcesPage.commandNameHint', {
                defaultValue:
                  'Only lowercase letters, numbers and hyphens allowed, e.g. release-note.'
              })}
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateDialogOpen(false)}>
              {t('resourcesPage.cancel', { defaultValue: 'Cancel' })}
            </Button>
            <Button onClick={() => void handleCreateCommand()} disabled={saving}>
              {saving ? <Loader2 className="size-4 animate-spin" /> : null}
              {t('resourcesPage.create', { defaultValue: 'Create' })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <div className="flex flex-1 overflow-hidden">
        <div className="flex w-36 shrink-0 flex-col border-r bg-muted/10 p-2 gap-1">
          {resourceKindOptions.map((option) => {
            const count = option.value === 'agents' ? agents.length : commands.length
            const isSelected = !showTemplates && activeKind === option.value
            return (
              <button
                key={option.value}
                onClick={() => {
                  setShowTemplates(false)
                  setActiveKind(option.value)
                }}
                className={cn(
                  'flex flex-col items-start gap-1 rounded-lg px-3 py-2.5 text-left transition-colors',
                  isSelected
                    ? 'bg-primary/10 text-primary'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                )}
              >
                <span className="flex items-center gap-2 text-sm font-medium">
                  {option.icon}
                  {t(`resourcesPage.kind.${option.value}`, {
                    defaultValue: option.value === 'agents' ? 'SubAgents' : 'Commands'
                  })}
                </span>
                <span className="text-[11px] opacity-70">
                  {t('resourcesPage.count', { count, defaultValue: `${count} items` })}
                </span>
              </button>
            )
          })}
          <button
            type="button"
            onClick={() => setShowTemplates(true)}
            className={cn(
              'flex flex-col items-start gap-1 rounded-lg px-3 py-2.5 text-left transition-colors',
              showTemplates
                ? 'bg-primary/10 text-primary'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground'
            )}
          >
            <span className="flex items-center gap-2 text-sm font-medium">
              <FileText className="size-4" />
              {t('resourcesPage.kind.templates', { defaultValue: 'Templates' })}
            </span>
            <span className="text-[11px] opacity-70">
              {t('resourcesPage.count', {
                count: workspaceTemplates.length,
                defaultValue: `${workspaceTemplates.length} items`
              })}
            </span>
          </button>
        </div>

        {showTemplates ? (
          <TemplatePanel t={t} modeFilter={modeFilter} />
        ) : (
          <>
            <div className="flex w-80 shrink-0 flex-col border-r bg-muted/20 overflow-hidden">
              <div className="border-b px-3 py-2 text-xs text-muted-foreground">
                {t('resourcesPage.listTitle', { defaultValue: 'Resource list' })}
              </div>
              <div className="flex-1 overflow-y-auto px-2 py-2">
                {listLoading ? (
                  <div className="flex items-center justify-center py-8 text-xs text-muted-foreground">
                    <Loader2 className="mr-2 size-3.5 animate-spin" />
                    {t('resourcesPage.loadingList', { defaultValue: 'Loading list...' })}
                  </div>
                ) : listError ? (
                  <div className="flex flex-col items-center gap-3 py-10 text-center" role="alert">
                    <p className="text-sm text-destructive">
                      {t('resourcesPage.loadFailed', { defaultValue: 'Could not load resources' })}
                    </p>
                    <Button variant="outline" size="sm" onClick={() => void loadAll()}>
                      {t('resourcesPage.retry', { defaultValue: 'Retry' })}
                    </Button>
                  </div>
                ) : filteredItems.length === 0 ? (
                  <div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
                    <p className="text-sm text-muted-foreground">
                      {t('resourcesPage.empty', { defaultValue: 'No available resources' })}
                    </p>
                    <p className="text-xs text-muted-foreground/70">
                      {t('resourcesPage.emptyDesc', {
                        defaultValue: 'Try switching mode filter or modifying search term'
                      })}
                    </p>
                  </div>
                ) : (
                  <div className="flex flex-col gap-1">
                    {filteredItems.map((item) => {
                      const selected = currentSelectedId === item.id
                      return (
                        <button
                          key={item.id}
                          onClick={() => void selectResource(item.id, activeKind)}
                          className={cn(
                            'rounded-lg border px-3 py-2.5 text-left transition-colors',
                            selected
                              ? 'border-primary/30 bg-primary/10'
                              : 'border-transparent bg-background/70 hover:bg-muted'
                          )}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="truncate text-sm font-medium">
                              {getResourceName(t, item)}
                            </div>
                            <SourceBadge source={item.source} t={t} />
                          </div>
                          <div className="mt-1 line-clamp-2 text-[11px] text-muted-foreground">
                            {getResourceDescription(t, item)}
                          </div>
                          <div className="mt-2 flex flex-wrap items-center gap-1">
                            <ModeBadges modes={item.profileMeta.modes} t={t} max={3} />
                            {item.kind === 'commands' && item.effective ? (
                              <Badge variant="outline" className="text-[10px]">
                                {t('resourcesPage.effective', { defaultValue: 'Active' })}
                              </Badge>
                            ) : null}
                          </div>
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            </div>

            <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
              {selectedResource ? (
                <>
                  <div className="flex items-start gap-3 border-b px-4 py-3 shrink-0">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="truncate text-sm font-semibold">
                          {getResourceName(t, selectedResource)}
                        </h2>
                        <SourceBadge source={selectedResource.source} t={t} />
                        {selectedResource.kind === 'commands' && selectedResource.effective ? (
                          <Badge variant="outline" className="text-[10px]">
                            {t('resourcesPage.effective', { defaultValue: 'Active' })}
                          </Badge>
                        ) : null}
                      </div>
                      <div className="mt-1.5">
                        <ModeBadges modes={selectedResource.profileMeta.modes} t={t} max={5} />
                      </div>
                      <p className="mt-1.5 text-xs text-muted-foreground">
                        {getResourceDescription(t, selectedResource)}
                      </p>
                      <p className="mt-2 break-all font-mono text-[11px] text-muted-foreground/80">
                        {selectedResource.path}
                      </p>
                    </div>
                    <div className="flex items-center gap-1">
                      {editing ? (
                        <>
                          <Button variant="ghost" size="icon-sm" onClick={() => setEditing(false)}>
                            <span className="sr-only">
                              {t('resourcesPage.preview', { defaultValue: 'Preview resource' })}
                            </span>
                            <Eye className="size-3.5" />
                          </Button>
                          <Button
                            size="icon-sm"
                            onClick={() => void handleSave()}
                            disabled={saving}
                            aria-label={t('resourcesPage.save', { defaultValue: 'Save resource' })}
                          >
                            {saving ? (
                              <Loader2 className="size-3.5 animate-spin" />
                            ) : (
                              <Save className="size-3.5" />
                            )}
                          </Button>
                        </>
                      ) : (
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => setEditing(true)}
                          disabled={!selectedResource.editable}
                          aria-label={t('resourcesPage.edit', { defaultValue: 'Edit resource' })}
                        >
                          <Pencil className="size-3.5" />
                        </Button>
                      )}
                    </div>
                  </div>

                  {!selectedResource.editable ? (
                    <div className="border-b bg-muted/20 px-4 py-2 text-xs text-muted-foreground">
                      {t('resourcesPage.readonlyNotice', {
                        defaultValue:
                          'This is a built-in resource, current version only supports preview, not direct editing.'
                      })}
                    </div>
                  ) : null}

                  {error ? (
                    <div className="border-b bg-destructive/5 px-4 py-2 text-xs text-destructive">
                      {error}
                    </div>
                  ) : null}

                  <div className="flex-1 overflow-y-auto">
                    {detailLoading ? (
                      <div className="flex items-center justify-center py-10 text-sm text-muted-foreground">
                        <Loader2 className="mr-2 size-4 animate-spin" />
                        {t('resourcesPage.loadingDetail', { defaultValue: 'Loading content...' })}
                      </div>
                    ) : editing ? (
                      <textarea
                        value={draftContent ?? ''}
                        onChange={(event) => setDraftContent(event.target.value)}
                        aria-label={t('resourcesPage.editor', { defaultValue: 'Resource content' })}
                        className="h-full w-full resize-none border-0 bg-transparent p-4 font-mono text-xs leading-relaxed focus:outline-none"
                        spellCheck={false}
                      />
                    ) : (
                      <pre className="whitespace-pre-wrap break-words p-4 font-mono text-xs leading-relaxed text-foreground/90">
                        {selectedResource.content}
                      </pre>
                    )}
                  </div>
                </>
              ) : error && currentSelectedId ? (
                <div
                  className="flex flex-1 flex-col items-center justify-center gap-3 text-center"
                  role="alert"
                >
                  <p className="text-sm text-destructive">
                    {t('resourcesPage.detailLoadFailed', {
                      defaultValue: 'Could not load resource content'
                    })}
                  </p>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void selectResource(currentSelectedId, activeKind)}
                  >
                    {t('resourcesPage.retry', { defaultValue: 'Retry' })}
                  </Button>
                </div>
              ) : (
                <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center">
                  <p className="text-sm text-muted-foreground">
                    {t('resourcesPage.selectTitle', { defaultValue: 'Select a resource' })}
                  </p>
                  <p className="text-xs text-muted-foreground/70">
                    {t('resourcesPage.selectDesc', {
                      defaultValue:
                        'Switch resource type on the left and select specific entries in the list.'
                    })}
                  </p>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
