import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ZIWEI_DAILY_CRON_JOB_ID,
  buildZiweiCronExpression,
  buildZiweiDailyFingerprint,
  buildZiweiDailyPrompt,
  hasZiweiDailyPushed,
  notifyZiweiDailyFortune,
  resetZiweiDailyPushFingerprints,
  syncZiweiDailyCronJob
} from '../../src/main/cron/ziwei-daily-push'

const require = createRequire(import.meta.url)
const OLA_ROOT = path.resolve(__dirname, '../..')
const PC_CORE_PATH = path.join(OLA_ROOT, 'resources/extensions/ola-ziwei/vendor/ziwei-core.cjs')
const EXT_ENTRY_PATH = path.join(OLA_ROOT, 'resources/extensions/ola-ziwei/index.js')
const EXT_MANIFEST_PATH = path.join(OLA_ROOT, 'resources/extensions/ola-ziwei/extension.json')
const MOBILE_BUNDLE_PATH = path.resolve(
  OLA_ROOT,
  '../ola-mobile/src/shared/ziwei/ziwei-core.bundle.js'
)
const VECTORS_PATH = path.resolve(OLA_ROOT, '../ola-mobile/src/shared/ziwei/ziwei-vectors.json')

function createMemoryStorage() {
  const map = new Map<string, unknown>()
  return {
    get: async (key: string) => map.get(key),
    set: async (key: string, value: unknown) => {
      map.set(key, value)
    },
    delete: async (key: string) => {
      map.delete(key)
    }
  }
}

