export type AssistKind = 'inline' | 'next'

export type AssistConsent = {
  version: 1
  inline: boolean
  next: boolean
}

export const DEFAULT_ASSIST_CONSENT: AssistConsent = {
  version: 1,
  inline: false,
  next: false
}

export function normalizeAssistConsent(raw: unknown): AssistConsent {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_ASSIST_CONSENT }
  }
  const candidate = raw as Record<string, unknown>
  if (candidate.version !== 1) {
    return { ...DEFAULT_ASSIST_CONSENT }
  }
  return {
    version: 1,
    inline: candidate.inline === true,
    next: candidate.next === true
  }
}

export function canRunAssist(input: {
  kind: AssistKind
  hydrated: boolean
  consent: unknown
  binding: unknown
  providerAvailable: boolean
}): boolean {
  if (!input.hydrated) return false
  if (input.binding === 'disabled') return false
  if (!input.providerAvailable) return false
  const normalized = normalizeAssistConsent(input.consent)
  return normalized[input.kind] === true
}
