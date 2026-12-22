import { BrowserWindow, Notification } from 'electron'
import type { CronJobRecord } from '../db/cron-dao'

export const ZIWEI_DAILY_CRON_JOB_ID = 'ola-ziwei-daily-fortune'
export const ZIWEI_SESSION_TITLE = '紫微运势'
export const ZIWEI_DISCLAIMER = '传统文化趣味参考，不构成医疗、投资或重大决策建议。'

export interface ZiweiDailyChartSummary {
  targetDate: string
  lunarDateLabel?: string
  natal?: {
    mingPalace?: string
    mainStars?: string[]
    fiveElementClass?: string
  }
  daily: {
    palace: string
    stemBranch?: string
    mainStars?: string[]
    siHua?: string[]
    focusTags?: string[]
    luckyHours?: string[]
  }
  sanFangSiZheng?: {
    zuoYouChangQuHits?: Array<{ star: string; palaceName: string; branch: string }>
    excludedSidePalaceHits?: Array<{ star: string; palaceName: string; branch: string }>
  }
  shaXing?: Array<{ star: string; palaceName: string; branch: string }>
  emptyPalaces?: Array<{ palaceName: string; branch: string; borrowedStars?: string[] }>
  huaJi?: {
    natal?: { star: string; palaceName: string; branch: string } | null
    yearly?: string | null
    daily?: string | null
  }
}

export interface ZiweiDailyPushSyncOptions {
  enabled: boolean
  pushTime?: string
  sessionId?: string | null
  workspaceId?: string
  scheduleJobFn: (record: CronJobRecord) => boolean
  cancelJobFn: (id: string) => boolean
}

export interface ZiweiDailyPushSyncResult {
  registered: boolean
  jobId: string
  cronExpr: string | null
}

const pushedFingerprints = new Set<string>()

export function buildZiweiDailyFingerprint(targetDate: string): string {
  const normalized = String(targetDate || '').trim()
  return `ziwei:${normalized}`
}

export function hasZiweiDailyPushed(targetDate: string): boolean {
  return pushedFingerprints.has(buildZiweiDailyFingerprint(targetDate))
}

export function markZiweiDailyPushed(targetDate: string): string {
  const fp = buildZiweiDailyFingerprint(targetDate)
  pushedFingerprints.add(fp)
  return fp
}

export function resetZiweiDailyPushFingerprints(): void {
  pushedFingerprints.clear()
}

export function buildZiweiCronExpression(pushTime = '08:00'): string {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(pushTime || '').trim())
  if (!match) return '0 8 * * *'
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (
    !Number.isInteger(hour) ||
    !Number.isInteger(minute) ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59
  ) {
    return '0 8 * * *'
  }
  return `${minute} ${hour} * * *`
}

export function buildZiweiDailyPrompt(
  dailyChart: ZiweiDailyChartSummary,
  scheduleSummary?: string
): string {
  const stars = dailyChart.daily.mainStars?.join('、') || '空宫借星'
  const siHua = dailyChart.daily.siHua?.join(' / ') || '无'
  const luckyHours = dailyChart.daily.luckyHours?.join('、') || '巳时(09-11)'
  const focusTags = dailyChart.daily.focusTags?.join('、') || '稳步推进'
  const scheduleBlock = scheduleSummary?.trim()
    ? `\n今日待办与日程摘要：\n${scheduleSummary.trim()}`
    : ''

  const zycqHits =
    dailyChart.sanFangSiZheng?.zuoYouChangQuHits
      ?.map((h) => `${h.star}(${h.palaceName})`)
      .join('、') || '无（旁宫不算）'
  const shaXingText = dailyChart.shaXing?.map((s) => `${s.star}@${s.palaceName}`).join('、') || '无'
  const emptyText =
    dailyChart.emptyPalaces
      ?.map((e) => `${e.palaceName}(借:${e.borrowedStars?.join('、') || '无'})`)
      .join('、') || '无'
  const huaJiParts = [
    dailyChart.huaJi?.natal
      ? `本命忌:${dailyChart.huaJi.natal.star}@${dailyChart.huaJi.natal.palaceName}`
      : null,
    dailyChart.huaJi?.yearly ? `流年忌:${dailyChart.huaJi.yearly}` : null,
    dailyChart.huaJi?.daily ? `流日忌:${dailyChart.huaJi.daily}` : null
  ]
    .filter(Boolean)
    .join(' / ')

  return [
    `请根据以下真实紫微斗数流日星盘数据，严格遵守「防哄反测 3 条规矩」，生成 200–300 字的「今日紫微运势与风险提示」：`,
    `- 日期：${dailyChart.targetDate}（${dailyChart.lunarDateLabel || ''}）`,
    `- 流日落宫：${dailyChart.daily.palace}宫（${dailyChart.daily.stemBranch || ''}）`,
    `- 流日主星：${stars}`,
    `- 流日四化：${siHua}`,
    `- 命宫三方四正左右昌曲命中：${zycqHits}`,
    `- 全盘煞星：${shaXingText}`,
    `- 空宫配星：${emptyText}`,
    `- 化忌清单：${huaJiParts || '无'}`,
    `- 焦点提示：${focusTags}`,
    `- 吉时参考：${luckyHours}`,
    scheduleBlock,
    `防哄反测 3 条规矩（必须全部遵守）：`,
    `① 先查命宫三方四正有无左右昌曲（旁宫不算）；`,
    `② 单独列出全盘煞星、空宫配星和化忌，不准跳过；`,
    `③ 禁止夸优点画大饼，优先按整盘挑短板与风险并给务实避坑建议。`,
    `末尾必须附上一句：${ZIWEI_DISCLAIMER}`
  ]
    .filter(Boolean)
    .join('\n')
}

