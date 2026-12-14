import { beforeEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  values: new Map<string, string>(),
  bundles: new Map<string, string>(),
  writes: [] as Array<{ providerId: string; value: string }>
}))

vi.mock('../../src/main/providers/provider-secret-store', () => ({
  getProviderSecretStore: () => ({
    get: async (providerId: string) => state.values.get(providerId) ?? '',
    getAuthBundle: async (providerId: string) => state.bundles.get(providerId) ?? '',
    set: async (providerId: string, value: string) => {
      state.values.set(providerId, value)
      state.writes.push({ providerId, value })
      return { configured: true, suffix: value.slice(-4) }
    }
  })
}))

import {
  hydrateProviderMainMirror,
  listMainProviderModels,
  resolveMainProviderRuntimeAuth,
  resolveMainProviderRuntimeHeaders,
  resolveMainProviderSecret
} from '../../src/main/providers/provider-main-store'

beforeEach(() => {
  state.values.clear()
  state.bundles.clear()
  state.writes = []
  hydrateProviderMainMirror({
    'ola-providers': {
      providers: [
        {
          id: 'provider-a',
          name: 'Provider A',
          type: 'openai-chat',
          baseUrl: 'http://127.0.0.1',
          enabled: true,
          apiKey: 'legacy-secret',
          models: [{ id: 'model-a', enabled: true, type: 'openai-chat' }]
        }
      ]
    }
  })
})

it('migrates a legacy provider secret once and resolves only the encrypted copy', async () => {
  await expect(resolveMainProviderSecret('provider-a', 'legacy-secret')).resolves.toBe(
    'legacy-secret'
  )
  expect(state.writes).toEqual([{ providerId: 'provider-a', value: 'legacy-secret' }])

  await expect(resolveMainProviderSecret('provider-a', 'different-secret')).resolves.toBe(
    'legacy-secret'
  )
  expect(state.writes).toHaveLength(1)
})

it('uses the migrated Main secret gate when listing usable provider models', async () => {
  await expect(listMainProviderModels('openai-chat')).resolves.toEqual([
    { providerId: 'provider-a', providerName: 'Provider A', modelId: 'model-a' }
  ])
  expect(state.writes).toEqual([{ providerId: 'provider-a', value: 'legacy-secret' }])
})

it('resolves OAuth bearer tokens, accountId, and safe custom headers for Main runtime requests', async () => {
  state.bundles.set(
    'codex-id',
    JSON.stringify({
      oauth: { accessToken: 'codex-token', accountId: 'acct-9' }
    })
  )
  state.bundles.set(
    'copilot-id',
    JSON.stringify({
      oauth: {
        accessToken: 'gh-token',
        copilotAccessToken: 'copilot-session-token',
        copilotApiUrl: 'https://api.individual.githubcopilot.com'
      }
    })
  )

  const codexAuth = await resolveMainProviderRuntimeAuth({
    id: 'codex-id',
    name: 'Codex (OAuth)',
    type: 'openai-responses',
    builtinId: 'codex-oauth',
    authMode: 'oauth',
    baseUrl: 'https://chatgpt.com/backend-api/codex',
    enabled: true,
    models: [{ id: 'gpt-5.4' }]
  })
  expect(codexAuth).toEqual({ bearerToken: 'codex-token', accountId: 'acct-9' })

  const copilotAuth = await resolveMainProviderRuntimeAuth({
    id: 'copilot-id',
    name: 'GitHub Copilot (OAuth)',
    type: 'openai-chat',
    builtinId: 'copilot-oauth',
    authMode: 'oauth',
    baseUrl: 'https://api.githubcopilot.com',
    enabled: true,
    models: [{ id: 'gpt-5-mini' }]
  })
  expect(copilotAuth).toEqual({
    bearerToken: 'copilot-session-token',
    copilotApiUrl: 'https://api.individual.githubcopilot.com'
  })

  const headers = resolveMainProviderRuntimeHeaders(
    {
      id: 'codex-id',
      name: 'Codex (OAuth)',
      type: 'openai-responses',
      baseUrl: 'https://chatgpt.com/backend-api/codex',
      enabled: true,
      userAgent: 'codex_cli_rs/0.76.0',
      requestOverrides: {
        headers: {
          'openai-beta': 'responses=experimental',
          Authorization: 'Bearer should-be-stripped',
          session_id: '{{sessionId}}'
        }
      },
      models: [{ id: 'gpt-5.4' }]
    },
    {
      id: 'gpt-5.4',
      requestOverrides: {
        headers: {
          'x-model-tag': 'v1'
        }
      }
    },
    { accountId: codexAuth.accountId }
  )
  expect(headers).toEqual({
    'User-Agent': 'codex_cli_rs/0.76.0',
    'openai-beta': 'responses=experimental',
    session_id: '{{sessionId}}',
    'x-model-tag': 'v1',
    'Chatgpt-Account-Id': 'acct-9'
  })
})
