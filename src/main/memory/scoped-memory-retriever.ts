import {
  MEMORY_LAYER_ORDER,
  MEMORY_LAYER_TOKEN_QUOTAS,
  estimateTokenCount,
  matchesMemoryScope,
  type MemoryLayer,
  type MemoryScopeFilter,
  type ScopedMemoryItem
} from '../../shared/memory/memory-scope'

export interface ScopedMemoryRetrievalOptions {
  filter: MemoryScopeFilter
  query?: string
  /** Optional override per-layer token quotas (defaults to L1=800, L2=600, L3=1500, L4=2000). */
  quotas?: Partial<Record<MemoryLayer, number>>
  /** Optional overall memory token cap (e.g. from context budget <= 15%). */
  maxTotalTokens?: number
}

export interface ScopedMemoryRetrievalResult {
  items: ScopedMemoryItem[]
  byLayer: Record<MemoryLayer, ScopedMemoryItem[]>
  tokensByLayer: Record<MemoryLayer, number>
  totalTokens: number
}

function relevanceScore(item: ScopedMemoryItem, queryTokens: string[]): number {
  let score = item.confidence * 10
  if (queryTokens.length > 0) {
    const lower = `${item.content} ${(item.tags ?? []).join(' ')}`.toLowerCase()
    for (const token of queryTokens) {
      if (lower.includes(token)) score += 5
    }
  }
  return score
}

export class ScopedMemoryRetriever {
  private readonly items: ScopedMemoryItem[] = []

  constructor(initialItems: readonly ScopedMemoryItem[] = []) {
    this.items.push(...initialItems)
  }

  add(item: ScopedMemoryItem): void {
    const idx = this.items.findIndex((existing) => existing.id === item.id)
    if (idx >= 0) {
      this.items[idx] = item
    } else {
      this.items.push(item)
    }
  }

  retrieve(options: ScopedMemoryRetrievalOptions): ScopedMemoryRetrievalResult {
    const queryTokens = (options.query ?? '')
      .toLowerCase()
      .split(/\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2)

    const byLayer: Record<MemoryLayer, ScopedMemoryItem[]> = {
      L1_account: [],
      L2_assistant: [],
      L3_workspace: [],
      L4_task: []
    }
    const tokensByLayer: Record<MemoryLayer, number> = {
      L1_account: 0,
      L2_assistant: 0,
      L3_workspace: 0,
      L4_task: 0
    }
    const selected: ScopedMemoryItem[] = []
    let totalTokens = 0

    for (const layer of MEMORY_LAYER_ORDER) {
      const layerQuota = options.quotas?.[layer] ?? MEMORY_LAYER_TOKEN_QUOTAS[layer]
      const candidates = this.items
        .filter((item) => item.layer === layer && matchesMemoryScope(item, options.filter))
        .sort((a, b) => {
          const diff = relevanceScore(b, queryTokens) - relevanceScore(a, queryTokens)
          return diff !== 0 ? diff : b.updatedAt - a.updatedAt
        })

      for (const item of candidates) {
        const tokens = estimateTokenCount(item.content)
        if (tokensByLayer[layer] + tokens > layerQuota) continue
        if (options.maxTotalTokens !== undefined && totalTokens + tokens > options.maxTotalTokens) {
          continue
        }
        byLayer[layer].push(item)
        tokensByLayer[layer] += tokens
        totalTokens += tokens
        selected.push(item)
      }
    }

    return { items: selected, byLayer, tokensByLayer, totalTokens }
  }
}
