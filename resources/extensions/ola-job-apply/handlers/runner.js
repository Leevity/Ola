// handlers/runner.js — application state machine, dual-executor routing, credential fill & paused_for_human
;(() => {
  const ns = (globalThis.olaJobApply = globalThis.olaJobApply || {})
  const {
    VALID_STATUSES,
    isRecord,
    extractHost,
    loadLedger,
    saveLedger,
    checkRiskLimits,
    recordExecutionOutcome,
    makeResult
  } = ns.store
  const { loadConfig, resolveExecutorForSite } = ns.config
  const { getResumeByIdOrDefault } = ns.resume
  const { loadPlaybook } = ns.playbook

  function buildFormFields(profile, job) {
    const p = isRecord(profile) ? profile : {}
    const defaults = isRecord(p.formFieldDefaults) ? p.formFieldDefaults : {}
    const fields = []
    if (p.name)
      fields.push({ label: '姓名', selector: "input[name='name']", value: String(p.name) })
    if (p.phone)
      fields.push({ label: '手机号', selector: "input[name='phone']", value: String(p.phone) })
    if (p.email)
      fields.push({ label: '邮箱', selector: "input[name='email']", value: String(p.email) })
    if (p.city)
      fields.push({ label: '城市', selector: "input[name='city']", value: String(p.city) })
    if (p.expectedSalary) {
      fields.push({
        label: '期望薪资',
        selector: "input[name='expectedSalary']",
        value: String(p.expectedSalary)
      })
    }
    if (job && job.pitch) {
      fields.push({
        label: '自我介绍',
        selector: "textarea[name='intro']",
        value: String(job.pitch)
      })
    } else if (p.selfIntro) {
      fields.push({
        label: '自我介绍',
        selector: "textarea[name='intro']",
        value: String(p.selfIntro)
      })
    }
    for (const [k, v] of Object.entries(defaults)) {
      if (v !== undefined && v !== null && String(v).trim() !== '') {
        fields.push({ label: k, value: String(v) })
      }
    }
    return fields
  }

  function findBoundCredentialId(config, playbookId, targetDomain) {
    const creds = (config && config.credentials) || {}
    if (creds[playbookId]) return creds[playbookId]
    if (targetDomain && creds[targetDomain]) return creds[targetDomain]
    for (const [key, val] of Object.entries(creds)) {
      if (targetDomain && targetDomain.includes(key.toLowerCase())) return val
    }
    return null
  }

  async function jobRunStart(input, ctx) {
    const params = isRecord(input) ? input : {}
    const config = await loadConfig(ctx)
    const ledger = await loadLedger(ctx)
    const { item: resumeItem, profile } = await getResumeByIdOrDefault(ctx, params.resumeId)

    const targetIds =
      Array.isArray(params.jobIds) && params.jobIds.length
        ? new Set(params.jobIds.map(String))
        : null
    const limit =
      Number.isInteger(Number(params.limit)) && Number(params.limit) > 0 ? Number(params.limit) : 10

    const candidates = ledger.items
      .filter((job) => {
        if (targetIds) return targetIds.has(job.id)
        return job.status === 'queued' || job.status === 'preflight_ok'
      })
      .slice(0, limit)

    const results = []
    let blockedReason = null

    for (const job of candidates) {
      const risk = checkRiskLimits(ledger, config, job.playbookId)
      if (!risk.allowed) {
        blockedReason = risk.reason
        results.push({
          jobId: job.id,
          company: job.company,
          title: job.title,
          status: job.status,
          blocked: true,
          reason: risk.reason,
          detail: risk.detail
        })
        break
      }

      const pb = await loadPlaybook(ctx, job.playbookId)
      const executor = resolveExecutorForSite(config, pb.id, pb.defaultExecutor)
      const targetDomain = extractHost(job.url)

      try {
        job.status = 'in_progress'
        job.executor = executor
        job.updatedAt = Date.now()

        // 1. Preflight check when required
        if (config.execution.requirePreflight && !params.skipPreflight) {
          const probe = await ctx.host.executor.probeAnchors({
            executor,
            url: job.url,
            selectors: pb.anchors,
            loginCheck: pb.loginCheck
          })
          if (
            !probe.ok ||
            (Array.isArray(probe.missingAnchors) && probe.missingAnchors.length > 0)
          ) {
            throw new Error(
              probe.error ||
                `Preflight failed: missing anchors ${(probe.missingAnchors || []).join(', ')}`
            )
          }
          if (probe.loginRequired && !probe.loggedIn) {
            const credId = findBoundCredentialId(config, pb.id, targetDomain)
            if (credId) {
              const fillRes = await ctx.host.credentials.fillPassword({
                credentialId: credId,
                targetDomain
              })
              if (!fillRes.ok) {
                throw new Error(`Credential fill failed: ${fillRes.reason || 'unknown'}`)
              }
            } else {
              job.status = 'paused_for_human'
              job.pauseContext = {
                pauseReason: 'qr_login',
                currentUrl: job.url,
                executor,
                pausedAt: Date.now()
              }
              job.updatedAt = Date.now()
              await ctx.host.notify({
                title: '需要人工登录',
                body: `${job.company} - ${job.title} 需要登录 (${targetDomain})`,
                urgency: 'normal'
              })
              results.push({ jobId: job.id, status: job.status, executor, pauseReason: 'qr_login' })
              continue
            }
          }
        }

        // 2. Open target job URL
        await ctx.host.executor.openUrl({ executor, url: job.url })

        // 3. Fill profile fields & upload resume from private resumes/ dir
        const fields = buildFormFields(profile, job)
        const fillResult = await ctx.host.executor.fillFields({
          executor,
          fields,
          ...(resumeItem && resumeItem.relPath ? { resumeFileRelPath: resumeItem.relPath } : {})
        })

        // 4. Detect interception (captcha / sms_otp / qr_login / custom_question)
        const interception = await ctx.host.executor.detectInterception({ executor })
        if (interception && interception.detected) {
          const pauseReason = interception.kind || 'captcha'
          job.status = 'paused_for_human'
          job.pauseContext = {
            pauseReason,
            currentUrl: job.url,
            executor,
            questionPrompt: interception.questionPrompt || interception.detail || null,
            pausedAt: Date.now()
          }
          job.updatedAt = Date.now()
          await ctx.host.notify({
            title: '投递已挂起，需要人工介入',
            body: `${job.company} - ${job.title}（原因：${pauseReason}）`,
            urgency: 'critical'
          })
          results.push({
            jobId: job.id,
            status: job.status,
            executor,
            pauseReason,
            uploadedFilePath: fillResult.uploadedFilePath || null
          })
          continue
        }

        // 5. Confirm before submit mode
        if (config.execution.submitMode === 'confirm_before_submit' && !params.autoSubmit) {
          job.status = 'paused_for_human'
          job.pauseContext = {
            pauseReason: 'submit_confirm',
            currentUrl: job.url,
            executor,
            questionPrompt: '表单与简历已填充完成，请确认后提交。',
            pausedAt: Date.now()
          }
          job.updatedAt = Date.now()
          await ctx.host.notify({
            title: '请确认提交投递',
            body: `${job.company} - ${job.title} 已填写完毕，等待确认提交`,
            urgency: 'normal'
          })
          results.push({
            jobId: job.id,
            status: job.status,
            executor,
            pauseReason: 'submit_confirm',
            uploadedFilePath: fillResult.uploadedFilePath || null
          })
          continue
        }

        // 6. Click submit
        const submitSelector =
          (pb.anchors && pb.anchors.submitButton && pb.anchors.submitButton[0]) ||
          "button[type='submit']"
        await ctx.host.executor.click({ executor, selector: submitSelector })

        job.status = 'submitted'
        job.submittedAt = Date.now()
        job.updatedAt = job.submittedAt
        job.lastError = null
        job.pauseContext = null
        recordExecutionOutcome(ledger, config, true)

        results.push({
          jobId: job.id,
          company: job.company,
          title: job.title,
          status: 'submitted',
          executor,
          uploadedFilePath: fillResult.uploadedFilePath || null
        })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        job.status = 'failed'
        job.lastError = msg
        job.updatedAt = Date.now()
        recordExecutionOutcome(ledger, config, false)
        results.push({
          jobId: job.id,
          company: job.company,
          title: job.title,
          status: 'failed',
          executor,
          error: msg
        })
      }
    }

    await saveLedger(ctx, ledger)

    return makeResult(
      blockedReason
        ? `投递已受风控阻断（${blockedReason}），本次处理 ${results.length} 条。`
        : `本次共处理 ${results.length} 条投递任务。`,
      {
        processed: results.length,
        blockedReason,
        circuitBreaker: ledger.circuitBreaker,
        results
      }
    )
  }

  async function jobRunResume(input, ctx) {
    const params = isRecord(input) ? input : {}
    const jobId = String(params.jobId || '').trim()
    if (!jobId) throw new Error('jobId is required')

    const config = await loadConfig(ctx)
    const ledger = await loadLedger(ctx)
    const job = ledger.items.find((j) => j.id === jobId)
    if (!job) throw new Error(`Job not found: ${jobId}`)
    if (job.status !== 'paused_for_human') {
      throw new Error(`Job ${jobId} is not in paused_for_human state (current: ${job.status})`)
    }

    if (params.skip === true) {
      job.status = 'skipped'
      job.skipReason = 'manual_skip'
      job.pauseContext = null
      job.updatedAt = Date.now()
      await saveLedger(ctx, ledger)
      return makeResult(`已跳过岗位「${job.company} - ${job.title}」。`, { job })
    }

    const pb = await loadPlaybook(ctx, job.playbookId)
    const executor =
      (job.pauseContext && job.pauseContext.executor) ||
      resolveExecutorForSite(config, pb.id, pb.defaultExecutor)

    if (typeof params.customAnswer === 'string' && params.customAnswer.trim()) {
      await ctx.host.executor.fillFields({
        executor,
        fields: [{ label: 'custom_question', value: params.customAnswer.trim() }]
      })
    }

    const submitSelector =
      (pb.anchors && pb.anchors.submitButton && pb.anchors.submitButton[0]) ||
      "button[type='submit']"
    await ctx.host.executor.click({ executor, selector: submitSelector })

    job.status = 'submitted'
    job.submittedAt = Date.now()
    job.updatedAt = job.submittedAt
    job.pauseContext = null
    job.lastError = null
    recordExecutionOutcome(ledger, config, true)
    await saveLedger(ctx, ledger)

    return makeResult(`已恢复并完成投递「${job.company} - ${job.title}」。`, {
      job,
      executor
    })
  }

  async function jobLedgerUpdate(input, ctx) {
    const params = isRecord(input) ? input : {}
    const jobId = String(params.jobId || '').trim()
    const status = String(params.status || '').trim()
    if (!jobId) throw new Error('jobId is required')
    if (!VALID_STATUSES.includes(status)) {
      throw new Error(`Invalid status: ${status}`)
    }

    const ledger = await loadLedger(ctx)
    const job = ledger.items.find((j) => j.id === jobId)
    if (!job) throw new Error(`Job not found: ${jobId}`)

    job.status = status
    if (typeof params.note === 'string') {
      job.note = params.note.trim()
    }
    if (status === 'submitted' && !job.submittedAt) {
      job.submittedAt = Date.now()
    }
    job.updatedAt = Date.now()
    await saveLedger(ctx, ledger)

    return makeResult(`已将「${job.company} - ${job.title}」状态更新为 ${status}。`, { job })
  }

  globalThis.olaExtension.handlers.jobRunStart = jobRunStart
  globalThis.olaExtension.handlers.jobRunResume = jobRunResume
  globalThis.olaExtension.handlers.jobLedgerUpdate = jobLedgerUpdate
})()
