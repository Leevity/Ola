import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { app, ipcMain } from 'electron'
import { notifyZiweiDailyFortune, registerZiweiDailyFortuneJob } from '../cron/cron-scheduler'

const require = createRequire(import.meta.url)

export const ZIWEI_BIRTH_PROFILE_RECORD_ID = 'BirthProfile:primary'

export interface ZiweiBirthProfileSyncAdapter {
  upsertBirthProfile(recordId: string, profile: Record<string, unknown>): Promise<void> | void
  deleteBirthProfile(recordId: string): Promise<void> | void
}

let activeZiweiSyncAdapter: ZiweiBirthProfileSyncAdapter | null = null

export function setZiweiBirthProfileSyncAdapter(
  adapter: ZiweiBirthProfileSyncAdapter | null
): void {
  activeZiweiSyncAdapter = adapter
}

export async function syncZiweiBirthProfileChange(options: {
  syncToAccount: boolean
  profile: Record<string, unknown> | null
  adapter?: ZiweiBirthProfileSyncAdapter | null
}): Promise<'synced' | 'deleted_cloud' | 'local_only'> {
  const adapter = options.adapter ?? activeZiweiSyncAdapter
  if (!adapter) return 'local_only'
  if (options.syncToAccount && options.profile) {
    await adapter.upsertBirthProfile(ZIWEI_BIRTH_PROFILE_RECORD_ID, options.profile)
    return 'synced'
  }
  await adapter.deleteBirthProfile(ZIWEI_BIRTH_PROFILE_RECORD_ID)
  return 'deleted_cloud'
}

interface ZiweiPushSettings {
  dailyPushEnabled: boolean
  dailyPushTime: string
}

interface StoredZiweiState {
  profile: Record<string, unknown> | null
  pushSettings: ZiweiPushSettings
  /** WP-3.4: Optional E2EE sync to account cloud. Defaults to false (local-only). */
  syncToAccount: boolean
}

const DEFAULT_PUSH_SETTINGS: ZiweiPushSettings = {
  dailyPushEnabled: false,
  dailyPushTime: '08:00'
}

function resolveResourcePath(...segments: string[]): string {
  const candidates = [
    path.join(process.resourcesPath || '', ...segments),
    path.join(app.getAppPath(), 'resources', ...segments),
    path.resolve(__dirname, '../../../resources', ...segments),
    path.resolve(process.cwd(), 'resources', ...segments)
  ]
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate
    }
  }
  return candidates[candidates.length - 1]
}

function loadZiweiCore(): {
  validateBirthProfile: (raw: unknown) => {
    valid: boolean
    errors: string[]
    profile?: Record<string, unknown>
  }
  computeNatalChart: (profile: unknown) => Record<string, unknown>
  computeDailyFortune: (profile: unknown, targetDate?: string) => Record<string, unknown>
  resolveCityCoord: (cityName: string) => Record<string, unknown> | null
} {
  const corePath = resolveResourcePath('extensions', 'ola-ziwei', 'vendor', 'ziwei-core.cjs')
  return require(corePath)
}

function getZiweiProfileFilePath(): string {
  return path.join(os.homedir(), '.ola', 'ziwei-profile.json')
}

function readStoredState(): StoredZiweiState {
  const filePath = getZiweiProfileFilePath()
  try {
    if (!fs.existsSync(filePath)) {
      return { profile: null, pushSettings: { ...DEFAULT_PUSH_SETTINGS }, syncToAccount: false }
    }
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'))
    return {
      profile: parsed?.profile && typeof parsed.profile === 'object' ? parsed.profile : null,
      pushSettings: {
        dailyPushEnabled: Boolean(parsed?.pushSettings?.dailyPushEnabled),
        dailyPushTime:
          typeof parsed?.pushSettings?.dailyPushTime === 'string' &&
          /^\d{1,2}:\d{2}$/.test(parsed.pushSettings.dailyPushTime)
            ? parsed.pushSettings.dailyPushTime
            : '08:00'
      },
      syncToAccount: parsed?.syncToAccount === true
    }
  } catch {
    return { profile: null, pushSettings: { ...DEFAULT_PUSH_SETTINGS }, syncToAccount: false }
  }
}

function writeStoredState(state: StoredZiweiState): void {
  const filePath = getZiweiProfileFilePath()
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
}

function readZiweiSoulPrompt(): string {
  const soulPath = resolveResourcePath('souls', 'ziwei-fortune.md')
  try {
    return fs.readFileSync(soulPath, 'utf8')
  } catch {
    return ''
  }
}

