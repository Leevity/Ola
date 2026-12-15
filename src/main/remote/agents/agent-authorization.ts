import { createPublicKey, randomUUID, verify } from 'node:crypto'
import {
  parseRemoteAgentScope,
  type RemoteAgentAction,
  type RemoteAgentScope
} from '../../../shared/remote-agent-protocol'
import { RemoteAgentError } from './agent-session-types'

export interface VerifiedMeshTicketClaims {
  ticketId: string
  accountId: string
  subjectNodeId: string
  targetNodeId: string
  sessionId: string
  capabilities: string[]
  scope?: RemoteAgentScope
  issuedAt: number
  expiresAt: number
}

export interface ActiveAgentGrant {
  grantId: string
  connectionId: string
  connectionEpoch: string
  accountId: string
  sourceNodeId: string
  targetNodeId: string
  scope: RemoteAgentScope
  expiresAtMs: number
  writeDisabled: boolean
  revoked: boolean
}

export interface AgentFeatureFlags {
  agentHubEnabled: boolean
  externalAcpSharingEnabled: boolean
  terminalWriteEnabled: boolean
}

export type TicketVerifier = (ticket: string) => VerifiedMeshTicketClaims

const WRITE_ACTIONS = new Set<RemoteAgentAction>([
  'session.create',
  'session.prompt',
  'session.cancel',
  'session.resume',
  'approval.resolve',
  'terminal.input',
  'terminal.resize',
  'task.submit',
  'task.cancel',
  'task.route',
  'task.reassign',
  'notification.ack'
])

const SESSION_SCOPED_WRITE_ACTIONS = new Set<RemoteAgentAction>([
  'session.prompt',
  'session.cancel',
  'session.resume',
  'approval.resolve',
  'terminal.input',
  'terminal.resize'
])

/**
 * Verifies an Ed25519-signed Mesh capability ticket issued by Ola-admin.
 * Format: `<base64url(jsonPayload)>.<base64url(ed25519Signature)>`.
 */
export function createEd25519TicketVerifier(
  getControlPlanePublicKeyBase64Url: () => string | null,
  expectedTargetNodeId?: string | (() => string | null | undefined)
): TicketVerifier {
  return (ticket: string): VerifiedMeshTicketClaims => {
    const pubText = getControlPlanePublicKeyBase64Url()?.trim()
    if (!pubText) {
      throw new RemoteAgentError('AUTH_REQUIRED', 'Control-plane verification key is unavailable')
    }
    const parts = ticket.split('.')
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      throw new RemoteAgentError('AUTH_REQUIRED', 'Malformed capability ticket')
    }
    const rawPub = Buffer.from(pubText, 'base64url')
    if (rawPub.length !== 32) {
      throw new RemoteAgentError('AUTH_REQUIRED', 'Invalid control-plane public key')
    }
    // Wrap 32-byte raw Ed25519 key into SubjectPublicKeyInfo DER header
    const spkiPrefix = Buffer.from('302a300506032b6570032100', 'hex')
    const publicKey = createPublicKey({
      key: Buffer.concat([spkiPrefix, rawPub]),
      format: 'der',
      type: 'spki'
    })
    const sig = Buffer.from(parts[1], 'base64url')
    if (sig.length !== 64 || !verify(null, Buffer.from(parts[0], 'utf8'), publicKey, sig)) {
      throw new RemoteAgentError('AUTH_REQUIRED', 'Invalid capability ticket signature')
    }

    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')) as Record<
        string,
        unknown
      >
    } catch {
      throw new RemoteAgentError('AUTH_REQUIRED', 'Invalid capability ticket payload')
    }

    const nowSec = Math.floor(Date.now() / 1000)
    const expiresAt = typeof parsed.expiresAt === 'number' ? parsed.expiresAt : 0
    if (expiresAt <= nowSec) {
      throw new RemoteAgentError('TOKEN_EXPIRED', 'Capability ticket has expired')
    }
    const accountId = typeof parsed.accountId === 'string' ? parsed.accountId : ''
    const subjectNodeId = typeof parsed.subjectNodeId === 'string' ? parsed.subjectNodeId : ''
    const targetNodeId = typeof parsed.targetNodeId === 'string' ? parsed.targetNodeId : ''
    const sessionId = typeof parsed.sessionId === 'string' ? parsed.sessionId : ''
    const ticketId = typeof parsed.ticketId === 'string' ? parsed.ticketId : ''
    const capabilities = Array.isArray(parsed.capabilities)
      ? parsed.capabilities.filter((c): c is string => typeof c === 'string')
      : []

    if (!accountId || !subjectNodeId || !targetNodeId || !sessionId || !ticketId) {
      throw new RemoteAgentError('AUTH_REQUIRED', 'Incomplete capability ticket claims')
    }
    const resolvedExpectedTargetNodeId =
      typeof expectedTargetNodeId === 'function'
        ? expectedTargetNodeId()?.trim() || undefined
        : expectedTargetNodeId?.trim() || undefined
    if (resolvedExpectedTargetNodeId && targetNodeId !== resolvedExpectedTargetNodeId) {
      throw new RemoteAgentError('DEVICE_FORBIDDEN', 'Ticket target node does not match this host')
    }

    let scope: RemoteAgentScope | undefined
    if (parsed.scope !== undefined && parsed.scope !== null) {
      const validated = parseRemoteAgentScope(parsed.scope)
      if (!validated) {
        throw new RemoteAgentError('CAPABILITY_DENIED', 'Invalid or empty agent scope in ticket')
      }
      scope = validated
    }

    return {
      ticketId,
      accountId,
      subjectNodeId,
      targetNodeId,
      sessionId,
      capabilities,
      scope,
      issuedAt: typeof parsed.issuedAt === 'number' ? parsed.issuedAt : nowSec,
      expiresAt
    }
  }
}

