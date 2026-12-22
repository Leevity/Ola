// handlers/discovery.js — job enqueue, cross-channel dedup, blacklist/keyword filter & ATS detection
;(() => {
  const ns = (globalThis.olaJobApply = globalThis.olaJobApply || {})
  const {
    isRecord,
    normalizeText,
    canonicalizeUrl,
    computeDedupKey,
    loadLedger,
    saveLedger,
    makeResult
  } = ns.store
  const { loadConfig } = ns.config
  const { detectPlaybookForJob } = ns.playbook

  function generateJobId(dedupKey) {
    return `job_${String(dedupKey).slice(0, 12)}`
  }

  async function jobQueueEnqueue(input, ctx) {
    const params = isRecord(input) ? input : {}
    const rawJobs = Array.isArray(params.jobs) ? params.jobs : []
    if (!rawJobs.length) {
      throw new Error('job_queue_enqueue requires a non-empty jobs array')
    }

    const config = await loadConfig(ctx)
    const prefs = config.preferences || {}
    const blacklist = (prefs.companyBlacklist || []).map(normalizeText).filter(Boolean)
    const excludeKeywords = (prefs.excludeKeywords || []).map(normalizeText).filter(Boolean)
    const minMatchScore = Number(prefs.minMatchScore) || 0

    const ledger = await loadLedger(ctx)
    const existingKeys = new Set(ledger.items.map((item) => item.dedupKey))
    const existingCompanyTitle = new Set(
      ledger.items.map((item) => `${normalizeText(item.company)}|${normalizeText(item.title)}`)
    )

    const added = []
    const skipped = []
    const now = Date.now()

    for (const raw of rawJobs) {
      if (!isRecord(raw)) continue
      const company = String(raw.company || '').trim()
      const title = String(raw.title || '').trim()
      const url = String(raw.url || '').trim()
      if (!company || !title || !url) continue

      const canonicalUrl = canonicalizeUrl(url)
      const dedupKey = computeDedupKey(company, title, canonicalUrl)
      const companyTitleKey = `${normalizeText(company)}|${normalizeText(title)}`
      const playbookId =
        typeof raw.playbookId === 'string' && raw.playbookId.trim()
          ? raw.playbookId.trim()
          : detectPlaybookForJob(canonicalUrl, raw.domHints)
      const channel =
        typeof raw.channel === 'string' && raw.channel.trim() ? raw.channel.trim() : playbookId
      const matchScore = Number.isFinite(Number(raw.matchScore)) ? Number(raw.matchScore) : 80

      // Cross-channel dedup: exact dedupKey OR same company+title already in ledger
      if (existingKeys.has(dedupKey) || existingCompanyTitle.has(companyTitleKey)) {
        skipped.push({
          company,
          title,
          url: canonicalUrl,
          playbookId,
          channel,
          matchScore,
          status: 'skipped',
          skipReason: 'duplicate'
        })
        continue
      }

      const normCompany = normalizeText(company)
      const normTitle = normalizeText(title)
      const normJd = normalizeText(raw.jdSummary || '')
      let status = 'queued'
      let skipReason = null

      if (blacklist.some((b) => normCompany.includes(b))) {
        status = 'skipped'
        skipReason = 'company_blacklist'
      } else if (excludeKeywords.some((kw) => normTitle.includes(kw) || normJd.includes(kw))) {
        status = 'skipped'
        skipReason = 'exclude_keyword'
      } else if (matchScore < minMatchScore) {
        status = 'skipped'
        skipReason = 'low_match_score'
      }

      const entry = {
        id: generateJobId(dedupKey),
        dedupKey,
        company,
        title,
        url: canonicalUrl,
        city: typeof raw.city === 'string' ? raw.city.trim() : '',
        salary: typeof raw.salary === 'string' ? raw.salary.trim() : '',
        jdSummary: typeof raw.jdSummary === 'string' ? raw.jdSummary.trim() : '',
        pitch: typeof raw.pitch === 'string' ? raw.pitch.trim() : '',
        channel,
        playbookId,
        matchScore,
        status,
        skipReason,
        lastError: null,
        pauseContext: null,
        note: '',
        createdAt: now,
        updatedAt: now,
        submittedAt: null
      }

      existingKeys.add(dedupKey)
      existingCompanyTitle.add(companyTitleKey)
      ledger.items.push(entry)
      if (status === 'queued') {
        added.push(entry)
      } else {
        skipped.push(entry)
      }
    }

    await saveLedger(ctx, ledger)

    const summaryText = `已入队 ${added.length} 个岗位，跳过 ${skipped.length} 个（去重/黑名单/低分）。`
    return makeResult(
      summaryText,
      {
        enqueuedCount: added.length,
        skippedCount: skipped.length,
        enqueued: added,
        skipped
      },
      {
        kind: 'component',
        name: 'job_match_table',
        props: {
          title: '岗位入池与匹配结果',
          subtitle: summaryText,
          jobs: [...added, ...skipped]
        }
      }
    )
  }

  async function jobQueueList(input, ctx) {
    const params = isRecord(input) ? input : {}
    const ledger = await loadLedger(ctx)
    let items = [...ledger.items]

    if (typeof params.status === 'string' && params.status.trim() && params.status !== 'all') {
      items = items.filter((j) => j.status === params.status.trim())
    }
    if (typeof params.channel === 'string' && params.channel.trim() && params.channel !== 'all') {
      items = items.filter(
        (j) => j.channel === params.channel.trim() || j.playbookId === params.channel.trim()
      )
    }
    if (typeof params.company === 'string' && params.company.trim()) {
      const q = normalizeText(params.company)
      items = items.filter((j) => normalizeText(j.company).includes(q))
    }

    items.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    const limit =
      Number.isInteger(Number(params.limit)) && Number(params.limit) > 0
        ? Number(params.limit)
        : 100
    const sliced = items.slice(0, limit)

    return makeResult(
      `共查询到 ${sliced.length} 条岗位记录。`,
      {
        total: items.length,
        items: sliced,
        circuitBreaker: ledger.circuitBreaker
      },
      {
        kind: 'component',
        name: 'job_match_table',
        props: {
          title: '求职岗位队列与台账',
          subtitle: `共 ${items.length} 条记录`,
          jobs: sliced
        }
      }
    )
  }

  globalThis.olaExtension.handlers.jobQueueEnqueue = jobQueueEnqueue
  globalThis.olaExtension.handlers.jobQueueList = jobQueueList
})()
