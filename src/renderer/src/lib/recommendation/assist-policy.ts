export type Hint =
  | { kind: 'file'; path: string; revision: number }
  | { kind: 'inline' | 'next'; suffix: string; revision: number }
  | null

export interface KeyboardArbitrationInput {
  isComposing: boolean
  isOptimizing: boolean
  fileMenuOpen: boolean
  slashMenuOpen: boolean
  hasHotFile: boolean
  hasModelHint: boolean
  key: string
  shiftKey: boolean
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
}

export type KeyboardArbitrationAction =
  | 'ime_or_busy'
  | 'file_menu'
  | 'slash_menu'
  | 'accept_file'
  | 'accept_model'
  | 'dismiss_hint'
  | 'send'
  | 'passthrough'

export function arbitrateComposerKey(input: KeyboardArbitrationInput): KeyboardArbitrationAction {
  if (input.isComposing || input.isOptimizing) return 'ime_or_busy'
  if (input.fileMenuOpen) return 'file_menu'
  if (input.slashMenuOpen) return 'slash_menu'

  const noModifiers = !input.shiftKey && !input.altKey && !input.ctrlKey && !input.metaKey

  if (noModifiers && input.key === 'Tab') {
    if (input.hasHotFile) return 'accept_file'
    if (input.hasModelHint) return 'accept_model'
    return 'passthrough'
  }

  if (noModifiers && input.key === 'Escape') {
    if (input.hasHotFile || input.hasModelHint) return 'dismiss_hint'
    return 'passthrough'
  }

  if (input.key === 'Enter' && !input.shiftKey) {
    return 'send'
  }

  return 'passthrough'
}

export const NEXT_STEP_MAX_CONSECUTIVE_IGNORES = 3

export interface IgnoreBackoffState {
  consecutiveIgnores: number
  paused: boolean
}

export function createIgnoreBackoffState(): IgnoreBackoffState {
  return { consecutiveIgnores: 0, paused: false }
}

export function recordIgnoredNextHint(state: IgnoreBackoffState): IgnoreBackoffState {
  const nextCount = state.consecutiveIgnores + 1
  return {
    consecutiveIgnores: nextCount,
    paused: nextCount >= NEXT_STEP_MAX_CONSECUTIVE_IGNORES
  }
}

export function resetIgnoreBackoff(): IgnoreBackoffState {
  return { consecutiveIgnores: 0, paused: false }
}
