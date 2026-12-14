import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PROMPT_TEMPLATE_KEY_PREFIX,
  PROMPT_TEMPLATE_MAX_BODY_CHARS,
  PROMPT_TEMPLATE_MAX_PER_WORKSPACE,
  PROMPT_TEMPLATE_MAX_VARIABLES,
  deletePromptTemplate,
  extractPlainUserMessageText,
  extractTemplateVariables,
  getPromptTemplate,
  getPromptTemplateStorageKey,
  listWorkspaceTemplates,
  renderTemplateBody,
  savePromptTemplate,
  subscribeWorkspacePromptTemplates
} from '../../src/renderer/src/lib/prompt-templates'

class MockWindow extends EventTarget {
  localStorage: Storage
  shouldThrowOnWrite = false

  constructor(backing: Map<string, string>) {
    super()
    const checkThrow = (): void => {
      if (this.shouldThrowOnWrite) {
        throw new Error('QuotaExceededError')
      }
    }
    this.localStorage = {
      get length() {
        return backing.size
      },
      clear: () => backing.clear(),
      getItem: (key: string) => backing.get(key) ?? null,
      key: (index: number) => [...backing.keys()][index] ?? null,
      removeItem: (key: string) => {
        checkThrow()
        backing.delete(key)
      },
      setItem: (key: string, value: string) => {
        checkThrow()
        backing.set(key, value)
      }
    }
  }
}

