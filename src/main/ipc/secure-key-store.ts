import { registerMessagePackHandler } from './messagepack-handler'
import { ConfigStore, type ConfigMutationResult } from '../config/config-store'
import {
  getProviderMainMirrorSnapshot,
  hydrateProviderMainMirror,
  updateProviderMainMirror
} from '../providers/provider-main-store'
import { getProviderSecretStore } from '../providers/provider-secret-store'
import {
  hydrateProviderCredentials,
  splitProviderCredentials,
  type StoredProviderCredentials
} from '../providers/provider-auth-persistence'
import { PROVIDER_STORE_KEY, type PersistedProviderState } from '../../shared/provider-contract'
import { decodePersistedStoreState } from './settings-handlers'

const configStore = new ConfigStore()
let providerMutationTail: Promise<void> = Promise.resolve()
let providerVaultReadError: string | null = null

function serializeProviderMutation<T>(operation: () => Promise<T>): Promise<T> {
  const result = providerMutationTail.then(operation)
  providerMutationTail = result.then(
    () => undefined,
    () => undefined
  )
  return result
}

function providerIds(raw: unknown): string[] {
  const decoded = decodePersistedStoreState<PersistedProviderState>(raw)
  if (!Array.isArray(decoded?.providers)) return []
  return decoded.providers.flatMap((provider) =>
    provider && typeof provider.id === 'string' && provider.id.trim() ? [provider.id] : []
  )
}

async function readAuthBundles(raw: unknown): Promise<Record<string, StoredProviderCredentials>> {
  const bundles: Record<string, StoredProviderCredentials> = Object.create(null)
  const store = getProviderSecretStore()
  for (const id of providerIds(raw)) {
    const saved = await store.getAuthBundle(id)
    if (!saved) continue
    try {
      const parsed: unknown = JSON.parse(saved)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        bundles[id] = parsed as StoredProviderCredentials
      }
    } catch {
      // An unreadable credential bundle must not be projected into a provider.
    }
  }
  return bundles
}

async function hydrateAndMigrateProviderState(raw: unknown): Promise<unknown> {
  const store = getProviderSecretStore()
  const split = splitProviderCredentials(raw)
  const legacyIds = Object.keys(split.credentials)
  if (legacyIds.length > 0 && store.isPersistent()) {
    try {
      for (const id of legacyIds) {
        await store.setAuthBundle(id, JSON.stringify(split.credentials[id]))
      }
      const result = await configStore.set(PROVIDER_STORE_KEY, split.publicState)
      if (result.success) raw = split.publicState
    } catch (error) {
      console.error('[ConfigStore] Provider credential migration failed:', error)
    }
  }
  const bundles = await readAuthBundles(raw)
  // A previous migration can leave stale `*Stored` markers when a provider
  // credential was already removed. Keep the provider metadata readable so the
  // settings page remains usable; a genuinely unavailable encrypted backend is
  // still handled by the read error below.
  return hydrateProviderCredentials(raw, bundles, { allowMissingCredentials: store.isPersistent() })
}

type AnyRecord = Record<string, unknown>

function asRecord(value: unknown): AnyRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as AnyRecord) : null
}

function providerRecords(raw: unknown): AnyRecord[] {
  const decoded = decodePersistedStoreState<PersistedProviderState>(raw)
  if (!Array.isArray(decoded?.providers)) return []
  return decoded.providers.flatMap((p) => {
    const rec = asRecord(p)
    return rec ? [rec] : []
  })
}

const CREDENTIAL_MARKERS = [
  ['apiKeyStored', 'apiKey'],
  ['oauthStored', 'oauth'],
  ['channelStored', 'channel']
] as const

/**
 * Provider metadata (~/.ola/config.json) is shared, but the encrypted vault lives under
 * Electron's userData, which differs between dev (Ola-dev) and installed (ola) builds.
 * When this process's vault has no bundle for a provider marked as having stored
 * credentials, the renderer only ever saw an empty key, so a save must not be read as
 * "the user deleted the credential": keep the persisted marker so the credential is
 * restored once the vault that owns it is available again.
 */
