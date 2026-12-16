import * as React from 'react'
import { BriefcaseBusiness, Code2, ShieldCheck } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@renderer/components/ui/select'
import { useShallow } from 'zustand/react/shallow'
import { useSettingsStore } from '@renderer/stores/settings-store'
import { useProviderStore } from '@renderer/stores/provider-store'
import {
  SETTINGS_CARD_CLASS,
  SETTINGS_PANEL_CLASS,
  SettingsPageHeader
} from './settings-primitives'
import {
  DEFAULT_CODE_PROFILE,
  DEFAULT_WORK_PROFILE,
  type TaskProfile
} from '@renderer/lib/task-profile'

type ProfileTab = TaskProfile | 'shared'

export function WorkModesPanel(): React.JSX.Element {
  const { t } = useTranslation('settings')
  const settings = useSettingsStore(
    useShallow((s) => ({
      codeProfileConfig: s.codeProfileConfig,
      defaultTaskProfile: s.defaultTaskProfile,
      updateSettings: s.updateSettings,
      workProfileConfig: s.workProfileConfig
    }))
  )
  const providers = useProviderStore((state) => state.providers)
  const [activeTab, setActiveTab] = React.useState<ProfileTab>('work')

  const updateProfile = React.useCallback(
    (profile: TaskProfile, patch: Record<string, unknown>) => {
      const key = profile === 'work' ? 'workProfileConfig' : 'codeProfileConfig'
      const current = profile === 'work' ? settings.workProfileConfig : settings.codeProfileConfig
      settings.updateSettings({ [key]: { ...current, ...patch } })
    },
    [settings]
  )

  const profile = activeTab === 'code' ? settings.codeProfileConfig : settings.workProfileConfig
  const profileDefaults = activeTab === 'code' ? DEFAULT_CODE_PROFILE : DEFAULT_WORK_PROFILE
  const modelOptions = React.useMemo(
    () =>
      providers.flatMap((provider) =>
        provider.models
          .filter((model) => model.enabled !== false)
          .map((model) => ({
            value: `${provider.id}::${model.id}`,
            label: `${provider.name} · ${model.name ?? model.id}`
          }))
      ),
    [providers]
  )

  const profileModelValue = (providerId?: string | null, modelId?: string | null): string =>
    providerId && modelId ? `${providerId}::${modelId}` : 'inherit'

  const updateProfileModel = (
    profileName: TaskProfile,
    fieldPrefix: 'main' | 'fast',
    value: string
  ): void => {
    const [providerId, modelId] = value === 'inherit' ? [null, null] : value.split('::')
    updateProfile(profileName, {
      [`${fieldPrefix}ProviderId`]: providerId,
      [`${fieldPrefix}ModelId`]: modelId
    })
  }

  return (
    <section className={SETTINGS_PANEL_CLASS}>
      <SettingsPageHeader title={t('workModes.title')} description={t('workModes.subtitle')} />

      <div
        className="flex flex-wrap items-center gap-1 border-b border-border/50 pb-2"
        role="tablist"
      >
        {(
          [
            ['work', BriefcaseBusiness, 'workModes.work'],
            ['code', Code2, 'workModes.code'],
            ['shared', ShieldCheck, 'workModes.sharedLabel']
          ] as const
        ).map(([value, Icon, key]) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={activeTab === value}
            onClick={() => setActiveTab(value)}
            className={`flex min-h-8 items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring ${
              activeTab === value
                ? 'bg-foreground/8 text-foreground'
                : 'text-muted-foreground hover:bg-foreground/5 hover:text-foreground'
            }`}
          >
            <Icon className="size-3.5" />
            {t(key)}
          </button>
        ))}
      </div>

      {activeTab === 'shared' ? (
        <div className="space-y-4">
          <div className={SETTINGS_CARD_CLASS}>
            <p className="text-sm font-medium">{t('workModes.shared.securityTitle')}</p>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">
              {t('workModes.shared.securityDesc')}
            </p>
          </div>
          <div className={SETTINGS_CARD_CLASS}>
            <p className="text-sm font-medium">{t('workModes.shared.defaultTitle')}</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {t('workModes.shared.defaultDesc')}
            </p>
            <div className="mt-3 flex gap-2">
              {(['work', 'code'] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={settings.defaultTaskProfile === value}
                  onClick={() => settings.updateSettings({ defaultTaskProfile: value })}
                  className={`rounded-md border px-3 py-2 text-xs ${
                    settings.defaultTaskProfile === value
                      ? 'border-foreground bg-foreground text-background'
                      : 'border-border/60 text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {value === 'work' ? t('workModes.work') : t('workModes.code')}
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <div className={SETTINGS_CARD_CLASS}>
          <div className="grid gap-4 border-b border-border/50 py-4 sm:grid-cols-2">
            <div className="space-y-2">
              <label className="text-sm font-medium" htmlFor={`${activeTab}-main-model`}>
                {t('workModes.mainModel')}
              </label>
              <Select
                value={profileModelValue(profile.mainProviderId, profile.mainModelId)}
                onValueChange={(value) => updateProfileModel(activeTab, 'main', value)}
              >
                <SelectTrigger id={`${activeTab}-main-model`}>
                  <SelectValue placeholder={t('workModes.inheritModel')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="inherit">{t('workModes.inheritModel')}</SelectItem>
                  {modelOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <label className="text-sm font-medium" htmlFor={`${activeTab}-fast-model`}>
                {t('workModes.fastModel')}
              </label>
              <Select
                value={profileModelValue(profile.fastProviderId, profile.fastModelId)}
                onValueChange={(value) => updateProfileModel(activeTab, 'fast', value)}
              >
                <SelectTrigger id={`${activeTab}-fast-model`}>
                  <SelectValue placeholder={t('workModes.inheritFastModel')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="inherit">{t('workModes.inheritFastModel')}</SelectItem>
                  {modelOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="border-t border-border/50 py-4 text-xs text-muted-foreground">
            {t('workModes.defaultsDescription', {
              mode: t(
                profileDefaults.defaultSessionMode === 'chat'
                  ? 'workModes.defaultsChat'
                  : 'workModes.defaultsExecution'
              )
            })}
          </div>
        </div>
      )}
    </section>
  )
}