describe('ola-ziwei extension and cross-platform core', () => {
  beforeEach(() => {
    resetZiweiDailyPushFingerprints()
  })

  it('matches all cross-platform benchmark vectors on both PC CJS and Mobile IIFE bundles', () => {
    const core = require(PC_CORE_PATH)
    const vectorFile = JSON.parse(fs.readFileSync(VECTORS_PATH, 'utf8'))
    expect(Array.isArray(vectorFile.vectors)).toBe(true)
    expect(vectorFile.vectors.length).toBeGreaterThanOrEqual(5)

    // Evaluate Mobile IIFE bundle in an isolated VM context
    const mobileCode = fs.readFileSync(MOBILE_BUNDLE_PATH, 'utf8')
    const sandbox: Record<string, unknown> = { globalThis: {} }
    sandbox.globalThis = sandbox
    vm.runInNewContext(mobileCode, sandbox)
    const mobileCore = sandbox.OlaZiweiCore as typeof core
    expect(mobileCore).toBeDefined()

    for (const vec of vectorFile.vectors) {
      const pcNatal = core.computeNatalChart(vec.profile)
      const pcDaily = core.computeDailyFortune(vec.profile, vec.targetDate)
      const mobNatal = mobileCore.computeNatalChart(vec.profile)
      const mobDaily = mobileCore.computeDailyFortune(vec.profile, vec.targetDate)

      expect(pcNatal.mingPalace).toBe(vec.expected.mingPalace)
      expect(pcNatal.mainStars).toEqual(vec.expected.mainStars)
      expect(pcNatal.bodyPalace).toBe(vec.expected.bodyPalace)
      expect(pcNatal.fiveElementClass).toBe(vec.expected.fiveElementClass)
      expect(pcDaily.daily.palace).toBe(vec.expected.dailyPalace)
      expect(pcDaily.daily.stemBranch).toBe(vec.expected.dailyStemBranch)
      expect(pcDaily.daily.siHua).toEqual(vec.expected.dailySiHua)
      expect(pcDaily.lunarDateLabel).toBe(vec.expected.lunarDateLabel)

      // PC and Mobile outputs must be 100% identical
      expect(mobNatal.mingPalace).toBe(pcNatal.mingPalace)
      expect(mobNatal.mainStars).toEqual(pcNatal.mainStars)
      expect(mobDaily.daily).toEqual(pcDaily.daily)

      // Precomputed anti-flattery diagnostics must be present on both PC and Mobile
      expect(pcNatal.sanFangSiZheng.palaces).toHaveLength(4)
      expect(Array.isArray(pcNatal.sanFangSiZheng.zuoYouChangQuHits)).toBe(true)
      expect(Array.isArray(pcNatal.shaXing)).toBe(true)
      expect(Array.isArray(pcNatal.emptyPalaces)).toBe(true)
      expect(pcDaily.huaJi).toBeDefined()
      expect(mobDaily.sanFangSiZheng).toEqual(pcDaily.sanFangSiZheng)
      expect(mobDaily.shaXing).toEqual(pcDaily.shaXing)
      expect(mobDaily.emptyPalaces).toEqual(pcDaily.emptyPalaces)
      expect(mobDaily.huaJi).toEqual(pcDaily.huaJi)
    }
  })

  it('validates birth profile inputs strictly', () => {
    const core = require(PC_CORE_PATH)

    expect(
      core.validateBirthProfile({
        calendarType: 'solar',
        birthDate: '1995-08-15',
        birthTime: '14:30',
        gender: 'male',
        birthCity: '上海'
      }).valid
    ).toBe(true)

    expect(
      core.validateBirthProfile({
        calendarType: 'solar',
        birthDate: '2025-02-30',
        birthTime: '10:00',
        gender: 'female'
      }).valid
    ).toBe(false)

    expect(
      core.validateBirthProfile({
        calendarType: 'solar',
        birthDate: '1995-08-15',
        birthTime: '10:00',
        gender: 'other'
      }).valid
    ).toBe(false)

    expect(
      core.validateBirthProfile({
        calendarType: 'solar',
        birthDate: '1995-08-15',
        birthTime: '10:00',
        gender: 'male',
        longitude: 200
      }).valid
    ).toBe(false)
  })

  it('executes all 5 extension handlers and never logs sensitive profile fields', async () => {
    const manifest = JSON.parse(fs.readFileSync(EXT_MANIFEST_PATH, 'utf8'))
    expect(manifest.id).toBe('ola-ziwei')
    expect(manifest.tools.map((t: { name: string }) => t.name)).toEqual([
      'ziwei_get_profile',
      'ziwei_set_profile',
      'ziwei_natal_chart',
      'ziwei_daily_fortune',
      'ziwei_daily_push_now'
    ])

    const entrySource = fs.readFileSync(EXT_ENTRY_PATH, 'utf8')
    expect(entrySource).not.toMatch(/console\.(log|info|debug|warn|error)\s*\(/)

    const handlers = require(EXT_ENTRY_PATH)
    const ctx = { storage: createMemoryStorage(), config: {} }

    const emptyRes = await handlers.ziweiGetProfile({}, ctx)
    expect(emptyRes.data.configured).toBe(false)

    const setRes = await handlers.ziweiSetProfile(
      {
        calendarType: 'solar',
        birthDate: '1995-08-15',
        birthTime: '14:30',
        gender: 'male',
        birthCity: '上海',
        useTrueSolarTime: true,
        dailyPushEnabled: true,
        dailyPushTime: '08:30'
      },
      ctx
    )
    expect(setRes.data.saved).toBe(true)
    expect(setRes.data.pushSettings).toEqual({
      dailyPushEnabled: true,
      dailyPushTime: '08:30'
    })

    const natalRes = await handlers.ziweiNatalChart({}, ctx)
    expect(natalRes.data.mingPalace).toBe('丑')
    expect(natalRes.data.palaces).toHaveLength(12)

    const dailyRes = await handlers.ziweiDailyFortune({ targetDate: '2026-12-22' }, ctx)
    expect(dailyRes.data.targetDate).toBe('2026-12-22')
    expect(dailyRes.data.daily.palace).toBe('午')

    const pushRes = await handlers.ziweiDailyPushNow({ targetDate: '2026-12-22' }, ctx)
    expect(pushRes.data.triggered).toBe(true)
    expect(pushRes.data.dedupeKey).toBe('ziwei:2026-12-22')
  })

  it('deduplicates daily pushes by ziwei:YYYY-MM-DD fingerprint and syncs idempotent cron job', () => {
    expect(buildZiweiDailyFingerprint('2026-12-22')).toBe('ziwei:2026-12-22')
    expect(buildZiweiCronExpression('08:15')).toBe('15 8 * * *')
    expect(buildZiweiCronExpression('invalid')).toBe('0 8 * * *')

    const first = notifyZiweiDailyFortune({
      targetDate: '2026-12-22',
      title: '今日紫微运势',
      body: '测试内容'
    })
    expect(first.dedupeKey).toBe('ziwei:2026-12-22')
    expect(hasZiweiDailyPushed('2026-12-22')).toBe(true)

    const duplicate = notifyZiweiDailyFortune({
      targetDate: '2026-12-22',
      title: '今日紫微运势',
      body: '重复推送'
    })
    expect(duplicate.sent).toBe(false)

    const scheduleJobFn = vi.fn(() => true)
    const cancelJobFn = vi.fn(() => true)

    const enabledRes = syncZiweiDailyCronJob({
      enabled: true,
      pushTime: '07:45',
      sessionId: 'sess-ziwei-1',
      scheduleJobFn,
      cancelJobFn
    })
    expect(enabledRes).toEqual({
      registered: true,
      jobId: ZIWEI_DAILY_CRON_JOB_ID,
      cronExpr: '45 7 * * *'
    })
    expect(scheduleJobFn).toHaveBeenCalledTimes(1)

    const disabledRes = syncZiweiDailyCronJob({
      enabled: false,
      scheduleJobFn,
      cancelJobFn
    })
    expect(disabledRes).toEqual({
      registered: false,
      jobId: ZIWEI_DAILY_CRON_JOB_ID,
      cronExpr: null
    })
    expect(cancelJobFn).toHaveBeenCalledWith(ZIWEI_DAILY_CRON_JOB_ID)

    const prompt = buildZiweiDailyPrompt(
      {
        targetDate: '2026-12-22',
        lunarDateLabel: '农历冬月十四',
        daily: {
          palace: '午',
          stemBranch: '庚午',
          mainStars: ['紫微'],
          siHua: ['禄:太阳'],
          focusTags: ['统筹主导'],
          luckyHours: ['巳时(09-11)']
        }
      },
      '10:00 产品评审'
    )
    expect(prompt).toContain('10:00 产品评审')
    expect(prompt).toContain('防哄反测 3 条规矩')
    expect(prompt).toContain('旁宫不算')
    expect(prompt).toContain('传统文化趣味参考')

    const soulContent = fs.readFileSync(
      path.join(OLA_ROOT, 'resources/souls/ziwei-fortune.md'),
      'utf8'
    )
    expect(soulContent).toContain('防哄反测 3 条规矩')
    expect(soulContent).toContain('旁宫不算')
  })
})
