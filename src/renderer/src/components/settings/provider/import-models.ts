import type { AIModelConfig } from '@renderer/lib/api/types'
import {
  buildProviderModelSnapshot,
  normalizeModelKey,
  type ManagedModelConfig
} from '@renderer/stores/provider-store'
import {
  isSeedanceVideoModelId,
  resolveVideoRequestType
} from '../../../../../shared/seedance-video-endpoint'

export interface ImportModelRow {
  /** Canonical model ID (trimmed). */
  id: string
  /** Normalized lookup key (lowercased). */
  key: string
  /** Human-readable display name. */
  name: string
  /** Already present in the provider's model list. */
  added: boolean
  /** Returned by the upstream provider `/models` endpoint in this fetch. */
  fromUpstream: boolean
  /** Raw fetched model snapshot (present when `fromUpstream` is true). */
  fetchedModel?: AIModelConfig
  /** Existing local model config (present when `added` is true). */
  existingModel?: AIModelConfig
}

/**
 * Builds the checklist rows for the selective "Fetch Models" dialog.
 *
 * Mirrors NextCoWork's `importRows`:
 * - Deduplicates upstream models by normalized key.
 * - Appends local-only models (already configured locally, omitted by upstream
 *   `/models`) at the bottom so replacing the list never silently deletes them.
 */
export function buildImportModelRows(
  fetched: readonly AIModelConfig[],
  existing: readonly AIModelConfig[]
): ImportModelRow[] {
  const existingByKey = new Map<string, AIModelConfig>()
  for (const model of existing) {
    const key = normalizeModelKey(model.id)
    if (key && !existingByKey.has(key)) {
      existingByKey.set(key, model)
    }
  }

  const seen = new Set<string>()
  const rows: ImportModelRow[] = []

  for (const model of fetched) {
    const id = model.id.trim()
    const key = normalizeModelKey(id)
    if (!key || seen.has(key)) continue
    seen.add(key)
    const local = existingByKey.get(key)
    rows.push({
      id: local?.id ?? id,
      key,
      name: local?.name || model.name || id,
      added: Boolean(local),
      fromUpstream: true,
      fetchedModel: model,
      ...(local ? { existingModel: local } : {})
    })
  }

  for (const [key, local] of existingByKey.entries()) {
    if (seen.has(key)) continue
    seen.add(key)
    rows.push({
      id: local.id,
      key,
      name: local.name || local.id,
      added: true,
      fromUpstream: false,
      existingModel: local
    })
  }

  return rows
}

/** Pre-selects models that are already added to the provider. */
export function initialImportSelection(rows: readonly ImportModelRow[]): Set<string> {
  const out = new Set<string>()
  for (const row of rows) {
    if (row.added) out.add(row.key)
  }
  return out
}

/** Case-insensitive search across model ID and display name. */
export function filterImportRows(rows: readonly ImportModelRow[], query: string): ImportModelRow[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...rows]
  return rows.filter(
    (row) => row.id.toLowerCase().includes(q) || row.name.toLowerCase().includes(q)
  )
}

/** Toggle a single row's selection state. */
export function toggleImportRow(selected: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(selected)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  return next
}

/**
 * Toggle selection for only the currently visible (filtered) rows.
 * If all visible rows are selected, unselects them; otherwise selects all visible rows.
 */
export function toggleAllImportRows(
  selected: ReadonlySet<string>,
  visible: readonly ImportModelRow[]
): Set<string> {
  const next = new Set(selected)
  const allChecked = visible.length > 0 && visible.every((row) => next.has(row.key))
  if (allChecked) {
    for (const row of visible) next.delete(row.key)
  } else {
    for (const row of visible) next.add(row.key)
  }
  return next
}

/**
 * Materializes the user's selected rows into the provider's model list,
 * enriching each model with managed catalog metadata while preserving
 * existing local overrides.
 */
export function applySelectedImportModels(
  rows: readonly ImportModelRow[],
  selected: ReadonlySet<string>,
  resolveManagedModel?: (modelId: string) => ManagedModelConfig | null
): AIModelConfig[] {
  const result: AIModelConfig[] = []
  for (const row of rows) {
    if (!selected.has(row.key)) continue
    const base: AIModelConfig = row.fetchedModel ??
      row.existingModel ?? {
        id: row.id,
        name: row.name,
        enabled: true
      }
    const snapshot = buildProviderModelSnapshot(base, {
      managedModel: resolveManagedModel?.(row.id) ?? null,
      existingModel: row.existingModel ?? null
    })
    // Newly imported models should be enabled by default so they are immediately usable.
    if (!row.existingModel) {
      snapshot.enabled = true
    }
    // Seedance models pulled from an OpenAI-compatible provider carry no category or protocol,
    // so classify them as video and select the Seedance protocol unless the user set one.
    if (!row.existingModel && isSeedanceVideoModelId(snapshot.id)) {
      if (!snapshot.category || snapshot.category === 'chat') snapshot.category = 'video'
      const videoType = resolveVideoRequestType({
        modelId: snapshot.id,
        modelType: snapshot.type,
        providerType: 'openai-chat'
      })
      if (!snapshot.type && videoType === 'seedance-video') snapshot.type = 'seedance-video'
    }
    result.push(snapshot)
  }
  return result
}

/**
 * Extracts a suggested alternate Base URL from upstream error responses, such as
 * region-mismatch JSON payloads containing escaped or plain HTTPS URLs.
 */
export function extractSuggestedBaseUrlFromError(message: string): string | null {
  if (!message) return null
  const normalized = message.replace(/\\\//g, '/')
  const hinted = normalized.match(
    /(?:available\s+base\s+url\s+is|use\s+base\s+url|redirect\s+to|try)\s+["'`]?(https?:\/\/[^\s"'`<>}\])]+)/i
  )
  const raw = hinted?.[1] ?? normalized.match(/(https?:\/\/[^\s"'`<>}\])]+)/i)?.[1]
  if (!raw) return null
  const cleaned = raw.replace(/[.,;:!?)'"}\]]+$/, '')
  try {
    const parsed = new URL(cleaned)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return cleaned.replace(/\/+$/, '')
  } catch {
    return null
  }
}
