import { describe, expect, it } from 'vitest'
import { createAcpRunEventAdapter } from '../../src/shared/acp/run-event-adapter'
import {
  createTsRuntimeProjectionState,
  projectTsRuntimeEvents
} from '../../src/renderer/src/lib/ipc/ts-runtime-projection'
import {
  projectAcpEvent,
  resetAcpProjectionSession
} from '../../src/renderer/src/lib/acp/acp-projection'

describe('ACP RunEvent adapter and unified projection', () => {
  it('adapts ACP lifecycle, deltas, tool calls, usage, and permissions onto canonical RunEvent + PendingRuntimeInteraction', () => {
    const adapter = createAcpRunEventAdapter({
      runId: 'run-acp-1',
      workspaceId: 'ws-1',
      traceId: 'trace-1',
      now: () => 1_700_000_000_000
    })
    const projState = createTsRuntimeProjectionState()

    const frames = [
      adapter.adapt({ type: 'acp:status', sessionId: 's1', status: 'running' }),
      adapter.adapt({
        type: 'acp:delta',
        sessionId: 's1',
        messageId: 'm1',
        channel: 'thought',
        text: 'checking files'
      }),
      adapter.adapt({
        type: 'acp:delta',
        sessionId: 's1',
        messageId: 'm1',
        channel: 'text',
        text: 'Found issue'
      }),
      adapter.adapt({
        type: 'acp:tool_call',
        sessionId: 's1',
        callId: 'c1',
        name: 'Edit',
        category: 'edit',
        status: 'running',
        inputSummary: 'src/app.ts'
      }),
      adapter.adapt({
        type: 'acp:permission_request',
        sessionId: 's1',
        request: {
          requestId: 'req-1',
          sessionId: 's1',
          toolName: 'Edit',
          title: 'Allow editing src/app.ts?',
          options: [{ optionId: 'allow', label: 'Allow', kind: 'allow_once' }]
        }
      }),
      adapter.adapt({
        type: 'acp:tool_call',
        sessionId: 's1',
        callId: 'c1',
        name: 'Edit',
        category: 'edit',
        status: 'completed',
        diffPaths: ['src/app.ts']
      }),
      adapter.adapt({
        type: 'acp:usage',
        sessionId: 's1',
        usage: {
          inputTokens: 100,
          outputTokens: 50,
          cacheReadTokens: 20,
          cacheWriteTokens: 10,
          reasoningTokens: 5
        }
      }),
      adapter.adapt({ type: 'acp:turn_done', sessionId: 's1', stopReason: 'end_turn' })
    ]

    const runEvents = frames.flatMap((frame) => frame.runEvents)
    const interactions = frames.flatMap((frame) => (frame.interaction ? [frame.interaction] : []))
    expect(interactions).toHaveLength(1)
    expect(interactions[0]).toMatchObject({
      runId: 'run-acp-1',
      workspaceId: 'ws-1',
      interactionId: 'req-1',
      kind: 'tool-approval'
    })

    const projected = projectTsRuntimeEvents(runEvents, projState)
    expect(projected).toEqual([
      { type: 'message_start' },
      { type: 'thinking_delta', thinking: 'checking files' },
      { type: 'text_delta', text: 'Found issue' },
      {
        type: 'tool_use_generated',
        toolUseBlock: {
          id: 'c1',
          name: 'Edit',
          input: { category: 'edit', summary: 'src/app.ts' }
        }
      },
      {
        type: 'tool_call_result',
        toolCall: {
          id: 'c1',
          name: 'Edit',
          input: { category: 'edit', summary: 'src/app.ts' },
          status: 'completed',
          output: 'src/app.ts',
          requiresApproval: false,
          completedAt: 1_700_000_000_000
        }
      },
      {
        type: 'message_end',
        usage: {
          inputTokens: 100,
          outputTokens: 50,
          contextTokens: 100,
          cacheReadTokens: 20,
          cacheCreationTokens: 10,
          reasoningTokens: 5
        }
      },
      { type: 'loop_end', reason: 'completed' }
    ])
  })

  it('projects ACP events through projectAcpEvent backwards-compatibly', () => {
    const sid = 'acp-proj-compat'
    resetAcpProjectionSession(sid)

    expect(
      projectAcpEvent({
        type: 'acp:delta',
        sessionId: sid,
        messageId: 'm-1',
        channel: 'text',
        text: 'hello'
      })
    ).toEqual({ kind: 'text', id: 'm-1', text: 'hello' })

    expect(
      projectAcpEvent({
        type: 'acp:tool_call',
        sessionId: sid,
        callId: 'c-1',
        name: 'Read',
        category: 'read',
        status: 'completed',
        diffPaths: ['README.md']
      })
    ).toEqual({
      kind: 'tool',
      id: 'c-1',
      name: 'Read',
      category: 'read',
      status: 'completed',
      paths: ['README.md']
    })

    resetAcpProjectionSession(sid)
  })
})
