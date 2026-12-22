import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createExtensionFilesBridge } from '../../../src/main/extensions/extension-files-bridge'
import {
  CapabilityDeniedError,
  createExtensionHostBridge,
  type CredentialsProviderDeps,
  type HostNotifyParams,
  type SingleExecutorAdapter
} from '../../../src/main/extensions/extension-host-bridge'
import { executeExtensionJsTool } from '../../../src/main/extensions/extension-js-tool'
import type { ExtensionManifest } from '../../../src/shared/extension-types'

const EXTENSION_DIR = path.resolve(process.cwd(), 'resources/extensions/ola-job-apply')
const ENTRY_PATH = path.join(EXTENSION_DIR, 'index.js')
const MANIFEST: ExtensionManifest = JSON.parse(
  fs.readFileSync(path.join(EXTENSION_DIR, 'extension.json'), 'utf8')
)

const tempDirs: string[] = []

function makeTempDir(prefix = 'ola-job-apply-test-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function createMockExecutor(overrides: Partial<SingleExecutorAdapter> = {}): SingleExecutorAdapter {
  return {
    openUrl: vi.fn(async ({ url }) => ({ ok: true, url, tabId: 'tab_1' })),
    probeAnchors: vi.fn(async ({ url, selectors }) => ({
      ok: true,
      url,
      loggedIn: true,
      loginRequired: false,
      matchedAnchors: Object.fromEntries(
        Object.keys(selectors ?? {}).map((k) => [k, selectors?.[k]?.[0] ?? null])
      ),
      missingAnchors: []
    })),
    captureSnapshot: vi.fn(async () => ({
      url: 'https://app.mokahr.com/apply/demo',
      title: 'Apply',
      domSummary: '<button class="new-apply-btn">投递简历</button>',
      candidateSelectors: {
        applyButton: ['button.new-apply-btn']
      }
    })),
    fillFields: vi.fn(async ({ fields }) => ({ ok: true, filledCount: fields.length })),
    click: vi.fn(async () => ({ ok: true })),
    detectInterception: vi.fn(async () => ({ detected: false })),
    ...overrides
  }
}

function createMockCredentials(
  overrides: Partial<CredentialsProviderDeps> = {}
): CredentialsProviderDeps {
  return {
    listRaw: vi.fn(async () => [
      {
        id: 'cred_boss_main',
        label: 'BOSS 直聘主账号',
        domain: 'zhipin.com',
        username: '13800138000',
        password: 'SUPER_SECRET_PASSWORD_123',
        token: 'SECRET_TOKEN_XYZ'
      },
      {
        id: 'cred_xiaomi',
        label: '小米官网账号',
        domain: 'hr.xiaomi.com',
        username: 'alice@example.com',
        password: 'XIAOMI_PLAIN_PASSWORD'
      }
    ]),
    getCredentialById: vi.fn(async (id: string) => {
      if (id === 'cred_boss_main') return { id, domain: 'zhipin.com', username: '13800138000' }
      if (id === 'cred_xiaomi')
        return { id, domain: 'hr.xiaomi.com', username: 'alice@example.com' }
      return null
    }),
    getActivePageDomain: vi.fn(async () => 'zhipin.com'),
    injectPasswordIntoPage: vi.fn(async () => true),
    ...overrides
  }
}