function preserveUnavailableCredentialMarkers(
  publicState: unknown,
  current: unknown,
  bundles: Record<string, StoredProviderCredentials>,
  incoming: unknown
): unknown {
  const root = asRecord(publicState)
  if (!root) return publicState
  const state = 'state' in root ? asRecord(root.state) : root
  if (!state || !Array.isArray(state.providers)) return publicState
  const currentById = new Map<string, AnyRecord>()
  for (const provider of providerRecords(current)) {
    if (typeof provider.id === 'string') currentById.set(provider.id, provider)
  }
  const incomingById = new Map<string, AnyRecord>()
  for (const provider of providerRecords(incoming)) {
    if (typeof provider.id === 'string') incomingById.set(provider.id, provider)
  }
  const providers = state.providers.map((item) => {
    const provider = asRecord(item)
    if (!provider || typeof provider.id !== 'string') return item
    const saved = currentById.get(provider.id)
    if (!saved) return item
    const bundle = bundles[provider.id]
    const sent = incomingById.get(provider.id)
    const next: AnyRecord = { ...provider }
    for (const [marker, field] of CREDENTIAL_MARKERS) {
      if (saved[marker] !== true || next[marker] === true) continue
      if (bundle?.[field]) continue
      // A non-empty value from the renderer is a newly entered credential; otherwise keep marker.
      const sentValue = sent?.[field]
      if (field === 'apiKey' ? typeof sentValue === 'string' && sentValue : asRecord(sentValue)) {
        continue
      }
      next[marker] = true
    }
    if (Array.isArray(saved.oauthAccounts) && Array.isArray(next.oauthAccounts)) {
      const savedAccounts = new Map<string, AnyRecord>()
      for (const account of saved.oauthAccounts) {
        const rec = asRecord(account)
        if (rec && typeof rec.id === 'string') savedAccounts.set(rec.id, rec)
      }
      next.oauthAccounts = next.oauthAccounts.map((account) => {
        const rec = asRecord(account)
        if (!rec || typeof rec.id !== 'string' || rec.oauthStored === true) return account
        const savedAccount = savedAccounts.get(rec.id)
        if (savedAccount?.oauthStored !== true) return account
        if (bundle?.accounts?.[rec.id]) return account
        return { ...rec, oauthStored: true }
      })
    }
    return next
  })
  const nextState = { ...state, providers }
  return root === state ? nextState : { ...root, state: nextState }
}

function hasStoredCredentialMarkers(raw: unknown): boolean {
  return providerRecords(raw).some(
    (provider) =>
      CREDENTIAL_MARKERS.some(([marker]) => provider[marker] === true) ||
      (Array.isArray(provider.oauthAccounts) &&
        provider.oauthAccounts.some((account) => asRecord(account)?.oauthStored === true))
  )
}

