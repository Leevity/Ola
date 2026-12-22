// Ola Ziwei Fortune Extension Entry (V1 Sandbox & Node compatible)
// Privacy invariant: NEVER log birthDate, birthTime, longitude, latitude, gender, or nickname.

;(() => {
  const PROFILE_STORAGE_KEY = 'user_birth_profile'
  const PUSH_SETTINGS_KEY = 'daily_push_settings'
  const DISCLAIMER = '传统文化趣味参考，不构成医疗、投资或重大决策建议。'

  function isRecord(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
  }

  function loadCore() {
    if (typeof globalThis !== 'undefined' && globalThis.OlaZiweiCore) {
      return globalThis.OlaZiweiCore
    }
    if (typeof require === 'function') {
      return require('./vendor/ziwei-core.cjs')
    }
    throw new Error('紫微排盘核心未加载（OlaZiweiCore unavailable）。')
  }

  function normalizePushTime(value) {
    if (typeof value !== 'string') return '08:00'
    const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim())
    if (!m) return '08:00'
    const hh = Number(m[1])
    const mm = Number(m[2])
    if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
      return '08:00'
    }
    return String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0')
  }

  function extractProfileFromConfig(config) {
    if (!isRecord(config) || !config.birthDate || !config.gender) return null
    return {
      schemaVersion: 1,
      nickname: typeof config.nickname === 'string' ? config.nickname : '',
      calendarType: config.calendarType === 'lunar' ? 'lunar' : 'solar',
      birthDate: String(config.birthDate),
      birthTime: typeof config.birthTime === 'string' ? config.birthTime : '',
      isLeapMonth: Boolean(config.isLeapMonth),
      gender: config.gender === 'female' ? 'female' : 'male',
      birthCity: typeof config.birthCity === 'string' ? config.birthCity : '',
      longitude: typeof config.longitude === 'number' ? config.longitude : undefined,
      latitude: typeof config.latitude === 'number' ? config.latitude : undefined,
      timezoneOffsetMinutes:
        typeof config.timezoneOffsetMinutes === 'number' ? config.timezoneOffsetMinutes : undefined,
      useTrueSolarTime: config.useTrueSolarTime !== false
    }
  }

  async function readStoredProfile(ctx) {
    let profile = null
    if (ctx && ctx.storage && typeof ctx.storage.get === 'function') {
      const stored = await ctx.storage.get(PROFILE_STORAGE_KEY)
      if (isRecord(stored) && stored.birthDate && stored.gender) {
        profile = stored
      }
    }
    if (!profile && ctx && isRecord(ctx.config)) {
      profile = extractProfileFromConfig(ctx.config)
    }
    return profile
  }

  async function readPushSettings(ctx) {
    let settings = {
      dailyPushEnabled: false,
      dailyPushTime: '08:00'
    }
    if (ctx && ctx.storage && typeof ctx.storage.get === 'function') {
      const stored = await ctx.storage.get(PUSH_SETTINGS_KEY)
      if (isRecord(stored)) {
        settings = {
          dailyPushEnabled: Boolean(stored.dailyPushEnabled),
          dailyPushTime: normalizePushTime(stored.dailyPushTime)
        }
        return settings
      }
    }
    if (ctx && isRecord(ctx.config)) {
      settings = {
        dailyPushEnabled: Boolean(ctx.config.dailyPushEnabled),
        dailyPushTime: normalizePushTime(ctx.config.dailyPushTime)
      }
    }
    return settings
  }

  async function ziweiGetProfile(_input, ctx) {
    const profile = await readStoredProfile(ctx)
    const pushSettings = await readPushSettings(ctx)
    if (!profile) {
      return {
        text: '尚未配置个人生辰档案。请先通过紫微运势面板或 ziwei_set_profile 填写出生日期、时间与性别（仅存本地）。',
        data: {
          configured: false,
          profile: null,
          pushSettings,
          disclaimer: DISCLAIMER
        },
        ui: {
          kind: 'renderer',
          renderer: 'ziwei_dashboard',
          props: {
            configured: false,
            profile: null,
            pushSettings,
            disclaimer: DISCLAIMER
          }
        }
      }
    }

    return {
      text: '已读取本地生辰档案（数据仅保存在本机）。',
      data: {
        configured: true,
        profile,
        pushSettings,
        disclaimer: DISCLAIMER
      },
      ui: {
        kind: 'renderer',
        renderer: 'ziwei_dashboard',
        props: {
          configured: true,
          profile,
          pushSettings,
          disclaimer: DISCLAIMER
        }
      }
    }
  }

  async function ziweiSetProfile(input, ctx) {
    const core = loadCore()
    const params = isRecord(input) ? input : {}
    const checked = core.validateBirthProfile(params)
    if (!checked.valid) {
      throw new Error('生辰档案校验失败：' + checked.errors.join('；'))
    }

    const pushSettings = {
      dailyPushEnabled:
        params.dailyPushEnabled !== undefined
          ? Boolean(params.dailyPushEnabled)
          : (await readPushSettings(ctx)).dailyPushEnabled,
      dailyPushTime:
        params.dailyPushTime !== undefined
          ? normalizePushTime(params.dailyPushTime)
          : (await readPushSettings(ctx)).dailyPushTime
    }

    if (ctx && ctx.storage && typeof ctx.storage.set === 'function') {
      await ctx.storage.set(PROFILE_STORAGE_KEY, checked.profile)
      await ctx.storage.set(PUSH_SETTINGS_KEY, pushSettings)
    }

    const daily = core.computeDailyFortune(checked.profile)
    return {
      text:
        '生辰档案已保存至本地。' +
        (pushSettings.dailyPushEnabled
          ? '已开启每日 ' + pushSettings.dailyPushTime + ' 紫微运势推送。'
          : '每日推送当前为关闭状态。'),
      data: {
        saved: true,
        profile: checked.profile,
        pushSettings,
        dailyPreview: daily,
        disclaimer: DISCLAIMER
      },
      ui: {
        kind: 'renderer',
        renderer: 'ziwei_dashboard',
        props: {
          configured: true,
          profile: checked.profile,
          pushSettings,
          daily,
          disclaimer: DISCLAIMER
        }
      }
    }
  }

  async function ziweiNatalChart(input, ctx) {
    const core = loadCore()
    const params = isRecord(input) ? input : {}
    const profile = isRecord(params.profile) ? params.profile : await readStoredProfile(ctx)
    if (!profile) {
      throw new Error('尚未配置个人生辰档案，请先调用 ziwei_set_profile 填写出生信息。')
    }
    const natal = core.computeNatalChart(profile)
    return {
      text:
        '本命盘排盘完成：命宫在' +
        natal.mingPalace +
        '（主星：' +
        (natal.mainStars.join('、') || '空宫借星') +
        '），身宫在' +
        natal.bodyPalace +
        '，' +
        natal.fiveElementClass +
        '。',
      data: natal,
      ui: {
        kind: 'renderer',
        renderer: 'ziwei_dashboard',
        props: {
          configured: true,
          profile,
          natal,
          disclaimer: DISCLAIMER
        }
      }
    }
  }

  async function ziweiDailyFortune(input, ctx) {
    const core = loadCore()
    const params = isRecord(input) ? input : {}
    const profile = isRecord(params.profile) ? params.profile : await readStoredProfile(ctx)
    if (!profile) {
      throw new Error('尚未配置个人生辰档案，请先调用 ziwei_set_profile 填写出生信息。')
    }
    const targetDate =
      typeof params.targetDate === 'string' && params.targetDate.trim()
        ? params.targetDate.trim()
        : undefined
    const daily = core.computeDailyFortune(profile, targetDate)
    return {
      text:
        daily.targetDate +
        '（' +
        daily.lunarDateLabel +
        '）流日落' +
        daily.daily.palace +
        '宫（' +
        daily.daily.stemBranch +
        '），主星：' +
        (daily.daily.mainStars.join('、') || '空宫借星') +
        '，四化：' +
        daily.daily.siHua.join(' / ') +
        '。',
      data: daily,
      ui: {
        kind: 'renderer',
        renderer: 'ziwei_dashboard',
        props: {
          configured: true,
          profile,
          daily,
          disclaimer: DISCLAIMER
        }
      }
    }
  }

  async function ziweiDailyPushNow(input, ctx) {
    const core = loadCore()
    const params = isRecord(input) ? input : {}
    const profile = await readStoredProfile(ctx)
    if (!profile) {
      throw new Error('尚未配置个人生辰档案，无法试推今日运势。请先保存生辰档案。')
    }
    const targetDate =
      typeof params.targetDate === 'string' && params.targetDate.trim()
        ? params.targetDate.trim()
        : undefined
    const daily = core.computeDailyFortune(profile, targetDate)
    const pushTitle = '今日紫微运势 · ' + daily.targetDate
    const pushBody =
      daily.lunarDateLabel +
      ' | 流日' +
      daily.daily.palace +
      '宫（' +
      (daily.daily.mainStars.join('、') || '借星') +
      '）· ' +
      (daily.daily.focusTags.slice(0, 2).join(' / ') || '稳步推进')

    return {
      text: '已生成今日紫微运势试推：' + pushBody,
      data: {
        triggered: true,
        dedupeKey: 'ziwei:' + daily.targetDate,
        notification: {
          title: pushTitle,
          body: pushBody
        },
        daily,
        disclaimer: DISCLAIMER
      },
      ui: {
        kind: 'card',
        title: pushTitle,
        body: pushBody + '\n' + DISCLAIMER
      }
    }
  }

  const handlers = {
    ziweiGetProfile,
    ziweiSetProfile,
    ziweiNatalChart,
    ziweiDailyFortune,
    ziweiDailyPushNow
  }

  const root = (globalThis.olaExtension = globalThis.olaExtension || {})
  root.handlers = Object.assign(root.handlers || {}, handlers)

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = handlers
  }
})()