describe('ola-job-apply end-to-end & security suite', () => {
  // 1. 文件沙箱安全
  it('1. enforces file sandbox: allows resume upload/read/delete and blocks traversal, symlinks, bad extensions & oversized files', async () => {
    const root = makeTempDir()
    const outsideDir = makeTempDir('ola-outside-')
    const outsideFile = path.join(outsideDir, 'secret.txt')
    fs.writeFileSync(outsideFile, 'top-secret', 'utf8')

    const bridge = createExtensionFilesBridge(root)

    // Valid resume upload, stat, list, delete
    const pdfPayload = Buffer.from('%PDF-1.4 fake resume content').toString('base64')
    const uploaded = await bridge.writeBase64('resumes/r1/cv.pdf', pdfPayload)
    expect(uploaded.path).toBe('resumes/r1/cv.pdf')
    expect(uploaded.size).toBeGreaterThan(0)
    expect(uploaded.sha256).toHaveLength(64)

    const st = await bridge.stat('resumes/r1/cv.pdf')
    expect(st.exists).toBe(true)
    expect(st.sha256).toBe(uploaded.sha256)

    const resolved = bridge.resolveUploadPath('resumes/r1/cv.pdf')
    expect(resolved.startsWith(fs.realpathSync(root))).toBe(true)

    const removed = await bridge.remove('resumes/r1/cv.pdf')
    expect(removed.removed).toBe(true)

    // Path traversal blocked
    await expect(bridge.readText('../secret.txt')).rejects.toThrow(/traversal/i)
    await expect(bridge.writeText('../../evil.json', '{}')).rejects.toThrow(/traversal/i)

    // Symlink escape blocked
    const symlinkPath = path.join(root, 'escape-link.txt')
    fs.symlinkSync(outsideFile, symlinkPath)
    await expect(bridge.readText('escape-link.txt')).rejects.toThrow(/symlink/i)

    // Disallowed extension blocked
    await expect(
      bridge.writeBase64('resumes/r1/malware.exe', Buffer.from('MZ').toString('base64'))
    ).rejects.toThrow(/Disallowed file extension/i)

    // Oversized payload blocked
    const big = Buffer.alloc(1024, 65).toString('base64')
    await expect(bridge.writeBase64('resumes/r1/big.pdf', big, { maxBytes: 128 })).rejects.toThrow(
      /size limit/i
    )
  })

  // 2. 凭据隔离安全
  it('2. enforces capability gate, never leaks plaintext credentials, and blocks fillPassword on domain mismatch', async () => {
    const dataBase = makeTempDir()
    const creds = createMockCredentials()

    // Missing secret.read capability -> fail-closed CapabilityDeniedError
    await expect(
      executeExtensionJsTool({
        manifest: MANIFEST,
        enabled: true,
        config: {},
        entryPath: ENTRY_PATH,
        toolName: 'job_credentials_list',
        input: {},
        grantedCapabilities: ['filesystem.read', 'filesystem.write'],
        extensionDataBaseDir: dataBase,
        hostBridgeDeps: { credentialsProvider: creds }
      })
    ).rejects.toThrow(CapabilityDeniedError)

    // With secret.read -> returns sanitized metadata, zero plaintext password/token
    const res = await executeExtensionJsTool({
      manifest: MANIFEST,
      enabled: true,
      config: {},
      entryPath: ENTRY_PATH,
      toolName: 'job_credentials_list',
      input: {},
      extensionDataBaseDir: dataBase,
      hostBridgeDeps: { credentialsProvider: creds }
    })
    const serialized = JSON.stringify(res)
    expect(serialized).not.toContain('SUPER_SECRET_PASSWORD_123')
    expect(serialized).not.toContain('SECRET_TOKEN_XYZ')
    expect(serialized).not.toContain('XIAOMI_PLAIN_PASSWORD')
    expect((res.data as { credentials: Array<{ id: string }> }).credentials).toHaveLength(2)

    // Domain mismatch rejected by host bridge
    const hostBridge = createExtensionHostBridge({
      grantedCapabilities: ['secret.read'],
      credentialsProvider: creds
    })
    const mismatch = await hostBridge.credentials.fillPassword({
      credentialId: 'cred_xiaomi',
      targetDomain: 'evil-phishing.com'
    })
    expect(mismatch).toEqual({ ok: false, reason: 'domain_mismatch' })
    expect(creds.injectPasswordIntoPage).not.toHaveBeenCalled()

    // Exact domain match succeeds
    const matched = await hostBridge.credentials.fillPassword({
      credentialId: 'cred_boss_main',
      targetDomain: 'www.zhipin.com'
    })
    expect(matched).toEqual({ ok: true })
    expect(creds.injectPasswordIntoPage).toHaveBeenCalledTimes(1)
  })

  // 3. 双执行器路由
  it('3. routes BOSS to freefall and Moka/career portal to builtin-browser via siteExecutors and defaultExecutor', async () => {
    const dataBase = makeTempDir()
    const browserExec = createMockExecutor()
    const freefallExec = createMockExecutor()
    const runTool = (toolName: string, input: Record<string, unknown> = {}) =>
      executeExtensionJsTool({
        manifest: MANIFEST,
        enabled: true,
        config: {},
        entryPath: ENTRY_PATH,
        toolName,
        input,
        extensionDataBaseDir: dataBase,
        hostBridgeDeps: { browserExecutor: browserExec, freefallExecutor: freefallExec }
      })

    await runTool('job_config_update', {
      execution: {
        defaultExecutor: 'builtin-browser',
        siteExecutors: { 'boss-zhipin': 'freefall' },
        submitMode: 'auto_submit'
      }
    })

    await runTool('job_queue_enqueue', {
      jobs: [
        {
          company: '字节跳动',
          title: 'AI 应用工程师',
          url: 'https://www.zhipin.com/job_detail/1001.html',
          matchScore: 92
        },
        {
          company: '月之暗面',
          title: 'Agent 研发工程师',
          url: 'https://app.mokahr.com/apply/moonshot/123',
          matchScore: 90
        }
      ]
    })

    const runRes = await runTool('job_run_start', { limit: 10 })
    const results = (runRes.data as { results: Array<{ executor: string; status: string }> })
      .results
    expect(results).toHaveLength(2)
    expect(results[0].executor).toBe('freefall')
    expect(results[1].executor).toBe('builtin-browser')
    expect(freefallExec.openUrl).toHaveBeenCalledTimes(1)
    expect(browserExec.openUrl).toHaveBeenCalledTimes(1)
  })

  // 4. 去重、黑名单与风控熔断
  it('4. enforces cross-channel dedup, company blacklist, daily caps, and consecutive failure circuit breaker', async () => {
    const dataBase = makeTempDir()
    let shouldFail = false
    const browserExec = createMockExecutor({
      click: vi.fn(async () => {
        if (shouldFail) throw new Error('network_timeout')
        return { ok: true }
      })
    })
    const runTool = (toolName: string, input: Record<string, unknown> = {}) =>
      executeExtensionJsTool({
        manifest: MANIFEST,
        enabled: true,
        config: {},
        entryPath: ENTRY_PATH,
        toolName,
        input,
        extensionDataBaseDir: dataBase,
        hostBridgeDeps: { browserExecutor: browserExec, freefallExecutor: browserExec }
      })

    await runTool('job_config_update', {
      preferences: { companyBlacklist: ['某外包公司'], minMatchScore: 70 },
      execution: { submitMode: 'auto_submit', requirePreflight: false },
      riskControl: { dailyTotalCap: 2, perSiteDailyCap: 1, maxConsecutiveFailures: 2 }
    })

    const enq = await runTool('job_queue_enqueue', {
      jobs: [
        { company: '小米', title: 'AI 工程师', url: 'https://hr.xiaomi.com/job/1', matchScore: 90 },
        // Cross-channel duplicate (same company + title, different URL)
        {
          company: '小米',
          title: 'AI 工程师',
          url: 'https://www.lagou.com/jobs/999.html',
          matchScore: 90
        },
        // Blacklisted company
        {
          company: '某外包公司科技',
          title: 'AI 工程师',
          url: 'https://www.lagou.com/jobs/888.html',
          matchScore: 95
        },
        // Second job on same generic-career-portal to test perSiteDailyCap = 1
        {
          company: '腾讯',
          title: '大模型工程师',
          url: 'https://careers.tencent.com/job/2',
          matchScore: 88
        }
      ]
    })
    const enqData = enq.data as { enqueuedCount: number; skippedCount: number }
    expect(enqData.enqueuedCount).toBe(2)
    expect(enqData.skippedCount).toBe(2)

    // Run 1st batch: 1st job succeeds, 2nd job blocked by perSiteDailyCap = 1
    const run1 = await runTool('job_run_start', { limit: 10 })
    const run1Data = run1.data as {
      blockedReason: string | null
      results: Array<{ status: string; blocked?: boolean }>
    }
    expect(run1Data.blockedReason).toBe('per_site_daily_cap_reached')
    expect(run1Data.results[0].status).toBe('submitted')
    expect(run1Data.results[1].blocked).toBe(true)

    // Raise caps and trigger 2 consecutive failures -> circuit breaker opens
    await runTool('job_config_update', {
      riskControl: { dailyTotalCap: 10, perSiteDailyCap: 10, maxConsecutiveFailures: 2 }
    })
    await runTool('job_queue_enqueue', {
      jobs: [
        { company: '公司A', title: '职位A', url: 'https://jobs.feishu.cn/a', matchScore: 85 },
        { company: '公司B', title: '职位B', url: 'https://jobs.feishu.cn/b', matchScore: 85 }
      ]
    })
    shouldFail = true
    const run2 = await runTool('job_run_start', { limit: 10 })
    const run2Data = run2.data as {
      blockedReason: string | null
      circuitBreaker: { tripped: boolean }
    }
    expect(run2Data.circuitBreaker.tripped).toBe(true)
    expect(run2Data.blockedReason).toBe('circuit_breaker_open')
  })

  // 5. Playbook Preflight 与自愈刷新
  it('5. marks needs_refresh on missing anchors, proposes patch, applies upgrade with history, and rolls back cleanly', async () => {
    const dataBase = makeTempDir()
    const browserExec = createMockExecutor({
      probeAnchors: vi.fn(async ({ url }) => ({
        ok: false,
        url,
        loggedIn: true,
        loginRequired: false,
        matchedAnchors: { applyButton: null },
        missingAnchors: ['applyButton']
      }))
    })
    const runTool = (toolName: string, input: Record<string, unknown> = {}) =>
      executeExtensionJsTool({
        manifest: MANIFEST,
        enabled: true,
        config: {},
        entryPath: ENTRY_PATH,
        toolName,
        input,
        extensionDataBaseDir: dataBase,
        hostBridgeDeps: { browserExecutor: browserExec }
      })

    const preflight = await runTool('job_playbook_preflight', { playbookId: 'ats-moka' })
    expect((preflight.data as { preflight: { status: string } }).preflight.status).toBe(
      'needs_refresh'
    )

    const proposed = await runTool('job_playbook_refresh', {
      action: 'propose',
      playbookId: 'ats-moka'
    })
    const propData = proposed.data as { patch: Record<string, unknown>; proposedVersion: string }
    expect(propData.proposedVersion).toBe('1.0.1')

    const applied = await runTool('job_playbook_refresh', {
      action: 'apply',
      playbookId: 'ats-moka',
      patch: propData.patch
    })
    const appliedPb = (
      applied.data as {
        playbook: { version: string; anchors: { applyButton: string[] }; history: unknown[] }
      }
    ).playbook
    expect(appliedPb.version).toBe('1.0.1')
    expect(appliedPb.anchors.applyButton).toEqual(['button.new-apply-btn'])
    expect(appliedPb.history).toHaveLength(1)

    const rolledBack = await runTool('job_playbook_refresh', {
      action: 'rollback',
      playbookId: 'ats-moka'
    })
    const restoredPb = (
      rolledBack.data as { playbook: { version: string; anchors: { applyButton: string[] } } }
    ).playbook
    expect(restoredPb.version).toBe('1.0.0')
    expect(restoredPb.anchors.applyButton).toContain("button:has-text('投递简历')")
  })

  // 6. ATS 指纹识别与官网投递
  it('6. detects Moka/Beisen/Workday/Feishu/generic-career-portal and uploads resume from private resumes/ dir', async () => {
    const dataBase = makeTempDir()
    const browserExec = createMockExecutor()
    const runTool = (toolName: string, input: Record<string, unknown> = {}) =>
      executeExtensionJsTool({
        manifest: MANIFEST,
        enabled: true,
        config: {},
        entryPath: ENTRY_PATH,
        toolName,
        input,
        extensionDataBaseDir: dataBase,
        hostBridgeDeps: { browserExecutor: browserExec }
      })

    await runTool('job_resume_manage', {
      action: 'upload',
      label: 'AI应用开发',
      fileName: 'ai-resume.pdf',
      base64Content: Buffer.from('%PDF-1.4 resume').toString('base64'),
      setAsDefault: true,
      profile: { name: '张三', email: 'zhangsan@example.com' }
    })

    await runTool('job_config_update', {
      execution: { submitMode: 'auto_submit', requirePreflight: false }
    })

    const enq = await runTool('job_queue_enqueue', {
      jobs: [
        { company: 'A', title: 'AI', url: 'https://app.mokahr.com/apply/a/1', matchScore: 90 },
        { company: 'B', title: 'AI', url: 'https://company.zhiye.com/job/2', matchScore: 90 },
        {
          company: 'C',
          title: 'AI',
          url: 'https://corp.myworkdayjobs.com/en-US/job/3',
          matchScore: 90
        },
        { company: 'D', title: 'AI', url: 'https://jobs.feishu.cn/hire/4', matchScore: 90 },
        { company: '小米', title: 'AI', url: 'https://hr.xiaomi.com/job/5', matchScore: 90 }
      ]
    })
    const enqueued = (enq.data as { enqueued: Array<{ playbookId: string }> }).enqueued
    expect(enqueued.map((j) => j.playbookId)).toEqual([
      'ats-moka',
      'ats-beisen',
      'ats-workday',
      'ats-feishu',
      'generic-career-portal'
    ])

    const runRes = await runTool('job_run_start', { limit: 1 })
    const uploadedPath = (runRes.data as { results: Array<{ uploadedFilePath: string }> })
      .results[0].uploadedFilePath
    expect(uploadedPath).toContain(path.join('ola-job-apply', 'resumes'))
    expect(fs.existsSync(uploadedPath)).toBe(true)
  })

  // 7. 人工接管状态机
  it('7. pauses for human on interception with notification and resumes to submitted', async () => {
    const dataBase = makeTempDir()
    const notifications: HostNotifyParams[] = []
    const browserExec = createMockExecutor({
      detectInterception: vi.fn(async () => ({
        detected: true,
        kind: 'custom_question' as const,
        questionPrompt: '请简述你在 Agent 领域的代表项目'
      }))
    })
    const runTool = (toolName: string, input: Record<string, unknown> = {}) =>
      executeExtensionJsTool({
        manifest: MANIFEST,
        enabled: true,
        config: {},
        entryPath: ENTRY_PATH,
        toolName,
        input,
        extensionDataBaseDir: dataBase,
        hostBridgeDeps: {
          browserExecutor: browserExec,
          notifier: async (n) => {
            notifications.push(n)
            return { delivered: true }
          }
        }
      })

    await runTool('job_config_update', {
      execution: { submitMode: 'auto_submit', requirePreflight: false }
    })

    const enq = await runTool('job_queue_enqueue', {
      jobs: [
        {
          company: '腾讯',
          title: 'Agent 架构师',
          url: 'https://careers.tencent.com/job/99',
          matchScore: 95
        }
      ]
    })
    const jobId = (enq.data as { enqueued: Array<{ id: string }> }).enqueued[0].id

    const runRes = await runTool('job_run_start', { jobIds: [jobId] })
    const first = (runRes.data as { results: Array<{ status: string; pauseReason: string }> })
      .results[0]
    expect(first.status).toBe('paused_for_human')
    expect(first.pauseReason).toBe('custom_question')
    expect(notifications).toHaveLength(1)

    const resumeRes = await runTool('job_run_resume', {
      jobId,
      customAnswer: '主导了多 Agent 编排引擎与自动化工作流平台建设。'
    })
    expect((resumeRes.data as { job: { status: string } }).job.status).toBe('submitted')
  })

  // 8. 报表统计与导出
  it('8. computes accurate funnel, channel stats, failure grouping, and CSV export', async () => {
    const dataBase = makeTempDir()
    const browserExec = createMockExecutor()
    const runTool = (toolName: string, input: Record<string, unknown> = {}) =>
      executeExtensionJsTool({
        manifest: MANIFEST,
        enabled: true,
        config: {},
        entryPath: ENTRY_PATH,
        toolName,
        input,
        extensionDataBaseDir: dataBase,
        hostBridgeDeps: { browserExecutor: browserExec }
      })

    await runTool('job_config_update', {
      execution: { submitMode: 'auto_submit', requirePreflight: false }
    })

    const enq = await runTool('job_queue_enqueue', {
      jobs: [
        {
          company: '小米',
          title: 'AI 工程师',
          url: 'https://hr.xiaomi.com/job/10',
          matchScore: 90
        },
        {
          company: '月之暗面',
          title: 'Agent 工程师',
          url: 'https://app.mokahr.com/apply/moonshot/20',
          matchScore: 92
        }
      ]
    })
    const ids = (enq.data as { enqueued: Array<{ id: string }> }).enqueued.map((j) => j.id)

    await runTool('job_run_start', { jobIds: [ids[0]] })
    await runTool('job_ledger_update', { jobId: ids[0], status: 'interview', note: '已约一面' })
    await runTool('job_ledger_update', { jobId: ids[1], status: 'failed', note: '超时' })

    const report = await runTool('job_report_summary', { exportCsv: true })
    const data = report.data as {
      funnel: { total: number; interview: number; failed: number }
      submittedTotal: number
      csvRelPath: string
      csvContent: string
      channels: Array<{ channel: string; interview: number }>
    }

    expect(data.funnel.total).toBe(2)
    expect(data.funnel.interview).toBe(1)
    expect(data.funnel.failed).toBe(1)
    expect(data.submittedTotal).toBe(1)
    expect(data.csvRelPath).toBe('exports/job-apply-report.csv')
    expect(data.csvContent).toContain('小米')
    expect(data.csvContent).toContain('月之暗面')
    expect(data.csvContent).toContain('interview')
  })
})
