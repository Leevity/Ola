// handlers/store.js — atomic JSON storage via ctx.files, dedupKey calculation, quota & circuit breaker
;(() => {
  const ns = (globalThis.olaJobApply = globalThis.olaJobApply || {})

  const VALID_STATUSES = [
    'discovered',
    'queued',
    'preflight_ok',
    'in_progress',
    'paused_for_human',
    'submitted',
    'viewed',
    'interview',
    'rejected',
    'failed',
    'skipped'
  ]

  function isRecord(v) {
    return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
  }

  function todayDateKey(ts) {
    const d = new Date(ts || Date.now())
    const y = d.getFullYear()
    const m = String(d.getMonth() + 1).padStart(2, '0')
    const day = String(d.getDate()).padStart(2, '0')
    return `${y}-${m}-${day}`
  }

  function normalizeText(value) {
    return String(value || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ')
  }

  function canonicalizeUrl(rawUrl) {
    const s = String(rawUrl || '').trim()
    if (!s) return ''
    try {
      const u = new URL(s)
      const params = new URLSearchParams(u.search)
      const drop = [
        'utm_source',
        'utm_medium',
        'utm_campaign',
        'utm_term',
        'utm_content',
        'from',
        'ka',
        'spm'
      ]
      for (const k of drop) params.delete(k)
      const sorted = new URLSearchParams(
        [...params.entries()].sort((a, b) => a[0].localeCompare(b[0]))
      )
      const query = sorted.toString()
      const pathname = u.pathname.replace(/\/+$/, '') || '/'
      return `${u.protocol}//${u.hostname.toLowerCase()}${pathname}${query ? '?' + query : ''}`
    } catch {
      return s.toLowerCase()
    }
  }

  function computeDedupKey(company, title, url) {
    const payload = `${normalizeText(company)}|${normalizeText(title)}|${canonicalizeUrl(url)}`
    return __olaSha256(payload)
  }

  function extractHost(rawUrl) {
    try {
      return new URL(String(rawUrl || '')).hostname.toLowerCase()
    } catch {
      return ''
    }
  }

  async function readJsonFile(ctx, relPath, fallback) {
    try {
      const info = await ctx.files.stat(relPath)
      if (!info || !info.exists) return fallback
      const raw = await ctx.files.readText(relPath)
      return raw.trim() ? JSON.parse(raw) : fallback
    } catch (err) {
      if (err && err.code === 'CAPABILITY_DENIED') throw err
      return fallback
    }
  }

  async function writeJsonFile(ctx, relPath, value) {
    const content = JSON.stringify(value, null, 2) + '\n'
    return await ctx.files.writeText(relPath, content)
  }

  async function loadLedger(ctx) {
    const data = await readJsonFile(ctx, 'ledger.json', null)
    if (isRecord(data) && Array.isArray(data.items)) {
      if (!isRecord(data.circuitBreaker)) {
        data.circuitBreaker = { consecutiveFailures: 0, tripped: false, lastFailureAt: null }
      }
      return data
    }
    return {
      schemaVersion: 1,
      items: [],
      circuitBreaker: {
        consecutiveFailures: 0,
        tripped: false,
        lastFailureAt: null
      }
    }
  }

  async function saveLedger(ctx, ledger) {
    return await writeJsonFile(ctx, 'ledger.json', ledger)
  }

  function countTodaySubmitted(ledger, siteId, nowTs) {
    const today = todayDateKey(nowTs)
    let total = 0
    let perSite = 0
    for (const item of ledger.items) {
      const submittedAt = item.submittedAt || (item.status === 'submitted' ? item.updatedAt : null)
      if (!submittedAt) continue
      if (!['submitted', 'viewed', 'interview', 'rejected'].includes(item.status)) continue
      if (todayDateKey(submittedAt) !== today) continue
      total += 1
      if (siteId && (item.playbookId === siteId || item.channel === siteId)) {
        perSite += 1
      }
    }
    return { total, perSite, date: today }
  }

  function checkRiskLimits(ledger, config, siteId, nowTs) {
    const risk = (config && config.riskControl) || {}
    const dailyTotalCap = Number(risk.dailyTotalCap) || 40
    const perSiteDailyCap = Number(risk.perSiteDailyCap) || 20
    const maxConsecutiveFailures = Number(risk.maxConsecutiveFailures) || 3

    const cb = ledger.circuitBreaker || { consecutiveFailures: 0, tripped: false }
    if (cb.tripped || cb.consecutiveFailures >= maxConsecutiveFailures) {
      return {
        allowed: false,
        reason: 'circuit_breaker_open',
        detail: `连续失败已达到熔断阈值 (${cb.consecutiveFailures}/${maxConsecutiveFailures})，已停止自动投递`
      }
    }

    const counts = countTodaySubmitted(ledger, siteId, nowTs)
    if (counts.total >= dailyTotalCap) {
      return {
        allowed: false,
        reason: 'daily_total_cap_reached',
        detail: `今日总投递数已达上限 (${counts.total}/${dailyTotalCap})`
      }
    }
    if (siteId && counts.perSite >= perSiteDailyCap) {
      return {
        allowed: false,
        reason: 'per_site_daily_cap_reached',
        detail: `站点 ${siteId} 今日投递数已达上限 (${counts.perSite}/${perSiteDailyCap})`
      }
    }
    return { allowed: true, counts }
  }

  function recordExecutionOutcome(ledger, config, ok) {
    const maxConsecutiveFailures =
      Number(config && config.riskControl && config.riskControl.maxConsecutiveFailures) || 3
    if (!isRecord(ledger.circuitBreaker)) {
      ledger.circuitBreaker = { consecutiveFailures: 0, tripped: false, lastFailureAt: null }
    }
    if (ok) {
      ledger.circuitBreaker.consecutiveFailures = 0
      ledger.circuitBreaker.tripped = false
    } else {
      ledger.circuitBreaker.consecutiveFailures += 1
      ledger.circuitBreaker.lastFailureAt = Date.now()
      if (ledger.circuitBreaker.consecutiveFailures >= maxConsecutiveFailures) {
        ledger.circuitBreaker.tripped = true
      }
    }
  }

  function makeResult(text, data, ui) {
    return {
      text,
      data,
      ...(ui ? { ui } : {})
    }
  }

  ns.store = {
    VALID_STATUSES,
    isRecord,
    todayDateKey,
    normalizeText,
    canonicalizeUrl,
    computeDedupKey,
    extractHost,
    readJsonFile,
    writeJsonFile,
    loadLedger,
    saveLedger,
    countTodaySubmitted,
    checkRiskLimits,
    recordExecutionOutcome,
    makeResult
  }
})()
