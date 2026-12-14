import { nanoid } from 'nanoid'
import type { ContentBlock } from './api/types'
import { selectFileTextToPlainText } from './select-file-tags'

export const PROMPT_TEMPLATE_KEY_PREFIX = 'ola.template.v1:'
const EVENT_NAME = 'ola:prompt-templates-changed'

export const PROMPT_TEMPLATE_MAX_PER_WORKSPACE = 50
export const PROMPT_TEMPLATE_MAX_BODY_CHARS = 4000
export const PROMPT_TEMPLATE_MIN_NAME_CHARS = 1
export const PROMPT_TEMPLATE_MAX_NAME_CHARS = 60
export const PROMPT_TEMPLATE_MAX_VARIABLES = 12
export const TEMPLATE_VARIABLE_REGEX = /\{\{([a-zA-Z][a-zA-Z0-9_]{0,31})\}\}/g

export type Template = {
  v: 1
  id: string
  workspaceId: string
  name: string
  body: string
  updatedAt: number
}

export function getPromptTemplateStorageKey(workspaceId: string, id: string): string {
  return `${PROMPT_TEMPLATE_KEY_PREFIX}${JSON.stringify([workspaceId, id])}`
}

export function parsePromptTemplateStorageKey(
  key: string
): { workspaceId: string; id: string } | null {
  if (!key.startsWith(PROMPT_TEMPLATE_KEY_PREFIX)) return null
  try {
    const parsed = JSON.parse(key.slice(PROMPT_TEMPLATE_KEY_PREFIX.length)) as unknown
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === 'string' &&
      parsed[0].length > 0 &&
      typeof parsed[1] === 'string' &&
      parsed[1].length > 0
    ) {
      return { workspaceId: parsed[0], id: parsed[1] }
    }
    return null
  } catch {
    return null
  }
}

export function extractPlainUserMessageText(content: string | ContentBlock[]): string {
  const raw =
    typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content
            .filter(
              (block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text'
            )
            .map((block) => block.text)
            .join('\n')
        : ''

  return selectFileTextToPlainText(raw)
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, '')
    .replace(/<system-command\b[^>]*>[\s\S]*?<\/system-command>/gi, '')
    .trim()
}

export function extractTemplateVariables(body: string): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  const regex = new RegExp(TEMPLATE_VARIABLE_REGEX.source, 'g')
  let match = regex.exec(body)
  while (match) {
    const name = match[1]
    if (name && !seen.has(name)) {
      seen.add(name)
      result.push(name)
    }
    match = regex.exec(body)
  }
  return result
}

export type ValidateTemplateDraftResult =
  | { ok: true; name: string; body: string; variables: string[] }
  | { ok: false; reason: 'invalid_name' | 'empty_body' | 'body_too_long' | 'too_many_variables' }

export function validateTemplateDraft(input: {
  name: string
  body: string
}): ValidateTemplateDraftResult {
  const trimmedName = input.name.trim()
  const nameLen = Array.from(trimmedName).length
  if (nameLen < PROMPT_TEMPLATE_MIN_NAME_CHARS || nameLen > PROMPT_TEMPLATE_MAX_NAME_CHARS) {
    return { ok: false, reason: 'invalid_name' }
  }

  if (!input.body.trim()) {
    return { ok: false, reason: 'empty_body' }
  }

  if (Array.from(input.body).length > PROMPT_TEMPLATE_MAX_BODY_CHARS) {
    return { ok: false, reason: 'body_too_long' }
  }

  const variables = extractTemplateVariables(input.body)
  if (variables.length > PROMPT_TEMPLATE_MAX_VARIABLES) {
    return { ok: false, reason: 'too_many_variables' }
  }

  return { ok: true, name: trimmedName, body: input.body, variables }
}

function parseTemplateRecord(
  raw: string | null,
  expectedWorkspaceId: string,
  expectedId: string
): Template | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const record = parsed as Record<string, unknown>
    if (record.v !== 1) return null
    if (record.workspaceId !== expectedWorkspaceId || record.id !== expectedId) return null
    if (typeof record.name !== 'string' || typeof record.body !== 'string') return null
    if (typeof record.updatedAt !== 'number' || !Number.isFinite(record.updatedAt)) return null
    return {
      v: 1,
      id: expectedId,
      workspaceId: expectedWorkspaceId,
      name: record.name,
      body: record.body,
      updatedAt: record.updatedAt
    }
  } catch {
    return null
  }
}

function emitWorkspaceTemplatesChanged(workspaceId: string): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: { workspaceId } }))
}

export function getPromptTemplate(
  workspaceId: string | null | undefined,
  id: string | null | undefined
): Template | null {
  if (!workspaceId || !id || typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(getPromptTemplateStorageKey(workspaceId, id))
    return parseTemplateRecord(raw, workspaceId, id)
  } catch {
    return null
  }
}

