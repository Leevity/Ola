import { lazy, Suspense } from 'react'
import { useTranslation } from 'react-i18next'
import { confirm } from '@renderer/components/ui/confirm-dialog'
import { Switch } from '@renderer/components/ui/switch'
import { useShallow } from 'zustand/react/shallow'
import { useSettingsStore } from '@renderer/stores/settings-store'
import {
  SETTINGS_PANEL_CLASS,
  SettingGroup,
  SettingRow,
  SettingsPageHeader,
  SettingsSafetyNotice
} from './settings-primitives'

const LazyRunTraceDiagnosticsSection = lazy(() => import('./RunTraceDiagnosticsSection'))

export function ExperimentalPanel(): React.JSX.Element {
  const { t } = useTranslation('settings')
  const settings = useSettingsStore(
    useShallow((s) => ({
      advancedDrawEnabled: s.advancedDrawEnabled,
      autoApprove: s.autoApprove,
      clarifyAutoAcceptRecommended: s.clarifyAutoAcceptRecommended,
      devMode: s.devMode,
      editorRemoteLanguageServiceEnabled: s.editorRemoteLanguageServiceEnabled,
      editorWorkspaceEnabled: s.editorWorkspaceEnabled,
      teamToolsEnabled: s.teamToolsEnabled,
      updateSettings: s.updateSettings,
      videoGenerationEnabled: s.videoGenerationEnabled
    }))
  )

  return (
    <div className={SETTINGS_PANEL_CLASS}>
      <SettingsPageHeader
        title={t('experimental.title', { defaultValue: 'Experimental & Diagnostics' })}
        description={t('experimental.subtitle', {
          defaultValue: 'Opt-in experimental capabilities and developer diagnostics.'
        })}
      />

      <SettingsSafetyNotice>
        {t('experimental.notice', {
          defaultValue:
            'Experimental features may change or behave unexpectedly across releases. Enable only what you need.'
        })}
      </SettingsSafetyNotice>

      <SettingGroup
        title={t('experimental.groups.capabilities', { defaultValue: 'Experimental Features' })}
      >
        <SettingRow title={t('general.teamTools')} description={t('general.teamToolsDesc')}>
          <Switch
            checked={settings.teamToolsEnabled}
            onCheckedChange={(teamToolsEnabled) => settings.updateSettings({ teamToolsEnabled })}
          />
        </SettingRow>

        <SettingRow
          title={t('general.editorWorkspace')}
          description={t('general.editorWorkspaceDesc')}
        >
          <Switch
            checked={settings.editorWorkspaceEnabled}
            onCheckedChange={(editorWorkspaceEnabled) =>
              settings.updateSettings({
                editorWorkspaceEnabled,
                editorRemoteLanguageServiceEnabled: editorWorkspaceEnabled
                  ? settings.editorRemoteLanguageServiceEnabled
                  : false
              })
            }
          />
        </SettingRow>

        <SettingRow
          title={t('general.editorRemoteLanguageService')}
          description={t('general.editorRemoteLanguageServiceDesc')}
        >
          <Switch
            checked={settings.editorRemoteLanguageServiceEnabled}
            disabled={!settings.editorWorkspaceEnabled}
            onCheckedChange={(editorRemoteLanguageServiceEnabled) =>
              settings.updateSettings({ editorRemoteLanguageServiceEnabled })
            }
          />
        </SettingRow>

        <SettingRow title={t('general.advancedDraw')} description={t('general.advancedDrawDesc')}>
          <Switch
            checked={settings.advancedDrawEnabled}
            onCheckedChange={(advancedDrawEnabled) =>
              settings.updateSettings({ advancedDrawEnabled })
            }
          />
        </SettingRow>

        <SettingRow
          title={t('general.videoGeneration')}
          description={t('general.videoGenerationDesc')}
          last
        >
          <Switch
            checked={settings.videoGenerationEnabled}
            onCheckedChange={(videoGenerationEnabled) =>
              settings.updateSettings({ videoGenerationEnabled })
            }
          />
        </SettingRow>
      </SettingGroup>

      <SettingGroup
        title={t('experimental.groups.automation', {
          defaultValue: 'Automation & Risky Overrides'
        })}
      >
        <SettingRow
          title={t('general.clarifyAutoAcceptRecommended')}
          description={t('general.clarifyAutoAcceptRecommendedDesc')}
        >
          <Switch
            checked={settings.clarifyAutoAcceptRecommended}
            onCheckedChange={(clarifyAutoAcceptRecommended) =>
              settings.updateSettings({ clarifyAutoAcceptRecommended })
            }
          />
        </SettingRow>

        <SettingRow
          title={t('general.autoApprove')}
          description={t('general.autoApproveDesc')}
          last
        >
          <Switch
            checked={settings.autoApprove}
            onCheckedChange={async (autoApprove) => {
              if (autoApprove && !(await confirm({ title: t('general.autoApproveWarning') })))
                return
              settings.updateSettings({ autoApprove })
            }}
          />
        </SettingRow>
      </SettingGroup>

      <SettingGroup
        title={t('experimental.groups.diagnostics', { defaultValue: 'Developer Diagnostics' })}
      >
        <SettingRow title={t('general.devMode')} description={t('general.devModeDesc')} last>
          <Switch
            checked={settings.devMode}
            onCheckedChange={(devMode) => settings.updateSettings({ devMode })}
          />
        </SettingRow>
      </SettingGroup>

      {settings.devMode && (
        <Suspense fallback={null}>
          <LazyRunTraceDiagnosticsSection />
        </Suspense>
      )}
    </div>
  )
}
