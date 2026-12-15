import { describe, expect, it } from 'vitest'
import type {
  RemoteAgentRpcMessage,
  RemoteAgentSessionSummary
} from '../../src/shared/remote-agent-protocol'
import { attachStreamWithReplay } from '../../src/main/remote/agents/agent-stream-broker'
import type { AgentProviderStreamEvent } from '../../src/main/remote/agents/agent-session-types'

const baseSummary: RemoteAgentSessionSummary = {
  sessionId: 'local-pty:p1',
  nodeId: 'd1',
  workspaceId: 'ws-1',
  workspaceLabel: 'ws-1',
  provider: 'local-pty',
  agentName: 'zsh',
  title: 'Shell',
  state: 'running',
  stateSource: 'process',
  capabilities: ['terminal.read'],
  pendingApprovalCount: 0,
  epoch: 'ep-1',
  revision: 10,
  createdAt: '2026-12-14T10:00:00Z',
  updatedAt: '2026-12-14T10:00:05Z'
}

describe('attachStreamWithReplay (T08)', () => {
  it('buffers live events emitted during snapshot so none are lost, then emits live', async () => {
    const sent: RemoteAgentRpcMessage[] = []
    let listener: ((ev: AgentProviderStreamEvent) => void) | null = null

    const handle = await attachStreamWithReplay({
      connectionId: 'conn-1',
      subscriptionId: 'sub-1',
      send: (_c, msg) => sent.push(msg),
      attachment: {
        sessionId: 'local-pty:p1',
        streamId: 'stdout',
        epoch: 'ep-1',
        subscribe: (cb) => {
          listener = cb
          return () => {
            listener = null
          }
        },
        getSnapshot: async () => {
          // Simulate event seq 11 arriving while snapshot (highWaterSeq=10) is in flight
          listener?.({
            streamId: 'stdout',
            epoch: 'ep-1',
            seq: 11,
            timestamp: '2026-12-14T10:00:06Z',
            eventType: 'terminal.output',
            payload: { data: 'during-snapshot\n' }
          })
          return {
            streamId: 'stdout',
            epoch: 'ep-1',
            highWaterSeq: 10,
            firstAvailableSeq: 1,
            summary: baseSummary,
            entries: [],
            pendingApprovals: []
          }
        },
        detach: () => undefined
      }
    })

    expect(sent.map((m) => m.kind)).toEqual([
      'agent.session.snapshot',
      'agent.event',
      'agent.session.live'
    ])
    const bufferedEv = sent[1]
    expect(bufferedEv.kind === 'agent.event' && bufferedEv.seq).toBe(11)
    handle.stop()
  })

  it('emits explicit agent.stream.gap when cursor precedes firstAvailableSeq - 1 and pauses slow consumers', async () => {
    const sent: RemoteAgentRpcMessage[] = []
    let listener: ((ev: AgentProviderStreamEvent) => void) | null = null

    const handle = await attachStreamWithReplay({
      connectionId: 'conn-1',
      subscriptionId: 'sub-2',
      requestedCursor: { streamId: 'stdout', epoch: 'ep-1', seq: 2 },
      maxUnackedEvents: 2,
      send: (_c, msg) => sent.push(msg),
      attachment: {
        sessionId: 'local-pty:p1',
        streamId: 'stdout',
        epoch: 'ep-1',
        subscribe: (cb) => {
          listener = cb
          return () => {
            listener = null
          }
        },
        getSnapshot: () => ({
          streamId: 'stdout',
          epoch: 'ep-1',
          highWaterSeq: 50,
          firstAvailableSeq: 40,
          summary: baseSummary,
          entries: [],
          pendingApprovals: []
        }),
        detach: () => undefined
      }
    })

    expect(sent.map((m) => m.kind)).toEqual([
      'agent.stream.gap',
      'agent.session.snapshot',
      'agent.session.live'
    ])

    // Slow consumer exceeds maxUnackedEvents=2 -> stream pauses with RATE_LIMITED
    const emit = listener as ((ev: AgentProviderStreamEvent) => void) | null
    for (let seq = 51; seq <= 54; seq += 1) {
      emit?.({
        streamId: 'stdout',
        epoch: 'ep-1',
        seq,
        timestamp: '2026-12-14T10:00:10Z',
        eventType: 'terminal.output',
        payload: { data: `line-${seq}\n` }
      })
    }
    expect(handle.isPaused()).toBe(true)
    expect(sent.some((m) => m.kind === 'agent.error' && m.code === 'RATE_LIMITED')).toBe(true)
    handle.stop()
  })
})
