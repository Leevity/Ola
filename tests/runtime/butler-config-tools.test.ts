import { describe, expect, it } from 'vitest'
import { IPC, isKnownIpcTransportChannel } from '../../src/shared/ipc/contract'
import { ButlerActionConfirmStore } from '../../src/main/local-llm/butler-action-confirm-store'
import { executeButlerLocalTool } from '../../src/main/local-llm/butler-local-tools'

describe('WP-BL-5: System Butler config tools, secret redaction, and write-confirmation closed loop', () => {
  it('registers confirm, reject, and list-skills IPC channels in the known IPC allowlist', () => {
    expect(isKnownIpcTransportChannel(IPC.LOCAL_LLM_CONFIRM_ACTION)).toBe(true)
    expect(isKnownIpcTransportChannel(IPC.LOCAL_LLM_REJECT_ACTION)).toBe(true)
    expect(isKnownIpcTransportChannel(IPC.LOCAL_LLM_LIST_SKILLS)).toBe(true)
  })

  it('provider_list and provider_diagnose never leak plaintext API keys', async () => {
    const secretKey = 'sk-proj-ULTRA_SECRET_KEY_DO_NOT_LEAK_998877'
    const deps = {
      getProvidersSnapshot: () => ({
        providers: [
          {
            id: 'openai-main',
            name: 'OpenAI Primary',
            type: 'openai-chat',
            baseUrl: 'https://api.openai.com/v1?api_key=should_not_appear',
            enabled: true,
            apiKey: secretKey,
            models: [{ id: 'gpt-4o', name: 'GPT-4o', enabled: true }]
          }
        ],
        activeProviderId: 'openai-main',
        activeModelId: 'gpt-4o'
      })
    }

    const listRes = await executeButlerLocalTool('provider_list', {}, '/tmp', deps)
    expect(listRes.handled).toBe(true)
    expect(listRes.text).toContain('OpenAI Primary')
    expect(listRes.text).not.toContain(secretKey)
    expect(listRes.text).not.toContain('should_not_appear')

    const diagRes = await executeButlerLocalTool('provider_diagnose', {}, '/tmp', deps)
    expect(diagRes.handled).toBe(true)
    expect(diagRes.text).toContain('已配置(已脱敏)')
    expect(diagRes.text).not.toContain(secretKey)
    expect(diagRes.text).not.toContain('should_not_appear')
  })

  it('provider_list prioritizes enabled/configured providers and folds disabled unconfigured presets', async () => {
    const deps = {
      getProvidersSnapshot: () => ({
        providers: [
          {
            id: 'p1',
            name: 'OpenAI',
            type: 'openai-chat',
            baseUrl: 'https://api.openai.com/v1',
            enabled: false,
            models: [{ id: 'gpt-5', name: 'gpt-5', enabled: true }]
          },
          {
            id: 'p2',
            name: 'Anthropic',
            type: 'anthropic',
            baseUrl: 'https://api.anthropic.com',
            enabled: false,
            models: [{ id: 'claude-5', name: 'claude-5', enabled: true }]
          },
          {
            id: 'p3',
            name: 'Gemini',
            type: 'openai-chat',
            baseUrl: 'https://generativelanguage.googleapis.com',
            enabled: false,
            models: [{ id: 'gemini-3', name: 'gemini-3', enabled: true }]
          },
          {
            id: 'p4',
            name: 'DeepSeek',
            type: 'openai-chat',
            baseUrl: 'https://api.deepseek.com/v1',
            enabled: false,
            models: [{ id: 'deepseek-v4', name: 'deepseek-v4', enabled: true }]
          },
          {
            id: 'tokens',
            name: 'tokens',
            type: 'openai-chat',
            baseUrl: 'https://gz3.example.test/v1',
            enabled: true,
            apiKey: 'sk-test-token',
            models: [{ id: 'deepseek-v4.1-flash', name: 'deepseek-v4.1-flash', enabled: true }]
          }
        ],
        activeProviderId: 'tokens',
        activeModelId: 'deepseek-v4.1-flash'
      })
    }

    const listRes = await executeButlerLocalTool('provider_list', {}, '/tmp', deps)
    expect(listRes.handled).toBe(true)
    expect(listRes.text).toContain('tokens')
    expect(listRes.text).toContain('deepseek-v4.1-flash')
    expect(listRes.text).toContain('其余 4 个预置服务商当前均为停用且未配置凭据')
    expect(listRes.text).not.toContain('OpenAI')
  })

  it('settings_update blocks non-whitelisted keys, stages pendingAction without writing, applies on confirmAction, and rejects replay', async () => {
    const confirmStore = new ButlerActionConfirmStore()
    const settingsState: Record<string, unknown> = {
      theme: 'light',
      language: 'zh',
      secretToken: 'top-secret-123'
    }
    const deps = {
      confirmStore,
      readSettings: () => ({ ...settingsState }),
      mergeSettings: async (patch: Record<string, unknown>) => {
        Object.assign(settingsState, patch)
      }
    }

    // 1. settings_get ignores non-whitelisted sensitive key
    const getRes = await executeButlerLocalTool(
      'settings_get',
      { keys: ['theme', 'secretToken'] },
      '/tmp',
      deps
    )
    expect(getRes.text).toContain('(theme): light')
    expect(getRes.text).not.toContain('top-secret-123')

    // 2. settings_update blocks sensitive key
    const blockedRes = await executeButlerLocalTool(
      'settings_update',
      { key: 'secretToken', value: 'hacked' },
      '/tmp',
      deps
    )
    expect(blockedRes.pendingAction).toBeUndefined()
    expect(blockedRes.text).toContain('安全拦截')
    expect(settingsState.secretToken).toBe('top-secret-123')

    // 3. settings_update on whitelisted key stages pendingAction WITHOUT writing yet
    const stageRes = await executeButlerLocalTool(
      'settings_update',
      { key: 'theme', value: 'dark' },
      '/tmp',
      deps
    )
    expect(stageRes.handled).toBe(true)
    expect(stageRes.pendingAction).toBeDefined()
    expect(settingsState.theme).toBe('light') // Must NOT be written before confirmation!

    const actionId = stageRes.pendingAction!.actionId

    // 4. Confirming applies the change
    const confirmRes = await confirmStore.confirmAction(actionId)
    expect(confirmRes.ok).toBe(true)
    expect(settingsState.theme).toBe('dark')

    // 5. Replaying the same actionId is rejected
    settingsState.theme = 'light'
    const replayRes = await confirmStore.confirmAction(actionId)
    expect(replayRes.ok).toBe(false)
    expect(replayRes.error).toBe('action_not_found_or_consumed')
    expect(settingsState.theme).toBe('light')
  })

  it('mcp_toggle, sync_toggle, and cron_toggle require confirmation and support rejection without mutating', async () => {
    const confirmStore = new ButlerActionConfirmStore()
    const mcpServers = [{ id: 'mcp-1', name: 'filesystem', transport: 'stdio', enabled: true }]
    let syncEnabled = false
    const cronJobs = [{ id: 'job-1', name: '每日简报', enabled: true, schedule: '0 18 * * *' }]

    const deps = {
      confirmStore,
      listMcpServers: async () => mcpServers.map((s) => ({ ...s })),
      updateMcpServer: async (id: string, patch: { enabled?: boolean }) => {
        const target = mcpServers.find((s) => s.id === id)
        if (!target) return { success: false, error: 'not found' }
        if (typeof patch.enabled === 'boolean') target.enabled = patch.enabled
        return { success: true }
      },
      readSyncStatus: async () => ({
        enabled: syncEnabled,
        provider: 'account-e2ee',
        lastSyncAt: null,
        meshOnlineCount: 2
      }),
      toggleSync: async (enabled: boolean) => {
        syncEnabled = enabled
      },
      listCronJobs: async () => cronJobs.map((j) => ({ ...j })),
      toggleCronJob: async (jobId: string, enabled: boolean) => {
        const target = cronJobs.find((j) => j.id === jobId)
        if (!target) return false
        target.enabled = enabled
        return true
      }
    }

    // MCP toggle: reject first -> no mutation; stage again & confirm -> mutated
    const mcpStage1 = await executeButlerLocalTool(
      'mcp_toggle',
      { serverName: 'filesystem', enabled: false },
      '/tmp',
      deps
    )
    expect(mcpStage1.pendingAction).toBeDefined()
    expect(mcpServers[0].enabled).toBe(true)
    const rejectRes = confirmStore.rejectAction(mcpStage1.pendingAction!.actionId)
    expect(rejectRes.ok).toBe(true)
    expect(mcpServers[0].enabled).toBe(true)

    const mcpStage2 = await executeButlerLocalTool(
      'mcp_toggle',
      { serverName: 'filesystem', enabled: false },
      '/tmp',
      deps
    )
    const mcpConfirm = await confirmStore.confirmAction(mcpStage2.pendingAction!.actionId)
    expect(mcpConfirm.ok).toBe(true)
    expect(mcpServers[0].enabled).toBe(false)

    // Sync toggle
    const syncStage = await executeButlerLocalTool('sync_toggle', { enabled: true }, '/tmp', deps)
    expect(syncEnabled).toBe(false)
    expect((await confirmStore.confirmAction(syncStage.pendingAction!.actionId)).ok).toBe(true)
    expect(syncEnabled).toBe(true)

    // Cron toggle
    const cronStage = await executeButlerLocalTool(
      'cron_toggle',
      { jobName: '每日简报', enabled: false },
      '/tmp',
      deps
    )
    expect(cronJobs[0].enabled).toBe(true)
    expect((await confirmStore.confirmAction(cronStage.pendingAction!.actionId)).ok).toBe(true)
    expect(cronJobs[0].enabled).toBe(false)
  })

  it('rejects expired pending actions without executing them', async () => {
    const shortTtlStore = new ButlerActionConfirmStore({ ttlMs: 10 })
    let executed = false
    const action = shortTtlStore.createPendingAction(
      {
        toolName: 'settings_update',
        title: 'Test TTL',
        summary: 'Test',
        beforeSummary: 'a',
        afterSummary: 'b',
        args: {}
      },
      async () => {
        executed = true
        return { ok: true, text: 'done' }
      }
    )

    await new Promise((r) => setTimeout(r, 25))
    const res = await shortTtlStore.confirmAction(action.actionId)
    expect(res.ok).toBe(false)
    expect(res.error).toBe('action_expired')
    expect(executed).toBe(false)
  })
})
