import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  MAX_REMOTE_AGENT_FRAME_BYTES,
  createRemoteAgentError,
  isRemoteAgentRpcKind,
  parseRemoteAgentRpc,
  parseRemoteAgentScope
} from '../../src/shared/remote-agent-protocol'
import {
  OLA_REMOTE_RPC_VERSION,
  REMOTE_HOST_CAPABILITIES
} from '../../src/shared/remote-terminal-protocol'

const FIXTURE_DIR = resolve(process.cwd(), 'tests/fixtures/remote-agent/v1')

function loadFixture<T>(filename: string): T {
  return JSON.parse(readFileSync(resolve(FIXTURE_DIR, filename), 'utf8')) as T
}

describe('remote-agent-protocol v1 contract', () => {
  it('keeps legacy host capabilities intact and registers agent.discovery', () => {
    expect(REMOTE_HOST_CAPABILITIES).toContain('acp.attach')
    expect(REMOTE_HOST_CAPABILITIES).toContain('terminal.attach')
    expect(REMOTE_HOST_CAPABILITIES).toContain('workspace.read')
    expect(REMOTE_HOST_CAPABILITIES).toContain('agent.discovery')
  })

  it('accepts all valid request fixtures', () => {
    const data = loadFixture<{ cases: Array<{ name: string; frame: unknown }> }>(
      'valid-requests.json'
    )
    expect(data.cases.length).toBeGreaterThanOrEqual(16)
    for (const item of data.cases) {
      const parsed = parseRemoteAgentRpc(item.frame)
      expect(parsed.ok, `Expected valid request fixture ${item.name}`).toBe(true)
      if (parsed.ok) {
        expect(isRemoteAgentRpcKind(parsed.message.kind)).toBe(true)
        expect(parsed.message.version).toBe(OLA_REMOTE_RPC_VERSION)
      }
    }
  })

  it('accepts all valid response and event fixtures', () => {
    const data = loadFixture<{ cases: Array<{ name: string; frame: unknown }> }>(
      'valid-responses-and-events.json'
    )
    expect(data.cases.length).toBeGreaterThanOrEqual(10)
    for (const item of data.cases) {
      const parsed = parseRemoteAgentRpc(item.frame)
      expect(parsed.ok, `Expected valid response/event fixture ${item.name}`).toBe(true)
    }
  })

  it('rejects all invalid frame fixtures with expected error codes', () => {
    const data = loadFixture<{
      cases: Array<{ name: string; expectedCode: string; frame: unknown }>
    }>('invalid-frames.json')
    for (const item of data.cases) {
      const parsed = parseRemoteAgentRpc(item.frame)
      expect(parsed.ok, `Expected invalid fixture ${item.name} to fail`).toBe(false)
      if (!parsed.ok) {
        expect(parsed.code).toBe(item.expectedCode)
      }
    }
  })

  it('rejects oversized frames exceeding 64 KiB', () => {
    const hugeText = 'x'.repeat(MAX_REMOTE_AGENT_FRAME_BYTES + 1024)
    const parsed = parseRemoteAgentRpc({
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'agent.prompt',
      requestId: 'req-huge',
      grantId: 'grant-1',
      workspaceId: 'ws-1',
      sessionId: 'as-1',
      expectedEpoch: 'ep-1',
      text: hugeText
    })
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) {
      expect(parsed.code).toBe('INVALID_REQUEST')
      expect(parsed.requestId).toBe('req-huge')
    }
  })

  it('validates capability ticket scopes and rejects wildcard empty scopes', () => {
    const data = loadFixture<{
      validScopes: Array<{ name: string; scope: unknown }>
      invalidScopes: Array<{ name: string; scope: unknown }>
    }>('ticket-scopes.json')

    for (const item of data.validScopes) {
      const parsed = parseRemoteAgentScope(item.scope)
      expect(parsed, `Expected valid scope ${item.name}`).not.toBeNull()
    }
    for (const item of data.invalidScopes) {
      const parsed = parseRemoteAgentScope(item.scope)
      expect(parsed, `Expected invalid scope ${item.name} to be rejected`).toBeNull()
    }
  })

  it('creates canonical agent.error envelopes without stack traces', () => {
    const err = createRemoteAgentError('TOKEN_EXPIRED', 'Capability ticket expired', {
      requestId: 'req-exp-1',
      retryable: false
    })
    const parsed = parseRemoteAgentRpc(err)
    expect(parsed.ok).toBe(true)
    expect(err).toEqual({
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'agent.error',
      requestId: 'req-exp-1',
      code: 'TOKEN_EXPIRED',
      retryable: false,
      message: 'Capability ticket expired'
    })
  })
})
