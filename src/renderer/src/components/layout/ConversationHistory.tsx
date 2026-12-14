import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, Loader2, Pin, SquarePen } from 'lucide-react'
import { cn } from '@renderer/lib/utils'

export interface ConversationHistoryItem {
  id: string
  title: string
  projectId?: string | null
  projectName?: string | null
  pinned?: boolean
  updatedAt: number
  isActive?: boolean
  statusLabel?: string | null
  statusTone?: 'attention' | 'error' | 'running' | 'unread' | null
}

interface ConversationHistoryProps {
  items: readonly ConversationHistoryItem[]
  onSelect: (sessionId: string) => void
  onNewConversation?: () => void
  renderItemMenu?: (item: ConversationHistoryItem) => React.ReactNode
  className?: string
}

export function partitionConversationHistory(items: readonly ConversationHistoryItem[]): {
  pinned: ConversationHistoryItem[]
  recent: ConversationHistoryItem[]
} {
  const seen = new Set<string>()
  const pinned: ConversationHistoryItem[] = []
  const recent: ConversationHistoryItem[] = []
  const sorted = [...items].sort((a, b) => b.updatedAt - a.updatedAt)

  for (const item of sorted) {
    if (seen.has(item.id)) continue
    seen.add(item.id)
    if (item.pinned) {
      pinned.push(item)
    } else {
      recent.push(item)
    }
  }

  return { pinned, recent }
}

type TimeBucketKey = 'today' | 'yesterday' | 'recentWeek' | 'older'

function groupByTimeBucket(
  items: readonly ConversationHistoryItem[]
): Array<{ key: TimeBucketKey; items: ConversationHistoryItem[] }> {
  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000
  const startOfRecentWeek = startOfToday - 7 * 24 * 60 * 60 * 1000

  const buckets: Record<TimeBucketKey, ConversationHistoryItem[]> = {
    today: [],
    yesterday: [],
    recentWeek: [],
    older: []
  }

  for (const item of items) {
    if (item.updatedAt >= startOfToday) {
      buckets.today.push(item)
    } else if (item.updatedAt >= startOfYesterday) {
      buckets.yesterday.push(item)
    } else if (item.updatedAt >= startOfRecentWeek) {
      buckets.recentWeek.push(item)
    } else {
      buckets.older.push(item)
    }
  }

  const order: TimeBucketKey[] = ['today', 'yesterday', 'recentWeek', 'older']
  return order
    .filter((key) => buckets[key].length > 0)
    .map((key) => ({ key, items: buckets[key] }))
}

