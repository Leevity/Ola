import { describe, expect, it } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isAuthorizedDesktopRuntimeTool } from '../../src/main/runtime/runtime-tool-authorization'
import type { RunSpec } from '../../src/shared/runtime/contracts'

const run = (taskId: string, unattended = true): RunSpec => ({
  runId: 'run',
  taskId,
  requestId: 'request',
  traceId: 'trace',
  sessionId: 'session',
  workspaceId: 'local-personal',
  environmentId: 'local',
  prompt: 'prompt',
  unattended,
  modelSource: { kind: 'local', providerId: 'provider', modelId: 'model' }
})

describe('desktop runtime tool authorization', () => {
  it('allows reads and the fixed Cron notification capability', () => {
    expect(
      isAuthorizedDesktopRuntimeTool({
        run: run('cron:job'),
        tool: { name: 'Read', effect: 'read' },
        input: {}
      })
    ).toBe(true)
    expect(
      isAuthorizedDesktopRuntimeTool({
        run: run('cron:job'),
        tool: { name: 'Notify', effect: 'write' },
        input: {}
      })
    ).toBe(true)
  })

  it('requires explicit policy grants for Cron filesystem and shell side effects', () => {
    const policy = {
      enabled: true,
      whitelistedTools: ['Write'],
      bashAllowRules: [{ pattern: 'git status*', mode: 'wildcard' as const }],
      bashDenyRules: []
    }
    expect(
      isAuthorizedDesktopRuntimeTool({
        run: run('cron:job'),
        tool: { name: 'Write', effect: 'write' },
        input: { path: 'x' },
        permissionPolicy: policy
      })
    ).toBe(true)
    expect(
      isAuthorizedDesktopRuntimeTool({
        run: run('cron:job'),
        tool: { name: 'Bash', effect: 'write' },
        input: { command: 'git status --short' },
        permissionPolicy: policy
      })
    ).toBe(true)
    expect(
      isAuthorizedDesktopRuntimeTool({
        run: run('cron:job'),
        tool: { name: 'Bash', effect: 'write' },
        input: { command: 'rm -rf x' },
        permissionPolicy: policy
      })
    ).toBe(false)
    expect(
      isAuthorizedDesktopRuntimeTool({
        run: run('chat:job'),
        tool: { name: 'Write', effect: 'write' },
        input: { path: 'x' },
        permissionPolicy: policy
      })
    ).toBe(false)
  })

  it('only authorizes channel writes for the exact Main-bound target', () => {
    const channelRun = {
      ...run('channel:auto-reply'),
      toolNames: [
        'PluginSendMessage',
        'PluginReplyMessage',
        'FeishuSendImage',
        'FeishuSendFile',
        'FeishuBitableCreateRecords'
      ],
      channelContext: { pluginId: 'plugin-a', chatId: 'chat-a', messageId: 'message-a' }
    }
    expect(
      isAuthorizedDesktopRuntimeTool({
        run: channelRun,
        tool: { name: 'PluginSendMessage', effect: 'write' },
        input: { plugin_id: 'plugin-a', chat_id: 'chat-a', content: 'hello' }
      })
    ).toBe(true)
    expect(
      isAuthorizedDesktopRuntimeTool({
        run: channelRun,
        tool: { name: 'FeishuBitableCreateRecords', effect: 'write' },
        input: {
          plugin_id: 'plugin-a',
          app_token: 'app-a',
          table_id: 'table-a',
          records: [{ Name: 'Ada' }]
        }
      })
    ).toBe(true)
    expect(
      isAuthorizedDesktopRuntimeTool({
        run: channelRun,
        tool: { name: 'FeishuSendFile', effect: 'write' },
        input: { plugin_id: 'plugin-a', chat_id: 'chat-a', file_path: '/tmp/a.pdf' }
      })
    ).toBe(true)
    expect(
      isAuthorizedDesktopRuntimeTool({
        run: channelRun,
        tool: { name: 'PluginReplyMessage', effect: 'write' },
        input: {
          plugin_id: 'plugin-a',
          chat_id: 'chat-a',
          message_id: 'message-b',
          content: 'hello'
        }
      })
    ).toBe(false)
    expect(
      isAuthorizedDesktopRuntimeTool({
        run: channelRun,
        tool: { name: 'FeishuSendImage', effect: 'write' },
        input: {
          plugin_id: 'plugin-a',
          chat_id: 'chat-a',
          file_path: '/tmp/image.png'
        }
      })
    ).toBe(true)
  })

  it('authorizes translation buffer writes only for an interactive translation run', () => {
    const translationRun = {
      ...run('translation-task', false),
      toolNames: ['Write', 'Edit', 'Read', 'FileRead'],
      translationContext: { sourceLanguage: 'auto', targetLanguage: 'en' }
    }
    expect(
      isAuthorizedDesktopRuntimeTool({
        run: translationRun,
        tool: { name: 'Write', effect: 'write' },
        input: { content: 'hello' }
      })
    ).toBe(true)
    expect(
      isAuthorizedDesktopRuntimeTool({
        run: { ...translationRun, unattended: true },
        tool: { name: 'Write', effect: 'write' },
        input: { content: 'hello' }
      })
    ).toBe(false)
  })

  it('requires an explicit interactive tool snapshot for prompt optimization writes', () => {
    const optimizerRun = { ...run('optimizer-task', false), toolNames: ['WriteOptimizedPrompts'] }
    expect(
      isAuthorizedDesktopRuntimeTool({
        run: optimizerRun,
        tool: { name: 'WriteOptimizedPrompts', effect: 'write' },
        input: { options: [] }
      })
    ).toBe(true)
    expect(
      isAuthorizedDesktopRuntimeTool({
        run: { ...optimizerRun, unattended: true },
        tool: { name: 'WriteOptimizedPrompts', effect: 'write' },
        input: { options: [] }
      })
    ).toBe(false)
  })
  it('applies capability policy as a deny gate on interactive write tools', () => {
    // A translation run grants Write in its snapshot, but the shared Capability
    // policy still vetoes path escapes — foreground runs no longer bypass it.
    const root = mkdtempSync(join(tmpdir(), 'ola-auth-'))
    const translationRun = {
      ...run('translation-task', false),
      toolNames: ['Write'],
      workingDirectory: root,
      translationContext: { sourceLanguage: 'auto', targetLanguage: 'en' }
    }
    const policy = {
      enabled: true,
      whitelistedTools: [],
      bashAllowRules: [],
      bashDenyRules: []
    }
    // A contained path keeps the snapshot-based allowance.
    expect(
      isAuthorizedDesktopRuntimeTool({
        run: translationRun,
        tool: { name: 'Write', effect: 'write' },
        input: { path: join(root, 'notes', 'todo.md') },
        permissionPolicy: policy
      })
    ).toBe(true)
    // A path escaping the working directory is denied by the capability policy.
    expect(
      isAuthorizedDesktopRuntimeTool({
        run: translationRun,
        tool: { name: 'Write', effect: 'write' },
        input: { path: '../outside/leak.txt' },
        permissionPolicy: policy
      })
    ).toBe(false)
  })

  it('gates desktop automation mutations and enforces Fail-Closed on unattended runs', () => {
    const interactive = run('task', false)
    interactive.conversationMode = 'execute'
    interactive.toolNames = ['desktop_open', 'desktop_act', 'desktop_observe']
    const background = run('cron:job')
    background.conversationMode = 'execute'
    background.toolNames = ['desktop_open', 'desktop_act', 'desktop_observe']
    const grantedPolicy = {
      enabled: true,
      whitelistedTools: ['desktop_open', 'desktop_act'],
      bashAllowRules: [],
      bashDenyRules: []
    }
    // false here means "ask the user" for interactive mutations that are not fast-path allow.
    expect(
      isAuthorizedDesktopRuntimeTool({
        run: interactive,
        tool: { name: 'desktop_open', effect: 'write' },
        input: { target: 'TextEdit' }
      })
    ).toBe(false)
    expect(
      isAuthorizedDesktopRuntimeTool({
        run: interactive,
        tool: { name: 'desktop_act', effect: 'write' },
        input: { steps: [{ kind: 'press_key', keys: ['cmd', 'q'] }] }
      })
    ).toBe(false)
    // A remembered grant or a Cron whitelist entry must not self-authorize unattended mutations.
    expect(
      isAuthorizedDesktopRuntimeTool({
        run: background,
        tool: { name: 'desktop_open', effect: 'write' },
        input: { target: 'TextEdit' },
        permissionPolicy: grantedPolicy
      })
    ).toBe(false)
    expect(
      isAuthorizedDesktopRuntimeTool({
        run: background,
        tool: { name: 'desktop_act', effect: 'write' },
        input: { steps: [{ kind: 'click', x: 10, y: 20 }] },
        permissionPolicy: grantedPolicy
      })
    ).toBe(false)
    // Observation stays a read, so it keeps the read-only allowance.
    expect(
      isAuthorizedDesktopRuntimeTool({
        run: background,
        tool: { name: 'desktop_observe', effect: 'read' },
        input: {}
      })
    ).toBe(true)
  })

  it('auto-authorizes interactive workspace-confined edits and read-only git diagnostics while gating destructive commands', () => {
    const root = mkdtempSync(join(tmpdir(), 'ola-smart-auth-'))
    const interactive = {
      ...run('interactive-task', false),
      workingDirectory: root,
      toolNames: ['Write', 'Edit', 'NotebookEdit', 'Bash', 'PowerShell']
    }
    expect(
      isAuthorizedDesktopRuntimeTool({
        run: interactive,
        tool: { name: 'Edit', effect: 'write' },
        input: { path: join(root, 'src', 'app.ts') }
      })
    ).toBe(true)
    expect(
      isAuthorizedDesktopRuntimeTool({
        run: interactive,
        tool: { name: 'Write', effect: 'write' },
        input: { path: '../escape.ts' }
      })
    ).toBe(false)
    expect(
      isAuthorizedDesktopRuntimeTool({
        run: interactive,
        tool: { name: 'Bash', effect: 'write' },
        input: { command: 'git status --short' }
      })
    ).toBe(true)
    expect(
      isAuthorizedDesktopRuntimeTool({
        run: interactive,
        tool: { name: 'Bash', effect: 'write' },
        input: { command: 'git diff --stat' }
      })
    ).toBe(true)
    expect(
      isAuthorizedDesktopRuntimeTool({
        run: interactive,
        tool: { name: 'Bash', effect: 'write' },
        input: { command: 'git push --force origin main' }
      })
    ).toBe(false)
    expect(
      isAuthorizedDesktopRuntimeTool({
        run: interactive,
        tool: { name: 'Bash', effect: 'write' },
        input: { command: 'rm -rf dist' }
      })
    ).toBe(false)
  })
})
