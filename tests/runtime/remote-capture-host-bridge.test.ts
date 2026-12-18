import { describe, expect, it, vi } from 'vitest'
import {
  createInitialCaptureHostState,
  RemoteCaptureHostBridge
} from '../../src/main/remote/capture-host-bridge'
import type {
  RemoteCaptureHostCommandEvent,
  RemoteCaptureHostState
} from '../../src/shared/remote-control'

describe('RemoteCaptureHostBridge', () => {
  it('registers host, publishes state to all windows, and rejects non-host publishes', () => {
    const broadcasts: RemoteCaptureHostState[] = []
    const bridge = new RemoteCaptureHostBridge({
      sendCommandToHost: () => true,
      broadcastState: (state) => broadcasts.push(state)
    })

    expect(bridge.getState().hostAvailable).toBe(false)

    bridge.registerHost(101)
    expect(bridge.getHostWebContentsId()).toBe(101)
    expect(broadcasts.at(-1)?.hostAvailable).toBe(true)

    const { hostAvailable: _ignored, ...baseState } = createInitialCaptureHostState(true)
    const rejected = bridge.publishState(202, {
      ...baseState,
      status: 'capturing',
      displayId: 'display-1'
    })
    expect(rejected).toBe(false)
    expect(bridge.getState().status).toBe('idle')

    const accepted = bridge.publishState(101, {
      ...baseState,
      status: 'capturing',
      displayId: 'display-1',
      inboundPeerStatus: 'connected',
      inboundSessionId: 'sess-1',
      inboundPeerDeviceName: 'MacBook Pro'
    })
    expect(accepted).toBe(true)
    expect(bridge.getState()).toMatchObject({
      hostAvailable: true,
      status: 'capturing',
      displayId: 'display-1',
      inboundPeerStatus: 'connected',
      inboundSessionId: 'sess-1',
      inboundPeerDeviceName: 'MacBook Pro'
    })
  })

  it('delegates capture commands from secondary windows to the host window and returns results', async () => {
    const receivedCommands: Array<{ hostId: number; event: RemoteCaptureHostCommandEvent }> = []
    const bridge = new RemoteCaptureHostBridge({
      sendCommandToHost: (hostId, event) => {
        receivedCommands.push({ hostId, event })
        return true
      },
      broadcastState: () => undefined
    })

    bridge.registerHost(10)

    const startPromise = bridge.dispatchCommand(20, { action: 'start' })
    expect(receivedCommands).toHaveLength(1)
    expect(receivedCommands[0].hostId).toBe(10)
    expect(receivedCommands[0].event.action).toBe('start')

    const reqId = receivedCommands[0].event.requestId
    // Non-host cannot spoof a command result
    expect(bridge.resolveCommandResult(20, { requestId: reqId, ok: true })).toBe(false)
    expect(bridge.resolveCommandResult(10, { requestId: reqId, ok: true })).toBe(true)

    await expect(startPromise).resolves.toEqual({ delegated: true, ok: true })

    // Error propagation from host
    const failPromise = bridge.dispatchCommand(20, {
      action: 'select-source',
      sourceId: 'screen:1'
    })
    const failReqId = receivedCommands[1].event.requestId
    expect(receivedCommands[1].event.sourceId).toBe('screen:1')
    bridge.resolveCommandResult(10, {
      requestId: failReqId,
      ok: false,
      error: 'Screen Recording permission is required'
    })
    await expect(failPromise).resolves.toEqual({
      delegated: true,
      ok: false,
      error: 'Screen Recording permission is required'
    })
  })

  it('does not delegate when no host is registered or when host dispatches to itself', async () => {
    const sendSpy = vi.fn(() => true)
    const bridge = new RemoteCaptureHostBridge({
      sendCommandToHost: sendSpy,
      broadcastState: () => undefined
    })

    await expect(bridge.dispatchCommand(20, { action: 'start' })).resolves.toEqual({
      delegated: false,
      ok: false
    })

    bridge.registerHost(10)
    await expect(bridge.dispatchCommand(10, { action: 'start' })).resolves.toEqual({
      delegated: false,
      ok: false
    })
    expect(sendSpy).not.toHaveBeenCalled()
  })

  it('cleans up pending commands and resets state when the host window closes', async () => {
    const broadcasts: RemoteCaptureHostState[] = []
    const bridge = new RemoteCaptureHostBridge({
      sendCommandToHost: () => true,
      broadcastState: (state) => broadcasts.push(state)
    })

    bridge.registerHost(10)
    const pending = bridge.dispatchCommand(20, { action: 'start' })
    bridge.unregisterHost(10)

    await expect(pending).resolves.toEqual({
      delegated: true,
      ok: false,
      error: 'Remote capture host window closed'
    })
    expect(bridge.getHostWebContentsId()).toBeNull()
    expect(broadcasts.at(-1)).toMatchObject({
      hostAvailable: false,
      status: 'idle',
      inboundPeerStatus: 'idle'
    })
  })
})
