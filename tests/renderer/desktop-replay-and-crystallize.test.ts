import { describe, expect, it } from 'vitest'
import { validateSkillManifest } from '../../src/main/user-content/skill-catalog'
import {
  extractDesktopExecutionTrace,
  sanitizeDesktopToolInput
} from '../../src/renderer/src/components/chat/desktop-replay-trace'
import {
  buildDesktopWorkflowDraft,
  refineDesktopWorkflowWithModel
} from '../../src/renderer/src/lib/desktop-workflow/crystallize-desktop-workflow'
import type { ContentBlock, ToolResultContent } from '../../src/renderer/src/lib/api/types'

describe('Desktop replay trace extraction & workflow crystallization', () => {
  it('extracts multi-step desktop trace, aggregates status/duration, and redacts sensitive inputs & URL queries', () => {
    const blocks: ContentBlock[] = [
      {
        type: 'tool_use',
        id: 'tu-1',
        name: 'desktop_open',
        input: { target: 'https://mail.google.com/mail?token=secret123&tab=inbox' }
      },
      {
        type: 'tool_use',
        id: 'tu-2',
        name: 'desktop_observe',
        input: { include_frame: true, app: 'Google Chrome' }
      },
      {
        type: 'tool_use',
        id: 'tu-3',
        name: 'desktop_act',
        input: {
          steps: [{ kind: 'press_element', elementId: 12 }]
        }
      },
      {
        type: 'tool_use',
        id: 'tu-4',
        name: 'desktop_act',
        input: {
          steps: [
            { kind: 'click', x: 420, y: 310 },
            { kind: 'type_text', text: 'my-super-secret-password' }
          ]
        }
      }
    ]

    const toolResults = new Map<string, { content: ToolResultContent; isError?: boolean }>([
      ['tu-1', { content: JSON.stringify({ ok: true, durationMs: 120 }) }],
      [
        'tu-2',
        {
          content: JSON.stringify({
            ok: true,
            mode: 'drive',
            frontmostApp: 'Google Chrome',
            targetApp: 'Google Chrome',
            durationMs: 350
          })
        }
      ],
      [
        'tu-3',
        {
          content: JSON.stringify({
            ok: false,
            mode: 'drive',
            error: 'ax_focus_failed',
            outcomes: [{ durationMs: 80 }]
          }),
          isError: true
        }
      ],
      [
        'tu-4',
        {
          content: JSON.stringify({
            ok: true,
            mode: 'drive',
            outcomes: [{ durationMs: 90 }, { durationMs: 60 }]
          })
        }
      ]
    ])

    const trace = extractDesktopExecutionTrace(blocks, toolResults)
    expect(trace.totalSteps).toBe(4)
    expect(trace.completedSteps).toBe(3)
    expect(trace.failedSteps).toBe(1)
    expect(trace.status).toBe('partial_error')
    expect(trace.totalDurationMs).toBe(700)
    expect(trace.targetApps).toContain('Google Chrome')

    // URL token stripped
    expect(String(trace.steps[0].sanitizedInput.target)).not.toContain('secret123')
    expect(String(trace.steps[0].sanitizedInput.target)).toContain('tab=inbox')

    // Plaintext password redacted in sanitizedInput and subSteps
    const serializedStep4 = JSON.stringify(trace.steps[3].sanitizedInput)
    expect(serializedStep4).not.toContain('my-super-secret-password')
    expect(trace.steps[3].subSteps.join(' ')).not.toContain('my-super-secret-password')

    // Direct sanitize helper check
    const sanitized = sanitizeDesktopToolInput('desktop_act', {
      steps: [{ kind: 'type_element', elementId: 1, text: 'hunter2' }]
    })
    expect(JSON.stringify(sanitized)).not.toContain('hunter2')
  })

  it('builds deterministic workflow draft that filters superseded failed retries, extracts params/pitfalls, avoids pixel coords, and passes validateSkillManifest', () => {
    const blocks: ContentBlock[] = [
      {
        type: 'tool_use',
        id: 'tu-1',
        name: 'desktop_open',
        input: { target: 'Google Chrome' }
      },
      {
        type: 'tool_use',
        id: 'tu-2',
        name: 'desktop_observe',
        input: { include_frame: true, app: 'Google Chrome' }
      },
      {
        type: 'tool_use',
        id: 'tu-3',
        name: 'desktop_observe',
        input: { include_frame: true, app: 'Google Chrome' }
      },
      {
        type: 'tool_use',
        id: 'tu-4',
        name: 'desktop_act',
        input: { steps: [{ kind: 'press_element', elementId: 5 }] }
      },
      {
        type: 'tool_use',
        id: 'tu-5',
        name: 'desktop_act',
        input: {
          steps: [
            { kind: 'click', x: 512, y: 240 },
            { kind: 'type_text', text: 'do-not-leak-me' }
          ]
        }
      }
    ]

    const toolResults = new Map<string, { content: ToolResultContent; isError?: boolean }>([
      ['tu-1', { content: JSON.stringify({ ok: true }) }],
      [
        'tu-2',
        { content: JSON.stringify({ ok: true, mode: 'drive', targetApp: 'Google Chrome' }) }
      ],
      [
        'tu-3',
        { content: JSON.stringify({ ok: true, mode: 'drive', targetApp: 'Google Chrome' }) }
      ],
      ['tu-4', { content: JSON.stringify({ ok: false, error: 'ax_focus_failed' }), isError: true }],
      ['tu-5', { content: JSON.stringify({ ok: true, mode: 'drive' }) }]
    ])

    const trace = extractDesktopExecutionTrace(blocks, toolResults)
    const draft = buildDesktopWorkflowDraft(trace, {
      userPrompt: 'Open Chrome and check first Gmail message'
    })

    // Superseded failed press_element and duplicate observe were cleaned: 5 -> 3 steps
    expect(draft.blueprint.steps).toHaveLength(3)
    expect(draft.blueprint.parameters.some((p) => p.key === 'target_app')).toBe(true)
    expect(draft.blueprint.pitfalls.some((p) => p.includes('press_element'))).toBe(true)

    // No hardcoded pixel coordinates and no plaintext secret
    expect(draft.skillMd).not.toContain('512')
    expect(draft.skillMd).not.toContain('240')
    expect(draft.skillMd).not.toContain('do-not-leak-me')
    expect(draft.workflowJson).not.toContain('do-not-leak-me')

    // 100% compliant with validateSkillManifest
    const manifestError = validateSkillManifest(draft.skillMd, draft.blueprint.name)
    expect(manifestError).toBeUndefined()
  })

  it('refines workflow blueprint via model JSON output and falls back cleanly on failure', async () => {
    const blocks: ContentBlock[] = [
      { type: 'tool_use', id: 'tu-1', name: 'desktop_open', input: { target: 'Google Chrome' } },
      { type: 'tool_use', id: 'tu-2', name: 'desktop_observe', input: { include_frame: true } }
    ]
    const toolResults = new Map<string, { content: ToolResultContent; isError?: boolean }>([
      ['tu-1', { content: JSON.stringify({ ok: true }) }],
      ['tu-2', { content: JSON.stringify({ ok: true, mode: 'drive', targetApp: 'Google Chrome' }) }]
    ])
    const trace = extractDesktopExecutionTrace(blocks, toolResults)
    const draft = buildDesktopWorkflowDraft(trace, { userPrompt: 'Check first email in Gmail' })

    const refinedRes = await refineDesktopWorkflowWithModel(
      draft,
      trace,
      'Check first email in Gmail',
      async () =>
        JSON.stringify({
          name: 'read-webmail-inbox',
          description: 'Open target browser and inspect latest email in any webmail provider.',
          parameters: [
            {
              key: 'mail_provider',
              label: '邮箱服务',
              example: 'Gmail',
              description: '目标网页邮箱名称'
            }
          ],
          steps: [
            {
              index: 1,
              intent: '打开浏览器并进入 {{mail_provider}} 收件箱 (120, 340)',
              tool: 'desktop_open'
            }
          ]
        })
    )

    expect(refinedRes.refined).toBe(true)
    expect(refinedRes.draft.blueprint.name).toBe('read-webmail-inbox')
    expect(refinedRes.draft.blueprint.parameters[0]?.key).toBe('mail_provider')
    expect(refinedRes.draft.blueprint.steps[0]?.intent).not.toContain('120')
    expect(
      validateSkillManifest(refinedRes.draft.skillMd, refinedRes.draft.blueprint.name)
    ).toBeUndefined()

    const fallbackRes = await refineDesktopWorkflowWithModel(
      draft,
      trace,
      'Check first email in Gmail',
      async () => 'not valid json'
    )
    expect(fallbackRes.refined).toBe(false)
    expect(fallbackRes.draft).toBe(draft)
  })
})