export function listWorkspaceTemplates(workspaceId: string | null | undefined): Template[] {
  if (!workspaceId || typeof window === 'undefined') return []
  const items: Template[] = []
  try {
    const storage = window.localStorage
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i)
      if (!key) continue
      const keyMeta = parsePromptTemplateStorageKey(key)
      if (!keyMeta || keyMeta.workspaceId !== workspaceId) continue
      const template = parseTemplateRecord(storage.getItem(key), workspaceId, keyMeta.id)
      if (template) items.push(template)
    }
  } catch {
    return []
  }
  return items.sort((a, b) => b.updatedAt - a.updatedAt)
}

export type SavePromptTemplateResult =
  | { ok: true; template: Template }
  | {
      ok: false
      reason:
        | 'invalid_context'
        | 'invalid_name'
        | 'empty_body'
        | 'body_too_long'
        | 'too_many_variables'
        | 'limit_reached'
        | 'conflict'
        | 'storage_error'
      current?: Template
      error?: string
    }

export function savePromptTemplate(params: {
  workspaceId: string
  id?: string
  name: string
  body: string
  expectedUpdatedAt?: number
  now?: number
}): SavePromptTemplateResult {
  if (!params.workspaceId || typeof window === 'undefined') {
    return { ok: false, reason: 'invalid_context' }
  }

  const validation = validateTemplateDraft({ name: params.name, body: params.body })
  if (!validation.ok) {
    return { ok: false, reason: validation.reason }
  }

  const targetId = params.id?.trim() || nanoid()
  const existing = getPromptTemplate(params.workspaceId, targetId)

  if (!existing) {
    const currentList = listWorkspaceTemplates(params.workspaceId)
    if (currentList.length >= PROMPT_TEMPLATE_MAX_PER_WORKSPACE) {
      return { ok: false, reason: 'limit_reached' }
    }
  } else if (
    params.expectedUpdatedAt !== undefined &&
    existing.updatedAt !== params.expectedUpdatedAt
  ) {
    return { ok: false, reason: 'conflict', current: existing }
  }

  const rawNow = params.now ?? Date.now()
  const updatedAt = existing && rawNow <= existing.updatedAt ? existing.updatedAt + 1 : rawNow

  const template: Template = {
    v: 1,
    id: targetId,
    workspaceId: params.workspaceId,
    name: validation.name,
    body: validation.body,
    updatedAt
  }

  try {
    window.localStorage.setItem(
      getPromptTemplateStorageKey(params.workspaceId, targetId),
      JSON.stringify(template)
    )
    emitWorkspaceTemplatesChanged(params.workspaceId)
    return { ok: true, template }
  } catch (error) {
    return {
      ok: false,
      reason: 'storage_error',
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

export function deletePromptTemplate(
  workspaceId: string,
  id: string
): { ok: boolean; error?: string } {
  if (!workspaceId || !id || typeof window === 'undefined') {
    return { ok: false, error: 'Unavailable storage context' }
  }
  try {
    window.localStorage.removeItem(getPromptTemplateStorageKey(workspaceId, id))
    emitWorkspaceTemplatesChanged(workspaceId)
    return { ok: true }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export type RenderTemplateResult =
  | { ok: true; text: string }
  | { ok: false; reason: 'missing_variables' | 'invalid_variable_value'; invalid: string[] }

function containsDisallowedControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if ((code < 32 && code !== 9 && code !== 10 && code !== 13) || code === 127) {
      return true
    }
  }
  return false
}

export function renderTemplateBody(
  body: string,
  values: ReadonlyMap<string, string>
): RenderTemplateResult {
  const variables = extractTemplateVariables(body)
  const missing: string[] = []
  const invalidChars: string[] = []

  for (const varName of variables) {
    const rawValue = values.get(varName)
    if (typeof rawValue !== 'string' || !rawValue.trim()) {
      missing.push(varName)
      continue
    }
    if (containsDisallowedControlChars(rawValue)) {
      invalidChars.push(varName)
    }
  }

  if (missing.length > 0) {
    return { ok: false, reason: 'missing_variables', invalid: missing }
  }
  if (invalidChars.length > 0) {
    return { ok: false, reason: 'invalid_variable_value', invalid: invalidChars }
  }

  const text = body.replace(
    new RegExp(TEMPLATE_VARIABLE_REGEX.source, 'g'),
    (_match, varName: string) => values.get(varName) ?? ''
  )
  return { ok: true, text }
}

export function subscribeWorkspacePromptTemplates(
  workspaceId: string | null | undefined,
  listener: () => void
): () => void {
  if (typeof window === 'undefined' || !workspaceId) return () => {}

  const handleLocal = (event: Event): void => {
    const detail = (event as CustomEvent<{ workspaceId?: unknown }>).detail
    if (detail?.workspaceId === workspaceId) {
      listener()
    }
  }

  const handleStorage = (event: StorageEvent): void => {
    if (event.key === null) {
      listener()
      return
    }
    const meta = parsePromptTemplateStorageKey(event.key)
    if (meta?.workspaceId === workspaceId) {
      listener()
    }
  }

  window.addEventListener(EVENT_NAME, handleLocal)
  window.addEventListener('storage', handleStorage)
  return () => {
    window.removeEventListener(EVENT_NAME, handleLocal)
    window.removeEventListener('storage', handleStorage)
  }
}
