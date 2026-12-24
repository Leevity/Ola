import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  MOBILE_ROUTER_TOOLS,
  ROUTER_COMPATIBLE_VERSIONS,
  ROUTER_CONTRACT_VERSION,
  ROUTER_TOOLS,
  isCompatibleRouterContractVersion
} from '../../src/shared/local-llm/router-contract'
import {
  DEFAULT_ACCOUNT_ASSISTANT_PROFILE,
  mergeAccountAssistantProfiles
} from '../../src/shared/assistant/account-assistant-profile'
import { AccountAssistantStore } from '../../src/main/assistant/account-assistant-store'
import {
  SYSTEM_BUTLER_PROMPT,
  resolveSystemButlerPrompt
} from '../../src/shared/local-llm/system-butler'
import { resolveEntrySessionTarget } from '../../src/shared/assistant/entry-routing'
import { EntrySessionRouter } from '../../src/main/channels/entry-session-router'
import {
  ZIWEI_BIRTH_PROFILE_RECORD_ID,
  syncZiweiBirthProfileChange
} from '../../src/main/ipc/ziwei-handlers'

describe('Phase 3 Unification (WP-3.3 / WP-3.1 / WP-3.2 / WP-3.4)', () => {
  it('WP-3.3: router contract v5 is compatible with v5/v4/v3 and exports desktop + mobile toolsets', () => {
    expect(ROUTER_CONTRACT_VERSION).toBe('v5')
    expect(ROUTER_COMPATIBLE_VERSIONS).toEqual(['v5', 'v4', 'v3'])
    expect(isCompatibleRouterContractVersion('v5')).toBe(true)
    expect(isCompatibleRouterContractVersion('v4')).toBe(true)
    expect(isCompatibleRouterContractVersion('v3')).toBe(true)
    expect(isCompatibleRouterContractVersion('v2')).toBe(false)
    expect(ROUTER_TOOLS.length).toBe(51)
    expect(MOBILE_ROUTER_TOOLS.length).toBeGreaterThan(15)
  })

  it('WP-3.1: account assistant store persists locally, merges field-level LWW, and preserves butler default', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ola-assistant-'))
    const syncSink = vi.fn()
    const store = new AccountAssistantStore({
      filePath: path.join(tmpDir, 'assistant.json'),
      deviceId: 'mac-1',
      syncSink
    })

    expect(store.load().personaPrompt).toBe(SYSTEM_BUTLER_PROMPT)
    expect(resolveSystemButlerPrompt(null)).toBe(SYSTEM_BUTLER_PROMPT)

    const saved = await store.save({ name: 'Jarvis', tone: 'concise' })
    expect(saved.name).toBe('Jarvis')
    expect(syncSink).toHaveBeenCalledTimes(1)
    expect(resolveSystemButlerPrompt({ personaPrompt: 'Custom Persona' })).toBe('Custom Persona')

    const merged = mergeAccountAssistantProfiles(
      {
        ...DEFAULT_ACCOUNT_ASSISTANT_PROFILE,
        name: 'LocalName',
        tone: 'concise',
        updatedAt: 100,
        fieldTimestamps: { name: 200, tone: 100 }
      },
      {
        ...DEFAULT_ACCOUNT_ASSISTANT_PROFILE,
        name: 'RemoteOldName',
        tone: 'detailed',
        updatedAt: 150,
        fieldTimestamps: { name: 150, tone: 250 }
      }
    )
    expect(merged.name).toBe('LocalName')
    expect(merged.tone).toBe('detailed')
  })

  it('WP-3.2: entry session router defaults to separate, protects group chats, and merges DM when enabled', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ola-entry-routing-'))
    const router = new EntrySessionRouter(path.join(tmpDir, 'routing.json'))

    // Default: separate
    expect(
      router.resolve({ pluginId: 'tg-1', chatId: 'dm-1', chatType: 'private', workspaceId: 'ws-1' })
        .mode
    ).toBe('separate')

    router.setDefaultMainSessionId('main-session-1')
    router.setChannelRule({
      pluginId: 'tg-1',
      mergeIntoMainSession: true,
      allowGroupMerge: false
    })

    // DM merges into main session
    const dmDecision = router.resolve({
      pluginId: 'tg-1',
      chatId: 'dm-1',
      chatType: 'private',
      workspaceId: 'ws-1'
    })
    expect(dmDecision.mode).toBe('merge_main')
    expect(dmDecision.targetSessionId).toBe('main-session-1')

    // Group chat remains separate unless explicitly enabled
    const groupDecision = router.resolve({
      pluginId: 'tg-1',
      chatId: 'grp-1',
      chatType: 'group',
      workspaceId: 'ws-1'
    })
    expect(groupDecision.mode).toBe('separate')

    // Pure function check
    expect(
      resolveEntrySessionTarget(
        {
          defaultMainSessionId: 'main-1',
          rules: { 'tg-1': { pluginId: 'tg-1', mergeIntoMainSession: true, allowGroupMerge: true } }
        },
        { pluginId: 'tg-1', chatId: 'grp-1', chatType: 'group', workspaceId: 'ws-1' }
      ).targetSessionId
    ).toBe('main-1')
  })

  it('WP-3.4: Ziwei birth profile syncs when enabled and tombstones cloud record when disabled', async () => {
    const upsertBirthProfile = vi.fn()
    const deleteBirthProfile = vi.fn()
    const adapter = { upsertBirthProfile, deleteBirthProfile }

    const resOn = await syncZiweiBirthProfileChange({
      syncToAccount: true,
      profile: { birthDate: '1990-01-01', birthTime: '08:00' },
      adapter
    })
    expect(resOn).toBe('synced')
    expect(upsertBirthProfile).toHaveBeenCalledWith(ZIWEI_BIRTH_PROFILE_RECORD_ID, {
      birthDate: '1990-01-01',
      birthTime: '08:00'
    })

    const resOff = await syncZiweiBirthProfileChange({
      syncToAccount: false,
      profile: { birthDate: '1990-01-01', birthTime: '08:00' },
      adapter
    })
    expect(resOff).toBe('deleted_cloud')
    expect(deleteBirthProfile).toHaveBeenCalledWith(ZIWEI_BIRTH_PROFILE_RECORD_ID)
  })
})
