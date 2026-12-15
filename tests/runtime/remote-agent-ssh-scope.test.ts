import { describe, expect, it } from 'vitest'
import {
  SshPtyAgentProvider,
  type SshPtyManagerLike,
  type SshPtySessionRecord
} from '../../src/main/remote/agents/ssh-pty-provider'
import type { AgentProviderContext } from '../../src/main/remote/agents/agent-session-types'

function createFakeSshManager(sessions: SshPtySessionRecord[]) {
  const byId = new Map(sessions.map((s) => [s.id, s]))
  const outListeners = new Set<(ev: { id: string; seq: number; data: string }) => void>()
  const exitListeners = new Set<(ev: { id: string; exitCode: number }) => void>()
  const writes: Array<{ id: string; data: string }> = []

  const manager: SshPtyManagerLike = {
    list: (workspaceId) =>
      [...byId.values()].filter((s) => !workspaceId || s.workspaceId === workspaceId),
    get: (id) => byId.get(id),
    input: (id, data) => {
      writes.push({ id, data })
      return { success: true }
    },
    resize: () => ({ success: true }),
    onOutput: (l) => {
      outListeners.add(l)
      return () => outListeners.delete(l)
    },
    onExit: (l) => {
      exitListeners.add(l)
      return () => exitListeners.delete(l)
    }
  }

  return {
    manager,
    writes,
    emitOutput: (id: string, seq: number, data: string) => {
      outListeners.forEach((l) => l({ id, seq, data }))
    }
  }
}

const baseCtx: AgentProviderContext = {
  accountId: 'acc-1',
  sourceNodeId: 'node-mobile',
  targetNodeId: 'node-desktop',
  connectionId: 'conn-1',
  grantId: 'grant-1',
  allowedActions: new Set(['terminal.read', 'terminal.input', 'terminal.resize'])
}

describe('T20: SshPtyAgentProvider scope, read-only default, and workspace revocation', () => {
  it('hides SSH sessions until sshSharingEnabled is explicitly turned on', () => {
    let sharing = false
    const { manager } = createFakeSshManager([
      {
        id: 'ssh-1',
        connectionId: 'conn-prod',
        workspaceId: 'ws-team-a',
        title: 'Prod Bastion',
        hostLabel: 'bastion.internal',
        cols: 80,
        rows: 24,
        createdAt: Date.now(),
        nextSeq: 2,
        firstAvailableSeq: 1,
        buffer: [{ seq: 1, data: 'welcome\n' }]
      }
    ])

    const provider = new SshPtyAgentProvider({
      nodeId: 'node-desktop',
      manager,
      isSshSharingEnabled: () => sharing,
      isWorkspaceAuthorized: (ws) => ws === 'ws-team-a'
    })

    expect(provider.listSessions(baseCtx)).toHaveLength(0)
    expect(provider.listProfiles()).toHaveLength(0)

    sharing = true
    const list = provider.listSessions(baseCtx)
    expect(list).toHaveLength(1)
    expect(list[0].capabilities).toEqual(['terminal.read'])
    // Ensure summary contains no credential keys
    expect(JSON.stringify(list[0])).not.toMatch(/privateKey|password|passphrase/i)
  })

  it('defaults to read-only and immediately disconnects active streams on workspace revocation', async () => {
    const authorized = new Set(['ws-team-a'])
    const { manager, emitOutput } = createFakeSshManager([
      {
        id: 'ssh-1',
        connectionId: 'conn-prod',
        workspaceId: 'ws-team-a',
        title: 'Prod Bastion',
        hostLabel: 'bastion.internal',
        cols: 80,
        rows: 24,
        createdAt: Date.now(),
        nextSeq: 2,
        firstAvailableSeq: 1,
        buffer: [{ seq: 1, data: 'welcome\n' }]
      }
    ])

    const provider = new SshPtyAgentProvider({
      nodeId: 'node-desktop',
      manager,
      isSshSharingEnabled: () => true,
      isWorkspaceAuthorized: (ws) => authorized.has(ws)
    })

    // Read-only by default -> input denied
    await expect(provider.terminalInput(baseCtx, 'ssh-1', 'ls\n')).rejects.toThrow(/read-only/)

    const attachment = await provider.attach(baseCtx, 'ssh-1')
    const received: string[] = []
    attachment.subscribe((ev) => {
      if (ev.eventType === 'terminal.output') {
        received.push(String(ev.payload.data))
      }
    })

    emitOutput('ssh-1', 2, 'ok-before-revoke\n')
    expect(received).toEqual(['ok-before-revoke\n'])

    // Revoke workspace -> active attachment disconnects immediately
    authorized.delete('ws-team-a')
    const disconnectedCount = provider.revokeWorkspace('ws-team-a')
    expect(disconnectedCount).toBe(1)

    emitOutput('ssh-1', 3, 'must-not-deliver-after-revoke\n')
    expect(received).toEqual(['ok-before-revoke\n'])
    expect(provider.listSessions(baseCtx)).toHaveLength(0)
  })
})
