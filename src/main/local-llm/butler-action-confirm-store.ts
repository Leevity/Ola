/**
 * In-memory one-time confirmation store for write-class System Butler tools.
 *
 * Security invariants:
 * - Every write tool creates an ephemeral `actionId` (5-minute TTL, memory-only).
 * - Consuming an `actionId` via `confirmAction()` or `rejectAction()` deletes it
 *   immediately before execution so replay / double-consumption is impossible.
 */

import { randomBytes } from 'node:crypto'
import type {
  ButlerActionConfirmResult,
  PendingButlerAction
} from '../../shared/local-llm/butler-skill-contracts'

export const BUTLER_ACTION_TTL_MS = 5 * 60 * 1000

interface StoredPendingAction {
  action: PendingButlerAction
  execute: () => Promise<{ ok: boolean; text: string }>
}

export class ButlerActionConfirmStore {
  private readonly pending = new Map<string, StoredPendingAction>()
  private readonly ttlMs: number

  constructor(options: { ttlMs?: number } = {}) {
    this.ttlMs = options.ttlMs ?? BUTLER_ACTION_TTL_MS
  }

  private pruneExpired(now = Date.now()): void {
    for (const [id, entry] of this.pending.entries()) {
      if (entry.action.expiresAt <= now) {
        this.pending.delete(id)
      }
    }
  }

  createPendingAction(
    input: Omit<PendingButlerAction, 'actionId' | 'createdAt' | 'expiresAt'>,
    execute: () => Promise<{ ok: boolean; text: string }>
  ): PendingButlerAction {
    const now = Date.now()
    this.pruneExpired(now)
    const actionId = `act_${randomBytes(12).toString('hex')}`
    const action: PendingButlerAction = {
      ...input,
      actionId,
      createdAt: now,
      expiresAt: now + this.ttlMs
    }
    this.pending.set(actionId, { action, execute })
    return { ...action }
  }

  getPendingAction(actionId: string): PendingButlerAction | null {
    this.pruneExpired()
    const entry = this.pending.get(actionId)
    return entry ? { ...entry.action } : null
  }

  async confirmAction(actionId: string): Promise<ButlerActionConfirmResult> {
    const trimmed = actionId.trim()
    if (!trimmed) {
      return {
        ok: false,
        actionId: '',
        text: '无效的操作确认 ID。',
        error: 'invalid_action_id'
      }
    }

    const now = Date.now()
    const entry = this.pending.get(trimmed)
    if (!entry) {
      return {
        ok: false,
        actionId: trimmed,
        text: '该待确认操作不存在、已执行或已取消，无法重复执行。',
        error: 'action_not_found_or_consumed'
      }
    }

    // Consume immediately before executing to guarantee one-time use.
    this.pending.delete(trimmed)

    if (entry.action.expiresAt <= now) {
      return {
        ok: false,
        actionId: trimmed,
        toolName: entry.action.toolName,
        text: '该待确认操作已过期（超过 5 分钟），请重新发起请求。',
        error: 'action_expired'
      }
    }

    try {
      const result = await entry.execute()
      return {
        ok: result.ok,
        actionId: trimmed,
        toolName: entry.action.toolName,
        text: result.text,
        ...(result.ok && entry.action.undoPatch ? { undoPatch: entry.action.undoPatch } : {}),
        ...(result.ok ? {} : { error: 'execution_failed' })
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return {
        ok: false,
        actionId: trimmed,
        toolName: entry.action.toolName,
        text: `执行操作失败：${msg}`,
        error: msg
      }
    }
  }

  rejectAction(actionId: string): ButlerActionConfirmResult {
    const trimmed = actionId.trim()
    const entry = this.pending.get(trimmed)
    if (!entry) {
      return {
        ok: false,
        actionId: trimmed,
        text: '该待确认操作不存在或已处理。',
        error: 'action_not_found'
      }
    }
    this.pending.delete(trimmed)
    return {
      ok: true,
      actionId: trimmed,
      toolName: entry.action.toolName,
      text: `已取消操作：${entry.action.title}（未做任何修改）。`
    }
  }

  clearAll(): void {
    this.pending.clear()
  }
}

let singletonStore: ButlerActionConfirmStore | null = null

export function getButlerActionConfirmStore(): ButlerActionConfirmStore {
  if (!singletonStore) {
    singletonStore = new ButlerActionConfirmStore()
  }
  return singletonStore
}
