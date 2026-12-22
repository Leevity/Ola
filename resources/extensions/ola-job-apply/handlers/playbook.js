// handlers/playbook.js — playbook loading, ATS detection, preflight verification, self-healing refresh & rollback
;(() => {
  const ns = (globalThis.olaJobApply = globalThis.olaJobApply || {})
  const { isRecord, readJsonFile, writeJsonFile, makeResult } = ns.store
  const { loadConfig, resolveExecutorForSite } = ns.config

  const BUILTIN_PLAYBOOK_IDS = [
    'boss-zhipin',
    'lagou',
    'maimai',
    'liepin',
    'ats-moka',
    'ats-beisen',
    'ats-workday',
    'ats-feishu',
    'generic-career-portal'
  ]

  function localOverridePath(id) {
    return `playbooks-local/${id}.json`
  }

  function loadBuiltinPlaybook(id) {
    return __olaReadLocalJson(`playbooks/${id}.json`)
  }

  async function loadPlaybook(ctx, id) {
    const local = await readJsonFile(ctx, localOverridePath(id), null)
    if (isRecord(local) && local.id === id) {
      return { ...local, source: 'local-override' }
    }
    if (!BUILTIN_PLAYBOOK_IDS.includes(id)) {
      throw new Error(`Playbook not found: ${id}`)
    }
    const builtin = loadBuiltinPlaybook(id)
    return { ...builtin, source: 'builtin' }
  }

  async function loadAllPlaybooks(ctx) {
    const list = []
    for (const id of BUILTIN_PLAYBOOK_IDS) {
      list.push(await loadPlaybook(ctx, id))
    }
    return list
  }

  function detectPlaybookForJob(url, domHints) {
    const lowerUrl = String(url || '').toLowerCase()
    const lowerHints = Array.isArray(domHints)
      ? domHints.map((s) => String(s || '').toLowerCase()).join(' ')
      : String(domHints || '').toLowerCase()

    // Check specific platforms & ATS first, fallback to generic-career-portal
    const orderedIds = BUILTIN_PLAYBOOK_IDS.filter((id) => id !== 'generic-career-portal')
    for (const id of orderedIds) {
      const pb = loadBuiltinPlaybook(id)
      const urlMatched = (pb.urlPatterns || []).some((pat) =>
        lowerUrl.includes(String(pat).toLowerCase())
      )
      if (urlMatched) return pb.id
      const domMatched =
        lowerHints &&
        (pb.domFingerprints || []).some((fp) => lowerHints.includes(String(fp).toLowerCase()))
      if (domMatched) return pb.id
    }
    return 'generic-career-portal'
  }

  function bumpPatchVersion(version) {
    const parts = String(version || '1.0.0')
      .split('.')
      .map((n) => Number.parseInt(n, 10) || 0)
    while (parts.length < 3) parts.push(0)
    parts[2] += 1
    return parts.join('.')
  }

  function computeAnchorsDiff(oldAnchors, newAnchors) {
    const keys = [...new Set([...Object.keys(oldAnchors || {}), ...Object.keys(newAnchors || {})])]
    const diff = []
    for (const key of keys) {
      const before = (oldAnchors && oldAnchors[key]) || []
      const after = (newAnchors && newAnchors[key]) || []
      if (JSON.stringify(before) !== JSON.stringify(after)) {
        diff.push({ key, before, after })
      }
    }
    return diff
  }

  async function jobPlaybookList(input, ctx) {
    const category = isRecord(input) && typeof input.category === 'string' ? input.category : 'all'
    const all = await loadAllPlaybooks(ctx)
    const filtered = category === 'all' ? all : all.filter((p) => p.category === category)
    return makeResult(`共加载 ${filtered.length} 个站点/ATS Playbook。`, {
      playbooks: filtered
    })
  }

  async function jobPlaybookPreflight(input, ctx) {
    const params = isRecord(input) ? input : {}
    const targetUrl = typeof params.url === 'string' ? params.url.trim() : ''
    const playbookId =
      typeof params.playbookId === 'string' && params.playbookId.trim()
        ? params.playbookId.trim()
        : detectPlaybookForJob(targetUrl)

    const pb = await loadPlaybook(ctx, playbookId)
    const config = await loadConfig(ctx)
    const executor =
      typeof params.executor === 'string' && params.executor
        ? params.executor
        : resolveExecutorForSite(config, pb.id, pb.defaultExecutor)

    const probeUrl =
      targetUrl || (pb.urlPatterns && pb.urlPatterns[0] ? `https://${pb.urlPatterns[0]}` : '')
    const probe = await ctx.host.executor.probeAnchors({
      executor,
      url: probeUrl,
      selectors: pb.anchors,
      loginCheck: pb.loginCheck
    })

    const missingAnchors = Array.isArray(probe.missingAnchors) ? probe.missingAnchors : []
    let status = 'verified'
    let lastError = null
    if (!probe.ok || missingAnchors.length > 0) {
      status = 'needs_refresh'
      lastError =
        probe.error ||
        (missingAnchors.length > 0
          ? `缺少关键锚点: ${missingAnchors.join(', ')}`
          : 'Preflight 探针失败')
    } else if (probe.loginRequired && !probe.loggedIn) {
      status = 'login_required'
      lastError = '目标站点尚未登录'
    }

    const updated = {
      ...pb,
      preflight: {
        status,
        lastVerifiedAt: Date.now(),
        lastError
      }
    }
    delete updated.source
    await writeJsonFile(ctx, localOverridePath(pb.id), updated)

    const report = {
      playbookId: pb.id,
      name: pb.name,
      version: pb.version,
      executor,
      url: probeUrl,
      status,
      loggedIn: Boolean(probe.loggedIn),
      loginRequired: Boolean(probe.loginRequired),
      matchedAnchors: probe.matchedAnchors || {},
      missingAnchors,
      lastError
    }

    return makeResult(
      `Playbook「${pb.name}」Preflight 状态：${status}${lastError ? `（${lastError}）` : ''}。`,
      { preflight: report, playbook: updated },
      {
        kind: 'component',
        name: 'preflight_report',
        props: {
          title: `Preflight 校验：${pb.name}`,
          preflight: report
        }
      }
    )
  }

  async function jobPlaybookRefresh(input, ctx) {
    const params = isRecord(input) ? input : {}
    const action = String(params.action || '')
    const playbookId = String(params.playbookId || '').trim()
    if (!playbookId) throw new Error('playbookId is required')

    const pb = await loadPlaybook(ctx, playbookId)
    const config = await loadConfig(ctx)
    const executor =
      typeof params.executor === 'string' && params.executor
        ? params.executor
        : resolveExecutorForSite(config, pb.id, pb.defaultExecutor)

    if (action === 'propose') {
      const snapshot = await ctx.host.executor.captureSnapshot({
        executor,
        includeDomSummary: true,
        includeScreenshot: true
      })
      const proposedAnchors = {
        ...(pb.anchors || {}),
        ...(isRecord(snapshot.candidateSelectors) ? snapshot.candidateSelectors : {})
      }
      const diff = computeAnchorsDiff(pb.anchors, proposedAnchors)
      const patch = {
        anchors: proposedAnchors,
        loginCheck: pb.loginCheck,
        capturedUrl: snapshot.url || params.url || '',
        capturedAt: Date.now()
      }
      return makeResult(
        `已为「${pb.name}」生成改版修复补丁（${diff.length} 处锚点变更）。`,
        {
          playbookId: pb.id,
          currentVersion: pb.version,
          proposedVersion: bumpPatchVersion(pb.version),
          patch,
          diff
        },
        {
          kind: 'component',
          name: 'preflight_report',
          props: {
            title: `Playbook 补丁预览：${pb.name}`,
            playbookId: pb.id,
            diff
          }
        }
      )
    }

    if (action === 'apply') {
      if (!isRecord(params.patch)) {
        throw new Error('apply action requires patch object')
      }
      const history = Array.isArray(pb.history) ? [...pb.history] : []
      history.unshift({
        version: pb.version,
        anchors: pb.anchors,
        loginCheck: pb.loginCheck,
        archivedAt: Date.now()
      })
      const trimmedHistory = history.slice(0, 10)
      const nextVersion = bumpPatchVersion(pb.version)
      const nextAnchors = isRecord(params.patch.anchors) ? params.patch.anchors : pb.anchors
      const nextLoginCheck = isRecord(params.patch.loginCheck)
        ? params.patch.loginCheck
        : pb.loginCheck
      const diff = computeAnchorsDiff(pb.anchors, nextAnchors)

      const updated = {
        ...pb,
        version: nextVersion,
        anchors: nextAnchors,
        loginCheck: nextLoginCheck,
        preflight: {
          status: 'verified',
          lastVerifiedAt: Date.now(),
          lastError: null
        },
        history: trimmedHistory
      }
      delete updated.source
      await writeJsonFile(ctx, localOverridePath(pb.id), updated)

      return makeResult(`已将「${pb.name}」升级至 v${nextVersion}。`, {
        playbook: updated,
        previousVersion: pb.version,
        diff
      })
    }

    if (action === 'rollback') {
      const history = Array.isArray(pb.history) ? [...pb.history] : []
      if (!history.length) {
        throw new Error(`Playbook ${pb.id} has no history versions to rollback`)
      }
      const targetIdx = params.targetVersion
        ? history.findIndex((h) => h.version === params.targetVersion)
        : 0
      if (targetIdx < 0) {
        throw new Error(`History version not found: ${params.targetVersion}`)
      }
      const restored = history[targetIdx]
      const remainingHistory = history.slice(targetIdx + 1)
      const updated = {
        ...pb,
        version: restored.version,
        anchors: restored.anchors,
        loginCheck: restored.loginCheck,
        preflight: {
          status: 'unverified',
          lastVerifiedAt: null,
          lastError: null
        },
        history: remainingHistory
      }
      delete updated.source
      await writeJsonFile(ctx, localOverridePath(pb.id), updated)

      return makeResult(`已将「${pb.name}」回滚至 v${restored.version}。`, {
        playbook: updated,
        restoredVersion: restored.version
      })
    }

    throw new Error(`Unsupported job_playbook_refresh action: ${action}`)
  }

  ns.playbook = {
    BUILTIN_PLAYBOOK_IDS,
    loadPlaybook,
    loadAllPlaybooks,
    detectPlaybookForJob
  }

  globalThis.olaExtension.handlers.jobPlaybookList = jobPlaybookList
  globalThis.olaExtension.handlers.jobPlaybookPreflight = jobPlaybookPreflight
  globalThis.olaExtension.handlers.jobPlaybookRefresh = jobPlaybookRefresh
})()
