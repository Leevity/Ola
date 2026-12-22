// handlers/config.js — preferences, blacklist, executor routing, credential mapping & risk control
;(() => {
  const ns = (globalThis.olaJobApply = globalThis.olaJobApply || {})
  const { isRecord, readJsonFile, writeJsonFile, makeResult } = ns.store

  const VALID_EXECUTORS = ['builtin-browser', 'freefall']
  const VALID_SUBMIT_MODES = ['confirm_before_submit', 'auto_submit']

  function defaultConfig() {
    return {
      schemaVersion: 1,
      preferences: {
        targetKeywords: ['AI应用工程师', 'Agent开发', '大模型应用'],
        excludeKeywords: ['外包', '驻场', '纯销售'],
        cities: ['上海', '北京', '杭州', '远程'],
        minSalaryK: 25,
        minMatchScore: 70,
        companyBlacklist: []
      },
      execution: {
        defaultExecutor: 'builtin-browser',
        siteExecutors: {
          'boss-zhipin': 'freefall',
          'generic-career-portal': 'builtin-browser'
        },
        submitMode: 'confirm_before_submit',
        requirePreflight: true,
        autoApplyLowRiskPatch: false
      },
      credentials: {},
      riskControl: {
        dailyTotalCap: 40,
        perSiteDailyCap: 20,
        minIntervalSec: 18,
        maxIntervalSec: 45,
        maxConsecutiveFailures: 3
      }
    }
  }

  function sanitizeStringArray(arr, fallback) {
    if (!Array.isArray(arr)) return fallback
    return [...new Set(arr.map((s) => String(s || '').trim()).filter(Boolean))]
  }

  function validateAndMergeConfig(current, patch) {
    const next = JSON.parse(JSON.stringify(current))

    if (isRecord(patch.preferences)) {
      const p = patch.preferences
      if (p.targetKeywords !== undefined) {
        next.preferences.targetKeywords = sanitizeStringArray(
          p.targetKeywords,
          next.preferences.targetKeywords
        )
      }
      if (p.excludeKeywords !== undefined) {
        next.preferences.excludeKeywords = sanitizeStringArray(
          p.excludeKeywords,
          next.preferences.excludeKeywords
        )
      }
      if (p.cities !== undefined) {
        next.preferences.cities = sanitizeStringArray(p.cities, next.preferences.cities)
      }
      if (p.companyBlacklist !== undefined) {
        next.preferences.companyBlacklist = sanitizeStringArray(
          p.companyBlacklist,
          next.preferences.companyBlacklist
        )
      }
      if (p.minSalaryK !== undefined) {
        const val = Number(p.minSalaryK)
        if (!Number.isFinite(val) || val < 0 || val > 500) {
          throw new Error('preferences.minSalaryK must be between 0 and 500')
        }
        next.preferences.minSalaryK = val
      }
      if (p.minMatchScore !== undefined) {
        const val = Number(p.minMatchScore)
        if (!Number.isFinite(val) || val < 0 || val > 100) {
          throw new Error('preferences.minMatchScore must be between 0 and 100')
        }
        next.preferences.minMatchScore = val
      }
    }

    if (isRecord(patch.execution)) {
      const e = patch.execution
      if (e.defaultExecutor !== undefined) {
        if (!VALID_EXECUTORS.includes(e.defaultExecutor)) {
          throw new Error(`Invalid defaultExecutor: ${e.defaultExecutor}`)
        }
        next.execution.defaultExecutor = e.defaultExecutor
      }
      if (isRecord(e.siteExecutors)) {
        const merged = { ...next.execution.siteExecutors }
        for (const [siteId, exec] of Object.entries(e.siteExecutors)) {
          if (exec === null || exec === '') {
            delete merged[siteId]
            continue
          }
          if (!VALID_EXECUTORS.includes(exec)) {
            throw new Error(`Invalid siteExecutor for ${siteId}: ${exec}`)
          }
          merged[siteId] = exec
        }
        next.execution.siteExecutors = merged
      }
      if (e.submitMode !== undefined) {
        if (!VALID_SUBMIT_MODES.includes(e.submitMode)) {
          throw new Error(`Invalid submitMode: ${e.submitMode}`)
        }
        next.execution.submitMode = e.submitMode
      }
      if (typeof e.requirePreflight === 'boolean') {
        next.execution.requirePreflight = e.requirePreflight
      }
      if (typeof e.autoApplyLowRiskPatch === 'boolean') {
        next.execution.autoApplyLowRiskPatch = e.autoApplyLowRiskPatch
      }
    }

    if (isRecord(patch.credentials)) {
      const merged = { ...next.credentials }
      for (const [siteKey, credId] of Object.entries(patch.credentials)) {
        if (credId === null || credId === '') {
          delete merged[siteKey]
        } else {
          merged[siteKey] = String(credId).trim()
        }
      }
      next.credentials = merged
    }

    if (isRecord(patch.riskControl)) {
      const r = patch.riskControl
      if (r.dailyTotalCap !== undefined) {
        const val = Number(r.dailyTotalCap)
        if (!Number.isInteger(val) || val < 1 || val > 200) {
          throw new Error('riskControl.dailyTotalCap must be an integer between 1 and 200')
        }
        next.riskControl.dailyTotalCap = val
      }
      if (r.perSiteDailyCap !== undefined) {
        const val = Number(r.perSiteDailyCap)
        if (!Number.isInteger(val) || val < 1 || val > 100) {
          throw new Error('riskControl.perSiteDailyCap must be an integer between 1 and 100')
        }
        next.riskControl.perSiteDailyCap = val
      }
      if (r.minIntervalSec !== undefined) {
        const val = Number(r.minIntervalSec)
        if (!Number.isFinite(val) || val < 0 || val > 600) {
          throw new Error('riskControl.minIntervalSec must be between 0 and 600')
        }
        next.riskControl.minIntervalSec = val
      }
      if (r.maxIntervalSec !== undefined) {
        const val = Number(r.maxIntervalSec)
        if (!Number.isFinite(val) || val < 0 || val > 1200) {
          throw new Error('riskControl.maxIntervalSec must be between 0 and 1200')
        }
        next.riskControl.maxIntervalSec = val
      }
      if (next.riskControl.maxIntervalSec < next.riskControl.minIntervalSec) {
        throw new Error('riskControl.maxIntervalSec must be >= minIntervalSec')
      }
      if (r.maxConsecutiveFailures !== undefined) {
        const val = Number(r.maxConsecutiveFailures)
        if (!Number.isInteger(val) || val < 1 || val > 20) {
          throw new Error('riskControl.maxConsecutiveFailures must be an integer between 1 and 20')
        }
        next.riskControl.maxConsecutiveFailures = val
      }
    }

    return next
  }

  async function loadConfig(ctx) {
    const saved = await readJsonFile(ctx, 'config.json', null)
    if (!isRecord(saved)) return defaultConfig()
    return validateAndMergeConfig(defaultConfig(), saved)
  }

  function resolveExecutorForSite(config, playbookId, playbookDefaultExecutor) {
    const siteMap = (config && config.execution && config.execution.siteExecutors) || {}
    if (playbookId && VALID_EXECUTORS.includes(siteMap[playbookId])) {
      return siteMap[playbookId]
    }
    if (config && config.execution && VALID_EXECUTORS.includes(config.execution.defaultExecutor)) {
      return config.execution.defaultExecutor
    }
    if (VALID_EXECUTORS.includes(playbookDefaultExecutor)) {
      return playbookDefaultExecutor
    }
    return 'builtin-browser'
  }

  async function jobConfigGet(_input, ctx) {
    const config = await loadConfig(ctx)
    return makeResult('已读取求职投递配置。', { config })
  }

  async function jobConfigUpdate(input, ctx) {
    const current = await loadConfig(ctx)
    const updated = validateAndMergeConfig(current, isRecord(input) ? input : {})
    await writeJsonFile(ctx, 'config.json', updated)
    return makeResult('已更新求职投递配置。', { config: updated })
  }

  async function jobCredentialsList(input, ctx) {
    const domain =
      isRecord(input) && typeof input.domain === 'string' ? input.domain.trim() : undefined
    const items = await ctx.host.credentials.list(domain ? { domain } : undefined)
    return makeResult(`共找到 ${items.length} 条可用脱敏凭据。`, { credentials: items })
  }

  ns.config = {
    VALID_EXECUTORS,
    defaultConfig,
    loadConfig,
    resolveExecutorForSite
  }

  globalThis.olaExtension.handlers.jobConfigGet = jobConfigGet
  globalThis.olaExtension.handlers.jobConfigUpdate = jobConfigUpdate
  globalThis.olaExtension.handlers.jobCredentialsList = jobCredentialsList
})()