async function commitProviderState(
  raw: unknown,
  commit: (publicState: unknown) => Promise<ConfigMutationResult>
): Promise<ConfigMutationResult> {
  const store = getProviderSecretStore()
  const current = await configStore.get(PROVIDER_STORE_KEY)
  let currentBundles: Record<string, StoredProviderCredentials> = Object.create(null)
  if (current !== null && current !== undefined) {
    // The renderer can send an empty initial snapshot before hydration. Never
    // let it replace persisted providers when their vault cannot be opened.
    try {
      currentBundles = await readAuthBundles(current)
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
    try {
      hydrateProviderCredentials(current, currentBundles)
    } catch {
      // Stored markers whose bundles are absent from this vault (e.g. a dev build whose
      // userData vault differs from the one that saved the credentials). Metadata edits
      // stay allowed, but an empty snapshot must not wipe persisted providers.
      if (providerRecords(raw).length === 0 && providerRecords(current).length > 0) {
        return {
          success: false,
          error:
            'Refusing to replace persisted providers with an empty snapshot while their credentials are unavailable'
        }
      }
    }
  }
  const previous = await readAuthBundles(raw)
  // Missing bundles are tolerated here; credential markers are reconciled against the vault below.
  const hydrated = hydrateProviderCredentials(raw, previous, { allowMissingCredentials: true })
  const split = splitProviderCredentials(hydrated)
  const ids = providerIds(split.publicState)
  if (ids.some((id) => split.credentials[id] || previous[id]) && !store.isPersistent()) {
    return { success: false, error: 'Encrypted provider storage is unavailable' }
  }
  const priorValues = new Map<string, string>()
  try {
    for (const id of ids) {
      priorValues.set(id, await store.getAuthBundle(id))
      if (store.isPersistent()) {
        await store.setAuthBundle(id, JSON.stringify(split.credentials[id] ?? {}))
      }
    }
    const publicState =
      current !== null && current !== undefined && hasStoredCredentialMarkers(current)
        ? preserveUnavailableCredentialMarkers(split.publicState, current, currentBundles, hydrated)
        : split.publicState
    const result = await commit(publicState)
    if (!result.success) throw new Error(result.error)
    updateProviderMainMirror(PROVIDER_STORE_KEY, hydrated)
    return result
  } catch (error) {
    for (const [id, value] of priorValues) {
      try {
        if (value) await store.setAuthBundle(id, value)
        else await store.deleteAuthBundle(id)
      } catch (rollbackError) {
        console.error('[ConfigStore] Provider credential rollback failed:', rollbackError)
      }
    }
    return { success: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export async function readConfig(): Promise<Record<string, unknown>> {
  return await serializeProviderMutation(async () => {
    const config = await configStore.read()
    try {
      if (config[PROVIDER_STORE_KEY] !== undefined) {
        config[PROVIDER_STORE_KEY] = await hydrateAndMigrateProviderState(
          config[PROVIDER_STORE_KEY]
        )
      }
      providerVaultReadError = null
      hydrateProviderMainMirror(config)
      return config
    } catch (err) {
      providerVaultReadError = err instanceof Error ? err.message : String(err)
      console.error('[ConfigStore] Provider credential read error:', err)
      updateProviderMainMirror(PROVIDER_STORE_KEY, null)
      // Keep the original root intact. Other services may read unrelated
      // configuration, and a full-root writer must fail on the vault check.
      return config
    }
  })
}

export async function writeConfig(config: Record<string, unknown>): Promise<void> {
  const providerState = config[PROVIDER_STORE_KEY]
  const result =
    providerState === undefined
      ? await serializeProviderMutation(async () => {
          const current = await configStore.read()
          // A full-root write from an unrelated settings flow must not erase
          // the provider reference while its credential vault is unavailable.
          const next =
            current[PROVIDER_STORE_KEY] === undefined
              ? config
              : { ...config, [PROVIDER_STORE_KEY]: current[PROVIDER_STORE_KEY] }
          return await configStore.write(next)
        })
      : await serializeProviderMutation(() =>
          commitProviderState(
            providerState,
            async (publicState) =>
              await configStore.write({ ...config, [PROVIDER_STORE_KEY]: publicState })
          )
        )
  if (!result.success) {
    throw new Error(result.error ?? 'Config write failed')
  }
}

export async function getConfigValue(key?: string): Promise<unknown> {
  if (!key || key === PROVIDER_STORE_KEY) {
    const config = await readConfig()
    if (providerVaultReadError) throw new Error('Provider credential vault is unavailable')
    return key ? (config[key] ?? null) : config
  }
  return await configStore.get(key)
}

export async function setConfigValue(key: string, value: unknown): Promise<ConfigMutationResult> {
  if (key === PROVIDER_STORE_KEY) {
    return await serializeProviderMutation(() =>
      commitProviderState(value, async (publicState) => await configStore.set(key, publicState))
    )
  }
  const result = await configStore.set(key, value)
  return result
}

export async function deleteConfigValue(key: string): Promise<ConfigMutationResult> {
  return await configStore.delete(key)
}

export function registerConfigHandlers(): void {
  registerMessagePackHandler('config:read', async () => await readConfig())

  registerMessagePackHandler<Record<string, unknown>, ConfigMutationResult>(
    'config:write',
    async (config) => {
      await writeConfig(config)
      return { success: true }
    }
  )

  registerMessagePackHandler<string | undefined>('config:get', async (key) => {
    return await getConfigValue(key)
  })

  registerMessagePackHandler<{ key: string; value: unknown }>('config:set', async (args) => {
    return await setConfigValue(args.key, args.value)
  })

  registerMessagePackHandler<{ key: string }, ConfigMutationResult>(
    'config:delete',
    async (args) => await deleteConfigValue(args.key)
  )

  registerMessagePackHandler('provider:mirror-snapshot', async () => {
    await readConfig()
    return {
      ...getProviderMainMirrorSnapshot(),
      credentialVaultUnavailable: providerVaultReadError !== null
    }
  })
}
