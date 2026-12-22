#!/usr/bin/env node
/**
 * Build cross-platform zero-dependency Ziwei Doushu calculation core from MIT upstream
 * (Renhuai123/ziwei-doushu). Never bundles docs/tianji-ziwei or static interpretation datasets.
 *
 * Outputs:
 *   - PC CJS:    resources/extensions/ola-ziwei/vendor/ziwei-core.cjs
 *   - Mobile JS: ../ola-mobile/src/shared/ziwei/ziwei-core.bundle.js (globalThis.OlaZiweiCore)
 *   - Vectors:   ../ola-mobile/src/shared/ziwei/ziwei-vectors.json
 */

import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const OLA_ROOT = path.resolve(__dirname, '..')
const UPSTREAM_ROOT = process.env.ZIWEI_UPSTREAM_DIR
  ? path.resolve(process.env.ZIWEI_UPSTREAM_DIR)
  : path.resolve(OLA_ROOT, '../ziwei-doushu')
const MOBILE_SHARED_DIR = process.env.OLA_MOBILE_ZIWEI_DIR
  ? path.resolve(process.env.OLA_MOBILE_ZIWEI_DIR)
  : path.resolve(OLA_ROOT, '../ola-mobile/src/shared/ziwei')

const PC_OUT_FILE = path.join(OLA_ROOT, 'resources/extensions/ola-ziwei/vendor/ziwei-core.cjs')
const MOBILE_OUT_FILE = path.join(MOBILE_SHARED_DIR, 'ziwei-core.bundle.js')
const VECTORS_OUT_FILE = path.join(MOBILE_SHARED_DIR, 'ziwei-vectors.json')

const DISCLAIMER = '传统文化趣味参考，不构成医疗、投资或重大决策建议。'

if (!fs.existsSync(path.join(UPSTREAM_ROOT, 'lib/ziwei/algorithm.ts'))) {
  console.error(`[build-ziwei-core] Upstream repo not found at: ${UPSTREAM_ROOT}`)
  process.exit(1)
}

