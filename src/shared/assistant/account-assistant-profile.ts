import { SYSTEM_BUTLER_PROMPT } from '../local-llm/system-butler'

export interface AccountAssistantProfile {
  id: string
  schemaVersion: 1
  name: string
  avatar: string | null
  personaPrompt: string
  tone: 'concise' | 'balanced' | 'detailed'
  language: string
  defaultModelPreference: string | null
  safetyMode: 'standard' | 'strict'
  updatedAt: number
  updatedByDeviceId: string | null
  fieldTimestamps?: Record<string, number>
}

export const DEFAULT_ACCOUNT_ASSISTANT_ID = 'assistant:primary'

export const DEFAULT_ACCOUNT_ASSISTANT_PROFILE: Readonly<AccountAssistantProfile> = Object.freeze({
  id: DEFAULT_ACCOUNT_ASSISTANT_ID,
  schemaVersion: 1,
  name: 'Ola-AI',
  avatar: null,
  personaPrompt: SYSTEM_BUTLER_PROMPT,
  tone: 'balanced',
  language: 'auto',
  defaultModelPreference: null,
  safetyMode: 'standard',
  updatedAt: 0,
  updatedByDeviceId: null
})

export function normalizeAccountAssistantProfile(
  raw?: Partial<AccountAssistantProfile> | null
): AccountAssistantProfile {
  const tone =
    raw?.tone === 'concise' || raw?.tone === 'balanced' || raw?.tone === 'detailed'
      ? raw.tone
      : DEFAULT_ACCOUNT_ASSISTANT_PROFILE.tone
  const safetyMode =
    raw?.safetyMode === 'standard' || raw?.safetyMode === 'strict'
      ? raw.safetyMode
      : DEFAULT_ACCOUNT_ASSISTANT_PROFILE.safetyMode
  return {
    id: typeof raw?.id === 'string' && raw.id.trim() ? raw.id.trim() : DEFAULT_ACCOUNT_ASSISTANT_ID,
    schemaVersion: 1,
    name:
      typeof raw?.name === 'string' && raw.name.trim()
        ? raw.name.trim()
        : DEFAULT_ACCOUNT_ASSISTANT_PROFILE.name,
    avatar: typeof raw?.avatar === 'string' && raw.avatar.trim() ? raw.avatar.trim() : null,
    personaPrompt:
      typeof raw?.personaPrompt === 'string' && raw.personaPrompt.trim()
        ? raw.personaPrompt
        : DEFAULT_ACCOUNT_ASSISTANT_PROFILE.personaPrompt,
    tone,
    language:
      typeof raw?.language === 'string' && raw.language.trim()
        ? raw.language.trim()
        : DEFAULT_ACCOUNT_ASSISTANT_PROFILE.language,
    defaultModelPreference:
      typeof raw?.defaultModelPreference === 'string' && raw.defaultModelPreference.trim()
        ? raw.defaultModelPreference.trim()
        : null,
    safetyMode,
    updatedAt:
      typeof raw?.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
    updatedByDeviceId:
      typeof raw?.updatedByDeviceId === 'string' && raw.updatedByDeviceId.trim()
        ? raw.updatedByDeviceId.trim()
        : null,
    ...(raw?.fieldTimestamps ? { fieldTimestamps: { ...raw.fieldTimestamps } } : {})
  }
}

const MERGEABLE_FIELDS: ReadonlyArray<
  keyof Pick<
    AccountAssistantProfile,
    | 'name'
    | 'avatar'
    | 'personaPrompt'
    | 'tone'
    | 'language'
    | 'defaultModelPreference'
    | 'safetyMode'
  >
> = ['name', 'avatar', 'personaPrompt', 'tone', 'language', 'defaultModelPreference', 'safetyMode']

/** Field-level Last-Write-Wins merge for cross-device AccountAssistantProfile sync. */
export function mergeAccountAssistantProfiles(
  local: AccountAssistantProfile,
  remote: AccountAssistantProfile
): AccountAssistantProfile {
  const merged: AccountAssistantProfile = {
    ...local,
    fieldTimestamps: { ...(local.fieldTimestamps ?? {}) }
  }
  const mergedTs = merged.fieldTimestamps!

  for (const field of MERGEABLE_FIELDS) {
    const localTs = local.fieldTimestamps?.[field] ?? local.updatedAt
    const remoteTs = remote.fieldTimestamps?.[field] ?? remote.updatedAt
    if (remoteTs > localTs) {
      ;(merged as unknown as Record<string, unknown>)[field] = remote[field]
      mergedTs[field] = remoteTs
    } else {
      mergedTs[field] = localTs
    }
  }

  merged.updatedAt = Math.max(local.updatedAt, remote.updatedAt)
  merged.updatedByDeviceId =
    remote.updatedAt > local.updatedAt ? remote.updatedByDeviceId : local.updatedByDeviceId
  return merged
}
