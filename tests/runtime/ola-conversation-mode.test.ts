import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { hasInputDraftContent } from '../../src/shared/input-draft-types'
import {
  canSwitchConversationMode,
  CONVERSATION_MODES,
  getPaletteModeBlockReason,
  isConversationMode,
  isPlanAwaitingDecision,
  makeSessionModeKey,
  mapConversationModeToSendParams,
  pruneSessionModeOverride,
  resolveEffectiveConversationMode,
  shouldPrioritizeCodeQuickPrompts,
  shouldShowCodeQuickPrompt
} from '../../src/renderer/src/lib/conversation-mode'

vi.mock('@renderer/lib/input-drafts', () => ({
  readInputDraft: vi.fn(),
  writeInputDraft: vi.fn(async () => {}),
  deleteInputDraft: vi.fn(async () => {}),
  flushInputDraftWrites: vi.fn(async () => {})
}))
vi.mock('@renderer/lib/ipc/ipc-storage', () => ({
  ipcStorage: { getItem: vi.fn(async () => null), removeItem: vi.fn(async () => {}) }
}))

describe('Phase 1 four-mode contract (Tasks E & G)', () => {
  it('does not let a late hydration overwrite a newer draft or deletion', async () => {
    const { useInputDraftStore } = await import('../../src/renderer/src/stores/input-draft-store')
    const { readInputDraft } = await import('@renderer/lib/input-drafts')
    for (const action of ['write', 'delete'] as const) {
      let resolveRead!: (value: {
        text: string
        images: never[]
        skill: null
        selectedFiles: never[]
      }) => void
      vi.mocked(readInputDraft).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveRead = resolve
          })
      )
      const key = `v1:home:race-${action}`
      const hydration = useInputDraftStore.getState().hydrateDraft(key)
      await vi.waitFor(() => expect(resolveRead).toBeDefined())
      if (action === 'write') {
        await useInputDraftStore
          .getState()
          .setDraft(key, { text: 'new', images: [], skill: null, selectedFiles: [] })
      } else {
        await useInputDraftStore.getState().removeDraft(key)
      }
      resolveRead({ text: 'old', images: [], skill: null, selectedFiles: [] })
      await hydration
      expect(useInputDraftStore.getState().getDraft(key)?.text ?? null).toBe(
        action === 'write' ? 'new' : null
      )
    }
  })
  it('resolves a new composer choice within its draft and workspace scope', () => {
    const source = readFileSync(
      'src/renderer/src/components/chat/input-area/input-area-helpers.tsx',
      'utf8'
    )
    const parsed = ts.createSourceFile(
      'input-area-helpers.tsx',
      source,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX
    )
    const helperNames = new Set([
      'canRestoreSubmittedDraft',
      'getPendingComposerMode',
      'getRestoredComposerMode',
      'makePendingComposerModeScope',
      'resolveComposerConversationMode'
    ])
    const helpers = parsed.statements.filter(
      (statement) =>
        ts.isFunctionDeclaration(statement) &&
        statement.name &&
        helperNames.has(statement.name.text)
    )
    expect(helpers).toHaveLength(5)
    const javascript = ts.transpileModule(
      helpers.map((helper) => helper.getText(parsed)).join('\n'),
      {
        compilerOptions: { module: ts.ModuleKind.CommonJS }
      }
    ).outputText
    const exports: {
      canRestoreSubmittedDraft: (
        mounted: boolean,
        currentScope: object,
        submittedScope: object,
        draft: Parameters<typeof hasInputDraftContent>[0]
      ) => boolean
      getPendingComposerMode: (
        selections: Record<string, (typeof CONVERSATION_MODES)[number]>,
        scope: string
      ) => (typeof CONVERSATION_MODES)[number] | undefined
      getRestoredComposerMode: (
        draft: { conversationMode?: { scope: string; mode: unknown } } | null,
        scope: string,
        projectScoped: boolean
      ) => (typeof CONVERSATION_MODES)[number] | undefined
      makePendingComposerModeScope: (
        workspace: string,
        draft: string,
        project: string | null,
        folder: string,
        view: string
      ) => string
      resolveComposerConversationMode: (
        params: Parameters<typeof resolveEffectiveConversationMode>[0],
        pending: (typeof CONVERSATION_MODES)[number] | undefined
      ) => ReturnType<typeof resolveEffectiveConversationMode>
    } = runInNewContext(
      `var exports = {}; ${javascript}; ({ canRestoreSubmittedDraft, getPendingComposerMode, getRestoredComposerMode, makePendingComposerModeScope, resolveComposerConversationMode })`,
      { hasInputDraftContent, isConversationMode, resolveEffectiveConversationMode }
    )
    const {
      canRestoreSubmittedDraft,
      getPendingComposerMode,
      getRestoredComposerMode,
      makePendingComposerModeScope,
      resolveComposerConversationMode
    } = exports
    const scope = makePendingComposerModeScope('ws-1', 'draft-1', 'project-1', '/one', 'home')
    const submittedScope = { scope, generation: 0 }
    const emptyDraft = { text: '', images: [], skill: null, selectedFiles: [] }
    expect(canRestoreSubmittedDraft(true, submittedScope, submittedScope, emptyDraft)).toBe(true)
    expect(canRestoreSubmittedDraft(false, submittedScope, submittedScope, emptyDraft)).toBe(false)
    expect(
      canRestoreSubmittedDraft(true, { scope, generation: 2 }, submittedScope, emptyDraft)
    ).toBe(false)
    expect(
      canRestoreSubmittedDraft(true, submittedScope, submittedScope, { ...emptyDraft, text: 'new' })
    ).toBe(false)
    for (const choice of CONVERSATION_MODES) {
      const selected = getPendingComposerMode({ [scope]: choice }, scope)
      expect(
        getRestoredComposerMode({ conversationMode: { scope, mode: choice } }, scope, true)
      ).toBe(choice)
      const resolved = resolveComposerConversationMode(
        {
          workspaceId: 'ws-1',
          sessionId: null,
          hasActivePlanOrApproval: selected === 'plan',
          prefs: { defaultConversationMode: 'execute', nextBySession: {} }
        },
        selected
      )
      expect(resolved.mode).toBe(choice)
      expect(mapConversationModeToSendParams(resolved.mode)).toMatchObject({
        appMode: choice === 'chat' ? 'chat' : 'execute',
        enablePlanMode: choice === 'plan'
      })
    }
    const selection = { [scope]: 'chat' as const }
    for (const other of [
      makePendingComposerModeScope('ws-2', 'draft-1', 'project-1', '/one', 'home'),
      makePendingComposerModeScope('ws-1', 'draft-2', 'project-1', '/one', 'home'),
      makePendingComposerModeScope('ws-1', 'draft-1', 'project-2', '/one', 'home'),
      makePendingComposerModeScope('ws-1', 'draft-1', 'project-1', '/one', 'project')
    ]) {
      expect(getPendingComposerMode(selection, other)).toBeUndefined()
      expect(
        getRestoredComposerMode({ conversationMode: { scope, mode: 'code' } }, other, true)
      ).toBe('chat')
    }
    expect(getRestoredComposerMode(null, scope, true)).toBeUndefined()
    expect(getRestoredComposerMode({}, scope, true)).toBe('chat')
    expect(getRestoredComposerMode({ conversationMode: { scope, mode: 'acp' } }, scope, true)).toBe(
      'acp'
    )
    expect(
      getRestoredComposerMode({ conversationMode: { scope, mode: 'invalid' } }, scope, true)
    ).toBe('chat')
    expect(
      getRestoredComposerMode({ conversationMode: { scope, mode: 'plan' } }, scope, false)
    ).toBe('chat')
    expect(getPendingComposerMode({}, scope)).toBeUndefined()
    expect(makePendingComposerModeScope('ws-1', 'draft-1', 'project-1', '/two', 'home')).toBe(scope)
    expect(makePendingComposerModeScope('ws-1', 'draft-1', null, '/one', 'home')).not.toBe(
      makePendingComposerModeScope('ws-1', 'draft-1', null, '/two', 'home')
    )
    const otherScope = makePendingComposerModeScope('ws-1', 'draft-1', 'project-2', '/one', 'home')
    const bothSelections = { ...selection, [otherScope]: 'code' as const }
    expect(getPendingComposerMode(bothSelections, scope)).toBe('chat')
    expect(getPendingComposerMode(bothSelections, otherScope)).toBe('code')
    const prefs = { defaultConversationMode: 'execute' as const, nextBySession: {} }
    expect(
      resolveComposerConversationMode({ workspaceId: 'ws-1', sessionId: null, prefs }, 'chat').mode
    ).toBe('chat')
    expect(prefs.defaultConversationMode).toBe('execute')
    expect(
      resolveComposerConversationMode(
        { workspaceId: 'ws-1', sessionId: 'session-1', sessionAppMode: 'chat', prefs },
        'code'
      ).mode
    ).toBe('chat')
  })

  it('prioritizes code prompts only with a code mode and nonempty working folder', () => {
    for (const mode of CONVERSATION_MODES) {
      expect(shouldPrioritizeCodeQuickPrompts(mode, '/project')).toBe(mode === 'code')
    }
    expect(shouldPrioritizeCodeQuickPrompts('code', '  ')).toBe(false)
    expect(shouldPrioritizeCodeQuickPrompts('code')).toBe(false)
    expect(shouldShowCodeQuickPrompt('Write tests', '', true)).toBe(true)
    expect(shouldShowCodeQuickPrompt('Write tests', '', false)).toBe(false)
    expect(shouldShowCodeQuickPrompt('Write tests', ' TEST ', false)).toBe(true)
    expect(shouldShowCodeQuickPrompt('Write tests', 'bugs', true)).toBe(false)
  })

  it('keeps the global auto-approval action independent of the permission policy', () => {
    const layout = readFileSync('src/renderer/src/components/layout/Layout.tsx', 'utf8')
    const action = layout
      .split("id: 'workspace.toggle-auto-approve'")[1]
      ?.split('registerWorkbenchAction({')[0]
    expect(action).toContain('if (!confirmed) return')
    expect(action).toContain('updateSettings({ autoApprove: nextAutoApprove })')
    expect(action).not.toContain('permissionPolicy:')
  })

  it('rechecks palette mode restrictions at selection time', () => {
    const palette = readFileSync('src/renderer/src/components/layout/CommandPalette.tsx', 'utf8')
    expect(palette).toContain('disabled={Boolean(reason)}')
    expect(palette).toContain('getCurrentModeBlockReason(item)')
    expect(palette).toContain('useChatStore.getState().activeSessionId !== activeSessionId')
    expect(palette).toContain('useWorkspaceStore.getState().activeWorkspaceId !== workspaceId')
    expect(palette).toContain('selectSessionPendingApproval(agent, sessionId)')
    expect(palette).toContain('isProjectSession({ chatView: ui.chatView, session })')
  })

  it('blocks unsafe command palette mode choices', () => {
    const idle = {
      mode: 'chat' as const,
      hasActiveSession: true,
      isRunning: false,
      hasPendingApproval: false,
      hasActivePlan: false,
      projectScoped: true
    }
    expect(getPaletteModeBlockReason(idle)).toBeUndefined()
    expect(getPaletteModeBlockReason({ ...idle, hasActiveSession: false })).toBe('no-session')
    expect(getPaletteModeBlockReason({ ...idle, isRunning: true })).toBe('running')
    expect(getPaletteModeBlockReason({ ...idle, hasPendingApproval: true })).toBe(
      'pending-approval'
    )
    expect(getPaletteModeBlockReason({ ...idle, hasActivePlan: true })).toBe('active-plan')
    expect(
      getPaletteModeBlockReason({ ...idle, mode: 'plan', hasActivePlan: true })
    ).toBeUndefined()
    expect(getPaletteModeBlockReason({ ...idle, mode: 'plan', projectScoped: false })).toBe(
      'project-required'
    )
    expect(
      getPaletteModeBlockReason({ ...idle, mode: 'code', projectScoped: false })
    ).toBeUndefined()
    expect(getPaletteModeBlockReason({ ...idle, mode: 'acp', acpAvailable: false })).toBe(
      'acp-unavailable'
    )
    expect(getPaletteModeBlockReason({ ...idle, mode: 'acp', acpAvailable: true })).toBeUndefined()
  })

  it('blocks leaving a drafted plan only until review is decided', () => {
    expect(isPlanAwaitingDecision('drafting')).toBe(true)
    expect(isPlanAwaitingDecision('awaiting_review')).toBe(true)
    for (const status of [undefined, 'approved', 'implementing', 'completed', 'rejected']) {
      expect(isPlanAwaitingDecision(status)).toBe(false)
    }
  })

  it('exposes all five Phase 2 conversation modes including acp', () => {
    expect(CONVERSATION_MODES).toEqual(['chat', 'execute', 'code', 'plan', 'acp'])
    expect(isConversationMode('acp')).toBe(true)
    expect(isConversationMode('chat')).toBe(true)
    expect(isConversationMode('plan')).toBe(true)
    expect(isConversationMode('unknown')).toBe(false)
  })

  it('follows strict priority: running snapshot > active plan > override > history > default', () => {
    const key = makeSessionModeKey('ws-1', 's-1')

    expect(
      resolveEffectiveConversationMode({
        workspaceId: 'ws-1',
        sessionId: 's-1',
        isRunning: true,
        runningSnapshotMode: 'code',
        hasActivePlanOrApproval: true,
        prefs: { defaultConversationMode: 'chat', nextBySession: { [key]: 'execute' } }
      })
    ).toMatchObject({ mode: 'code', isLockedByRun: true, source: 'running-snapshot' })

    expect(
      resolveEffectiveConversationMode({
        workspaceId: 'ws-1',
        sessionId: 's-1',
        hasActivePlanOrApproval: true,
        prefs: { defaultConversationMode: 'chat', nextBySession: { [key]: 'execute' } }
      })
    ).toMatchObject({ mode: 'plan', source: 'active-plan' })

    expect(
      resolveEffectiveConversationMode({
        workspaceId: 'ws-1',
        sessionId: 's-1',
        sessionAppMode: 'execute',
        sessionTaskProfile: 'work',
        prefs: { defaultConversationMode: 'chat', nextBySession: { [key]: 'code' } }
      })
    ).toMatchObject({ mode: 'code', source: 'session-override' })
  })

  it('does not silently upgrade execute+work sessions to code and preserves legacy clarify', () => {
    expect(
      resolveEffectiveConversationMode({
        workspaceId: 'ws-1',
        sessionId: 's-work',
        sessionAppMode: 'execute',
        sessionTaskProfile: 'work'
      })
    ).toMatchObject({ mode: 'execute', isLegacyClarify: false, source: 'session-history' })

    expect(
      resolveEffectiveConversationMode({
        workspaceId: 'ws-1',
        sessionId: 's-clarify',
        sessionAppMode: 'clarify'
      })
    ).toMatchObject({ mode: 'chat', isLegacyClarify: true, source: 'session-history' })
  })

  it('blocks switching while running or awaiting approval and maps send params cleanly', () => {
    expect(canSwitchConversationMode({ isRunning: true })).toEqual({
      allowed: false,
      reason: 'running'
    })
    expect(canSwitchConversationMode({ hasPendingApproval: true })).toEqual({
      allowed: false,
      reason: 'pending-approval'
    })
    expect(canSwitchConversationMode({})).toEqual({ allowed: true })

    expect(mapConversationModeToSendParams('chat')).toEqual({
      appMode: 'chat',
      enablePlanMode: false
    })
    expect(mapConversationModeToSendParams('execute')).toEqual({
      appMode: 'execute',
      taskProfile: 'work',
      enablePlanMode: false
    })
    expect(mapConversationModeToSendParams('code')).toEqual({
      appMode: 'execute',
      taskProfile: 'code',
      enablePlanMode: false
    })
    expect(mapConversationModeToSendParams('plan')).toEqual({
      appMode: 'execute',
      enablePlanMode: true
    })
    expect(mapConversationModeToSendParams('acp')).toEqual({
      appMode: 'execute',
      taskProfile: 'code',
      enablePlanMode: false
    })
  })

  it('prunes deleted session overrides without touching other sessions', () => {
    const k1 = makeSessionModeKey('ws-1', 's-1')
    const k2 = makeSessionModeKey('ws-1', 's-2')
    const pruned = pruneSessionModeOverride({ [k1]: 'code', [k2]: 'plan' }, 'ws-1', 's-1')
    expect(pruned).toEqual({ [k2]: 'plan' })
  })
})