const ENTRY_SOURCE = `
import { Solar } from 'lunar-javascript'
import { generateChart } from './lib/ziwei/algorithm'
import { BRANCHES, STEMS } from './lib/ziwei/constants'
import { PROVINCES } from './lib/ziwei/cities'
import { lunarToSolar, isValidLunarDate } from './lib/ziwei/lunar-solar'
import { detectPatterns } from './lib/ziwei/patterns'
import {
  getLiuNianSiHua,
  getLiuYueSiHua,
  getLiuRiSiHua,
  getYearBranchIndex,
  getYearStemIndex
} from './lib/ziwei/sihua'
import {
  calculateTrueSolarTime,
  resolveZiweiDayOffset,
  shiftGregorianDate,
  isValidGregorianDate,
  branchFromSolarMinutes
} from './lib/ziwei/true-solar-time'
import { getDaXianIndexForYear } from './lib/ziwei/yunxian-context'

export const DISCLAIMER = ${JSON.stringify(DISCLAIMER)}

const GLOBAL_CITIES = [
  { city: '东京', aliases: ['Tokyo', '東京'], province: '日本', longitude: 139.6917, latitude: 35.6895, timezoneOffsetMinutes: 540 },
  { city: '首尔', aliases: ['Seoul', '서울'], province: '韩国', longitude: 126.978, latitude: 37.5665, timezoneOffsetMinutes: 540 },
  { city: '新加坡', aliases: ['Singapore'], province: '新加坡', longitude: 103.8198, latitude: 1.3521, timezoneOffsetMinutes: 480 },
  { city: '悉尼', aliases: ['Sydney'], province: '澳大利亚', longitude: 151.2093, latitude: -33.8688, timezoneOffsetMinutes: 600 },
  { city: '伦敦', aliases: ['London'], province: '英国', longitude: -0.1276, latitude: 51.5072, timezoneOffsetMinutes: 0 },
  { city: '巴黎', aliases: ['Paris'], province: '法国', longitude: 2.3522, latitude: 48.8566, timezoneOffsetMinutes: 60 },
  { city: '柏林', aliases: ['Berlin'], province: '德国', longitude: 13.405, latitude: 52.52, timezoneOffsetMinutes: 60 },
  { city: '纽约', aliases: ['New York', 'NYC'], province: '美国', longitude: -74.006, latitude: 40.7128, timezoneOffsetMinutes: -300 },
  { city: '洛杉矶', aliases: ['Los Angeles', 'LA'], province: '美国', longitude: -118.2437, latitude: 34.0522, timezoneOffsetMinutes: -480 },
  { city: '旧金山', aliases: ['San Francisco', 'SF'], province: '美国', longitude: -122.4194, latitude: 37.7749, timezoneOffsetMinutes: -480 },
  { city: '多伦多', aliases: ['Toronto'], province: '加拿大', longitude: -79.3832, latitude: 43.6532, timezoneOffsetMinutes: -300 },
  { city: '温哥华', aliases: ['Vancouver'], province: '加拿大', longitude: -123.1207, latitude: 49.2827, timezoneOffsetMinutes: -480 },
  { city: '香港', aliases: ['Hong Kong', 'HK'], province: '香港', longitude: 114.1694, latitude: 22.3193, timezoneOffsetMinutes: 480 },
  { city: '澳门', aliases: ['Macau', 'Macao'], province: '澳门', longitude: 113.5439, latitude: 22.1987, timezoneOffsetMinutes: 480 },
  { city: '台北', aliases: ['Taipei', '臺北'], province: '台湾', longitude: 121.5654, latitude: 25.033, timezoneOffsetMinutes: 480 }
]

const SHICHEN_LABELS = [
  '子时(23-01)',
  '丑时(01-03)',
  '寅时(03-05)',
  '卯时(05-07)',
  '辰时(07-09)',
  '巳时(09-11)',
  '午时(11-13)',
  '未时(13-15)',
  '申时(15-17)',
  '酉时(17-19)',
  '戌时(19-21)',
  '亥时(21-23)'
]

const FOCUS_BY_STAR = {
  '紫微': '统筹主导',
  '天机': '灵活应变',
  '太阳': '公开推进',
  '武曲': '务实执行',
  '天同': '舒缓节奏',
  '廉贞': '守界自律',
  '天府': '稳健守成',
  '太阴': '沉淀规划',
  '贪狼': '拓展人脉',
  '巨门': '沟通留余地',
  '天相': '协作补位',
  '天梁': '复盘解难',
  '七杀': '果断攻坚',
  '破军': '破旧立新'
}

export function resolveCityCoord(cityName) {
  if (!cityName || typeof cityName !== 'string') return null
  const q = cityName.trim().toLowerCase()
  if (!q) return null

  for (const prov of PROVINCES) {
    for (const c of prov.cities) {
      const name = c.name.toLowerCase()
      const shortName = name.replace(/(市|区|县|州|盟|地区)$/u, '')
      if (q === name || q === shortName || q.includes(shortName) || name.includes(q)) {
        return {
          city: c.name,
          province: prov.name,
          longitude: c.lng,
          latitude: c.lat,
          timezoneOffsetMinutes: 480
        }
      }
    }
  }

  for (const g of GLOBAL_CITIES) {
    const names = [g.city, ...(g.aliases || [])].map((n) => n.toLowerCase())
    if (names.some((n) => q === n || q.includes(n) || n.includes(q))) {
      return {
        city: g.city,
        province: g.province,
        longitude: g.longitude,
        latitude: g.latitude,
        timezoneOffsetMinutes: g.timezoneOffsetMinutes
      }
    }
  }

  return null
}

function parseYmd(dateStr) {
  if (typeof dateStr !== 'string') return null
  const m = /^(\\d{4})-(\\d{1,2})-(\\d{1,2})$/.exec(dateStr.trim())
  if (!m) return null
  return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) }
}

function parseHm(timeStr) {
  if (timeStr === undefined || timeStr === null) return { unknown: true, hour: 12, minute: 0 }
  const s = String(timeStr).trim().toLowerCase()
  if (!s || s === 'unknown' || s === '未知') return { unknown: true, hour: 12, minute: 0 }
  const m = /^(\\d{1,2}):(\\d{2})$/.exec(s)
  if (!m) return null
  const hour = Number(m[1])
  const minute = Number(m[2])
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null
  }
  return { unknown: false, hour, minute }
}

export function validateBirthProfile(raw) {
  if (!raw || typeof raw !== 'object') {
    return { valid: false, errors: ['生辰档案不能为空'] }
  }
  const errors = []
  const calendarType = raw.calendarType === 'lunar' ? 'lunar' : 'solar'
  const isLeapMonth = Boolean(raw.isLeapMonth)
  const ymd = parseYmd(raw.birthDate)
  if (!ymd) {
    errors.push('birthDate 须为 YYYY-MM-DD 格式')
  } else if (calendarType === 'solar') {
    if (!isValidGregorianDate(ymd.year, ymd.month, ymd.day)) {
      errors.push(\`公历日期不存在: \${raw.birthDate}\`)
    }
  } else if (!isValidLunarDate(ymd.year, ymd.month, ymd.day, isLeapMonth)) {
    errors.push(\`农历日期不存在: \${raw.birthDate}\${isLeapMonth ? ' (闰月)' : ''}\`)
  }

  const hm = parseHm(raw.birthTime)
  if (!hm) {
    errors.push('birthTime 须为 HH:mm 格式或留空表示未知时辰')
  }

  const gender = raw.gender === 'male' || raw.gender === 'female' ? raw.gender : null
  if (!gender) {
    errors.push("gender 须为 'male' 或 'female'")
  }

  const resolvedCity = raw.birthCity ? resolveCityCoord(String(raw.birthCity)) : null
  let longitude = typeof raw.longitude === 'number' && Number.isFinite(raw.longitude)
    ? raw.longitude
    : resolvedCity?.longitude
  if (longitude !== undefined && (longitude < -180 || longitude > 180)) {
    errors.push('longitude 须在 [-180, 180] 范围内')
  }

  let latitude = typeof raw.latitude === 'number' && Number.isFinite(raw.latitude)
    ? raw.latitude
    : resolvedCity?.latitude
  if (latitude !== undefined && (latitude < -90 || latitude > 90)) {
    errors.push('latitude 须在 [-90, 90] 范围内')
  }

  const timezoneOffsetMinutes = typeof raw.timezoneOffsetMinutes === 'number' && Number.isFinite(raw.timezoneOffsetMinutes)
    ? Math.trunc(raw.timezoneOffsetMinutes)
    : (resolvedCity?.timezoneOffsetMinutes ?? 480)

  if (errors.length > 0) {
    return { valid: false, errors }
  }

  const pad2 = (n) => String(n).padStart(2, '0')
  const normalized = {
    schemaVersion: 1,
    nickname: typeof raw.nickname === 'string' ? raw.nickname.trim() : '',
    calendarType,
    birthDate: \`\${ymd.year}-\${pad2(ymd.month)}-\${pad2(ymd.day)}\`,
    birthTime: hm.unknown ? '' : \`\${pad2(hm.hour)}:\${pad2(hm.minute)}\`,
    isLeapMonth,
    gender,
    birthCity: typeof raw.birthCity === 'string' ? raw.birthCity.trim() : (resolvedCity?.city ?? ''),
    longitude: longitude ?? 120,
    latitude: latitude ?? 31.2304,
    timezoneOffsetMinutes,
    useTrueSolarTime: raw.useTrueSolarTime !== false,
    updatedAtMs: typeof raw.updatedAtMs === 'number' && Number.isFinite(raw.updatedAtMs) ? raw.updatedAtMs : Date.now()
  }

  return { valid: true, errors: [], profile: normalized }
}

function buildInternalChart(profileInput) {
  const checked = validateBirthProfile(profileInput)
  if (!checked.valid) {
    throw new Error(checked.errors.join('; '))
  }
  const profile = checked.profile
  const ymd = parseYmd(profile.birthDate)
  const hm = parseHm(profile.birthTime)

  let solarDate = ymd
  if (profile.calendarType === 'lunar') {
    const converted = lunarToSolar(ymd.year, ymd.month, ymd.day, profile.isLeapMonth)
    if (!converted) {
      throw new Error(\`无法转换农历日期: \${profile.birthDate}\`)
    }
    solarDate = converted
  }

  let effectiveDate = solarDate
  let hourBranch = 6
  let trueSolarInfo = {
    applied: false,
    correctedTime: hm.unknown ? 'unknown' : profile.birthTime,
    dayOffset: 0,
    totalCorrectionMinutes: 0
  }

  if (!hm.unknown) {
    if (profile.useTrueSolarTime && Number.isFinite(profile.longitude)) {
      const tst = calculateTrueSolarTime({
        year: solarDate.year,
        month: solarDate.month,
        day: solarDate.day,
        clockHour: hm.hour,
        clockMinute: hm.minute,
        longitude: profile.longitude,
        utcOffsetMinutes: profile.timezoneOffsetMinutes
      })
      const dayOffset = resolveZiweiDayOffset(tst, 'next-day')
      effectiveDate = shiftGregorianDate(solarDate, dayOffset)
      hourBranch = tst.branch
      const pad2 = (n) => String(n).padStart(2, '0')
      trueSolarInfo = {
        applied: true,
        correctedTime: \`\${pad2(tst.hour)}:\${pad2(tst.minute)}\`,
        dayOffset,
        totalCorrectionMinutes: Math.round(tst.totalCorrectionMinutes * 100) / 100
      }
    } else {
      const minutes = hm.hour * 60 + hm.minute
      hourBranch = branchFromSolarMinutes(minutes)
      const dayOffset = hm.hour === 23 ? 1 : 0
      effectiveDate = shiftGregorianDate(solarDate, dayOffset)
      trueSolarInfo = {
        applied: false,
        correctedTime: profile.birthTime,
        dayOffset,
        totalCorrectionMinutes: 0
      }
    }
  }

  const birthInfo = {
    year: effectiveDate.year,
    month: effectiveDate.month,
    day: effectiveDate.day,
    hour: hourBranch,
    gender: profile.gender,
    city: profile.birthCity,
    longitude: profile.longitude
  }
  const chart = generateChart(birthInfo)
  const patterns = detectPatterns(chart)

  return { profile, chart, patterns, trueSolarInfo, timeUnknown: hm.unknown }
}

function getPalaceMainStars(palace) {
  if (!palace) return []
  const majors = palace.stars.filter((s) => s.type === 'major').map((s) => s.name)
  if (majors.length > 0) return majors
  return Array.isArray(palace.borrowedStars) ? palace.borrowedStars.slice() : []
}

function formatSiHuaArray(transforms) {
  if (!transforms) return []
  return ['禄', '权', '科', '忌']
    .filter((k) => transforms[k])
    .map((k) => \`\${k}:\${transforms[k]}\`)
}

const ZUO_YOU_CHANG_QU = ['左辅', '右弼', '文昌', '文曲']
const SHA_XING_LIST = ['擎羊', '陀罗', '火星', '铃星', '地空', '地劫']

function computeChartDiagnostics(chart) {
  const mingBranch = chart.mingGongBranch
  const sfszBranches = [
    mingBranch,
    (mingBranch + 4) % 12,
    (mingBranch + 8) % 12,
    (mingBranch + 6) % 12
  ]
  const sfszSet = new Set(sfszBranches)

  const sanFangSiZhengPalaces = []
  const zuoYouChangQuHits = []
  const excludedSidePalaceHits = []
  const shaXing = []
  const emptyPalaces = []
  let natalHuaJi = null

  for (const p of chart.palaces) {
    const branchName = BRANCHES[p.branch] ?? ''
    const allStarNames = p.stars.map((s) => s.name)

    if (sfszSet.has(p.branch)) {
      sanFangSiZhengPalaces.push({
        name: p.name,
        branch: branchName,
        mainStars: p.stars.filter((s) => s.type === 'major').map((s) => s.name),
        minorStars: p.stars.filter((s) => s.type !== 'major').map((s) => s.name)
      })
    }

    for (const s of p.stars) {
      if (ZUO_YOU_CHANG_QU.includes(s.name)) {
        const hit = { star: s.name, palaceName: p.name, branch: branchName }
        if (sfszSet.has(p.branch)) {
          zuoYouChangQuHits.push(hit)
        } else {
          excludedSidePalaceHits.push(hit)
        }
      }
      if (SHA_XING_LIST.includes(s.name)) {
        shaXing.push({ star: s.name, palaceName: p.name, branch: branchName })
      }
      if (s.siHua === '忌') {
        natalHuaJi = { star: s.name, palaceName: p.name, branch: branchName }
      }
    }

    if (p.isEmpty || allStarNames.length === 0 || p.stars.filter((s) => s.type === 'major').length === 0) {
      emptyPalaces.push({
        palaceName: p.name,
        branch: branchName,
        borrowedFromName: p.borrowedFromName ?? '',
        borrowedStars: Array.isArray(p.borrowedStars) ? p.borrowedStars.slice() : []
      })
    }
  }

  return {
    sanFangSiZheng: {
      mingBranch: BRANCHES[mingBranch] ?? '',
      palaces: sanFangSiZhengPalaces,
      zuoYouChangQuHits,
      excludedSidePalaceHits
    },
    shaXing,
    emptyPalaces,
    huaJi: {
      natal: natalHuaJi
    }
  }
}

export function computeNatalChart(profileInput) {
  const { profile, chart, patterns, trueSolarInfo, timeUnknown } = buildInternalChart(profileInput)
  const mingPalaceObj = chart.palaces.find((p) => p.branch === chart.mingGongBranch)
  const bodyPalaceObj = chart.palaces.find((p) => p.branch === chart.shenGongBranch)
  const diagnostics = computeChartDiagnostics(chart)

  return {
    profile: {
      calendarType: profile.calendarType,
      birthDate: profile.birthDate,
      birthTime: profile.birthTime,
      gender: profile.gender,
      birthCity: profile.birthCity,
      useTrueSolarTime: profile.useTrueSolarTime
    },
    timeUnknown,
    timeUnknownNotice: timeUnknown ? '未填写出生时辰，已按午时推算，命宫与流时精度受限。' : undefined,
    trueSolarInfo,
    mingPalace: BRANCHES[chart.mingGongBranch] ?? '',
    mainStars: getPalaceMainStars(mingPalaceObj),
    bodyPalace: BRANCHES[chart.shenGongBranch] ?? '',
    bodyPalaceName: bodyPalaceObj?.name ?? '',
    fiveElementClass: chart.wuxingJuName,
    patterns: patterns.slice(0, 6).map((p) => p.name),
    sanFangSiZheng: diagnostics.sanFangSiZheng,
    shaXing: diagnostics.shaXing,
    emptyPalaces: diagnostics.emptyPalaces,
    huaJi: diagnostics.huaJi,
    lunarInfo: {
      lunarYear: chart.lunarInfo.lunarYear,
      lunarMonth: chart.lunarInfo.lunarMonth,
      lunarDay: chart.lunarInfo.lunarDay,
      isLeapMonth: chart.lunarInfo.isLeapMonth,
      yearStemBranch: \`\${STEMS[chart.lunarInfo.yearStem] ?? ''}\${BRANCHES[chart.lunarInfo.yearBranch] ?? ''}\`,
      fourPillars: chart.lunarInfo.fourPillars ?? []
    },
    palaces: chart.palaces.map((p) => ({
      name: p.name,
      branch: BRANCHES[p.branch] ?? '',
      stem: STEMS[p.stem] ?? '',
      stemBranch: \`\${STEMS[p.stem] ?? ''}\${BRANCHES[p.branch] ?? ''}\`,
      mainStars: p.stars.filter((s) => s.type === 'major').map((s) => s.name),
      minorStars: p.stars.filter((s) => s.type !== 'major').map((s) => s.name),
      siHua: p.stars.filter((s) => s.siHua).map((s) => \`\${s.siHua}:\${s.name}\`),
      isMingGong: Boolean(p.isMingGong),
      isShenGong: Boolean(p.isShenGong),
      isEmpty: Boolean(p.isEmpty),
      borrowedStars: p.borrowedStars ?? [],
      daXianAge: p.daXianAge ?? null
    })),
    daXians: chart.daXians.map((dx) => ({
      range: \`\${dx.startAge}-\${dx.endAge}岁\`,
      palace: BRANCHES[dx.palaceBranch] ?? '',
      palaceName: dx.palaceName,
      stemBranch: \`\${dx.stemName ?? ''}\${BRANCHES[dx.palaceBranch] ?? ''}\`
    })),
    disclaimer: DISCLAIMER
  }
}

export function computeDailyFortune(profileInput, targetDateStr) {
  const { chart, patterns, timeUnknown } = buildInternalChart(profileInput)

  let ty, tm, td
  if (targetDateStr) {
    const parsed = parseYmd(targetDateStr)
    if (!parsed || !isValidGregorianDate(parsed.year, parsed.month, parsed.day)) {
      throw new Error(\`无效的目标日期: \${targetDateStr}\`)
    }
    ty = parsed.year
    tm = parsed.month
    td = parsed.day
  } else {
    const now = new Date()
    ty = now.getFullYear()
    tm = now.getMonth() + 1
    td = now.getDate()
  }

  const pad2 = (n) => String(n).padStart(2, '0')
  const normalizedTargetDate = \`\${ty}-\${pad2(tm)}-\${pad2(td)}\`

  const lunar = Solar.fromYmd(ty, tm, td).getLunar()
  const lunarYear = lunar.getYear()
  const rawLunarMonth = lunar.getMonth()
  const isLeapLunarMonth = rawLunarMonth < 0
  const lunarMonthAbs = Math.abs(rawLunarMonth)
  const lunarDay = lunar.getDay()
  const lunarDateLabel = \`农历\${lunar.getMonthInChinese()}月\${lunar.getDayInChinese()}\`

  const mingPalaceObj = chart.palaces.find((p) => p.branch === chart.mingGongBranch)
  const diagnostics = computeChartDiagnostics(chart)

  // Decade (DaXian)
  const dxIdx = getDaXianIndexForYear(chart, lunarYear)
  const dx = dxIdx >= 0 ? chart.daXians[dxIdx] : chart.daXians[0]
  const decade = dx
    ? {
        range: \`\${dx.startAge}-\${dx.endAge}岁\`,
        palace: BRANCHES[dx.palaceBranch] ?? '',
        stemBranch: \`\${dx.stemName ?? ''}\${BRANCHES[dx.palaceBranch] ?? ''}\`
      }
    : { range: '', palace: '', stemBranch: '' }

  // Yearly (LiuNian)
  const yearBranch = getYearBranchIndex(lunarYear)
  const yearStem = getYearStemIndex(lunarYear)
  const yearlySiHua = getLiuNianSiHua(lunarYear)

  // Monthly (LiuYue): 流年斗君起正月顺数至流月
  const birthLunarMonthAbs = Math.abs(chart.lunarInfo.lunarMonth)
  const birthHourBranch = chart.birthInfo.hour
  const douJunBranch = ((yearBranch - (birthLunarMonthAbs - 1) + birthHourBranch) % 12 + 12) % 12
  const monthlyBranch = (douJunBranch + (lunarMonthAbs - 1)) % 12
  const monthlyPalaceObj = chart.palaces.find((p) => p.branch === monthlyBranch)
  const monthlySiHua = getLiuYueSiHua(yearStem, lunarMonthAbs, {
    isLeapMonth: isLeapLunarMonth,
    liuriDay: lunarDay,
    nextYearStem: getYearStemIndex(lunarYear + 1)
  })

  // Daily (LiuRi): 流月宫起初一顺数至当日
  const dailyBranch = (monthlyBranch + (lunarDay - 1)) % 12
  const dailyPalaceObj = chart.palaces.find((p) => p.branch === dailyBranch)
  const dailySiHuaObj = getLiuRiSiHua(lunarYear, lunarMonthAbs, lunarDay, isLeapLunarMonth)
  const dailyMainStars = getPalaceMainStars(dailyPalaceObj)
  const dayGanZhi = typeof lunar.getDayInGanZhi === 'function' ? lunar.getDayInGanZhi() : ''

  const focusTags = []
  for (const star of dailyMainStars) {
    if (FOCUS_BY_STAR[star] && !focusTags.includes(FOCUS_BY_STAR[star])) {
      focusTags.push(FOCUS_BY_STAR[star])
    }
  }
  if (dailySiHuaObj?.transforms?.['禄']) {
    focusTags.push(\`化禄利\${dailySiHuaObj.transforms['禄']}\`)
  }
  if (dailySiHuaObj?.transforms?.['忌']) {
    focusTags.push(\`化忌慎\${dailySiHuaObj.transforms['忌']}\`)
  }

  // Deterministic lucky hours: select 2 daytime shichen (辰/巳/午/未/申/酉 -> 4..9) aligned with dailyBranch trine / harmony
  const candidateHours = [4, 5, 6, 7, 8, 9]
  const primaryHour = candidateHours[(dailyBranch + lunarDay) % candidateHours.length]
  const secondaryHour = candidateHours[(dailyBranch + lunarDay + 3) % candidateHours.length]
  const luckyHours = [SHICHEN_LABELS[primaryHour], SHICHEN_LABELS[secondaryHour]]

  return {
    targetDate: normalizedTargetDate,
    lunarDateLabel,
    timeUnknown,
    natal: {
      mingPalace: BRANCHES[chart.mingGongBranch] ?? '',
      mainStars: getPalaceMainStars(mingPalaceObj),
      bodyPalace: BRANCHES[chart.shenGongBranch] ?? '',
      fiveElementClass: chart.wuxingJuName,
      patterns: patterns.slice(0, 4).map((p) => p.name)
    },
    decade,
    yearly: {
      year: lunarYear,
      palace: BRANCHES[yearBranch] ?? '',
      siHua: formatSiHuaArray(yearlySiHua.transforms)
    },
    monthly: {
      month: lunarMonthAbs,
      palace: BRANCHES[monthlyBranch] ?? '',
      mainStars: getPalaceMainStars(monthlyPalaceObj),
      siHua: formatSiHuaArray(monthlySiHua.transforms)
    },
    daily: {
      palace: BRANCHES[dailyBranch] ?? '',
      stemBranch: dayGanZhi,
      mainStars: dailyMainStars,
      siHua: formatSiHuaArray(dailySiHuaObj?.transforms),
      focusTags: focusTags.slice(0, 4),
      luckyHours
    },
    sanFangSiZheng: diagnostics.sanFangSiZheng,
    shaXing: diagnostics.shaXing,
    emptyPalaces: diagnostics.emptyPalaces,
    huaJi: {
      natal: diagnostics.huaJi.natal,
      yearly: yearlySiHua?.transforms?.['忌'] ?? null,
      daily: dailySiHuaObj?.transforms?.['忌'] ?? null
    },
    disclaimer: DISCLAIMER
  }
}

const OlaZiweiCore = {
  DISCLAIMER,
  resolveCityCoord,
  validateBirthProfile,
  computeNatalChart,
  computeDailyFortune
}

if (typeof globalThis !== 'undefined') {
  globalThis.OlaZiweiCore = OlaZiweiCore
}

export default OlaZiweiCore
`

