import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { CredentialsPanel } from '@renderer/components/credentials/CredentialsPanel'
import { CapabilityCenterPanel } from './CapabilityCenterPanel'
import { DesktopAutomationPanel } from './DesktopAutomationPanel'
import { ExternalAgentsPanel } from './ExternalAgentsPanel'
import { McpPanel } from './McpPanel'
import { PermissionPanel } from './PermissionPanel'
import { ChannelPanel } from './PluginPanel'
import { ProfilePanel } from './ProfilePanel'
import { ProjectIntelligenceDashboard } from './ProjectIntelligenceDashboard'
import { SkillsMarketPanel } from './SkillsMarketPanel'
import { WebSearchPanel } from './WebSearchPanel'
import { WorkModesPanel } from './WorkModesPanel'
import type { SettingsPageId } from './settings-registry'

type HubSubTabRequest = { page: SettingsPageId; subTab: string }
const hubSubTabListeners = new Set<(req: HubSubTabRequest) => void>()
let pendingHubSubTabRequest: HubSubTabRequest | null = null

export function requestSettingsHubSubTab(page: SettingsPageId, subTab: string): void {
  const req = { page, subTab }
  pendingHubSubTabRequest = req
  for (const listener of hubSubTabListeners) {
    listener(req)
  }
}

function useHubTabState<T extends string>(
  page: SettingsPageId,
  initial: T,
  validTabs: readonly T[]
): [T, (next: T) => void] {
  const [tab, setTab] = useState<T>(() => {
    if (
      pendingHubSubTabRequest &&
      pendingHubSubTabRequest.page === page &&
      validTabs.includes(pendingHubSubTabRequest.subTab as T)
    ) {
      const target = pendingHubSubTabRequest.subTab as T
      pendingHubSubTabRequest = null
      return target
    }
    return initial
  })

  useEffect(() => {
    const applyRequest = (req: HubSubTabRequest): void => {
      if (req.page !== page) return
      if (!validTabs.includes(req.subTab as T)) return
      setTab(req.subTab as T)
      if (
        pendingHubSubTabRequest?.page === page &&
        pendingHubSubTabRequest?.subTab === req.subTab
      ) {
        pendingHubSubTabRequest = null
      }
    }
    if (pendingHubSubTabRequest) {
      applyRequest(pendingHubSubTabRequest)
    }
    hubSubTabListeners.add(applyRequest)
    return () => {
      hubSubTabListeners.delete(applyRequest)
    }
  }, [page, validTabs])

  return [tab, setTab]
}

export function SettingsHubTabBar({
  tabs,
  active,
  onChange
}: {
  tabs: Array<{ id: string; label: string }>
  active: string
  onChange: (id: string) => void
}): React.JSX.Element {
  return (
    <div
      data-settings-hub-tabs
      className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border/50 bg-background px-5 py-2"
    >
      {tabs.map((tab) => {
        const isActive = active === tab.id
        return (
          <button
            key={tab.id}
            type="button"
            onClick={() => onChange(tab.id)}
            aria-pressed={isActive}
            className={`min-h-8 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring ${
              isActive ? 'bg-foreground/8 text-foreground' : 'text-muted-foreground hover:bg-foreground/5 hover:text-foreground'
            }`}
          >
            {tab.label}
          </button>
        )
      })}
    </div>
  )
}

const HubTabBar = SettingsHubTabBar

const SECURITY_TABS = ['permission', 'credentials', 'desktopAutomation'] as const

export function SecurityAndPermissionsHub(): React.JSX.Element {
  const { t } = useTranslation('settings')
  const [tab, setTab] = useHubTabState('permission', 'permission', SECURITY_TABS)
  return (
    <div className="flex h-full min-h-0 flex-col">
      <HubTabBar
        active={tab}
        onChange={(id) => setTab(id as typeof tab)}
        tabs={[
          { id: 'permission', label: t('permission.title', { defaultValue: 'Permissions' }) },
          { id: 'credentials', label: t('credentials.title', { defaultValue: 'Credentials' }) },
          {
            id: 'desktopAutomation',
            label: t('desktopAutomation.title', { defaultValue: 'Desktop Automation' })
          }
        ]}
      />
      <div key={tab} className="min-h-0 min-w-0 flex-1 overflow-y-auto px-5 py-5">
        {tab === 'permission' ? (
          <PermissionPanel />
        ) : tab === 'credentials' ? (
          <CredentialsPanel />
        ) : (
          <DesktopAutomationPanel />
        )}
      </div>
    </div>
  )
}

