import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { RotateCcw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@renderer/components/ui/button'
import { getWorkbenchActionsSnapshot, subscribeWorkbenchRegistry } from '@renderer/lib/workbench'
import { formatShortcutForPlatform } from '@renderer/lib/workbench/navigation-model'
import { useSettingsStore } from '@renderer/stores/settings-store'
import {
  DEFAULT_OPEN_SETTINGS_SHORTCUT,
  MODIFIER_ONLY_KEYS,
  buildShortcutFromKeyEvent,
  matchesShortcutEvent
} from '@renderer/lib/shortcut-utils'
import {
  SETTINGS_PANEL_CLASS,
  SettingGroup,
  SettingRow,
  SettingsPageHeader
} from './settings-primitives'

export { DEFAULT_OPEN_SETTINGS_SHORTCUT, buildShortcutFromKeyEvent, matchesShortcutEvent }

export const SHORTCUT_GROUPS = [
  {
    labelKey: 'general',
    items: [
      { keys: 'Mod+W', descKey: 'closeSessionTab' },
      { keys: 'Ctrl+Tab', descKey: 'nextProjectTab' },
      { keys: 'Ctrl+Shift+Tab', descKey: 'previousProjectTab' }
    ]
  },
  {
    labelKey: 'chatGroup',
    items: [
      { keys: 'Enter', descKey: 'sendMessage' },
      { keys: 'Ctrl+Enter', descKey: 'sendMessageAlt' },
      { keys: 'Shift+Enter', descKey: 'newLine' },
      { keys: '↑/↓', descKey: 'inputHistory' }
    ]
  },
  {
    labelKey: 'toolPermissions',
    items: [
      { keys: 'Y', descKey: 'allowTool' },
      { keys: 'N / Esc', descKey: 'denyTool' }
    ]
  }
] as const

export function ShortcutsSettingsPane(): React.JSX.Element {
  const { t } = useTranslation('settings')
  const customShortcuts = useSettingsStore((s) => s.customShortcuts)
  const updateSettings = useSettingsStore((s) => s.updateSettings)
  const [recording, setRecording] = useState(false)

  const openSettingsShortcut = customShortcuts?.openSettings || DEFAULT_OPEN_SETTINGS_SHORTCUT

  const workbenchActions = useSyncExternalStore(
    subscribeWorkbenchRegistry,
    getWorkbenchActionsSnapshot,
    getWorkbenchActionsSnapshot
  )

  const workbenchShortcutGroups = useMemo(() => {
    const groups = new Map<string, typeof workbenchActions>()
    for (const action of workbenchActions) {
      if (!action.shortcut) continue
      const group = action.group || t('shortcuts.navigation')
      groups.set(group, [...(groups.get(group) ?? []), action])
    }
    return [...groups.entries()]
  }, [t, workbenchActions])

  useEffect(() => {
    if (!recording) return
    const onKeyDown = (event: KeyboardEvent): void => {
      event.preventDefault()
      event.stopPropagation()

      if (event.key === 'Escape') {
        setRecording(false)
        return
      }
      if (MODIFIER_ONLY_KEYS.has(event.key)) return

      const combo = buildShortcutFromKeyEvent(event)
      if (!combo) {
        toast.error(
          t('shortcuts.requireModifier', {
            defaultValue: 'Please include a modifier key (Cmd/Ctrl or Alt)'
          })
        )
        return
      }
      updateSettings({
        customShortcuts: {
          ...customShortcuts,
          openSettings: combo
        }
      })
      setRecording(false)
      toast.success(
        t('shortcuts.recorded', {
          defaultValue: 'Shortcut updated to {{shortcut}}',
          shortcut: formatShortcutForPlatform(combo)
        })
      )
    }

    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [customShortcuts, recording, t, updateSettings])

  const handleResetOpenSettings = useCallback(() => {
    const next = { ...customShortcuts }
    delete next.openSettings
    updateSettings({ customShortcuts: next })
    setRecording(false)
    toast.success(t('shortcuts.resetDone', { defaultValue: 'Restored default shortcut' }))
  }, [customShortcuts, t, updateSettings])

  return (
    <div className={SETTINGS_PANEL_CLASS}>
      <SettingsPageHeader title={t('shortcuts.title')} description={t('shortcuts.subtitle')} />

      <SettingGroup
        title={t('shortcuts.customizable', { defaultValue: 'Customizable Shortcuts' })}
      >
        <SettingRow
          title={t('shortcuts.openSettings', { defaultValue: 'Open Settings' })}
          description={t('shortcuts.openSettingsDesc', {
            defaultValue: 'Click to record a new key combination (Cmd/Ctrl or Alt + key). Press Esc to cancel.'
          })}
          last
        >
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setRecording((prev) => !prev)}
              className={`inline-flex h-8 min-w-[110px] items-center justify-center rounded-lg border px-2.5 font-mono text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                recording
                  ? 'border-primary bg-primary/10 text-primary'
                  : 'border-border/70 bg-muted/40 text-foreground hover:bg-muted'
              }`}
            >
              {recording
                ? t('shortcuts.recording', { defaultValue: 'Press keys...' })
                : formatShortcutForPlatform(openSettingsShortcut)}
            </button>
            {customShortcuts?.openSettings &&
            customShortcuts.openSettings !== DEFAULT_OPEN_SETTINGS_SHORTCUT ? (
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="size-8 text-muted-foreground hover:text-foreground"
                onClick={handleResetOpenSettings}
                title={t('shortcuts.resetAction', { defaultValue: 'Reset to default' })}
                aria-label={t('shortcuts.resetAction', { defaultValue: 'Reset to default' })}
              >
                <RotateCcw className="size-3.5" />
              </Button>
            ) : null}
          </div>
        </SettingRow>
      </SettingGroup>

      {SHORTCUT_GROUPS.map((group) => (
        <SettingGroup key={group.labelKey} title={t(`shortcuts.${group.labelKey}`)}>
          {group.items.map((item, idx) => (
            <SettingRow
              key={item.keys}
              title={t(`shortcuts.${item.descKey}`)}
              last={idx === group.items.length - 1}
              className="py-3"
            >
              <kbd className="rounded border border-border/70 bg-muted/60 px-2 py-0.5 font-mono text-xs text-muted-foreground">
                {item.keys.startsWith('Mod+') ? formatShortcutForPlatform(item.keys) : item.keys}
              </kbd>
            </SettingRow>
          ))}
        </SettingGroup>
      ))}

      {workbenchShortcutGroups.map(([group, actions]) => (
        <SettingGroup key={group} title={group}>
          {actions.map((action, idx) => (
            <SettingRow
              key={action.id}
              title={action.title}
              last={idx === actions.length - 1}
              className="py-3"
            >
              <kbd className="rounded border border-border/70 bg-muted/60 px-2 py-0.5 font-mono text-xs text-muted-foreground">
                {formatShortcutForPlatform(action.shortcut!.replace(/^Ctrl\+/, 'Mod+'))}
              </kbd>
            </SettingRow>
          ))}
        </SettingGroup>
      ))}
    </div>
  )
}