export function syncZiweiDailyCronJob(
  options: ZiweiDailyPushSyncOptions
): ZiweiDailyPushSyncResult {
  if (!options.enabled) {
    options.cancelJobFn(ZIWEI_DAILY_CRON_JOB_ID)
    return {
      registered: false,
      jobId: ZIWEI_DAILY_CRON_JOB_ID,
      cronExpr: null
    }
  }

  const cronExpr = buildZiweiCronExpression(options.pushTime)
  const now = Date.now()
  const record: CronJobRecord = {
    id: ZIWEI_DAILY_CRON_JOB_ID,
    session_id: options.sessionId ?? null,
    name: '每日紫微运势推送',
    schedule_kind: 'cron',
    schedule_at: null,
    schedule_every: null,
    schedule_expr: cronExpr,
    schedule_tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai',
    prompt:
      '请先调用 ziwei_daily_fortune 获取今日流日星盘，结合当日待办与日程生成 180-260 字的「今日紫微运势」（含今日总基调、事业学业、情绪沟通、宜与忌、吉时提醒），末尾附免责提示。',
    agent_id: 'ziwei-fortune',
    model: null,
    working_folder: null,
    ssh_connection_id: null,
    delivery_mode: 'session',
    delivery_target: options.sessionId ?? null,
    delete_after_run: 0,
    enabled: 1,
    plugin_id: 'ola-ziwei',
    plugin_chat_id: null,
    source_session_title: ZIWEI_SESSION_TITLE,
    source_project_id: null,
    source_project_name: null,
    source_provider_id: null,
    model_source: null,
    workspace_id: options.workspaceId ?? 'local-personal',
    max_iterations: 4,
    last_fired_at: null,
    fire_count: 0,
    created_at: now,
    updated_at: now,
    deleted_at: null
  }

  const registered = options.scheduleJobFn(record)
  return {
    registered,
    jobId: ZIWEI_DAILY_CRON_JOB_ID,
    cronExpr
  }
}

export function notifyZiweiDailyFortune(params: {
  targetDate: string
  title: string
  body: string
  sessionId?: string | null
  force?: boolean
}): { sent: boolean; dedupeKey: string } {
  const dedupeKey = buildZiweiDailyFingerprint(params.targetDate)
  if (!params.force && hasZiweiDailyPushed(params.targetDate)) {
    return { sent: false, dedupeKey }
  }

  markZiweiDailyPushed(params.targetDate)

  try {
    if (typeof Notification?.isSupported === 'function' && Notification.isSupported()) {
      const notification = new Notification({
        title: params.title,
        body: params.body
      })
      notification.on('click', () => {
        const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed())
        if (win) {
          if (win.isMinimized()) win.restore()
          win.focus()
          win.webContents.send('ziwei:open-conversation', {
            sessionId: params.sessionId ?? null,
            targetDate: params.targetDate
          })
        }
      })
      notification.show()
      return { sent: true, dedupeKey }
    }
  } catch {
    // Headless / test environment without Electron Notification support
  }

  return { sent: false, dedupeKey }
}