export class AgentAuthorizationService {
  private readonly grants = new Map<string, ActiveAgentGrant>()
  private readonly connectionEpochs = new Map<string, string>()
  private readonly verifier: TicketVerifier
  private readonly getFlags: () => AgentFeatureFlags
  private readonly isRemoteAllowed: () => boolean

  constructor(options: {
    verifier: TicketVerifier
    getFlags?: () => AgentFeatureFlags
    isRemoteAllowed?: () => boolean
  }) {
    this.verifier = options.verifier
    this.getFlags =
      options.getFlags ??
      (() => ({
        agentHubEnabled: true,
        externalAcpSharingEnabled: true,
        terminalWriteEnabled: false
      }))
    this.isRemoteAllowed = options.isRemoteAllowed ?? (() => true)
  }

  bindTicket(connectionId: string, ticket: string): ActiveAgentGrant {
    if (!this.isRemoteAllowed()) {
      throw new RemoteAgentError('DEVICE_FORBIDDEN', 'Remote control is disabled on this desktop')
    }
    const flags = this.getFlags()
    if (!flags.agentHubEnabled) {
      throw new RemoteAgentError(
        'CAPABILITY_DENIED',
        'Remote Agent Hub is disabled on this desktop'
      )
    }

    const claims = this.verifier(ticket)
    if (!claims.scope || claims.scope.actions.length === 0) {
      throw new RemoteAgentError(
        'CAPABILITY_DENIED',
        'Capability ticket must carry an explicit non-empty agent scope'
      )
    }

    const connectionEpoch = `ce-${randomUUID().slice(0, 8)}`
    this.connectionEpochs.set(connectionId, connectionEpoch)

    const grant: ActiveAgentGrant = {
      grantId: `grant-${randomUUID().replaceAll('-', '').slice(0, 16)}`,
      connectionId,
      connectionEpoch,
      accountId: claims.accountId,
      sourceNodeId: claims.subjectNodeId,
      targetNodeId: claims.targetNodeId,
      scope: claims.scope,
      expiresAtMs: claims.expiresAt * 1000,
      writeDisabled: false,
      revoked: false
    }
    this.grants.set(grant.grantId, grant)
    return grant
  }

