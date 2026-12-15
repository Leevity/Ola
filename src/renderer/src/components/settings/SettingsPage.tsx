import { useEffect, useState, useCallback, useMemo } from 'react'
import {
  Settings,
  Info,
  Server,
  Cable,
  Globe,
  Wand2,
  BookOpen,
  RefreshCw,
  Puzzle,
  Blocks,
  Terminal,
  MessagesSquare,
  Bot,
  Network,
  KeyRound,
  ShieldCheck,
  MousePointer2,
  Search,
  BriefcaseBusiness,
  Layers3,
  Cloud,
  SlidersHorizontal,
  UserRound,
  FlaskConical,
  Palette,
  BarChart3,
  Database,
  PawPrint,
  ChevronRight,
  X
} from 'lucide-react'
import { useUIStore } from '@renderer/stores/ui-store'
import { useSettingsStore } from '@renderer/stores/settings-store'
import { useTranslation } from 'react-i18next'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import { ProviderPanel } from './ProviderPanel'
import { requestSettingsHubSubTab } from './SettingsHubTabs'
import { SettingsErrorBoundary } from './settings-primitives'
import { getSettingsWriteStatus, subscribeSettingsWriteStatus } from '@renderer/lib/ipc/ipc-storage'
import { isSettingsFullPanelTab } from './settings-nav'
import {
  getPagesForSection,
  getSettingsPage,
  matchSettingsPages,
  matchSettingsRows,
  SETTINGS_SECTIONS,
  type SettingsIcon,
  type SettingsPageId,
  type SettingsSearchRow
} from './settings-registry'
import { renderSettingsPanel, type SettingsPanelComponent } from './settings-panel-resolver'

export { AnalyticsPanel } from './AnalyticsPanel'

const settingsIcons: Record<SettingsIcon, React.ComponentType<{ className?: string }>> = {
  settings: Settings,
  briefcase: BriefcaseBusiness,
  info: Info,
  server: Server,
  cloud: Cloud,
  sliders: SlidersHorizontal,
  layers: Layers3,
  shield: ShieldCheck,
  terminal: Terminal,
  mouse: MousePointer2,
  key: KeyRound,
  puzzle: Puzzle,
  blocks: Blocks,
  refresh: RefreshCw,
  wand: Wand2,
  cable: Cable,
  messages: MessagesSquare,
  globe: Globe,
  network: Network,
  bot: Bot,
  user: UserRound,
  book: BookOpen,
  flask: FlaskConical,
  palette: Palette,
  chart: BarChart3,
  database: Database,
  paw: PawPrint
}

function AiModelsPanel(): React.JSX.Element {
  const settingsTab = useUIStore((state) => state.settingsTab)
  const initialTab =
    settingsTab === 'modelManagement'
      ? 'management'
      : settingsTab === 'model'
        ? 'routing'
        : 'chat'

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden">
        <ProviderPanel
          initialSelectedProviderId={null}
          initialTab={initialTab}
        />
      </div>
    </div>
  )
}

const localSettingsPanelBindings: Partial<Record<SettingsPageId, SettingsPanelComponent>> = {
  provider: AiModelsPanel,
  modelManagement: AiModelsPanel,
  model: AiModelsPanel
}

interface SettingsSearchResultsViewProps {
  query: string
  rows: SettingsSearchRow[]
  onSelectRow: (row: SettingsSearchRow) => void
  onSelectPage: (pageId: SettingsPageId) => void
  onClearSearch: () => void
}

