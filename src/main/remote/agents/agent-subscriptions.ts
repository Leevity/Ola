import { randomUUID } from 'node:crypto'
import { DEFAULT_MAX_SUBSCRIPTIONS } from '../../../shared/remote-agent-protocol'
import { RemoteAgentError } from './agent-session-types'

export interface AgentSubscriptionRecord {
  subscriptionId: string
  connectionId: string
  grantId: string
  sessionId: string
  streamId: string
  epoch: string
  lastAckedSeq: number
  leaseId?: string
  cleanup: () => void
}

export interface TerminalLeaseRecord {
  leaseId: string
  sessionId: string
  connectionId: string
  subscriptionId: string
  issuedAt: number
}

export class AgentSubscriptionRegistry {
  private readonly byConnection = new Map<string, Map<string, AgentSubscriptionRecord>>()
  private readonly terminalLeases = new Map<string, TerminalLeaseRecord>()
  private readonly maxSubscriptionsPerConnection: number

  constructor(maxSubscriptionsPerConnection = DEFAULT_MAX_SUBSCRIPTIONS) {
    this.maxSubscriptionsPerConnection = maxSubscriptionsPerConnection
  }

  add(input: {
    connectionId: string
    grantId: string
    sessionId: string
    streamId: string
    epoch: string
    requestTerminalLease?: boolean
    cleanup: () => void
  }): AgentSubscriptionRecord {
    let connMap = this.byConnection.get(input.connectionId)
    if (!connMap) {
      connMap = new Map()
      this.byConnection.set(input.connectionId, connMap)
    }
    if (connMap.size >= this.maxSubscriptionsPerConnection) {
      throw new RemoteAgentError(
        'RATE_LIMITED',
        `Subscription limit (${this.maxSubscriptionsPerConnection}) exceeded`
      )
    }

    const subscriptionId = `sub-${randomUUID().replaceAll('-', '').slice(0, 14)}`
    let leaseId: string | undefined

    if (input.requestTerminalLease) {
      const existingLease = this.terminalLeases.get(input.sessionId)
      if (!existingLease || existingLease.connectionId === input.connectionId) {
        leaseId = `lease-${randomUUID().replaceAll('-', '').slice(0, 12)}`
        this.terminalLeases.set(input.sessionId, {
          leaseId,
          sessionId: input.sessionId,
          connectionId: input.connectionId,
          subscriptionId,
          issuedAt: Date.now()
        })
      }
    }

    const record: AgentSubscriptionRecord = {
      subscriptionId,
      connectionId: input.connectionId,
      grantId: input.grantId,
      sessionId: input.sessionId,
      streamId: input.streamId,
      epoch: input.epoch,
      lastAckedSeq: 0,
      ...(leaseId ? { leaseId } : {}),
      cleanup: input.cleanup
    }
    connMap.set(subscriptionId, record)
    return record
  }

  get(connectionId: string, subscriptionId: string): AgentSubscriptionRecord | undefined {
    return this.byConnection.get(connectionId)?.get(subscriptionId)
  }

  listForConnection(connectionId: string): AgentSubscriptionRecord[] {
    const connMap = this.byConnection.get(connectionId)
    return connMap ? [...connMap.values()] : []
  }

  assertTerminalLease(connectionId: string, sessionId: string, leaseId: string): void {
    const lease = this.terminalLeases.get(sessionId)
    if (!lease || lease.connectionId !== connectionId || lease.leaseId !== leaseId) {
      throw new RemoteAgentError(
        'LEASE_CONFLICT',
        'Active terminal write lease is required for this session'
      )
    }
  }

  reclaimTerminalLease(sessionId: string): void {
    this.terminalLeases.delete(sessionId)
  }

  remove(connectionId: string, subscriptionId: string): boolean {
    const connMap = this.byConnection.get(connectionId)
    if (!connMap) return false
    const record = connMap.get(subscriptionId)
    if (!record) return false
    connMap.delete(subscriptionId)
    if (connMap.size === 0) {
      this.byConnection.delete(connectionId)
    }
    if (record.leaseId) {
      const lease = this.terminalLeases.get(record.sessionId)
      if (lease && lease.subscriptionId === subscriptionId) {
        this.terminalLeases.delete(record.sessionId)
      }
    }
    try {
      record.cleanup()
    } catch {
      // Ignore provider detach errors during teardown
    }
    return true
  }

  removeConnection(connectionId: string): void {
    const connMap = this.byConnection.get(connectionId)
    if (!connMap) return
    for (const subId of [...connMap.keys()]) {
      this.remove(connectionId, subId)
    }
  }

  clearAll(): void {
    for (const connId of [...this.byConnection.keys()]) {
      this.removeConnection(connId)
    }
    this.terminalLeases.clear()
  }
}
