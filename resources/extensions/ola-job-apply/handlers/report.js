// handlers/report.js — funnel statistics, channel conversion, failure grouping & CSV export
;(() => {
  const ns = (globalThis.olaJobApply = globalThis.olaJobApply || {})
  const { isRecord, todayDateKey, loadLedger, countTodaySubmitted, makeResult } = ns.store
  const { loadConfig } = ns.config

  function csvEscape(value) {
    const s = String(value ?? '')
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
      return `"${s.replace(/"/g, '""')}"`
    }
    return s
  }

  function buildCsv(items) {
    const header = [
      'id',
      'company',
      'title',
      'channel',
      'playbookId',
      'matchScore',
      'status',
      'skipReason',
      'lastError',
      'url',
      'submittedAt',
      'note'
    ]
    const lines = [header.join(',')]
    for (const item of items) {
      lines.push(
        [
          item.id,
          item.company,
          item.title,
          item.channel,
          item.playbookId,
          item.matchScore,
          item.status,
          item.skipReason || '',
          item.lastError || '',
          item.url,
          item.submittedAt ? new Date(item.submittedAt).toISOString() : '',
          item.note || ''
        ]
          .map(csvEscape)
          .join(',')
      )
    }
    return lines.join('\n') + '\n'
  }

  async function jobReportSummary(input, ctx) {
    const params = isRecord(input) ? input : {}
    const ledger = await loadLedger(ctx)
    const config = await loadConfig(ctx)
    const items = ledger.items

    const funnel = {
      total: items.length,
      discovered: 0,
      queued: 0,
      preflight_ok: 0,
      in_progress: 0,
      paused_for_human: 0,
      submitted: 0,
      viewed: 0,
      interview: 0,
      rejected: 0,
      failed: 0,
      skipped: 0
    }

    const byChannel = {}
    const failureReasons = {}
    const dailyTrend = {}

    for (const item of items) {
      if (Object.hasOwn(funnel, item.status)) {
        funnel[item.status] += 1
      }
      const ch = item.channel || item.playbookId || 'unknown'
      if (!byChannel[ch]) {
        byChannel[ch] = {
          channel: ch,
          total: 0,
          submitted: 0,
          viewed: 0,
          interview: 0,
          failed: 0,
          skipped: 0
        }
      }
      byChannel[ch].total += 1
      if (['submitted', 'viewed', 'interview', 'rejected'].includes(item.status)) {
        byChannel[ch].submitted += 1
      }
      if (item.status === 'viewed') byChannel[ch].viewed += 1
      if (item.status === 'interview') byChannel[ch].interview += 1
      if (item.status === 'failed') byChannel[ch].failed += 1
      if (item.status === 'skipped') byChannel[ch].skipped += 1

      if (item.status === 'failed') {
        const reason = item.lastError || 'unknown_error'
        failureReasons[reason] = (failureReasons[reason] || 0) + 1
      }

      if (item.submittedAt) {
        const day = todayDateKey(item.submittedAt)
        dailyTrend[day] = (dailyTrend[day] || 0) + 1
      }
    }

    const submittedTotal = funnel.submitted + funnel.viewed + funnel.interview + funnel.rejected
    const todayQuota = countTodaySubmitted(ledger, null)
    const dailyTotalCap = (config.riskControl && config.riskControl.dailyTotalCap) || 40

    const channels = Object.values(byChannel).map((c) => ({
      ...c,
      interviewRate: c.submitted > 0 ? Number(((c.interview / c.submitted) * 100).toFixed(1)) : 0
    }))

    let csvRelPath = null
    let csvContent = null
    if (params.exportCsv === true) {
      csvContent = buildCsv(items)
      csvRelPath = 'exports/job-apply-report.csv'
      await ctx.files.writeText(csvRelPath, csvContent)
    }

    const summary = {
      funnel,
      submittedTotal,
      todaySubmitted: todayQuota.total,
      dailyTotalCap,
      channels,
      failureReasons,
      dailyTrend,
      circuitBreaker: ledger.circuitBreaker,
      ...(csvRelPath ? { csvRelPath, csvContent } : {})
    }

    return makeResult(
      `累计记录 ${funnel.total} 条，已投递 ${submittedTotal}（今日 ${todayQuota.total}/${dailyTotalCap}），约面 ${funnel.interview}，挂起 ${funnel.paused_for_human}，失败 ${funnel.failed}。`,
      summary,
      {
        kind: 'component',
        name: 'apply_funnel',
        props: {
          title: '求职投递漏斗与渠道报表',
          summary
        }
      }
    )
  }

  globalThis.olaExtension.handlers.jobReportSummary = jobReportSummary
})()