describe('Task K parameterized prompt templates', () => {
  const originalWindow = globalThis.window
  const originalCustomEvent = globalThis.CustomEvent
  let backing: Map<string, string>
  let mockWin: MockWindow

  beforeEach(() => {
    backing = new Map()
    mockWin = new MockWindow(backing)
    Object.defineProperty(globalThis, 'window', {
      value: mockWin,
      configurable: true,
      writable: true
    })
    if (typeof globalThis.CustomEvent === 'undefined') {
      Object.defineProperty(globalThis, 'CustomEvent', {
        value: class<T = unknown> extends Event {
          detail: T
          constructor(type: string, init?: { detail?: T }) {
            super(type)
            this.detail = init?.detail as T
          }
        },
        configurable: true,
        writable: true
      })
    }
  })

  afterEach(() => {
    Object.defineProperty(globalThis, 'window', {
      value: originalWindow,
      configurable: true,
      writable: true
    })
    Object.defineProperty(globalThis, 'CustomEvent', {
      value: originalCustomEvent,
      configurable: true,
      writable: true
    })
  })

  it('extracts plain user text without attachments, tools, or hidden reminders', () => {
    const plain = extractPlainUserMessageText([
      { type: 'image', source: { type: 'base64', mediaType: 'image/png', data: 'abc' } },
      { type: 'tool_use', id: 't1', name: 'bash', input: {} },
      {
        type: 'text',
        text: '<system-reminder>secret</system-reminder>分析 {{service}} 在 $DATE 的日志'
      }
    ])
    expect(plain).toBe('分析 {{service}} 在 $DATE 的日志')
  })

  it('handles repeated variables, $&, braces, and Chinese safely in single-pass replace', () => {
    const body = '请检查 {{target}} 与 {single} 再看 {{target}} 与 {{date}}'
    expect(extractTemplateVariables(body)).toEqual(['target', 'date'])

    const values = new Map<string, string>([
      ['target', '$& {{date}} 中文路径'],
      ['date', '2026-12-14']
    ])
    const rendered = renderTemplateBody(
      '请检查 {{target}} 与 {single} 再看 {{target}} 与 {{date}}',
      values
    )
    expect(rendered).toEqual({
      ok: true,
      text: '请检查 $& {{date}} 中文路径 与 {single} 再看 $& {{date}} 中文路径 与 2026-12-14'
    })

    // Missing variable blocks substitution
    expect(renderTemplateBody('Hello {{target}} {{date}}', new Map([['target', '   ']]))).toEqual({
      ok: false,
      reason: 'missing_variables',
      invalid: ['target', 'date']
    })
  })

  it('enforces name, body length, variable count, and 50-per-workspace cap', () => {
    expect(savePromptTemplate({ workspaceId: 'ws-a', name: '   ', body: 'hi' })).toMatchObject({
      ok: false,
      reason: 'invalid_name'
    })

    expect(
      savePromptTemplate({
        workspaceId: 'ws-a',
        name: 'n'.repeat(61),
        body: 'hi'
      })
    ).toMatchObject({ ok: false, reason: 'invalid_name' })

    expect(
      savePromptTemplate({
        workspaceId: 'ws-a',
        name: 'long',
        body: 'a'.repeat(PROMPT_TEMPLATE_MAX_BODY_CHARS + 1)
      })
    ).toMatchObject({ ok: false, reason: 'body_too_long' })

    const thirteenVars = Array.from(
      { length: PROMPT_TEMPLATE_MAX_VARIABLES + 1 },
      (_, i) => `{{v_${i}}}`
    ).join(' ')
    expect(
      savePromptTemplate({ workspaceId: 'ws-a', name: 'many-vars', body: thirteenVars })
    ).toMatchObject({ ok: false, reason: 'too_many_variables' })

    for (let i = 0; i < PROMPT_TEMPLATE_MAX_PER_WORKSPACE; i += 1) {
      const saved = savePromptTemplate({
        workspaceId: 'ws-a',
        name: `tpl-${i}`,
        body: `Body ${i}`,
        now: 1000 + i
      })
      expect(saved.ok).toBe(true)
    }

    expect(listWorkspaceTemplates('ws-a')).toHaveLength(PROMPT_TEMPLATE_MAX_PER_WORKSPACE)
    expect(
      savePromptTemplate({ workspaceId: 'ws-a', name: 'overflow', body: 'too many' })
    ).toMatchObject({ ok: false, reason: 'limit_reached' })

    // Isolated workspace still succeeds
    expect(savePromptTemplate({ workspaceId: 'ws-b', name: 'other', body: 'ok' })).toMatchObject({
      ok: true
    })
  })

  it('detects multi-window overwrite conflicts, handles storage quota errors, and isolates storage events', () => {
    const first = savePromptTemplate({
      workspaceId: 'ws-a',
      id: 'tpl-1',
      name: 'Initial',
      body: 'Hello {{who}}',
      now: 100
    })
    expect(first.ok).toBe(true)
    if (!first.ok) return

    const key = getPromptTemplateStorageKey('ws-a', 'tpl-1')
    expect(key).toBe(`${PROMPT_TEMPLATE_KEY_PREFIX}["ws-a","tpl-1"]`)

    // Another window updates tpl-1
    const second = savePromptTemplate({
      workspaceId: 'ws-a',
      id: 'tpl-1',
      name: 'Remote edit',
      body: 'Hello {{who}}!',
      expectedUpdatedAt: first.template.updatedAt,
      now: 200
    })
    expect(second.ok).toBe(true)

    // Stale editor save fails with conflict
    const staleSave = savePromptTemplate({
      workspaceId: 'ws-a',
      id: 'tpl-1',
      name: 'Local stale edit',
      body: 'Overwrite',
      expectedUpdatedAt: first.template.updatedAt,
      now: 250
    })
    expect(staleSave).toMatchObject({
      ok: false,
      reason: 'conflict',
      current: expect.objectContaining({ name: 'Remote edit', updatedAt: 200 })
    })

    // Cross-window storage listener fires only for matching workspace
    const onChange = vi.fn()
    const unsub = subscribeWorkspacePromptTemplates('ws-a', onChange)
    const evA = new Event('storage') as StorageEvent
    Object.defineProperty(evA, 'key', { value: key })
    window.dispatchEvent(evA)
    expect(onChange).toHaveBeenCalledTimes(1)

    const evB = new Event('storage') as StorageEvent
    Object.defineProperty(evB, 'key', { value: getPromptTemplateStorageKey('ws-b', 'tpl-1') })
    window.dispatchEvent(evB)
    expect(onChange).toHaveBeenCalledTimes(1)
    unsub()

    // Quota error handled gracefully without throwing
    mockWin.shouldThrowOnWrite = true
    expect(
      savePromptTemplate({ workspaceId: 'ws-a', name: 'QuotaFail', body: 'test' })
    ).toMatchObject({ ok: false, reason: 'storage_error' })
    expect(deletePromptTemplate('ws-a', 'tpl-1').ok).toBe(false)
    expect(getPromptTemplate('ws-a', 'tpl-1')?.name).toBe('Remote edit')
  })
})