const INTEGRATIONS_TABS = [
  'plugin',
  'externalAgents',
  'skillsmarket',
  'mcp',
  'websearch',
  'channel',
  'projectIntelligence'
] as const

export function IntegrationsHub(): React.JSX.Element {
  const { t } = useTranslation('settings')
  const [tab, setTab] = useHubTabState('plugin', 'plugin', INTEGRATIONS_TABS)
  return (
    <div className="flex h-full min-h-0 flex-col">
      <HubTabBar
        active={tab}
        onChange={(id) => setTab(id as typeof tab)}
        tabs={[
          { id: 'plugin', label: t('plugin.title', { defaultValue: 'Plugins & Extensions' }) },
          {
            id: 'externalAgents',
            label: t('externalAgents.title', { defaultValue: 'External Agents (ACP)' })
          },
          { id: 'skillsmarket', label: t('skillsmarket.title', { defaultValue: 'Skills' }) },
          { id: 'mcp', label: t('mcp.title', { defaultValue: 'MCP' }) },
          { id: 'websearch', label: t('websearch.title', { defaultValue: 'Web Search' }) },
          { id: 'channel', label: t('channel.title', { defaultValue: 'Channels' }) },
          {
            id: 'projectIntelligence',
            label: t('architecture.pages.projectIntelligence.title', {
              defaultValue: 'Code Intelligence'
            })
          }
        ]}
      />
      <div key={tab} className="min-h-0 min-w-0 flex-1 overflow-y-auto px-5 py-5">
        {tab === 'plugin' ? (
          <CapabilityCenterPanel />
        ) : tab === 'externalAgents' ? (
          <ExternalAgentsPanel />
        ) : tab === 'skillsmarket' ? (
          <SkillsMarketPanel />
        ) : tab === 'mcp' ? (
          <McpPanel />
        ) : tab === 'websearch' ? (
          <WebSearchPanel />
        ) : tab === 'channel' ? (
          <ChannelPanel />
        ) : (
          <ProjectIntelligenceDashboard />
        )}
      </div>
    </div>
  )
}

const GENERAL_TABS = ['general', 'about'] as const

export function GeneralAndAboutHub({
  generalPanel,
  aboutPanel
}: {
  generalPanel: ReactNode
  aboutPanel: ReactNode
}): React.JSX.Element {
  const { t } = useTranslation('settings')
  const [tab, setTab] = useHubTabState('general', 'general', GENERAL_TABS)
  return (
    <div className="flex h-full min-h-0 flex-col">
      <HubTabBar
        active={tab}
        onChange={(id) => setTab(id as typeof tab)}
        tabs={[
          { id: 'general', label: t('general.title', { defaultValue: 'General' }) },
          { id: 'about', label: t('about.title', { defaultValue: 'About & Updates' }) }
        ]}
      />
      <div key={tab} className="min-h-0 min-w-0 flex-1 overflow-y-auto px-5 py-5">
        {tab === 'general' ? generalPanel : aboutPanel}
      </div>
    </div>
  )
}

const MEMORY_TABS = ['memory', 'profile', 'workModes'] as const

export function PreferencesAndMemoryHub({
  memoryPanel
}: {
  memoryPanel: ReactNode
}): React.JSX.Element {
  const { t } = useTranslation('settings')
  const [tab, setTab] = useHubTabState('memory', 'memory', MEMORY_TABS)
  return (
    <div className="flex h-full min-h-0 flex-col">
      <HubTabBar
        active={tab}
        onChange={(id) => setTab(id as typeof tab)}
        tabs={[
          { id: 'memory', label: t('memory.title', { defaultValue: 'Memory' }) },
          { id: 'profile', label: t('profile.title', { defaultValue: 'Profile' }) },
          { id: 'workModes', label: t('workModes.title', { defaultValue: 'Work Modes' }) }
        ]}
      />
      <div key={tab} className="min-h-0 min-w-0 flex-1 overflow-y-auto px-5 py-5">
        {tab === 'memory' ? memoryPanel : tab === 'profile' ? <ProfilePanel /> : <WorkModesPanel />}
      </div>
    </div>
  )
}