function SettingsSearchResultsView({
  query,
  rows,
  onSelectRow,
  onSelectPage,
  onClearSearch
}: SettingsSearchResultsViewProps): React.JSX.Element {
  const { t } = useTranslation('settings')
  const matchedPages = useMemo(
    () => matchSettingsPages(query, (key, defaultValue) => t(key, { defaultValue })),
    [query, t]
  )
  const hasAnyResults = rows.length > 0 || matchedPages.length > 0

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6 px-6 py-6">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-foreground">
            {t('page.searchResultsTitle', { query })}
          </h2>
          <p className="text-xs text-muted-foreground">
            {t('page.searchResultsCount', { count: rows.length + matchedPages.length })}
          </p>
        </div>
        <Button size="sm" variant="ghost" onClick={onClearSearch} className="h-8 text-xs">
          {t('page.clearSearch')}
        </Button>
      </div>

      {!hasAnyResults ? (
        <div className="rounded-xl border border-dashed border-border/70 bg-muted/20 px-6 py-12 text-center">
          <Search className="mx-auto mb-2 size-6 text-muted-foreground/60" />
          <p className="text-sm font-medium text-foreground">{t('page.noSearchResults')}</p>
          <p className="mt-1 text-xs text-muted-foreground">{t('page.noSearchResultsHint')}</p>
        </div>
      ) : (
        <>
          {rows.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-medium text-muted-foreground">
                {t('page.matchingSettings')}
              </p>
              <div className="divide-y divide-border/50 overflow-hidden rounded-xl border border-border/60 bg-card">
                {rows.map((row) => {
                  const parentPage = getSettingsPage(row.page)
                  const Icon = parentPage ? settingsIcons[parentPage.icon] : Settings
                  return (
                    <button
                      key={`${row.page}-${row.subTab ?? row.titleKey}-${row.defaultTitle}`}
                      type="button"
                      onClick={() => onSelectRow(row)}
                      className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/50"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted/60 text-muted-foreground">
                          <Icon className="size-3.5" />
                        </span>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                            {parentPage && <span>{t(parentPage.titleKey)}</span>}
                            <ChevronRight className="size-3 shrink-0 opacity-60" />
                            <span className="truncate font-medium text-foreground">
                              {t(row.titleKey, { defaultValue: row.defaultTitle })}
                            </span>
                          </div>
                        </div>
                      </div>
                      <ChevronRight className="size-4 shrink-0 text-muted-foreground/60" />
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          {matchedPages.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-medium text-muted-foreground">
                {t('page.matchingPages')}
              </p>
              <div className="divide-y divide-border/50 overflow-hidden rounded-xl border border-border/60 bg-card">
                {matchedPages.map((page) => {
                  const Icon = settingsIcons[page.icon]
                  return (
                    <button
                      key={page.id}
                      type="button"
                      onClick={() => onSelectPage(page.id)}
                      className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/50"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted/60 text-muted-foreground">
                          <Icon className="size-3.5" />
                        </span>
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-foreground">{t(page.titleKey)}</p>
                          <p className="truncate text-xs text-muted-foreground">
                            {t(page.descriptionKey)}
                          </p>
                        </div>
                      </div>
                      <ChevronRight className="size-4 shrink-0 text-muted-foreground/60" />
                    </button>
                  )
                })}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  )
}

export function SettingsPage(): React.JSX.Element {
  const { t } = useTranslation('settings')
  const settingsTab = useUIStore((s) => s.settingsTab)
  const setSettingsTab = useUIStore((s) => s.setSettingsTab)
  const closeSettingsPage = useUIStore((s) => s.closeSettingsPage)
  const [settingsSearch, setSettingsSearch] = useState('')
  const [saveStatus, setSaveStatus] = useState(getSettingsWriteStatus)

  useEffect(() => {
    const unsubscribe = subscribeSettingsWriteStatus(setSaveStatus)
    setSaveStatus(getSettingsWriteStatus())
    return unsubscribe
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (settingsSearch.trim()) {
        event.preventDefault()
        setSettingsSearch('')
        return
      }
      event.preventDefault()
      closeSettingsPage()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [closeSettingsPage, settingsSearch])

  const retrySettingsSave = useCallback(() => {
    useSettingsStore.setState((state) => ({ ...state }))
  }, [])

  const effectiveSettingsTab = settingsTab === 'extension' ? 'plugin' : settingsTab
  const activeNavigationTab =
    effectiveSettingsTab === 'model' || effectiveSettingsTab === 'modelManagement'
      ? 'provider'
      : effectiveSettingsTab === 'system'
        ? 'general'
        : effectiveSettingsTab === 'memory' ||
            effectiveSettingsTab === 'profile' ||
            effectiveSettingsTab === 'workModes'
          ? 'preferences'
          : effectiveSettingsTab

  const activePanelContent = renderSettingsPanel(effectiveSettingsTab, localSettingsPanelBindings)

  const matchedSearchRows = useMemo(
    () => matchSettingsRows(settingsSearch, (key, defaultValue) => t(key, { defaultValue })),
    [settingsSearch, t]
  )

  const handleSelectSearchRow = useCallback(
    (row: SettingsSearchRow) => {
      if (row.page === 'provider' && (row.subTab === 'modelManagement' || row.subTab === 'model')) {
        setSettingsTab(row.subTab)
      } else {
        setSettingsTab(row.page)
        if (row.subTab) {
          requestSettingsHubSubTab(row.page, row.subTab)
        }
      }
      setSettingsSearch('')
    },
    [setSettingsTab]
  )

  const handleSelectSearchPage = useCallback(
    (pageId: SettingsPageId) => {
      setSettingsTab(pageId)
      setSettingsSearch('')
    },
    [setSettingsTab]
  )

  const visibleMenuGroups = useMemo(() => {
    return SETTINGS_SECTIONS.map((section) => ({
      ...section,
      items: getPagesForSection(section.id)
    })).filter((group) => group.items.length > 0)
  }, [])

  const activePageDef = useMemo(() => getSettingsPage(effectiveSettingsTab), [effectiveSettingsTab])
  const isSearching = settingsSearch.trim().length > 0

  return (
    <div
      className="titlebar-no-drag fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label={t('page.title')}
    >
      <div
        className="absolute inset-0 bg-black/20 backdrop-blur-[2px]"
        onClick={closeSettingsPage}
      />

      <div className="settings-page relative flex h-[min(720px,calc(100vh-2rem))] w-[min(1040px,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-border/70 bg-background/95 shadow-2xl ring-1 ring-black/5 backdrop-blur-2xl dark:ring-white/10">
        <aside className="flex min-h-0 w-[clamp(8.5rem,24vw,12.5rem)] shrink-0 flex-col border-r border-border/50 bg-muted/25 text-sidebar-foreground max-[480px]:w-14">
          <div className="hidden h-11 shrink-0 items-center justify-between px-3.5 sm:flex">
            <span className="text-[13px] font-semibold text-foreground">{t('page.title')}</span>
            <kbd className="rounded bg-muted px-1.5 py-0.5 font-sans text-[10.5px] font-medium text-muted-foreground">
              Esc
            </kbd>
          </div>

          <div className="hidden px-2.5 pb-2 sm:block">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={settingsSearch}
                onChange={(event) => setSettingsSearch(event.target.value)}
                placeholder={t('page.searchPlaceholder')}
                aria-label={t('page.searchLabel')}
                className="h-8 border-border/50 bg-background/70 pl-8 pr-7 text-[12.5px]"
              />
              {isSearching && (
                <button
                  type="button"
                  onClick={() => setSettingsSearch('')}
                  aria-label={t('page.clearSearch')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3" />
                </button>
              )}
            </div>
          </div>

          <nav className="min-h-0 flex-1 space-y-1 overflow-y-auto px-1.5 py-1 sm:px-2 [@media(min-height:640px)]:space-y-3">
            {visibleMenuGroups.map((group) => (
              <div key={group.id} className="space-y-0.5">
                <p className="mb-1 hidden px-2 text-[11px] font-medium text-muted-foreground/75 [@media(min-width:481px)_and_(min-height:640px)]:block">
                  {t(group.labelKey)}
                </p>
                {group.items.map((item) => {
                  const active = !isSearching && activeNavigationTab === item.id
                  const Icon = settingsIcons[item.icon]
                  return (
                    <button
                      key={item.id}
                      type="button"
                      title={t(item.titleKey)}
                      aria-label={t(item.titleKey)}
                      onClick={() => {
                        setSettingsTab(item.id)
                        if (isSearching) setSettingsSearch('')
                      }}
                      aria-current={active ? 'page' : undefined}
                      className={`group flex min-h-8 w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-[12.5px] font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-[480px]:justify-center ${
                        active
                          ? 'bg-background text-foreground shadow-xs'
                          : 'text-sidebar-foreground/75 hover:bg-background/55 hover:text-sidebar-foreground'
                      }`}
                    >
                      <span
                        className={`flex shrink-0 items-center justify-center transition-colors ${
                          active
                            ? 'text-foreground'
                            : 'text-sidebar-foreground/70 group-hover:text-sidebar-foreground'
                        }`}
                      >
                        <Icon className="size-3.5" />
                      </span>
                      <span className="min-w-0 flex-1 truncate max-[480px]:hidden">
                        {t(item.titleKey)}
                      </span>
                    </button>
                  )
                })}
              </div>
            ))}
          </nav>

          <div
            className="hidden items-center justify-between gap-2 border-t border-border/50 px-3 py-2.5 text-[11px] text-muted-foreground/80 sm:flex"
            aria-live="polite"
          >
            <span className="truncate">{t('page.globalScope')}</span>
            {saveStatus === 'failed' ? (
              <button
                type="button"
                className="flex items-center gap-1 text-destructive hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={retrySettingsSave}
                title={t('page.retrySave')}
                aria-label={t('page.retrySave')}
              >
                <RefreshCw className="size-3" aria-hidden="true" />
                {t('page.failed')}
              </button>
            ) : (
              <span>{t(`page.${saveStatus}`)}</span>
            )}
          </div>
        </aside>

        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
          <div className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-border/50 px-5">
            <div className="min-w-0 flex-1 truncate text-[13.5px] font-semibold text-foreground">
              {isSearching
                ? t('page.searchResultsHeader')
                : activePageDef
                  ? t(activePageDef.titleKey)
                  : t('page.title')}
            </div>
            <Button
              variant="ghost"
              size="icon"
              className="size-7 shrink-0 rounded-lg text-muted-foreground hover:text-foreground"
              onClick={closeSettingsPage}
              title={t('page.close', { defaultValue: 'Close' })}
              aria-label={t('page.close', { defaultValue: 'Close' })}
            >
              <X className="size-4" />
            </Button>
          </div>

          {isSearching ? (
            <div className="min-h-0 flex-1 overflow-y-auto text-[13px]">
              <SettingsSearchResultsView
                query={settingsSearch.trim()}
                rows={matchedSearchRows}
                onSelectRow={handleSelectSearchRow}
                onSelectPage={handleSelectSearchPage}
                onClearSearch={() => setSettingsSearch('')}
              />
            </div>
          ) : (
            <SettingsErrorBoundary
              label={activePageDef ? t(activePageDef.titleKey) : effectiveSettingsTab}
              resetKey={effectiveSettingsTab}
            >
              {isSettingsFullPanelTab(effectiveSettingsTab) ? (
                <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overflow-x-hidden text-[13px]">
                  {activePanelContent}
                </div>
              ) : (
                <div className="min-h-0 flex-1 overflow-y-auto text-[13px]">
                  <div className="w-full px-5 py-5">{activePanelContent}</div>
                </div>
              )}
            </SettingsErrorBoundary>
          )}
        </div>
      </div>
    </div>
  )
}
