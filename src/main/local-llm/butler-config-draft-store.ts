/**
 * In-memory multi-turn configuration draft store for System Butler (Ola-AI).
 *
 * Security invariants:
 * - Lives strictly in Main process memory (30-minute TTL, never persisted to disk).
 * - Never stores plaintext API keys or bearer tokens: any `type === 'secret'` field
 *   has its `value` stripped on write and read.
 */

import { randomBytes } from 'node:crypto'
import type {
  ButlerConfigDraft,
  ButlerConfigDraftKind,
  ButlerConfigDraftStatus,
  ButlerConfigDraftTestResult,
  ButlerDraftField
} from '../../shared/local-llm/butler-skill-contracts'

export const BUTLER_DRAFT_TTL_MS = 30 * 60 * 1000

export interface UpsertButlerDraftInput {
  draftId?: string
  kind: ButlerConfigDraftKind
  title: string
  presetId?: string
  protocol?: string
  existingProviderId?: string
  setAsDefault?: boolean
  requiresApiKey?: boolean
  fields: ButlerDraftField[]
  status?: ButlerConfigDraftStatus
  testResult?: ButlerConfigDraftTestResult
}

function sanitizeDraftField(field: ButlerDraftField): ButlerDraftField {
  if (field.type === 'secret') {
    const { value: _dropped, ...safe } = field
    return safe
  }
  return {
    ...field,
    ...(Array.isArray(field.options) ? { options: [...field.options] } : {})
  }
}

function cloneDraft(draft: ButlerConfigDraft): ButlerConfigDraft {
  return {
    ...draft,
    fields: draft.fields.map(sanitizeDraftField),
    ...(draft.testResult ? { testResult: { ...draft.testResult } } : {})
  }
}

export class ButlerConfigDraftStore {
  private readonly drafts = new Map<string, ButlerConfigDraft>()
  private readonly ttlMs: number

  constructor(options: { ttlMs?: number } = {}) {
    this.ttlMs = options.ttlMs ?? BUTLER_DRAFT_TTL_MS
  }

  private pruneExpired(now = Date.now()): void {
    for (const [id, draft] of this.drafts.entries()) {
      if (draft.expiresAt <= now) {
        this.drafts.delete(id)
      }
    }
  }

  createOrUpdateDraft(input: UpsertButlerDraftInput): ButlerConfigDraft {
    const now = Date.now()
    this.pruneExpired(now)
    const existingId = input.draftId?.trim()
    const existing = existingId ? this.drafts.get(existingId) : undefined
    const draftId = existing ? existing.draftId : `draft_${randomBytes(10).toString('hex')}`

    const sanitizedFields = input.fields.map(sanitizeDraftField)
    const hasMissingRequired = sanitizedFields.some((f) => f.required && f.missing)
    const computedStatus: ButlerConfigDraftStatus =
      input.status ?? (hasMissingRequired ? 'collecting' : 'ready')

    const next: ButlerConfigDraft = {
      draftId,
      kind: input.kind,
      title: input.title,
      ...(input.presetId ? { presetId: input.presetId } : {}),
      ...(input.protocol ? { protocol: input.protocol } : {}),
      ...(input.existingProviderId ? { existingProviderId: input.existingProviderId } : {}),
      ...(typeof input.setAsDefault === 'boolean' ? { setAsDefault: input.setAsDefault } : {}),
      ...(typeof input.requiresApiKey === 'boolean'
        ? { requiresApiKey: input.requiresApiKey }
        : {}),
      fields: sanitizedFields,
      status: computedStatus,
      ...(input.testResult ? { testResult: { ...input.testResult } } : {}),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      expiresAt: now + this.ttlMs
    }

    this.drafts.set(draftId, next)
    return cloneDraft(next)
  }

  getDraft(draftId: string | undefined | null): ButlerConfigDraft | null {
    if (!draftId?.trim()) return null
    this.pruneExpired()
    const draft = this.drafts.get(draftId.trim())
    return draft ? cloneDraft(draft) : null
  }

  markStatus(
    draftId: string,
    status: ButlerConfigDraftStatus,
    testResult?: ButlerConfigDraftTestResult
  ): ButlerConfigDraft | null {
    this.pruneExpired()
    const draft = this.drafts.get(draftId.trim())
    if (!draft) return null
    draft.status = status
    draft.updatedAt = Date.now()
    if (testResult) {
      draft.testResult = { ...testResult }
    }
    return cloneDraft(draft)
  }

  deleteDraft(draftId: string): boolean {
    return this.drafts.delete(draftId.trim())
  }

  /**
   * Builds a non-sensitive textual summary of an active draft for injection into
   * the local model's system prompt so 0.5B and 3B/7B models keep multi-turn context.
   */
  buildDraftContextSummary(draftId: string | undefined | null): string | null {
    const draft = this.getDraft(draftId)
    if (!draft || draft.status === 'saved' || draft.status === 'cancelled') return null

    const filled: string[] = []
    const missing: string[] = []
    for (const f of draft.fields) {
      if (f.type === 'secret') {
        if (f.configured) filled.push(`${f.label}: 已配置`)
        else if (f.required)
          missing.push(`${f.label}（请引导用户在安全卡片中输入，禁止在对话中索要明文密钥）`)
        continue
      }
      if (f.missing) {
        missing.push(f.label)
      } else if (f.value !== undefined && f.value !== '') {
        filled.push(`${f.label}=${String(f.value)}${f.autoFilled ? '(预填)' : ''}`)
      }
    }

    return [
      `当前进行中的配置草稿：${draft.title}（draftId: ${draft.draftId}, 类型: ${draft.kind}${draft.presetId ? `, 预设: ${draft.presetId}` : ''}）`,
      filled.length > 0 ? `- 已知字段：${filled.join('，')}` : '- 已知字段：无',
      missing.length > 0
        ? `- 待补全字段：${missing.join('，')}`
        : '- 待补全字段：无（可测试并保存）',
      '如果用户要求修改模型/地址/名称等字段，请继续调用 provider_prepare_config 并传入上述 draftId 进行增量更新。'
    ].join('\n')
  }

  clearAll(): void {
    this.drafts.clear()
  }
}

let singletonDraftStore: ButlerConfigDraftStore | null = null

export function getButlerConfigDraftStore(): ButlerConfigDraftStore {
  if (!singletonDraftStore) {
    singletonDraftStore = new ButlerConfigDraftStore()
  }
  return singletonDraftStore
}
