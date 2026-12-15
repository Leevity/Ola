export const DEFAULT_OPEN_SETTINGS_SHORTCUT = 'Mod+,'

export const MODIFIER_ONLY_KEYS = new Set(['Control', 'Meta', 'Alt', 'Shift', 'CapsLock', 'OS'])

function normalizeRecordedKey(key: string): string | null {
  if (!key || MODIFIER_ONLY_KEYS.has(key)) return null
  if (key === ' ') return 'Space'
  if (key.length === 1) return key.toUpperCase()
  return key
}

export function buildShortcutFromKeyEvent(
  event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>
): string | null {
  const key = normalizeRecordedKey(event.key)
  if (!key) return null
  const hasMod = event.metaKey || event.ctrlKey
  const hasAlt = event.altKey
  const hasShift = event.shiftKey
  // Disallow bare keys without modifiers (must include Mod or Alt)
  if (!hasMod && !hasAlt) return null

  const parts: string[] = []
  if (hasMod) parts.push('Mod')
  if (hasAlt) parts.push('Alt')
  if (hasShift) parts.push('Shift')
  parts.push(key)
  return parts.join('+')
}

export function matchesShortcutEvent(
  event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>,
  shortcut: string
): boolean {
  const tokens = shortcut
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean)
  if (tokens.length === 0) return false
  const mainKey = tokens[tokens.length - 1]
  const modifiers = new Set(tokens.slice(0, -1).map((m) => m.toLowerCase()))

  const needMod = modifiers.has('mod') || modifiers.has('ctrl') || modifiers.has('cmd')
  const needAlt = modifiers.has('alt')
  const needShift = modifiers.has('shift')

  const hasMod = event.metaKey || event.ctrlKey
  if (needMod !== hasMod) return false
  if (needAlt !== event.altKey) return false
  if (needShift !== event.shiftKey) return false

  const eventKey = event.key === ' ' ? 'Space' : event.key
  return eventKey.toLowerCase() === mainKey.toLowerCase()
}

export function toWorkbenchShortcutLabel(shortcut: string): string {
  return shortcut.replace(/^Mod\+/i, 'Ctrl+')
}