async function build() {
  fs.mkdirSync(path.dirname(PC_OUT_FILE), { recursive: true })
  fs.mkdirSync(MOBILE_SHARED_DIR, { recursive: true })

  const stubServerOnlyPlugin = {
    name: 'stub-server-only',
    setup(buildApi) {
      buildApi.onResolve({ filter: /^server-only$/ }, () => ({
        path: 'server-only',
        namespace: 'stub-server-only'
      }))
      buildApi.onLoad({ filter: /.*/, namespace: 'stub-server-only' }, () => ({
        contents: '',
        loader: 'js'
      }))
    }
  }

  const commonConfig = {
    stdin: {
      contents: ENTRY_SOURCE,
      resolveDir: UPSTREAM_ROOT,
      sourcefile: 'ola-ziwei-entry.ts',
      loader: 'ts'
    },
    bundle: true,
    minify: true,
    target: ['es2020'],
    platform: 'neutral',
    mainFields: ['module', 'main'],
    plugins: [stubServerOnlyPlugin],
    banner: {
      js: '/* OlaZiweiCore - Derived from MIT-licensed Renhuai123/ziwei-doushu, iztro, lunar-javascript. */'
    }
  }

  // 1. PC CommonJS bundle
  await esbuild.build({
    ...commonConfig,
    format: 'cjs',
    outfile: PC_OUT_FILE
  })

  // 2. Mobile IIFE bundle (attaches globalThis.OlaZiweiCore)
  await esbuild.build({
    ...commonConfig,
    format: 'iife',
    globalName: 'OlaZiweiCoreBundle',
    outfile: MOBILE_OUT_FILE
  })

  // 3. Generate cross-platform benchmark vectors
  const require = createRequire(import.meta.url)
  const core = require(PC_OUT_FILE)

  const cases = [
    {
      id: 'shanghai-male-solar',
      description: '上海男命公历真太阳时基准',
      profile: {
        schemaVersion: 1,
        calendarType: 'solar',
        birthDate: '1995-08-15',
        birthTime: '14:30',
        isLeapMonth: false,
        gender: 'male',
        birthCity: '上海',
        longitude: 121.4737,
        latitude: 31.2304,
        timezoneOffsetMinutes: 480,
        useTrueSolarTime: true
      },
      targetDate: '2026-12-22'
    },
    {
      id: 'beijing-female-late-zishi',
      description: '北京女命晚子时(23:30)跨日边界',
      profile: {
        schemaVersion: 1,
        calendarType: 'solar',
        birthDate: '1990-05-09',
        birthTime: '23:30',
        isLeapMonth: false,
        gender: 'female',
        birthCity: '北京',
        longitude: 116.4074,
        latitude: 39.9042,
        timezoneOffsetMinutes: 480,
        useTrueSolarTime: true
      },
      targetDate: '2026-12-22'
    },
    {
      id: 'urumqi-male-west-longitude',
      description: '乌鲁木齐男命西偏经度真太阳时校正',
      profile: {
        schemaVersion: 1,
        calendarType: 'solar',
        birthDate: '1988-11-03',
        birthTime: '09:15',
        isLeapMonth: false,
        gender: 'male',
        birthCity: '乌鲁木齐',
        longitude: 87.6168,
        latitude: 43.8256,
        timezoneOffsetMinutes: 480,
        useTrueSolarTime: true
      },
      targetDate: '2026-12-22'
    },
    {
      id: 'newyork-female-overseas-tz',
      description: '纽约女命海外时区(UTC-5)真太阳时',
      profile: {
        schemaVersion: 1,
        calendarType: 'solar',
        birthDate: '1998-03-21',
        birthTime: '18:45',
        isLeapMonth: false,
        gender: 'female',
        birthCity: '纽约',
        longitude: -74.006,
        latitude: 40.7128,
        timezoneOffsetMinutes: -300,
        useTrueSolarTime: true
      },
      targetDate: '2026-12-22'
    },
    {
      id: 'lunar-leap-month-male',
      description: '农历闰月男命(1995年闰八月初十)',
      profile: {
        schemaVersion: 1,
        calendarType: 'lunar',
        birthDate: '1995-08-10',
        birthTime: '08:00',
        isLeapMonth: true,
        gender: 'male',
        birthCity: '广州',
        longitude: 113.2644,
        latitude: 23.1291,
        timezoneOffsetMinutes: 480,
        useTrueSolarTime: true
      },
      targetDate: '2026-12-22'
    },
    {
      id: 'unknown-hour-female',
      description: '未知时辰降级用例',
      profile: {
        schemaVersion: 1,
        calendarType: 'solar',
        birthDate: '2000-01-01',
        birthTime: '',
        isLeapMonth: false,
        gender: 'female',
        birthCity: '成都',
        longitude: 104.0668,
        latitude: 30.5728,
        timezoneOffsetMinutes: 480,
        useTrueSolarTime: false
      },
      targetDate: '2026-12-22'
    }
  ]

  const vectors = cases.map((c) => {
    const natal = core.computeNatalChart(c.profile)
    const daily = core.computeDailyFortune(c.profile, c.targetDate)
    return {
      id: c.id,
      description: c.description,
      profile: c.profile,
      targetDate: c.targetDate,
      expected: {
        mingPalace: natal.mingPalace,
        mainStars: natal.mainStars,
        bodyPalace: natal.bodyPalace,
        fiveElementClass: natal.fiveElementClass,
        dailyPalace: daily.daily.palace,
        dailyStemBranch: daily.daily.stemBranch,
        dailySiHua: daily.daily.siHua,
        yearlyPalace: daily.yearly.palace,
        monthlyPalace: daily.monthly.palace,
        lunarDateLabel: daily.lunarDateLabel
      }
    }
  })

  fs.writeFileSync(
    VECTORS_OUT_FILE,
    `${JSON.stringify({ schemaVersion: 1, generatedBy: 'scripts/build-ziwei-core.mjs', vectors }, null, 2)}\n`,
    'utf8'
  )

  const pcSizeKb = (fs.statSync(PC_OUT_FILE).size / 1024).toFixed(1)
  const mobileSizeKb = (fs.statSync(MOBILE_OUT_FILE).size / 1024).toFixed(1)
  console.log(`[build-ziwei-core] Built PC bundle: ${PC_OUT_FILE} (${pcSizeKb} KB)`)
  console.log(`[build-ziwei-core] Built Mobile bundle: ${MOBILE_OUT_FILE} (${mobileSizeKb} KB)`)
  console.log(`[build-ziwei-core] Generated ${vectors.length} vectors: ${VECTORS_OUT_FILE}`)
}

build().catch((err) => {
  console.error('[build-ziwei-core] Build failed:', err)
  process.exit(1)
})
