/**
 * Main-process-only in-memory vault for per-endpoint llama-server bearer tokens returned by
 * `ola-local-model-hub`. Secrets staged here are never serialized into tool results, manifests,
 * logs, or renderer status snapshots; `LocalLlmService.bindHubManifest` resolves them internally
 * when binding a remote OpenAI-compatible endpoint.
 */

const MAX_STAGED_CREDENTIALS = 32

interface StagedHubCredential {
  apiKey: string
  modelId?: string
  stagedAt: number
}

const staged = new Map<string, StagedHubCredential>()

export function normalizeHubEndpoint(endpoint: string): string {
  return typeof endpoint === 'string' ? endpoint.trim().replace(/\/+$/, '') : ''
}

export function stageHubCredential(input: {
  endpoint: string
  apiKey?: string
  modelId?: string
}): { hasApiKey: boolean } {
  const endpoint = normalizeHubEndpoint(input.endpoint)
  if (!endpoint) {
    throw new Error('Hub endpoint is required to stage a credential.')
  }
  const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : ''
  if (!apiKey) {
    staged.delete(endpoint)
    return { hasApiKey: false }
  }
  if (!staged.has(endpoint) && staged.size >= MAX_STAGED_CREDENTIALS) {
    const oldest = staged.keys().next().value
    if (oldest) staged.delete(oldest)
  }
  const modelId = typeof input.modelId === 'string' ? input.modelId.trim() : ''
  staged.set(endpoint, {
    apiKey,
    ...(modelId ? { modelId } : {}),
    stagedAt: Date.now()
  })
  return { hasApiKey: true }
}

export function resolveHubCredential(endpoint: string): string {
  const key = normalizeHubEndpoint(endpoint)
  if (!key) return ''
  return staged.get(key)?.apiKey ?? ''
}

export function clearHubCredential(endpoint: string): void {
  const key = normalizeHubEndpoint(endpoint)
  if (key) staged.delete(key)
}

export function clearHubCredentials(): void {
  staged.clear()
}

export function resetHubCredentialVaultForTests(): void {
  staged.clear()
}
