import { Sparkles } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@renderer/components/ui/select'
import { Slider } from '@renderer/components/ui/slider'
import {
  getLiveOutputCursorClass,
  getLiveOutputDotClass,
  getLiveOutputSurfaceClass
} from '@renderer/lib/live-output-animation'
import { MOTION_LEVELS } from '@renderer/lib/motion-level'
import { useShallow } from 'zustand/react/shallow'
import { useSettingsStore } from '@renderer/stores/settings-store'
import { GlobalThemePanel } from './GlobalThemePanel'
import { MemorySettingsPanel } from './MemorySettingsPanel'
import { ProfilePanel } from './ProfilePanel'
import { ShortcutsSettingsPane } from './ShortcutsSettingsPane'
import {
  DraftInput,
  SETTINGS_PANEL_CLASS,
  SettingField,
  SettingGroup,
  SettingRow,
  SettingsSegmentedTabs
} from './settings-primitives'
import { useHubTabState } from './SettingsHubTabs'

const PREFERENCES_TABS = ['theme', 'shortcuts', 'memory', 'profileModes'] as const
type PreferencesSubTab = (typeof PREFERENCES_TABS)[number]

function ThemeAppearancePane(): React.JSX.Element {
  const { t } = useTranslation('settings')
  const settings = useSettingsStore(
    useShallow((s) => ({
      backgroundColor: s.backgroundColor,
      fontFamily: s.fontFamily,
      fontSize: s.fontSize,
      liveOutputAnimationStyle: s.liveOutputAnimationStyle,
      motionLevel: s.motionLevel,
      updateSettings: s.updateSettings
    }))
  )

  const clampFontSize = (value: number): number => Math.min(20, Math.max(12, value))

  const fontOptions = [
    { label: t('general.appearance.fontSystem'), value: '__default__' },
    {
      label: 'Inter',
      value:
        "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, 'Fira Sans', 'Droid Sans', 'Helvetica Neue', sans-serif"
    },
    {
      label: 'Segoe UI',
      value:
        "'Segoe UI', system-ui, -apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif"
    },
    {
      label: 'Noto Sans',
      value: "'Noto Sans', 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif"
    },
    {
      label: 'Source Sans 3',
      value: "'Source Sans 3', system-ui, -apple-system, 'Segoe UI', sans-serif"
    },
    {
      label: 'Monospace',
      value: "ui-monospace, 'SFMono-Regular', Menlo, Consolas, 'Liberation Mono', monospace"
    },
    {
      label: 'PingFang SC',
      value: "'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', system-ui, sans-serif"
    },
    {
      label: 'Microsoft YaHei',
      value: "'Microsoft YaHei', 'PingFang SC', 'Hiragino Sans GB', system-ui, sans-serif"
    }
  ]

  return (
    <div className={SETTINGS_PANEL_CLASS}>
      <GlobalThemePanel />

      <SettingGroup title={t('general.appearance.title')}>
        <SettingRow
          title={t('general.appearance.background')}
          description={t('general.appearance.backgroundDesc')}
          wide
        >
          <div className="flex w-full items-center gap-2">
            <Input
              type="color"
              aria-label={t('general.appearance.background')}
              value={settings.backgroundColor || '#111111'}
              onChange={(e) => settings.updateSettings({ backgroundColor: e.target.value })}
              className="h-8 w-10 shrink-0 cursor-pointer p-1"
            />
            <DraftInput
              value={settings.backgroundColor}
              transform={(draft) => draft.trim()}
              onCommit={(next) => settings.updateSettings({ backgroundColor: next })}
              placeholder={t('general.appearance.backgroundPlaceholder')}
              ariaLabel={t('general.appearance.background')}
              className="h-8 flex-1 text-xs"
            />
            {settings.backgroundColor ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 shrink-0 px-2 text-xs"
                onClick={() => settings.updateSettings({ backgroundColor: '' })}
              >
                {t('general.appearance.reset')}
              </Button>
            ) : null}
          </div>
        </SettingRow>

        <SettingRow
          title={t('general.appearance.font')}
          description={t('general.appearance.fontDesc')}
          wide
        >
          <Select
            value={settings.fontFamily || '__default__'}
            onValueChange={(value) =>
              settings.updateSettings({ fontFamily: value === '__default__' ? '' : value })
            }
          >
            <SelectTrigger id="settings-font-family" className="h-8 w-full text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {fontOptions.map((option) => (
                <SelectItem key={option.label} value={option.value} className="text-xs">
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingRow>

        <SettingField
          title={`${t('general.appearance.fontSize')} (${settings.fontSize}px)`}
          description={t('general.appearance.fontSizeDesc')}
          last
        >
          <div className="flex flex-wrap items-center gap-3">
            <Slider
              aria-label={t('general.appearance.fontSize')}
              value={[settings.fontSize]}
              onValueChange={([value]) =>
                settings.updateSettings({ fontSize: clampFontSize(value) })
              }
              min={12}
              max={20}
              step={1}
              className="max-w-xs flex-1"
            />
            <DraftInput
              id="settings-font-size"
              type="number"
              min={12}
              max={20}
              value={String(settings.fontSize)}
              transform={(draft) => {
                const n = Number.parseInt(draft.trim(), 10)
                if (!Number.isFinite(n) || n < 12 || n > 20) return null
                return String(n)
              }}
              onCommit={(next) =>
                settings.updateSettings({ fontSize: clampFontSize(Number(next)) })
              }
              className="h-8 w-20 text-right font-mono text-xs"
            />
          </div>
        </SettingField>
      </SettingGroup>

      <SettingGroup title={t('general.motionLevel')}>
        <SettingField title={t('general.motionLevel')} description={t('general.motionLevelDesc')}>
          <div className="grid gap-2 sm:grid-cols-3" role="radiogroup">
            {MOTION_LEVELS.map((level) => {
              const active = settings.motionLevel === level
              return (
                <button
                  key={level}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => settings.updateSettings({ motionLevel: level })}
                  className={`rounded-lg border px-3 py-2 text-left transition-colors ${
                    active
                      ? 'border-primary/50 bg-primary/10 text-foreground'
                      : 'border-border/60 bg-background/60 text-muted-foreground hover:bg-background'
                  }`}
                >
                  <div className="text-xs font-medium">
                    {t(`general.motionLevels.${level}.label`)}
                  </div>
                  <div className="mt-1 text-[11.5px] text-muted-foreground">
                    {t(`general.motionLevels.${level}.desc`)}
                  </div>
                </button>
              )
            })}
          </div>
        </SettingField>

        <SettingField
          title={t('general.liveOutputAnimation.title')}
          description={t('general.liveOutputAnimation.desc')}
          last
        >
          <div className="space-y-3">
            <div className="grid gap-2 sm:grid-cols-2">
              {(['agile', 'elegant'] as const).map((style) => {
                const active = settings.liveOutputAnimationStyle === style
                return (
                  <button
                    key={style}
                    type="button"
                    onClick={() => settings.updateSettings({ liveOutputAnimationStyle: style })}
                    className={`rounded-lg border px-3 py-2 text-left transition-colors ${
                      active
                        ? 'border-primary/50 bg-primary/10 text-foreground'
                        : 'border-border/60 bg-background/60 text-muted-foreground hover:bg-background'
                    }`}
                  >
                    <div className="text-xs font-medium">
                      {t(`general.liveOutputAnimation.options.${style}.label`)}
                    </div>
                    <div className="mt-1 text-[11.5px] text-muted-foreground">
                      {t(`general.liveOutputAnimation.options.${style}.desc`)}
                    </div>
                  </button>
                )
              })}
            </div>
            <div className="rounded-lg border border-border/60 bg-background/70 px-3 py-3">
              <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
                <Sparkles className="size-3.5 text-primary/80" />
                <span>{t('general.liveOutputAnimation.preview')}</span>
              </div>
              <div className="text-sm text-foreground">
                <span
                  className={`${getLiveOutputSurfaceClass(settings.liveOutputAnimationStyle)} inline-block max-w-full whitespace-pre-wrap break-words leading-relaxed`}
                >
                  {t('general.liveOutputAnimation.previewText')}
                </span>
                <span className={getLiveOutputCursorClass(settings.liveOutputAnimationStyle)} />
              </div>
              <div className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
                <span className="flex gap-1">
                  <span
                    className={getLiveOutputDotClass(settings.liveOutputAnimationStyle)}
                    style={{ animationDelay: '0ms' }}
                  />
                  <span
                    className={getLiveOutputDotClass(settings.liveOutputAnimationStyle)}
                    style={{ animationDelay: '150ms' }}
                  />
                  <span
                    className={getLiveOutputDotClass(settings.liveOutputAnimationStyle)}
                    style={{ animationDelay: '300ms' }}
                  />
                </span>
                <span>{t('general.liveOutputAnimation.previewStatus')}</span>
              </div>
            </div>
          </div>
        </SettingField>
      </SettingGroup>
    </div>
  )
}

