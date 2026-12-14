import {
  OLA_REMOTE_RPC_VERSION,
  type RemoteAgentCursor,
  type RemoteAgentRpcMessage
} from '../../../shared/remote-agent-protocol'
import type { AgentProviderAttachment, AgentProviderStreamEvent } from './agent-session-types'

export interface StreamBrokerAttachOptions {
  connectionId: string
  subscriptionId: string
  attachment: AgentProviderAttachment
  requestedCursor?: RemoteAgentCursor
  maxBufferedLiveEvents?: number
  maxUnackedEvents?: number
  send: (connectionId: string, message: RemoteAgentRpcMessage) => void
}

export interface ManagedStreamHandle {
  ack: (cursor: RemoteAgentCursor) => void
  stop: () => void
  isPaused: () => boolean
}

/**
 * Implements the T08 reliable attach sequence:
 *   subscribe (buffer live) -> capture highWaterSeq H -> snapshot OR replay (cursor, H] OR gap ->
 *   drain buffered events with seq > H -> emit agent.session.live -> switch to live forwarding.
 */
export async function attachStreamWithReplay(
  options: StreamBrokerAttachOptions
): Promise<ManagedStreamHandle> {
  const {
    connectionId,
    subscriptionId,
    attachment,
    requestedCursor,
    send,
    maxBufferedLiveEvents = 256,
    maxUnackedEvents = 256
  } = options

  let recovering = true
  let stopped = false
  let paused = false
  let lastSentSeq = 0
  let lastAckedSeq = 0
  const recoveryBuffer: AgentProviderStreamEvent[] = []

  const emitEvent = (ev: AgentProviderStreamEvent): void => {
    if (stopped || paused) return
    const seq = ev.seq ?? lastSentSeq + 1
    if (seq <= lastSentSeq) return
    if (seq - lastAckedSeq > maxUnackedEvents) {
      paused = true
      send(connectionId, {
        version: OLA_REMOTE_RPC_VERSION,
        kind: 'agent.error',
        code: 'RATE_LIMITED',
        retryable: true,
        message: 'Slow consumer flow control paused stream; re-attach with cursor to resume'
      })
      return
    }
    lastSentSeq = seq
    send(connectionId, {
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'agent.event',
      subscriptionId,
      sessionId: attachment.sessionId,
      streamId: ev.streamId,
      epoch: ev.epoch,
      seq,
      timestamp: ev.timestamp,
      eventType: ev.eventType,
      payload: ev.payload
    })
  }

  // Step 1: subscribe BEFORE reading snapshot so events emitted during snapshot are never lost
  const unsub = attachment.subscribe((ev) => {
    if (stopped) return
    if (recovering) {
      if (recoveryBuffer.length < maxBufferedLiveEvents) {
        recoveryBuffer.push(ev)
      }
      return
    }
    emitEvent(ev)
  })

  try {
    // Step 2: capture consistent snapshot & high watermark H
    const snapshot = await attachment.getSnapshot()
    const H = snapshot.highWaterSeq
    const firstAvailable = snapshot.firstAvailableSeq

    const canTryReplay =
      requestedCursor !== undefined &&
      requestedCursor.epoch === snapshot.epoch &&
      requestedCursor.streamId === snapshot.streamId &&
      requestedCursor.seq > 0 &&
      requestedCursor.seq <= H

    if (canTryReplay && requestedCursor.seq < firstAvailable - 1) {
      // Explicit gap notification — never pretend continuous recovery
      send(connectionId, {
        version: OLA_REMOTE_RPC_VERSION,
        kind: 'agent.stream.gap',
        subscriptionId,
        sessionId: attachment.sessionId,
        streamId: snapshot.streamId,
        epoch: snapshot.epoch,
        requestedSeq: requestedCursor.seq,
        firstAvailableSeq: firstAvailable,
        recoverable: false
      })
      send(connectionId, {
        version: OLA_REMOTE_RPC_VERSION,
        kind: 'agent.session.snapshot',
        subscriptionId,
        sessionId: attachment.sessionId,
        streamId: snapshot.streamId,
        epoch: snapshot.epoch,
        highWaterSeq: H,
        summary: snapshot.summary,
        entries: snapshot.entries,
        pendingApprovals: snapshot.pendingApprovals
      })
      lastSentSeq = H
      lastAckedSeq = H
    } else if (canTryReplay && attachment.getEventsAfter) {
      const replay = await attachment.getEventsAfter(requestedCursor.seq)
      lastSentSeq = requestedCursor.seq
      lastAckedSeq = requestedCursor.seq
      for (const ev of replay.events) {
        if ((ev.seq ?? 0) <= H) {
          emitEvent(ev)
        }
      }
      lastSentSeq = Math.max(lastSentSeq, H)
    } else {
      // Missing cursor, epoch mismatch, or future cursor -> send full snapshot up to H
      send(connectionId, {
        version: OLA_REMOTE_RPC_VERSION,
        kind: 'agent.session.snapshot',
        subscriptionId,
        sessionId: attachment.sessionId,
        streamId: snapshot.streamId,
        epoch: snapshot.epoch,
        highWaterSeq: H,
        summary: snapshot.summary,
        entries: snapshot.entries,
        pendingApprovals: snapshot.pendingApprovals
      })
      lastSentSeq = H
      lastAckedSeq = H
    }

    // Step 3: drain events buffered during recovery with seq > H
    recovering = false
    for (const buffered of recoveryBuffer) {
      if ((buffered.seq ?? H + 1) > H) {
        emitEvent(buffered)
      }
    }
    recoveryBuffer.length = 0

    // Step 4: announce live
    if (!stopped && !paused) {
      send(connectionId, {
        version: OLA_REMOTE_RPC_VERSION,
        kind: 'agent.session.live',
        subscriptionId,
        sessionId: attachment.sessionId,
        streamId: snapshot.streamId,
        epoch: snapshot.epoch,
        seq: lastSentSeq
      })
    }
  } catch (error) {
    stopped = true
    unsub()
    throw error
  }

  return {
    ack: (cursor) => {
      if (cursor.epoch === attachment.epoch && cursor.streamId === attachment.streamId) {
        if (cursor.seq > lastAckedSeq) {
          lastAckedSeq = cursor.seq
        }
      }
    },
    stop: () => {
      if (stopped) return
      stopped = true
      unsub()
      void Promise.resolve(attachment.detach()).catch(() => undefined)
    },
    isPaused: () => paused
  }
}
