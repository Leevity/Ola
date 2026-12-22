import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Bell,
  Calendar,
  Compass,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  Save,
  ShieldAlert,
  Sparkles
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@renderer/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@renderer/components/ui/dialog'
import { SessionConversationPane } from '@renderer/components/layout/SessionConversationPane'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { useChatStore } from '@renderer/stores/chat-store'
import { useUIStore } from '@renderer/stores/ui-store'

interface ZiweiHit {
  star: string
  palaceName: string
  branch: string
}

interface ZiweiEmptyPalace {
  palaceName: string
  branch: string
  borrowedFromName?: string
  borrowedStars?: string[]
}

interface ZiweiPalaceItem {
  name: string
  branch: string
  stemBranch: string
  mainStars: string[]
  minorStars: string[]
  siHua: string[]
  isMingGong: boolean
  isShenGong: boolean
  isEmpty: boolean
  borrowedStars: string[]
}

interface ZiweiNatalData {
  mingPalace: string
  mainStars: string[]
  bodyPalace: string
  fiveElementClass: string
  patterns: string[]
  palaces: ZiweiPalaceItem[]
  sanFangSiZheng?: {
    mingBranch: string
    zuoYouChangQuHits: ZiweiHit[]
    excludedSidePalaceHits: ZiweiHit[]
  }
  shaXing?: ZiweiHit[]
  emptyPalaces?: ZiweiEmptyPalace[]
  huaJi?: {
    natal?: ZiweiHit | null
  }
}

interface ZiweiDailyData {
  targetDate: string
  lunarDateLabel: string
  daily: {
    palace: string
    stemBranch: string
    mainStars: string[]
    siHua: string[]
    focusTags: string[]
    luckyHours: string[]
  }
  sanFangSiZheng?: {
    zuoYouChangQuHits: ZiweiHit[]
    excludedSidePalaceHits: ZiweiHit[]
  }
  shaXing?: ZiweiHit[]
  emptyPalaces?: ZiweiEmptyPalace[]
  huaJi?: {
    natal?: ZiweiHit | null
    yearly?: string | null
    daily?: string | null
  }
}

interface ZiweiStateResponse {
  configured: boolean
  profile: {
    calendarType?: 'solar' | 'lunar'
    birthDate?: string
    birthTime?: string
    isLeapMonth?: boolean
    gender?: 'male' | 'female'
    birthCity?: string
    longitude?: number
    latitude?: number
    timezoneOffsetMinutes?: number
    useTrueSolarTime?: boolean
  } | null
  pushSettings: {
    dailyPushEnabled: boolean
    dailyPushTime: string
  }
  natal: ZiweiNatalData | null
  daily: ZiweiDailyData | null
  soulPrompt?: string
}

const PRESET_CITIES = [
  '上海',
  '北京',
  '广州',
  '深圳',
  '成都',
  '杭州',
  '乌鲁木齐',
  '香港',
  '台北',
  '纽约',
  '东京',
  '伦敦'
]

function siHuaBadgeClass(item: string): string {
  if (item.startsWith('禄:')) {
    return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
  }
  if (item.startsWith('权:')) {
    return 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30'
  }
  if (item.startsWith('科:')) {
    return 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30'
  }
  if (item.startsWith('忌:')) {
    return 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30'
  }
  return 'bg-muted text-muted-foreground border-border/60'
}