export function AppearanceAndPreferencesHub({
  initialSubTab = 'theme'
}: {
  initialSubTab?: PreferencesSubTab
}): React.JSX.Element {
  const { t } = useTranslation('settings')
  const [tab, setTab] = useHubTabState<PreferencesSubTab>(
    'preferences',
    initialSubTab,
    PREFERENCES_TABS
  )

  return (
    <div className="flex h-full min-h-0 flex-col">
      <SettingsSegmentedTabs
        active={tab}
        onChange={(id) => setTab(id as PreferencesSubTab)}
        tabs={[
          {
            id: 'theme',
            label: t('preferences.tabs.theme', { defaultValue: 'Theme & Appearance' })
          },
          {
            id: 'shortcuts',
            label: t('preferences.tabs.shortcuts', { defaultValue: 'Shortcuts' })
          },
          { id: 'memory', label: t('preferences.tabs.memory', { defaultValue: 'Memory Files' }) },
          {
            id: 'profileModes',
            label: t('preferences.tabs.profileModes', { defaultValue: 'Profile' })
          }
        ]}
      />
      <div key={tab} className="min-h-0 min-w-0 flex-1 overflow-y-auto px-5 py-5">
        {tab === 'theme' ? (
          <ThemeAppearancePane />
        ) : tab === 'shortcuts' ? (
          <ShortcutsSettingsPane />
        ) : tab === 'memory' ? (
          <MemorySettingsPanel />
        ) : (
          <ProfilePanel />
        )}
      </div>
    </div>
  )
}