export function ConversationHistory({
  items,
  onSelect,
  onNewConversation,
  renderItemMenu,
  className
}: ConversationHistoryProps): React.JSX.Element {
  const { t } = useTranslation('layout')
  const [sectionOpen, setSectionOpen] = React.useState(true)
  const [collapsedGroups, setCollapsedGroups] = React.useState<Record<string, boolean>>({})

  const { pinned, recent } = React.useMemo(() => partitionConversationHistory(items), [items])
  const timeGroups = React.useMemo(() => groupByTimeBucket(recent), [recent])

  const toggleGroup = (key: string): void => {
    setCollapsedGroups((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  const getBucketLabel = (key: TimeBucketKey): string => {
    switch (key) {
      case 'today':
        return t('sidebar.today', { defaultValue: 'Today' })
      case 'yesterday':
        return t('sidebar.yesterday', { defaultValue: 'Yesterday' })
      case 'recentWeek':
        return t('sidebar.recentWeek', { defaultValue: 'Last 7 days' })
      case 'older':
        return t('sidebar.older', { defaultValue: 'Earlier' })
    }
  }

  const renderRow = (item: ConversationHistoryItem): React.JSX.Element => (
    <div
      key={item.id}
      className={cn(
        'group flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] leading-[18px] transition-colors',
        item.isActive
          ? 'bg-background font-medium text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.06)] dark:bg-background/90'
          : 'text-foreground/80 hover:bg-background/55 hover:text-foreground'
      )}
    >
      <button
        type="button"
        onClick={() => onSelect(item.id)}
        title={item.title}
        className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
      >
        {item.pinned && <Pin className="size-3 shrink-0 text-muted-foreground/70" />}
        <span className="min-w-0 flex-1 truncate">{item.title}</span>
        {item.statusTone === 'running' ? (
          <Loader2
            className="size-3.5 shrink-0 animate-spin text-primary"
            aria-label={item.statusLabel ?? undefined}
          />
        ) : item.statusTone === 'attention' ? (
          <span
            className="size-2 shrink-0 rounded-full bg-amber-500"
            title={item.statusLabel ?? undefined}
          />
        ) : item.statusTone === 'error' ? (
          <span
            className="size-2 shrink-0 rounded-full bg-destructive"
            title={item.statusLabel ?? undefined}
          />
        ) : null}
      </button>
      {renderItemMenu?.(item)}
    </div>
  )

  return (
    <div
      className={cn(
        'rounded-xl bg-black/[0.03] p-1.5 dark:bg-white/[0.04]',
        className
      )}
    >
      <div className="flex h-8 items-center justify-between gap-1 px-1.5">
        <button
          type="button"
          onClick={() => setSectionOpen((prev) => !prev)}
          aria-expanded={sectionOpen}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[12.5px] font-medium text-foreground/85 transition-colors hover:text-foreground"
        >
          <ChevronDown
            className={cn(
              'size-3.5 shrink-0 text-muted-foreground transition-transform duration-150',
              !sectionOpen && '-rotate-90'
            )}
          />
          <span className="truncate">
            {t('sidebar.recentConversations', { defaultValue: 'Recent conversations' })}
          </span>
        </button>
        {onNewConversation && (
          <button
            type="button"
            onClick={onNewConversation}
            aria-label={t('sidebar.newChat', { defaultValue: 'New chat' })}
            title={t('sidebar.newChat', { defaultValue: 'New chat' })}
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-background/80 hover:text-foreground"
          >
            <SquarePen className="size-3.5" />
          </button>
        )}
      </div>

      {sectionOpen && (
        <div className="mt-0.5 space-y-1.5">
          {pinned.length > 0 && (
            <section
              aria-label={t('sidebar.pinned', { defaultValue: 'Pinned' })}
              className="space-y-0.5"
            >
              <button
                type="button"
                onClick={() => toggleGroup('pinned')}
                aria-expanded={!collapsedGroups.pinned}
                className="flex w-full items-center gap-1 px-2 py-1 text-left text-[11px] font-medium text-muted-foreground/75 transition-colors hover:text-muted-foreground"
              >
                <ChevronDown
                  className={cn(
                    'size-3 shrink-0 transition-transform duration-150',
                    collapsedGroups.pinned && '-rotate-90'
                  )}
                />
                <span>{t('sidebar.pinned', { defaultValue: 'Pinned' })}</span>
              </button>
              {!collapsedGroups.pinned && <div className="space-y-0.5">{pinned.map(renderRow)}</div>}
            </section>
          )}

          {timeGroups.length === 0 && pinned.length === 0 ? (
            <div className="px-2.5 py-3 text-[12px] text-muted-foreground/70">
              {t('sidebar.noConversations', { defaultValue: 'No conversations yet' })}
            </div>
          ) : (
            timeGroups.map((group) => {
              const isCollapsed = Boolean(collapsedGroups[group.key])
              return (
                <section
                  key={group.key}
                  aria-label={getBucketLabel(group.key)}
                  className="space-y-0.5"
                >
                  <button
                    type="button"
                    onClick={() => toggleGroup(group.key)}
                    aria-expanded={!isCollapsed}
                    className="flex w-full items-center gap-1 px-2 py-1 text-left text-[11px] font-medium text-muted-foreground/75 transition-colors hover:text-muted-foreground"
                  >
                    <ChevronDown
                      className={cn(
                        'size-3 shrink-0 transition-transform duration-150',
                        isCollapsed && '-rotate-90'
                      )}
                    />
                    <span>{getBucketLabel(group.key)}</span>
                  </button>
                  {!isCollapsed && (
                    <div className="space-y-0.5">{group.items.map(renderRow)}</div>
                  )}
                </section>
              )
            })
          )}
        </div>
      )}
    </div>
  )
}