export function ZiweiFortunePage(): React.JSX.Element {
  const { t } = useTranslation('layout')
  const [configured, setConfigured] = useState(false)
  const [saving, setSaving] = useState(false)
  const [pushing, setPushing] = useState(false)
  const [profileDialogOpen, setProfileDialogOpen] = useState(false)
  const [chartDrawerOpen, setChartDrawerOpen] = useState(false)

  const [calendarType, setCalendarType] = useState<'solar' | 'lunar'>('solar')
  const [birthDate, setBirthDate] = useState('1995-08-15')
  const [birthTime, setBirthTime] = useState('14:30')
  const [isLeapMonth, setIsLeapMonth] = useState(false)
  const [gender, setGender] = useState<'male' | 'female'>('male')
  const [birthCity, setBirthCity] = useState('上海')
  const [longitude, setLongitude] = useState('121.4737')
  const [timezoneOffsetMinutes, setTimezoneOffsetMinutes] = useState(480)
  const [useTrueSolarTime, setUseTrueSolarTime] = useState(true)
  const [dailyPushEnabled, setDailyPushEnabled] = useState(false)
  const [dailyPushTime, setDailyPushTime] = useState('08:00')

  const [natal, setNatal] = useState<ZiweiNatalData | null>(null)
  const [daily, setDaily] = useState<ZiweiDailyData | null>(null)
  const [soulPrompt, setSoulPrompt] = useState('')
  const [ziweiSessionId, setZiweiSessionId] = useState<string>('')

  const ensureZiweiSession = useCallback((): string => {
    const store = useChatStore.getState()
    const existing = store.sessions.find(
      (s) =>
        (s.title === '紫微运势' || s.title === 'Ziwei Fortune') &&
        (s.workspaceId ?? 'local-personal') === 'local-personal' &&
        !s.projectId &&
        !s.workingFolder
    )
    if (existing) {
      if (store.activeSessionId !== existing.id) {
        store.setActiveSession(existing.id)
      }
      return existing.id
    }
    const id = store.createSession('chat', null, {
      preserveProjectless: true,
      workingFolder: undefined
    })
    store.updateSessionTitle(id, '紫微运势')
    store.setActiveSession(id)
    return id
  }, [])

  const sessionMessageCount = useChatStore(
    (s) => s.sessions.find((item) => item.id === ziweiSessionId)?.messages.length ?? 0
  )

  useEffect(() => {
    const sid = ensureZiweiSession()
    setZiweiSessionId(sid)
    let cancelled = false
    void (async () => {
      try {
        const res = (await ipcClient.invoke('ziwei:get-state')) as ZiweiStateResponse
        if (cancelled || !res) return
        setConfigured(Boolean(res.configured))
        if (res.profile) {
          if (res.profile.calendarType) setCalendarType(res.profile.calendarType)
          if (res.profile.birthDate) setBirthDate(res.profile.birthDate)
          if (typeof res.profile.birthTime === 'string') setBirthTime(res.profile.birthTime)
          setIsLeapMonth(Boolean(res.profile.isLeapMonth))
          if (res.profile.gender) setGender(res.profile.gender)
          if (res.profile.birthCity) setBirthCity(res.profile.birthCity)
          if (typeof res.profile.longitude === 'number') setLongitude(String(res.profile.longitude))
          if (typeof res.profile.timezoneOffsetMinutes === 'number') {
            setTimezoneOffsetMinutes(res.profile.timezoneOffsetMinutes)
          }
          setUseTrueSolarTime(res.profile.useTrueSolarTime !== false)
        }
        if (res.pushSettings) {
          setDailyPushEnabled(Boolean(res.pushSettings.dailyPushEnabled))
          if (res.pushSettings.dailyPushTime) setDailyPushTime(res.pushSettings.dailyPushTime)
        }
        setNatal(res.natal ?? null)
        setDaily(res.daily ?? null)
        if (res.soulPrompt) setSoulPrompt(res.soulPrompt)
      } catch {
        // Ignore initial load error in non-Electron preview
      }
    })()
    return () => {
      cancelled = true
    }
  }, [ensureZiweiSession])

  const handleCityChange = useCallback(async (city: string) => {
    setBirthCity(city)
    if (!city.trim()) return
    try {
      const coord = (await ipcClient.invoke('ziwei:resolve-city', city)) as {
        longitude?: number
        timezoneOffsetMinutes?: number
      } | null
      if (coord && typeof coord.longitude === 'number') {
        setLongitude(String(coord.longitude))
      }
      if (coord && typeof coord.timezoneOffsetMinutes === 'number') {
        setTimezoneOffsetMinutes(coord.timezoneOffsetMinutes)
      }
    } catch {
      // ignore city resolve error
    }
  }, [])

  const handleSaveProfile = useCallback(async () => {
    setSaving(true)
    try {
      const sessionId = ensureZiweiSession()
      setZiweiSessionId(sessionId)
      const lonNum = longitude.trim() ? Number(longitude) : undefined
      const res = (await ipcClient.invoke('ziwei:save-profile', {
        profile: {
          calendarType,
          birthDate,
          birthTime,
          isLeapMonth,
          gender,
          birthCity,
          longitude: Number.isFinite(lonNum) ? lonNum : undefined,
          timezoneOffsetMinutes,
          useTrueSolarTime
        },
        pushSettings: {
          dailyPushEnabled,
          dailyPushTime
        },
        sessionId
      })) as {
        ok: boolean
        error?: string
        natal?: ZiweiNatalData
        daily?: ZiweiDailyData
      }
      if (!res?.ok) {
        toast.error(res?.error || t('ziwei.saveFailed', { defaultValue: 'Failed to save profile' }))
        return
      }
      setConfigured(true)
      setNatal(res.natal ?? null)
      setDaily(res.daily ?? null)
      setProfileDialogOpen(false)
      toast.success(
        dailyPushEnabled
          ? t('ziwei.savedWithPush', {
              defaultValue: 'Profile saved and daily push scheduled.'
            })
          : t('ziwei.saved', { defaultValue: 'Birth profile saved locally.' })
      )
    } catch (err) {
      toast.error(String(err))
    } finally {
      setSaving(false)
    }
  }, [
    birthCity,
    birthDate,
    birthTime,
    calendarType,
    dailyPushEnabled,
    dailyPushTime,
    ensureZiweiSession,
    gender,
    isLeapMonth,
    longitude,
    t,
    timezoneOffsetMinutes,
    useTrueSolarTime
  ])

  const handlePushNow = useCallback(async () => {
    setPushing(true)
    try {
      const sessionId = ensureZiweiSession()
      const res = (await ipcClient.invoke('ziwei:push-now', { sessionId })) as {
        ok: boolean
        error?: string
      }
      if (!res?.ok) {
        toast.error(res?.error || t('ziwei.pushFailed', { defaultValue: 'Push preview failed' }))
        return
      }
      toast.success(
        t('ziwei.pushSent', {
          defaultValue: 'Test system notification triggered.'
        })
      )
    } catch (err) {
      toast.error(String(err))
    } finally {
      setPushing(false)
    }
  }, [ensureZiweiSession, t])

  const chartContextSummary = useMemo(() => {
    if (!daily && !natal) return ''
    const diag = daily ?? natal
    const zycq =
      diag?.sanFangSiZheng?.zuoYouChangQuHits
        ?.map((h) => `${h.star}(${h.palaceName})`)
        .join('、') || '无（旁宫不算）'
    const sha = diag?.shaXing?.map((s) => `${s.star}@${s.palaceName}`).join('、') || '无'
    const empty =
      diag?.emptyPalaces
        ?.map((e) => `${e.palaceName}(借:${e.borrowedStars?.join('、') || '无'})`)
        .join('、') || '无'
    const hjNatal = diag?.huaJi?.natal
      ? `${diag.huaJi.natal.star}@${diag.huaJi.natal.palaceName}`
      : '无'
    return [
      soulPrompt ? `[Soul约束]\n${soulPrompt.slice(0, 600)}` : '',
      `[真实预计算星盘摘要]`,
      natal
        ? `本命：命宫${natal.mingPalace}（${natal.mainStars.join('、') || '空宫'}），${natal.fiveElementClass}`
        : '',
      daily
        ? `流日(${daily.targetDate} ${daily.lunarDateLabel})：${daily.daily.palace}宫(${daily.daily.stemBranch})，主星${daily.daily.mainStars.join('、') || '借星'}，四化${daily.daily.siHua.join('/')}`
        : '',
      `三方四正左右昌曲：${zycq}`,
      `全盘煞星：${sha}`,
      `空宫配星：${empty}`,
      `化忌：本命(${hjNatal}) / 流年(${daily?.huaJi?.yearly || '无'}) / 流日(${daily?.huaJi?.daily || '无'})`
    ]
      .filter(Boolean)
      .join('\n')
  }, [daily, natal, soulPrompt])

  const handleQuickPrompt = useCallback(
    (label: string, instruction: string) => {
      const sid = ensureZiweiSession()
      setZiweiSessionId(sid)
      if (!configured) {
        setProfileDialogOpen(true)
        toast.info(
          t('ziwei.configureFirst', { defaultValue: 'Please configure your birth profile first.' })
        )
        return
      }
      const payload = chartContextSummary ? `${instruction}\n\n${chartContextSummary}` : instruction
      useUIStore.getState().setPendingInsertText(payload)
      toast.info(label)
    },
    [chartContextSummary, configured, ensureZiweiSession, t]
  )

  const profileSummaryPill = useMemo(() => {
    if (!configured) return null
    const calLabel =
      calendarType === 'lunar'
        ? t('ziwei.lunar', { defaultValue: 'Lunar' })
        : t('ziwei.solar', { defaultValue: 'Solar' })
    const parts = [
      `${calLabel} ${birthDate}${birthTime ? ` ${birthTime}` : ''}`,
      birthCity || null,
      useTrueSolarTime ? t('ziwei.trueSolar', { defaultValue: 'True Solar Time' }) : null,
      dailyPushEnabled
        ? `${t('ziwei.dailyPush', { defaultValue: 'Daily Push' })} ${dailyPushTime}`
        : null
    ].filter(Boolean)
    return parts.join(' · ')
  }, [
    birthCity,
    birthDate,
    birthTime,
    calendarType,
    configured,
    dailyPushEnabled,
    dailyPushTime,
    t,
    useTrueSolarTime
  ])

  const diagnostics = daily ?? natal

  const quickCards = [
    {
      key: 'anti-flattery',
      title: t('ziwei.quickAntiFlattery', { defaultValue: 'Anti-Flattery · Flaws Only' }),
      desc: t('ziwei.quickAntiFlatteryDesc', {
        defaultValue: 'Strictly check SanFangSiZheng, Sha stars, empty palaces, and HuaJi risks.'
      }),
      prompt:
        '请严格按防哄反测 3 条规矩，只挑我命盘的短板、煞星、空宫与化忌风险，不许夸优点画大饼，并给出务实避坑建议。'
    },
    {
      key: 'daily-risk',
      title: t('ziwei.quickDailyRisk', { defaultValue: "Today's Fortune & Risks" }),
      desc: t('ziwei.quickDailyRiskDesc', {
        defaultValue: 'Analyze today’s daily palace, SiHua shifts, pitfalls, and lucky hours.'
      }),
      prompt: '请结合今日流日星盘，按防哄反测 3 条规矩分析我今日运势、核心风险点、避坑建议与吉时。'
    },
    {
      key: 'monthly',
      title: t('ziwei.quickMonthly', { defaultValue: 'Monthly Trend' }),
      desc: t('ziwei.quickMonthlyDesc', {
        defaultValue: 'Review monthly & yearly SiHua rhythm and practical pacing.'
      }),
      prompt: '请结合流月与流年四化，客观分析本月需要注意的短板与节奏安排。'
    },
    {
      key: 'natal-flaws',
      title: t('ziwei.quickNatalFlaws', { defaultValue: 'Natal Chart Flaws' }),
      desc: t('ziwei.quickNatalFlawsDesc', {
        defaultValue: 'Break down all natal Sha stars, borrowed stars, and natal HuaJi.'
      }),
      prompt:
        '请核对命宫三方四正左右昌曲（旁宫不算），并逐一拆解本命盘全部煞星、空宫借星与本命化忌硬伤。'
    }
  ]

  return (
    <div
      data-testid="ziwei-fortune-page"
      className="flex h-full min-h-0 w-full flex-col bg-background text-foreground"
    >
      {/* Top Single-Row Compact Header */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-border/60 px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex shrink-0 items-center gap-1.5">
            <Sparkles className="size-4 text-violet-500" />
            <h1 className="text-sm font-semibold">
              {t('sidebar.ziweiFortune', { defaultValue: 'Ziwei Fortune' })}
            </h1>
          </div>
          {configured && profileSummaryPill ? (
            <button
              type="button"
              onClick={() => setProfileDialogOpen(true)}
              className="truncate rounded-full border border-border/60 bg-muted/50 px-2.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:border-violet-500/40 hover:text-foreground"
            >
              {profileSummaryPill}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setProfileDialogOpen(true)}
              className="shrink-0 rounded-full border border-violet-500/40 bg-violet-500/10 px-2.5 py-0.5 text-[11px] font-medium text-violet-600 transition-colors hover:bg-violet-500/20 dark:text-violet-300"
            >
              {t('ziwei.configureProfile', { defaultValue: 'Configure Birth Profile' })}
            </button>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => setProfileDialogOpen(true)}
            className="h-7 gap-1 px-2 text-xs"
          >
            <Pencil className="size-3.5" />
            {t('ziwei.editProfileBtn', { defaultValue: 'Edit Profile' })}
          </Button>
          <Button
            type="button"
            size="sm"
            variant={chartDrawerOpen ? 'secondary' : 'ghost'}
            onClick={() => setChartDrawerOpen((v) => !v)}
            className="h-7 gap-1 px-2 text-xs"
          >
            {chartDrawerOpen ? (
              <PanelRightClose className="size-3.5" />
            ) : (
              <PanelRightOpen className="size-3.5" />
            )}
            {t('ziwei.chartDrawerBtn', { defaultValue: 'Chart' })}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={pushing || !natal}
            onClick={() => void handlePushNow()}
            className="h-7 gap-1 px-2 text-xs"
          >
            <Bell className="size-3.5" />
            {t('ziwei.pushNow', { defaultValue: 'Test Push' })}
          </Button>
        </div>
      </header>

      {/* Main Content Area + Collapsible Right Chart Drawer */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Full-Width Centered Ziwei Chat Column */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {sessionMessageCount === 0 ? (
            <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-6 pt-6 pb-2">
              <div className="flex flex-col items-center gap-2 text-center">
                <div className="flex size-10 items-center justify-center rounded-2xl bg-violet-500/10 text-violet-500">
                  <Sparkles className="size-5" />
                </div>
                <h2 className="text-base font-semibold">
                  {t('ziwei.welcomeTitle', { defaultValue: 'Ziwei Doushu Daily & Natal Advisor' })}
                </h2>
                {daily ? (
                  <div className="flex flex-wrap items-center justify-center gap-1.5 text-xs">
                    <span className="rounded-full border border-border/60 bg-muted/60 px-2.5 py-0.5 font-medium">
                      {daily.targetDate} · {daily.lunarDateLabel}
                    </span>
                    <span className="rounded-full border border-violet-500/30 bg-violet-500/10 px-2.5 py-0.5 font-medium text-violet-700 dark:text-violet-300">
                      {daily.daily.palace} ({daily.daily.stemBranch}) ·{' '}
                      {daily.daily.mainStars.join('、') || '-'}
                    </span>
                    {daily.daily.siHua.map((sh) => (
                      <span
                        key={sh}
                        className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${siHuaBadgeClass(sh)}`}
                      >
                        {sh}
                      </span>
                    ))}
                    {daily.daily.luckyHours.length ? (
                      <span className="rounded-full border border-border/60 bg-background px-2 py-0.5 text-[11px] text-muted-foreground">
                        {t('ziwei.luckyHours', { defaultValue: 'Lucky Hours' })}:{' '}
                        {daily.daily.luckyHours.join(' / ')}
                      </span>
                    ) : null}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {t('ziwei.welcomeUnconfigured', {
                      defaultValue:
                        'Configure your local birth profile to unlock daily fortune, chart flaws, and scheduled push.'
                    })}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {quickCards.map((card) => (
                  <button
                    key={card.key}
                    type="button"
                    onClick={() => handleQuickPrompt(card.title, card.prompt)}
                    className="flex flex-col items-start gap-1 rounded-xl border border-border/60 bg-card p-3.5 text-left transition-colors hover:border-violet-500/40 hover:bg-accent/40"
                  >
                    <span className="text-xs font-semibold text-foreground">{card.title}</span>
                    <span className="text-[11px] leading-relaxed text-muted-foreground">
                      {card.desc}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col">
            {ziweiSessionId ? (
              <SessionConversationPane
                sessionId={ziweiSessionId}
                allowOpenInNewWindow={false}
                windowHeaderOwnsTitle={true}
              />
            ) : null}
          </div>

          <footer className="shrink-0 py-1.5 text-center text-[11px] text-muted-foreground">
            {t('ziwei.disclaimer', {
              defaultValue:
                'For traditional culture reference only; not medical, investment, or major decision advice.'
            })}
          </footer>
        </div>

        {/* Collapsible Right Chart Drawer (380px) */}
        {chartDrawerOpen ? (
          <aside className="flex w-[380px] shrink-0 flex-col gap-3 overflow-y-auto border-l border-border/60 bg-card/40 p-4">
            {daily ? (
              <section className="rounded-lg border border-border/60 bg-card p-3 text-xs">
                <div className="mb-1.5 flex items-center gap-1.5 font-semibold">
                  <Calendar className="size-3.5 text-violet-500" />
                  <span>
                    {daily.targetDate} · {daily.lunarDateLabel}
                  </span>
                </div>
                <div className="space-y-1 text-muted-foreground">
                  <div>
                    <strong className="text-foreground">
                      {t('ziwei.dailyPalace', { defaultValue: 'Daily Palace' })}:
                    </strong>{' '}
                    {daily.daily.palace} ({daily.daily.stemBranch}) ·{' '}
                    {daily.daily.mainStars.join('、') || '-'}
                  </div>
                  <div>
                    <strong className="text-foreground">
                      {t('ziwei.dailySiHua', { defaultValue: 'SiHua' })}:
                    </strong>{' '}
                    {daily.daily.siHua.join(' / ')}
                  </div>
                  <div>
                    <strong className="text-foreground">
                      {t('ziwei.luckyHours', { defaultValue: 'Lucky Hours' })}:
                    </strong>{' '}
                    {daily.daily.luckyHours.join('、')}
                  </div>
                </div>

                {diagnostics ? (
                  <div className="mt-2.5 space-y-1 rounded-md border border-amber-500/30 bg-amber-500/5 p-2">
                    <div className="flex items-center gap-1 font-semibold text-amber-600 dark:text-amber-400">
                      <ShieldAlert className="size-3.5" />
                      <span>
                        {t('ziwei.hardFlaws', { defaultValue: 'Chart Diagnostics & Flaws' })}
                      </span>
                    </div>
                    <div>
                      {t('ziwei.sfszHits', { defaultValue: 'SanFangSiZheng Zuo/You/Chang/Qu' })}:{' '}
                      {diagnostics.sanFangSiZheng?.zuoYouChangQuHits?.length
                        ? diagnostics.sanFangSiZheng.zuoYouChangQuHits
                            .map((h) => `${h.star}(${h.palaceName})`)
                            .join('、')
                        : t('ziwei.noneExcluded', { defaultValue: 'None (side palaces excluded)' })}
                    </div>
                    <div>
                      {t('ziwei.shaXing', { defaultValue: 'Sha Stars' })}:{' '}
                      {diagnostics.shaXing?.map((s) => `${s.star}@${s.palaceName}`).join('、') ||
                        '-'}
                    </div>
                    <div>
                      {t('ziwei.emptyPalaces', { defaultValue: 'Empty Palaces' })}:{' '}
                      {diagnostics.emptyPalaces
                        ?.map((e) => `${e.palaceName}(${e.borrowedStars?.join('、') || '-'})`)
                        .join('、') || '-'}
                    </div>
                    <div>
                      {t('ziwei.huaJi', { defaultValue: 'HuaJi' })}:{' '}
                      {diagnostics.huaJi?.natal
                        ? `${diagnostics.huaJi.natal.star}@${diagnostics.huaJi.natal.palaceName}`
                        : '-'}{' '}
                      / {daily.huaJi?.yearly || '-'} / {daily.huaJi?.daily || '-'}
                    </div>
                  </div>
                ) : null}
              </section>
            ) : (
              <div className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                {t('ziwei.welcomeUnconfigured', {
                  defaultValue:
                    'Configure your local birth profile to unlock daily fortune, chart flaws, and scheduled push.'
                })}
              </div>
            )}

            {natal?.palaces?.length ? (
              <section className="rounded-lg border border-border/60 bg-card p-3">
                <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold">
                  <Compass className="size-3.5 text-violet-500" />
                  <span>
                    {t('ziwei.twelvePalaces', { defaultValue: 'Twelve Palaces' })} ·{' '}
                    {natal.fiveElementClass}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {natal.palaces.map((p) => (
                    <div
                      key={p.branch}
                      className={`rounded border p-1.5 text-[11px] ${
                        p.isMingGong
                          ? 'border-violet-500/60 bg-violet-500/10'
                          : 'border-border/50 bg-background/60'
                      }`}
                    >
                      <div className="font-semibold">
                        {p.name} ({p.stemBranch})
                      </div>
                      <div className="truncate text-muted-foreground">
                        {(p.mainStars.length ? p.mainStars : p.borrowedStars).join(' ') || '-'}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}
          </aside>
        ) : null}
      </div>

      {/* Birth Profile Modal Dialog */}
      <Dialog open={profileDialogOpen} onOpenChange={setProfileDialogOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {t('ziwei.profileTitle', { defaultValue: 'Birth Profile (Local Only)' })}
            </DialogTitle>
            <DialogDescription>
              {t('ziwei.disclaimer', {
                defaultValue:
                  'For traditional culture reference only; not medical, investment, or major decision advice.'
              })}
            </DialogDescription>
          </DialogHeader>

          <div className="grid grid-cols-2 gap-3 text-xs">
            <label className="flex flex-col gap-1">
              <span className="text-muted-foreground">
                {t('ziwei.calendar', { defaultValue: 'Calendar' })}
              </span>
              <select
                value={calendarType}
                onChange={(e) => setCalendarType(e.target.value as 'solar' | 'lunar')}
                className="h-8 rounded-md border border-border bg-background px-2 text-xs"
              >
                <option value="solar">{t('ziwei.solar', { defaultValue: 'Solar' })}</option>
                <option value="lunar">{t('ziwei.lunar', { defaultValue: 'Lunar' })}</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-muted-foreground">
                {t('ziwei.gender', { defaultValue: 'Gender' })}
              </span>
              <select
                value={gender}
                onChange={(e) => setGender(e.target.value as 'male' | 'female')}
                className="h-8 rounded-md border border-border bg-background px-2 text-xs"
              >
                <option value="male">{t('ziwei.male', { defaultValue: 'Male' })}</option>
                <option value="female">{t('ziwei.female', { defaultValue: 'Female' })}</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-muted-foreground">
                {t('ziwei.birthDate', { defaultValue: 'Birth Date' })}
              </span>
              <input
                type="date"
                value={birthDate}
                onChange={(e) => setBirthDate(e.target.value)}
                className="h-8 rounded-md border border-border bg-background px-2 text-xs"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-muted-foreground">
                {t('ziwei.birthTime', { defaultValue: 'Birth Time' })}
              </span>
              <input
                type="time"
                value={birthTime}
                onChange={(e) => setBirthTime(e.target.value)}
                className="h-8 rounded-md border border-border bg-background px-2 text-xs"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-muted-foreground">
                {t('ziwei.birthCity', { defaultValue: 'Birth City' })}
              </span>
              <input
                list="ziwei-city-presets"
                value={birthCity}
                onChange={(e) => void handleCityChange(e.target.value)}
                className="h-8 rounded-md border border-border bg-background px-2 text-xs"
              />
              <datalist id="ziwei-city-presets">
                {PRESET_CITIES.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-muted-foreground">
                {t('ziwei.longitude', { defaultValue: 'Longitude' })}
              </span>
              <input
                type="number"
                step="0.0001"
                value={longitude}
                onChange={(e) => setLongitude(e.target.value)}
                className="h-8 rounded-md border border-border bg-background px-2 text-xs"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-muted-foreground">
                {t('ziwei.pushTime', { defaultValue: 'Daily Push Time' })}
              </span>
              <input
                type="time"
                value={dailyPushTime}
                onChange={(e) => setDailyPushTime(e.target.value)}
                className="h-8 rounded-md border border-border bg-background px-2 text-xs"
              />
            </label>
            <div className="flex flex-col justify-center gap-1.5 pt-2">
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={useTrueSolarTime}
                  onChange={(e) => setUseTrueSolarTime(e.target.checked)}
                />
                <span>{t('ziwei.trueSolar', { defaultValue: 'True Solar Time' })}</span>
              </label>
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={dailyPushEnabled}
                  onChange={(e) => setDailyPushEnabled(e.target.checked)}
                />
                <span>{t('ziwei.dailyPush', { defaultValue: 'Daily Push' })}</span>
              </label>
              {calendarType === 'lunar' ? (
                <label className="inline-flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={isLeapMonth}
                    onChange={(e) => setIsLeapMonth(e.target.checked)}
                  />
                  <span>{t('ziwei.leapMonth', { defaultValue: 'Leap Month' })}</span>
                </label>
              ) : null}
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              size="sm"
              disabled={saving}
              onClick={() => void handleSaveProfile()}
              className="gap-1.5"
            >
              <Save className="size-3.5" />
              {t('ziwei.saveProfile', { defaultValue: 'Save & Calculate' })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
