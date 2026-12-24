import type { MemoryLayer, ScopedMemoryItem } from '../../shared/memory/memory-scope'

export interface MemoryPromotionCandidate {
  item: ScopedMemoryItem
  targetLayer: MemoryLayer
  reason: string
}

export interface MemoryPromotionDecision {
  approved: boolean
  promotedItem?: ScopedMemoryItem
  rejectionReason?: string
}

const SECRET_LIKE_PATTERN =
  /(sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN\s+[A-Z ]*PRIVATE KEY-----|Bearer\s+[A-Za-z0-9._-]{20,})/i

const LAYER_RANK: Record<MemoryLayer, number> = {
  L4_task: 0,
  L3_workspace: 1,
  L2_assistant: 2,
  L1_account: 3
}

/**
 * Evaluates whether a scoped memory item can be promoted to a broader layer (e.g. L4 -> L3 or L3 -> L1).
 * Blocks secrets, low-confidence noise, downward demotions, and duplicates.
 */
export function evaluateMemoryPromotion(
  candidate: MemoryPromotionCandidate,
  existingInTarget: readonly ScopedMemoryItem[] = [],
  minConfidence = 0.75
): MemoryPromotionDecision {
  const { item, targetLayer } = candidate
  if (LAYER_RANK[targetLayer] <= LAYER_RANK[item.layer]) {
    return { approved: false, rejectionReason: 'Target layer must be broader than source layer' }
  }
  if (item.confidence < minConfidence) {
    return {
      approved: false,
      rejectionReason: `Confidence ${item.confidence} below promotion threshold ${minConfidence}`
    }
  }
  if (SECRET_LIKE_PATTERN.test(item.content)) {
    return { approved: false, rejectionReason: 'Blocked promotion: potential secret detected' }
  }

  const normalized = item.content.trim().toLowerCase()
  if (existingInTarget.some((e) => e.content.trim().toLowerCase() === normalized)) {
    return { approved: false, rejectionReason: 'Duplicate memory already exists in target layer' }
  }

  return {
    approved: true,
    promotedItem: {
      ...item,
      id: `${targetLayer}:${item.id}`,
      layer: targetLayer,
      ticketId: targetLayer === 'L4_task' ? item.ticketId : null,
      workspaceId:
        targetLayer === 'L3_workspace' || targetLayer === 'L4_task' ? item.workspaceId : null,
      updatedAt: Date.now()
    }
  }
}
