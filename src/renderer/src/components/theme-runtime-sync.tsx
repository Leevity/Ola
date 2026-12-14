import { useEffect } from 'react'
import { useTheme } from 'next-themes'
import { applyThemePresetCssVars, resolveAppThemeMode } from '@renderer/lib/theme-presets'
import { useSettingsStore } from '@renderer/stores/settings-store'
import { useMotionLevel } from '@renderer/hooks/use-motion-level'

export function ThemeRuntimeSync(): null {
  const theme = useSettingsStore((state) => state.theme)
  const backgroundColor = useSettingsStore((state) => state.backgroundColor)
  const fontFamily = useSettingsStore((state) => state.fontFamily)
  const fontSize = useSettingsStore((state) => state.fontSize)
  const motionLevel = useMotionLevel()
  const themePreset = useSettingsStore((state) => state.themePreset)
  const { theme: activeTheme, resolvedTheme, setTheme } = useTheme()

  useEffect(() => {
    if (theme !== activeTheme) {
      setTheme(theme)
    }
  }, [activeTheme, setTheme, theme])

  useEffect(() => {
    const root = document.documentElement

    applyThemePresetCssVars(root, themePreset, resolveAppThemeMode(resolvedTheme))
    root.dataset.themePreset = themePreset

    const customBackground = backgroundColor?.trim()
    if (customBackground) {
      root.style.setProperty('--app-background', customBackground)
      root.style.setProperty('--workbench-background-override', customBackground)
    } else {
      root.style.removeProperty('--app-background')
      root.style.removeProperty('--workbench-background-override')
    }

    if (fontFamily && fontFamily.trim()) {
      root.style.setProperty('--app-font-family', fontFamily.trim())
    } else {
      root.style.removeProperty('--app-font-family')
    }

    if (typeof fontSize === 'number' && Number.isFinite(fontSize)) {
      root.style.setProperty('--app-font-size', `${fontSize}px`)
    } else {
      root.style.removeProperty('--app-font-size')
    }

    // `data-animations` keeps the coarse on/off contract used by `main.css`;
    // `data-motion-level` carries the three-level ladder for opacity-only reductions.
    root.dataset.motionLevel = motionLevel
    root.dataset.animations = motionLevel === 'off' ? 'disabled' : 'enabled'
  }, [motionLevel, backgroundColor, fontFamily, fontSize, resolvedTheme, themePreset])

  return null
}
