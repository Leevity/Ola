import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  DEFAULT_ACCOUNT_ASSISTANT_ID,
  mergeAccountAssistantProfiles,
  normalizeAccountAssistantProfile,
  type AccountAssistantProfile
} from '../../shared/assistant/account-assistant-profile'

export type AccountAssistantSyncSink = (profile: AccountAssistantProfile) => Promise<void> | void

export interface AccountAssistantStoreOptions {
  filePath?: string
  deviceId?: string
  syncSink?: AccountAssistantSyncSink
}

export class AccountAssistantStore {
  private readonly filePath: string
  private readonly deviceId: string | null
  private readonly syncSink?: AccountAssistantSyncSink
  private cached: AccountAssistantProfile | null = null

  constructor(options: AccountAssistantStoreOptions = {}) {
    this.filePath =
      options.filePath ?? path.join(os.homedir(), '.ola', 'account-assistant-profile.json')
    this.deviceId = options.deviceId ?? null
    this.syncSink = options.syncSink
  }

  load(): AccountAssistantProfile {
    if (this.cached) return this.cached
    try {
      if (!fs.existsSync(this.filePath)) {
        this.cached = normalizeAccountAssistantProfile(null)
        return this.cached
      }
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'))
      this.cached = normalizeAccountAssistantProfile(parsed)
      return this.cached
    } catch {
      this.cached = normalizeAccountAssistantProfile(null)
      return this.cached
    }
  }

  async save(profile: Partial<AccountAssistantProfile>): Promise<AccountAssistantProfile> {
    const prev = this.load()
    const now = Date.now()
    const fieldTimestamps = { ...(prev.fieldTimestamps ?? {}) }
    for (const key of Object.keys(profile)) {
      if (
        key !== 'id' &&
        key !== 'schemaVersion' &&
        key !== 'updatedAt' &&
        key !== 'updatedByDeviceId' &&
        key !== 'fieldTimestamps'
      ) {
        fieldTimestamps[key] = now
      }
    }
    const next = normalizeAccountAssistantProfile({
      ...prev,
      ...profile,
      id: profile.id ?? prev.id ?? DEFAULT_ACCOUNT_ASSISTANT_ID,
      updatedAt: now,
      updatedByDeviceId: this.deviceId ?? profile.updatedByDeviceId ?? prev.updatedByDeviceId,
      fieldTimestamps
    })
    this.persist(next)
    if (this.syncSink) {
      await this.syncSink(next)
    }
    return next
  }

  applyRemote(remoteRaw: Partial<AccountAssistantProfile>): AccountAssistantProfile {
    const local = this.load()
    const remote = normalizeAccountAssistantProfile(remoteRaw)
    const merged = mergeAccountAssistantProfiles(local, remote)
    this.persist(merged)
    return merged
  }

  private persist(profile: AccountAssistantProfile): void {
    this.cached = profile
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
    fs.writeFileSync(this.filePath, `${JSON.stringify(profile, null, 2)}\n`, 'utf8')
  }
}