export function registerZiweiHandlers(): void {
  ipcMain.handle('ziwei:get-state', async () => {
    const state = readStoredState()
    const soulPrompt = readZiweiSoulPrompt()
    if (!state.profile) {
      return {
        configured: false,
        profile: null,
        pushSettings: state.pushSettings,
        syncToAccount: state.syncToAccount,
        natal: null,
        daily: null,
        soulPrompt
      }
    }

    const core = loadZiweiCore()
    const natal = core.computeNatalChart(state.profile)
    const daily = core.computeDailyFortune(state.profile)
    return {
      configured: true,
      profile: state.profile,
      pushSettings: state.pushSettings,
      syncToAccount: state.syncToAccount,
      natal,
      daily,
      soulPrompt
    }
  })

  ipcMain.handle(
    'ziwei:save-profile',
    async (
      _event,
      payload: {
        profile: Record<string, unknown>
        pushSettings?: Partial<ZiweiPushSettings>
        syncToAccount?: boolean
        sessionId?: string | null
      }
    ) => {
      const core = loadZiweiCore()
      const checked = core.validateBirthProfile(payload?.profile)
      if (!checked.valid || !checked.profile) {
        return {
          ok: false,
          error: checked.errors.join('；') || '生辰档案校验失败'
        }
      }

      const prev = readStoredState()
      const pushSettings: ZiweiPushSettings = {
        dailyPushEnabled:
          payload?.pushSettings?.dailyPushEnabled !== undefined
            ? Boolean(payload.pushSettings.dailyPushEnabled)
            : prev.pushSettings.dailyPushEnabled,
        dailyPushTime:
          typeof payload?.pushSettings?.dailyPushTime === 'string' &&
          /^\d{1,2}:\d{2}$/.test(payload.pushSettings.dailyPushTime)
            ? payload.pushSettings.dailyPushTime
            : prev.pushSettings.dailyPushTime
      }
      const syncToAccount =
        payload?.syncToAccount !== undefined ? Boolean(payload.syncToAccount) : prev.syncToAccount

      writeStoredState({
        profile: checked.profile,
        pushSettings,
        syncToAccount
      })

      let syncStatus: 'synced' | 'deleted_cloud' | 'local_only' = 'local_only'
      if (syncToAccount || prev.syncToAccount) {
        syncStatus = await syncZiweiBirthProfileChange({
          syncToAccount,
          profile: checked.profile
        }).catch(() => 'local_only' as const)
      }

      const cron = registerZiweiDailyFortuneJob({
        enabled: pushSettings.dailyPushEnabled,
        pushTime: pushSettings.dailyPushTime,
        sessionId: payload?.sessionId ?? null
      })

      const natal = core.computeNatalChart(checked.profile)
      const daily = core.computeDailyFortune(checked.profile)

      return {
        ok: true,
        profile: checked.profile,
        pushSettings,
        syncToAccount,
        syncStatus,
        cron,
        natal,
        daily
      }
    }
  )

  ipcMain.handle('ziwei:set-sync-enabled', async (_event, enabled: boolean) => {
    const prev = readStoredState()
    const syncToAccount = Boolean(enabled)
    writeStoredState({
      ...prev,
      syncToAccount
    })
    const syncStatus = await syncZiweiBirthProfileChange({
      syncToAccount,
      profile: prev.profile
    }).catch(() => 'local_only' as const)
    return {
      ok: true,
      syncToAccount,
      syncStatus
    }
  })

  ipcMain.handle('ziwei:resolve-city', async (_event, cityName: string) => {
    const core = loadZiweiCore()
    return core.resolveCityCoord(String(cityName || ''))
  })

  ipcMain.handle(
    'ziwei:push-now',
    async (_event, payload?: { targetDate?: string; sessionId?: string | null }) => {
      const state = readStoredState()
      if (!state.profile) {
        return { ok: false, error: '请先填写并保存个人生辰档案' }
      }
      const core = loadZiweiCore()
      const daily = core.computeDailyFortune(state.profile, payload?.targetDate) as {
        targetDate: string
        lunarDateLabel?: string
        daily: { palace: string; mainStars?: string[]; focusTags?: string[] }
      }
      const title = `今日紫微运势 · ${daily.targetDate}`
      const body = `${daily.lunarDateLabel || ''} | 流日${daily.daily.palace}宫（${(daily.daily.mainStars || []).join('、') || '借星'}）· ${(daily.daily.focusTags || []).slice(0, 2).join(' / ') || '防哄避坑'}`

      const result = notifyZiweiDailyFortune({
        targetDate: daily.targetDate,
        title,
        body,
        sessionId: payload?.sessionId ?? null,
        force: true
      })

      return {
        ok: true,
        sent: result.sent,
        dedupeKey: result.dedupeKey,
        title,
        body,
        daily
      }
    }
  )
}
