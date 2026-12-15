import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useUIStore } from '@renderer/stores/ui-store'
import { AppPluginPanel } from './AppPluginPanel'
import { ExtensionPanel } from './ExtensionPanel'
import { SettingsPageHeader } from './settings-primitives'
import { Badge } from '@renderer/components/ui/badge'
import { Button } from '@renderer/components/ui/button'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { CAPABILITY_LIFECYCLE } from '../../../../shared/capability-lifecycle'
import { CapabilityHealthSummary } from './CapabilityHealthSummary'

// The two routes mount this panel under different parents. Carry keyboard focus
// across that remount without focusing a tab on ordinary route entry.
let keyboardFocusTarget: 'builtin' | 'custom' | null = null

export function CapabilityCenterPanel(): React.JSX.Element {
  const { t } = useTranslation('settings')
  const setSettingsTab = useUIStore((state) => state.setSettingsTab)
  const settingsTab = useUIStore((state) => state.settingsTab)

  const activeTab = settingsTab === 'extension' ? 'custom' : 'builtin'
  const [overviewExpanded, setOverviewExpanded] = React.useState(false)
  const tabRefs = React.useRef<Array<HTMLButtonElement | null>>([])
  const tabs = [
    {
      id: 'builtin' as const,
      label: t('plugin.defaultPlugins')
    },
    {
      id: 'custom' as const,
      label: t('plugin.customPlugins')
    }
  ]

  React.useLayoutEffect(() => {
    if (keyboardFocusTarget !== activeTab) return
    keyboardFocusTarget = null
    tabRefs.current[activeTab === 'builtin' ? 0 : 1]?.focus()
  }, [activeTab])

  return (
    <div className="capability-center flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <section aria-labelledby="capability-center-title" className="min-w-0 flex-1">
          <SettingsPageHeader
            titleId="capability-center-title"
            title={t(activeTab === 'custom' ? 'plugin.customPlugins' : 'plugin.title')}
            description={t(
              activeTab === 'custom' ? 'extension.subtitle' : 'capabilityCenter.description'
            )}
          />
        </section>

        <div
          className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-border/60 bg-muted/40 p-0.5"
          role="tablist"
          aria-label={t('plugin.title')}
        >
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`capability-tab-${tab.id}`}
              aria-controls={`capability-panel-${tab.id}`}
              aria-selected={activeTab === tab.id}
              tabIndex={activeTab === tab.id ? 0 : -1}
              ref={(element) => {
                tabRefs.current[tabs.indexOf(tab)] = element
              }}
              onKeyDown={(event) => {
                const currentIndex = tabs.findIndex((item) => item.id === activeTab)
                let nextIndex = currentIndex
                if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % tabs.length
                else if (event.key === 'ArrowLeft')
                  nextIndex = (currentIndex + tabs.length - 1) % tabs.length
                else if (event.key === 'Home') nextIndex = 0
                else if (event.key === 'End') nextIndex = tabs.length - 1
                else return
                event.preventDefault()
                const nextTab = tabs[nextIndex]
                if (nextTab.id === activeTab) return
                keyboardFocusTarget = nextTab.id
                setSettingsTab(nextTab.id === 'custom' ? 'extension' : 'plugin')
              }}
              onClick={() => setSettingsTab(tab.id === 'custom' ? 'extension' : 'plugin')}
              className={`shrink-0 rounded-md px-2.5 py-1 text-xs transition-colors ${
                activeTab === tab.id
                  ? 'bg-background font-medium text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {activeTab === 'builtin' ? (
        <>
          <Button
            id="capability-center-overview-toggle"
            type="button"
            variant="outline"
            className="h-auto w-full justify-between whitespace-normal text-left"
            aria-controls="capability-center-overview"
            aria-expanded={overviewExpanded}
            onClick={() => setOverviewExpanded((expanded) => !expanded)}
          >
            <span>
              {t('capabilityCenter.healthTitle')} · {t('capabilityCenter.lifecycleTitle')}
            </span>
            {overviewExpanded ? (
              <ChevronUp className="size-4 shrink-0" aria-hidden="true" />
            ) : (
              <ChevronDown className="size-4 shrink-0" aria-hidden="true" />
            )}
          </Button>
          <div id="capability-center-overview" hidden={!overviewExpanded} className="space-y-4">
            <CapabilityHealthSummary />

            <section className="shrink-0 rounded-lg border border-border/60 bg-muted/10 p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-medium">{t('capabilityCenter.lifecycleTitle')}</h2>
                  <p className="text-[0.8125rem] text-muted-foreground">
                    {t('capabilityCenter.lifecycleDescription')}
                  </p>
                </div>
                <Badge variant="outline" className="shrink-0 text-xs">
                  {t('capabilityCenter.lifecyclePolicy')}
                </Badge>
              </div>
              <div className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
                {CAPABILITY_LIFECYCLE.map((capability) => (
                  <div
                    key={capability.id}
                    className="flex items-center gap-2 rounded-md border border-border/50 px-2 py-1.5"
                  >
                    <span className="min-w-0 flex-1 truncate text-xs">
                      {t(`capabilityCenter.capabilities.${capability.id}`)}
                    </span>
                    <Badge
                      variant={
                        capability.status === 'ga'
                          ? 'default'
                          : capability.status === 'prototype' || capability.status === 'deprecated'
                            ? 'outline'
                            : 'secondary'
                      }
                      className="h-5 px-1.5 text-xs"
                    >
                      {t(`capabilityCenter.status.${capability.status}`)}
                    </Badge>
                  </div>
                ))}
              </div>
            </section>
          </div>
        </>
      ) : null}

      <div
        id={`capability-panel-${activeTab}`}
        role="tabpanel"
        aria-labelledby={`capability-tab-${activeTab}`}
        tabIndex={0}
        className="capability-center-tabpanel flex min-h-0 min-w-0 flex-1 flex-col outline-none"
      >
        {activeTab === 'custom' ? <ExtensionPanel embedded /> : <AppPluginPanel embedded />}
      </div>
    </div>
  )
}