  authorize(
    connectionId: string,
    grantId: string,
    action: RemoteAgentAction,
    target?: { workspaceId?: string; sessionId?: string; provider?: string }
  ): ActiveAgentGrant {
    if (!this.isRemoteAllowed()) {
      throw new RemoteAgentError('DEVICE_FORBIDDEN', 'Remote access has been revoked')
    }
    const flags = this.getFlags()
    if (!flags.agentHubEnabled) {
      throw new RemoteAgentError('CAPABILITY_DENIED', 'Remote Agent Hub is disabled')
    }
    const grant = this.grants.get(grantId)
    if (!grant || grant.connectionId !== connectionId) {
      throw new RemoteAgentError('AUTH_REQUIRED', 'Unknown or unbound grantId')
    }
    if (grant.revoked) {
      throw new RemoteAgentError('DEVICE_FORBIDDEN', 'Grant has been revoked')
    }
    if (Date.now() >= grant.expiresAtMs) {
      this.grants.delete(grantId)
      throw new RemoteAgentError('TOKEN_EXPIRED', 'Grant has expired')
    }
    if (grant.writeDisabled && WRITE_ACTIONS.has(action)) {
      throw new RemoteAgentError('CAPABILITY_DENIED', 'Write access is currently paused by desktop')
    }
    if (!grant.scope.actions.includes(action)) {
      throw new RemoteAgentError('CAPABILITY_DENIED', `Grant does not authorize action: ${action}`)
    }
    if (grant.scope.workspaceId) {
      if (target?.workspaceId && grant.scope.workspaceId !== target.workspaceId) {
        throw new RemoteAgentError(
          'WORKSPACE_FORBIDDEN',
          'Requested workspace is outside grant scope'
        )
      }
      if (
        !target?.workspaceId &&
        WRITE_ACTIONS.has(action) &&
        action !== 'notification.ack'
      ) {
        throw new RemoteAgentError(
          'WORKSPACE_FORBIDDEN',
          'Workspace-scoped grant requires matching workspaceId for write actions'
        )
      }
    }
    if (grant.scope.sessionId) {
      if (target?.sessionId && grant.scope.sessionId !== target.sessionId) {
        throw new RemoteAgentError('CAPABILITY_DENIED', 'Requested session is outside grant scope')
      }
      if (!target?.sessionId && SESSION_SCOPED_WRITE_ACTIONS.has(action)) {
        throw new RemoteAgentError(
          'CAPABILITY_DENIED',
          'Session-scoped grant requires matching sessionId for write actions'
        )
      }
    }
    if (target?.provider === 'external-acp' && !flags.externalAcpSharingEnabled) {
      throw new RemoteAgentError('CAPABILITY_DENIED', 'External ACP sharing is disabled')
    }
    if (
      (action === 'terminal.input' || action === 'terminal.resize') &&
      !flags.terminalWriteEnabled
    ) {
      throw new RemoteAgentError('CAPABILITY_DENIED', 'Remote terminal write is disabled')
    }
    return grant
  }

  setWriteDisabled(connectionId: string, disabled: boolean): void {
    for (const grant of this.grants.values()) {
      if (grant.connectionId === connectionId) {
        grant.writeDisabled = disabled
      }
    }
  }

  revokeConnection(connectionId: string): void {
    for (const [id, grant] of this.grants.entries()) {
      if (grant.connectionId === connectionId) {
        grant.revoked = true
        this.grants.delete(id)
      }
    }
    this.connectionEpochs.delete(connectionId)
  }

  revokeAll(): void {
    for (const grant of this.grants.values()) {
      grant.revoked = true
    }
    this.grants.clear()
    this.connectionEpochs.clear()
  }

  listActiveGrants(): ActiveAgentGrant[] {
    const now = Date.now()
    const out: ActiveAgentGrant[] = []
    for (const [id, grant] of this.grants.entries()) {
      if (grant.revoked || now >= grant.expiresAtMs) {
        this.grants.delete(id)
        continue
      }
      out.push({ ...grant, scope: { ...grant.scope, actions: [...grant.scope.actions] } })
    }
    return out
  }
}
