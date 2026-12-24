import {
  createRemoteConnection,
  deleteRemoteConnection,
  getRemoteConnection,
  listRemoteConnections,
  updateRemoteConnection
} from '../remote/connection-store'
import { remoteControlEngine } from '../remote/engine'
import { detectRdpClient } from '../remote/rdp/rdp-detector'
import { detectVncClient } from '../remote/vnc/vnc-detector'
import type {
  RemoteConnectInput,
  RemoteConnectResult,
  RemoteCredentialClaimRequest,
  RemoteConnection,
  RemoteConnectionListResult,
  RemoteConnectionUpdateRequest,
  RemoteSession,
  RemoteViewerCredential
} from '../../shared/remote-control'
import { registerMessagePackHandler as registerRawMessagePackHandler } from './messagepack-handler'
import {
  clearRemoteInputSession,
  dispatchRemoteInput,
  isRemoteInputSessionOwnedBy,
  setRemoteInputSession
} from '../remote/input-controller'
import type { RemoteInputEnvelope } from '../../shared/remote-control'
import { invokeRemoteAccount, type RemoteAccountRequest } from '../remote/account-client'
import { deleteCredential, getCredentialRef, storeCredential } from '../credentials/secret-vault'
import type { RemoteConnectionCreateRequest } from '../../shared/remote-control'
import {
  app,
  BrowserWindow,
  desktopCapturer,
  screen,
  session,
  shell,
  systemPreferences,
  webContents,
  type IpcMainInvokeEvent
} from 'electron'
import { testRemoteEndpoint } from '../remote/connection-tester'
import type { RemoteConnectionTestResult } from '../../shared/remote-control'
import { setRemoteControlAllowed } from '../remote/authorization-state'
import {
  accessSnapshot,
  applyAccessMode,
  beginRemoteSession,
  bindRunToSession,
  endRemoteSession,
  requestAutoApproval,
  subscribeAccessMode
} from '../remote/access-mode'
import {
  RemoteCaptureHostBridge,
  type RemoteCaptureHostCommandResponse
} from '../remote/capture-host-bridge'
import { reportMeshTaskReceipt, reportRemoteAutoApproval } from '../remote/account-client'
import type {
  RemoteAccessSnapshot,
  RemoteCaptureHostCommandAction,
  RemoteCaptureHostCommandRequest,
  RemoteCaptureHostCommandResult,
  RemoteCaptureHostState,
  RemoteMeshTask,
  RemoteTaskDecision
} from '../../shared/remote-control'
import {
  decideRemoteMeshTask,
  finishRemoteMeshTask,
  getRemoteMeshTask,
  listRemoteMeshTasks,
  setMeshTaskReceiptPublisher,
  startRemoteMeshTask
} from '../remote/task-dispatch'
import { listRemoteAudit, recordRemoteAudit } from '../remote/remote-audit'
import { IPC } from '../../shared/ipc/contract'
import { safeSendMessagePackToAllWindows, safeSendMessagePackToWindow } from '../window-ipc'
import {
  createTerminalSession,
  getTerminalSessionSnapshot,
  listAllTerminalSessions,
  onTerminalSessionExit,
  onTerminalSessionOutput,
  resizeTerminalSession,
  writeTerminalSession
} from './terminal-handlers'
import { createLocalWorkspaceAdapter, RemoteRpcDispatcher } from '../remote/rpc-dispatcher'
import { createDesktopAcpAdapter } from '../remote/desktop-acp-adapter'
import {
  createDesktopAgentGateway,
  type DesktopAgentGatewayBundle
} from '../remote/agents/create-desktop-agent-gateway'
import {
  acknowledgeRemoteAgentNotification,
  ensureControlPlanePublicKey,
  getActiveRemoteNodeId,
  getCachedControlPlanePublicKey,
  publishRemoteAgentNotification
} from '../remote/account-client'
import { listProjects } from '../db/projects-dao'
import type {
  RemoteRpcMessage,
  RemoteTerminalSummary,
  RemoteWorkspaceProject
} from '../../shared/remote-terminal-protocol'

function isTrustedRemoteIpcSender(event: IpcMainInvokeEvent): boolean {
  const ownerWindow = BrowserWindow.fromWebContents(event.sender)
  return (
    ownerWindow !== null &&
    !ownerWindow.isDestroyed() &&
    ownerWindow.webContents === event.sender &&
    event.senderFrame === event.sender.mainFrame
  )
}

function registerTrustedRemoteMessagePackHandler<TArgs, TResult = unknown>(
  channel: string,
  handler: (args: TArgs, event: IpcMainInvokeEvent) => Promise<TResult> | TResult
): void {
  registerRawMessagePackHandler<TArgs, TResult>(channel, async (args, event) => {
    if (!isTrustedRemoteIpcSender(event)) {
      return { error: 'Unauthorized remote IPC sender' } as TResult
    }
    return await handler(args, event)
  })
}

function validateRemoteCredentialRef(id: string | null | undefined): void {
  if (id && !getCredentialRef(id))
    throw new Error('Remote credential was not found in Credential Vault')
}

function requireExactObject(
  value: unknown,
  keys: string[],
  label: string
): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(`Invalid ${label}`)
  const allowed = new Set(keys)
  const unknown = Object.keys(value).find((key) => !allowed.has(key))
  if (unknown) throw new Error(`Unknown ${label} field: ${unknown}`)
  return value as Record<string, unknown>
}

function getRemoteSessionOwner(event: IpcMainInvokeEvent): number {
  if (event.sender.isDestroyed()) throw new Error('Remote session owner is unavailable')
  return event.sender.id
}

/** Task ids are minted by the dispatcher and constrained by the Mesh verifier. */
function requireRemoteTaskId(value: Record<string, unknown>): string {
  if (typeof value.taskId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value.taskId)) {
    throw new Error('Invalid task ID')
  }
  return value.taskId
}

async function createConnectionWithCredential(
  request: RemoteConnectionCreateRequest
): Promise<RemoteConnection> {
  if (!request || typeof request !== 'object') throw new Error('Invalid remote connection request')
  const allowedKeys = new Set([
    'kind',
    'groupId',
    'name',
    'host',
    'port',
    'username',
    'credentialRef',
    'tags',
    'rdp',
    'vnc',
    'olaDevice',
    'password'
  ])
  const unknownKey = Object.keys(request).find((key) => !allowedKeys.has(key))
  if (unknownKey) throw new Error(`Unknown remote connection request field: ${unknownKey}`)
  const { password, ...input } = request
  if (password != null && (typeof password !== 'string' || password.length > 4096)) {
    throw new Error('Remote password is invalid')
  }
  if (password && input.credentialRef) {
    throw new Error('Provide either a new password or an existing credential reference')
  }
  let createdCredentialId: string | null = null
  if (password) {
    if (input.kind !== 'rdp' && input.kind !== 'vnc') {
      throw new Error('Passwords are supported only for RDP and VNC connections')
    }
    const host = typeof input.host === 'string' ? input.host.trim() : ''
    if (!host) throw new Error('Host is required before storing a remote credential')
    const port = input.port ?? (input.kind === 'rdp' ? 3389 : 5900)
    const ref = await storeCredential({
      domain: `remote://${input.kind}/${host}:${port}`,
      username: typeof input.username === 'string' ? input.username.trim() : '',
      password,
      source: 'manual',
      notes: 'Managed by Ola Remote Control'
    })
    input.credentialRef = ref.id
    createdCredentialId = ref.id
  } else {
    validateRemoteCredentialRef(input.credentialRef)
  }
  try {
    return await createRemoteConnection(input)
  } catch (error) {
    if (createdCredentialId) await deleteCredential(createdCredentialId)
    throw error
  }
}

let activeAgentGatewayBundle: DesktopAgentGatewayBundle | null = null
let unsubscribeAccessModeBroadcast: (() => void) | null = null

export function closeAllRemoteSessions(): void {
  setRemoteControlAllowed(false)
  setRemoteInputSession(null)
  activeAgentGatewayBundle?.gateway.revokeAll()
  remoteControlEngine.sessions.disconnectAll()
}

export function registerRemoteHandlers(): void {
  unsubscribeAccessModeBroadcast?.()
  unsubscribeAccessModeBroadcast = subscribeAccessMode(() => {
    safeSendMessagePackToAllWindows(IPC.REMOTE_ACCESS_CHANGED, accessSnapshot())
  })
  registerTrustedRemoteMessagePackHandler<undefined, RemoteConnectionListResult>(
    'remote:connection:list',
    () => listRemoteConnections()
  )

  registerTrustedRemoteMessagePackHandler<RemoteConnectionCreateRequest, RemoteConnection>(
    'remote:connection:create',
    (args) => createConnectionWithCredential(args)
  )

  registerTrustedRemoteMessagePackHandler<RemoteConnectionUpdateRequest, RemoteConnection>(
    'remote:connection:update',
    (args) => {
      const value = requireExactObject(
        args,
        ['id', 'patch', 'password'],
        'remote connection update request'
      )
      if (typeof value.id !== 'string' || !value.id || value.id.length > 128) {
        throw new Error('Invalid remote connection ID')
      }
      if (!value.patch || typeof value.patch !== 'object' || Array.isArray(value.patch)) {
        throw new Error('Invalid remote connection patch')
      }
      const patch = value.patch as RemoteConnectionUpdateRequest['patch']
      validateRemoteCredentialRef(patch.credentialRef)
      const password = value.password
      if (password != null && (typeof password !== 'string' || password.length > 4096)) {
        throw new Error('Remote password is invalid')
      }
      if (!password) return updateRemoteConnection({ id: value.id, patch })

      return (async () => {
        const existing = await getRemoteConnection(value.id as string)
        if (!existing || (existing.kind !== 'rdp' && existing.kind !== 'vnc')) {
          throw new Error('Remote connection not found')
        }
        const host = typeof patch.host === 'string' ? patch.host.trim() : existing.host
        const port = patch.port ?? existing.port ?? (existing.kind === 'rdp' ? 3389 : 5900)
        if (!host) throw new Error('Host is required before storing a remote credential')
        const ref = await storeCredential({
          domain: `remote://${existing.kind}/${host}:${port}`,
          username:
            typeof patch.username === 'string' ? patch.username.trim() : (existing.username ?? ''),
          password,
          source: 'manual',
          notes: 'Managed by Ola Remote Control'
        })
        try {
          const updated = await updateRemoteConnection({
            id: existing.id,
            patch: { ...patch, credentialRef: ref.id }
          })
          if (existing.credentialRef && existing.credentialRef !== ref.id) {
            await deleteCredential(existing.credentialRef)
          }
          return updated
        } catch (error) {
          await deleteCredential(ref.id)
          throw error
        }
      })()
    }
  )

  registerTrustedRemoteMessagePackHandler<{ id: string }, RemoteConnectionTestResult>(
    'remote:connection:test',
    async (args) => {
      const value = requireExactObject(args, ['id'], 'remote connection test request')
      if (typeof value.id !== 'string' || !value.id || value.id.length > 128) {
        throw new Error('Invalid remote connection ID')
      }
      const connection = await getRemoteConnection(value.id)
      if (!connection) throw new Error('Remote connection not found')
      if ((connection.kind !== 'rdp' && connection.kind !== 'vnc') || !connection.host) {
        throw new Error('Only RDP and VNC endpoints can be tested')
      }
      return testRemoteEndpoint(
        connection.host,
        connection.port ?? (connection.kind === 'rdp' ? 3389 : 5900)
      )
    }
  )

  registerTrustedRemoteMessagePackHandler<{ id: string }, { success: true }>(
    'remote:connection:delete',
    async (args) => {
      const value = requireExactObject(args, ['id'], 'remote connection delete request')
      if (typeof value.id !== 'string' || !value.id || value.id.length > 128) {
        throw new Error('Invalid remote connection ID')
      }
      const connection = await getRemoteConnection(value.id)
      const result = await deleteRemoteConnection(value.id)
      if (connection?.credentialRef) await deleteCredential(connection.credentialRef)
      return result
    }
  )

  registerTrustedRemoteMessagePackHandler<undefined, { sessions: RemoteSession[] }>(
    'remote:session:list',
    (_args, event) => ({
      sessions: remoteControlEngine.listSessions(getRemoteSessionOwner(event))
    })
  )

  registerTrustedRemoteMessagePackHandler<
    RemoteCredentialClaimRequest,
    RemoteViewerCredential | null
  >('remote:session:claim-credential', (args, event) => {
    const value = requireExactObject(
      args,
      ['sessionId', 'lease'],
      'remote credential claim request'
    )
    if (typeof value.sessionId !== 'string' || !value.sessionId || value.sessionId.length > 128) {
      throw new Error('Invalid remote session ID')
    }
    if (typeof value.lease !== 'string' || !/^[A-Za-z0-9_-]{40,128}$/.test(value.lease)) {
      throw new Error('Invalid remote credential lease')
    }
    return remoteControlEngine.claimViewerCredential(
      value.sessionId,
      getRemoteSessionOwner(event),
      value.lease
    )
  })

  registerTrustedRemoteMessagePackHandler<RemoteConnectInput, RemoteConnectResult>(
    'remote:connect',
    (args, event) => {
      const value = requireExactObject(args, ['connectionId'], 'remote connect request')
      if (
        typeof value.connectionId !== 'string' ||
        !value.connectionId ||
        value.connectionId.length > 128
      ) {
        throw new Error('Invalid remote connection ID')
      }
      const ownerWebContentsId = getRemoteSessionOwner(event)
      event.sender.once('destroyed', () =>
        remoteControlEngine.disconnectOwnedBy(ownerWebContentsId)
      )
      return remoteControlEngine.connect(value.connectionId, ownerWebContentsId)
    }
  )

  registerTrustedRemoteMessagePackHandler<{ sessionId: string }, { session: RemoteSession | null }>(
    'remote:disconnect',
    (args, event) => {
      const value = requireExactObject(args, ['sessionId'], 'remote disconnect request')
      if (typeof value.sessionId !== 'string' || !value.sessionId || value.sessionId.length > 128) {
        throw new Error('Invalid remote session ID')
      }
      return {
        session: remoteControlEngine.disconnect(value.sessionId, getRemoteSessionOwner(event))
      }
    }
  )

  registerTrustedRemoteMessagePackHandler<undefined, Awaited<ReturnType<typeof detectRdpClient>>>(
    'remote:rdp:detect',
    () => detectRdpClient()
  )

  registerTrustedRemoteMessagePackHandler<undefined, Awaited<ReturnType<typeof detectVncClient>>>(
    'remote:vnc:detect',
    () => detectVncClient()
  )

  registerTrustedRemoteMessagePackHandler<
    {
      sessionId: string | null
      displayId?: string | null
      peerDeviceId?: string | null
      retiredSessionId?: string | null
    },
    { success: true } | { success: false; error: string }
  >('remote:input:set-session', (args, event) => {
    const value = requireExactObject(
      args,
      ['sessionId', 'displayId', 'peerDeviceId', 'retiredSessionId'],
      'remote input session request'
    )
    if (value.sessionId !== null && typeof value.sessionId !== 'string') {
      throw new Error('Invalid remote input session ID')
    }
    if (
      value.displayId != null &&
      (typeof value.displayId !== 'string' || value.displayId.length > 64)
    ) {
      throw new Error('Invalid remote capture display ID')
    }
    for (const key of ['peerDeviceId', 'retiredSessionId'] as const) {
      const item = value[key]
      if (item != null && (typeof item !== 'string' || item.length > 128)) {
        throw new Error(`Invalid ${key}`)
      }
    }
    const ownerWebContentsId = getRemoteSessionOwner(event)
    const sessionId = value.sessionId as string | null
    if (sessionId === null) {
      const success = clearRemoteInputSession(ownerWebContentsId)
      const retiredSessionId = value.retiredSessionId as string | null | undefined
      if (retiredSessionId)
        remoteControlEngine.disconnectIncomingOlaDeviceSession(retiredSessionId, ownerWebContentsId)
      if (success) endRemoteSession()
      recordRemoteAudit({ action: 'input_disable', ownerWebContentsId, success })
      return success
        ? { success: true }
        : { success: false, error: 'Remote input is owned by another window' }
    }
    if (!remoteControlEngine.sessions.isOwnedBy(sessionId, ownerWebContentsId)) {
      try {
        remoteControlEngine.createIncomingOlaDeviceSession(
          sessionId,
          ownerWebContentsId,
          (value.peerDeviceId as string | null) ?? 'Ola device'
        )
      } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : String(error) }
      }
    }
    setRemoteInputSession(sessionId, (value.displayId as string | null) ?? null, ownerWebContentsId)
    // Only a successful input grant makes the session live for automatic
    // approval; a connection that cannot drive input cannot approve tools.
    beginRemoteSession(sessionId)
    recordRemoteAudit({ action: 'input_enable', sessionId, ownerWebContentsId, success: true })
    return { success: true }
  })

  registerTrustedRemoteMessagePackHandler<
    RemoteInputEnvelope,
    { success: true } | { success: false; error: string }
  >('remote:input:dispatch', (args, event) => {
    const ownerWebContentsId = getRemoteSessionOwner(event)
    if (!isRemoteInputSessionOwnedBy(args?.sessionId, ownerWebContentsId)) {
      return { success: false, error: 'Remote input is owned by another window' }
    }
    const result = dispatchRemoteInput(args)
    recordRemoteAudit({
      action: 'input',
      sessionId: args?.sessionId,
      ownerWebContentsId,
      success: result.success,
      error: result.success ? undefined : result.error
    })
    return result
  })

  registerTrustedRemoteMessagePackHandler<
    { limit?: number },
    { entries: ReturnType<typeof listRemoteAudit> }
  >('remote:audit:list', (args) => ({ entries: listRemoteAudit(args?.limit) }))

  registerTrustedRemoteMessagePackHandler<RemoteAccountRequest, unknown>(
    'remote:account:invoke',
    (args) => invokeRemoteAccount(args)
  )

  registerTrustedRemoteMessagePackHandler<undefined, RemoteAccessSnapshot>(
    'remote:access:snapshot',
    () => accessSnapshot()
  )

  // Called right after the runtime accepts a run. The binding is what lets a
  // later approval know the run belongs to a session that is already open;
  // runs submitted before the session never get one.
  registerTrustedRemoteMessagePackHandler<{ runId: string }, { sessionId: string | null }>(
    'remote:access:bind-run',
    (args) => {
      const value = requireExactObject(args, ['runId'], 'remote run binding')
      if (typeof value.runId !== 'string' || !value.runId || value.runId.length > 128) {
        throw new Error('Invalid run ID')
      }
      return { sessionId: bindRunToSession(value.runId) }
    }
  )

  registerTrustedRemoteMessagePackHandler<
    { runId: string; toolName: string },
    { approved: boolean; reason?: string; sessionId?: string }
  >('remote:access:auto-approve', (args) => {
    const value = requireExactObject(args, ['runId', 'toolName'], 'remote auto approval request')
    if (typeof value.runId !== 'string' || !value.runId || value.runId.length > 128) {
      throw new Error('Invalid run ID')
    }
    if (typeof value.toolName !== 'string' || !value.toolName || value.toolName.length > 128) {
      throw new Error('Invalid tool name')
    }
    const decision = requestAutoApproval(value.runId)
    recordRemoteAudit({
      action: 'auto_approve',
      sessionId: decision.approved ? decision.sessionId : undefined,
      success: decision.approved,
      error: decision.approved ? undefined : decision.reason
    })
    if (decision.approved) {
      // Best effort: the run must not stall because the audit endpoint is
      // unreachable, and the local audit file already has the entry.
      void reportRemoteAutoApproval({
        sessionId: decision.sessionId,
        runId: value.runId,
        toolName: value.toolName,
        decision: 'approved'
      })
      return { approved: true, sessionId: decision.sessionId }
    }
    return { approved: false, reason: decision.reason }
  })

  // Withdraws access locally before anything else touches the network: input is
  // refused from this instant, even if the control-plane write is slow.
  registerTrustedRemoteMessagePackHandler<undefined, RemoteAccessSnapshot>(
    'remote:access:revoke',
    () => {
      applyAccessMode('none')
      recordRemoteAudit({ action: 'access_mode', success: true, error: 'revoked_locally' })
      return accessSnapshot()
    }
  )

  // Inbound Mesh tasks. The inbox only ever holds deliveries this process
  // verified, so these channels let a window decide on a request — never
  // introduce one. Task admission and remote input stay separate paths: nothing
  // here authorizes a pointer or a key.
  setMeshTaskReceiptPublisher((receipt) => {
    void reportMeshTaskReceipt(receipt)
  })

  registerTrustedRemoteMessagePackHandler<undefined, { tasks: RemoteMeshTask[] }>(
    'remote:task:list',
    () => ({ tasks: listRemoteMeshTasks() })
  )

  registerTrustedRemoteMessagePackHandler<{ taskId: string; accept: boolean }, RemoteTaskDecision>(
    'remote:task:decide',
    (args) => {
      const value = requireExactObject(args, ['taskId', 'accept'], 'remote task decision')
      const taskId = requireRemoteTaskId(value)
      if (typeof value.accept !== 'boolean') throw new Error('Invalid task decision')
      const decision = decideRemoteMeshTask(taskId, value.accept)
      recordRemoteAudit({
        action: decision.accepted ? 'task_admit' : 'task_reject',
        sessionId: decision.accepted ? decision.sessionId : getRemoteMeshTask(taskId)?.sessionId,
        success: decision.accepted,
        error: decision.accepted ? undefined : decision.reason
      })
      return decision
    }
  )

  registerTrustedRemoteMessagePackHandler<{ taskId: string; runId: string }, { success: boolean }>(
    'remote:task:started',
    (args) => {
      const value = requireExactObject(args, ['taskId', 'runId'], 'remote task start')
      const taskId = requireRemoteTaskId(value)
      if (typeof value.runId !== 'string' || !value.runId || value.runId.length > 128) {
        throw new Error('Invalid run ID')
      }
      const result = startRemoteMeshTask(taskId, value.runId)
      recordRemoteAudit({
        action: 'task_start',
        sessionId: getRemoteMeshTask(taskId)?.sessionId,
        success: result.success,
        error: result.success ? undefined : 'task-not-admitted'
      })
      return result
    }
  )

  registerTrustedRemoteMessagePackHandler<
    { taskId: string; outcome: 'completed' | 'failed'; resultText?: string },
    { success: boolean }
  >('remote:task:finish', (args) => {
    const value = requireExactObject(
      args,
      ['taskId', 'outcome', 'resultText'],
      'remote task finish'
    )
    const taskId = requireRemoteTaskId(value)
    if (value.outcome !== 'completed' && value.outcome !== 'failed') {
      throw new Error('Invalid task outcome')
    }
    if (
      value.resultText !== undefined &&
      (typeof value.resultText !== 'string' ||
        Buffer.byteLength(value.resultText, 'utf8') > 12 * 1024)
    ) {
      throw new Error('Invalid task result text')
    }
    const result = finishRemoteMeshTask(taskId, value.outcome, value.resultText)
    recordRemoteAudit({
      action: 'task_finish',
      sessionId: getRemoteMeshTask(taskId)?.sessionId,
      success: result.success,
      error: result.success ? value.outcome : 'task-not-running'
    })
    return result
  })

  registerTrustedRemoteMessagePackHandler<
    undefined,
    { status: string; accessibility: string; isPackaged: boolean }
  >('remote:capture:permission', () => ({
    status:
      process.platform === 'darwin'
        ? systemPreferences.getMediaAccessStatus('screen')
        : 'not-applicable',
    accessibility:
      process.platform === 'darwin'
        ? systemPreferences.isTrustedAccessibilityClient(false)
          ? 'granted'
          : 'denied'
        : 'not-applicable',
    isPackaged: app.isPackaged
  }))

  registerTrustedRemoteMessagePackHandler<
    { pane: 'screen' | 'accessibility' },
    { opened: boolean }
  >('remote:capture:open-privacy-settings', async (args) => {
    const { pane } = requireExactObject(args, ['pane'], 'privacy settings pane')
    if (pane !== 'screen' && pane !== 'accessibility') {
      throw new Error('Invalid privacy settings pane')
    }
    if (process.platform !== 'darwin') return { opened: false }
    if (pane === 'screen') {
      void desktopCapturer
        .getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
        .catch(() => undefined)
    } else {
      systemPreferences.isTrustedAccessibilityClient(true)
    }
    const url =
      pane === 'screen'
        ? 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
        : 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'
    await shell.openExternal(url)
    return { opened: true }
  })

  registerTrustedRemoteMessagePackHandler<
    undefined,
    { sources: Array<{ id: string; name: string; displayId: string; primary: boolean }> }
  >('remote:capture:sources', async () => {
    const primaryDisplayId = String(screen.getPrimaryDisplay().id)
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 0, height: 0 },
      fetchWindowIcons: false
    })
    return {
      sources: sources.map((source) => ({
        id: source.id,
        name: source.name,
        displayId: source.display_id,
        primary: source.display_id === primaryDisplayId
      }))
    }
  })

  // getDisplayMedia carries no source hint, so each window names the display it
  // wants before asking. Scoped per webContents id so concurrent windows never
  // overwrite each other's target display.
  const requestedCaptureDisplayIds = new Map<number, string | null>()

  registerTrustedRemoteMessagePackHandler<{ displayId: string | null }, { success: true }>(
    'remote:capture:select',
    (args, event) => {
      const { displayId } = requireExactObject(args, ['displayId'], 'capture selection')
      if (displayId !== null && (typeof displayId !== 'string' || displayId.length > 64)) {
        throw new Error('Invalid capture display ID')
      }
      const ownerId = event.sender.id
      if (!requestedCaptureDisplayIds.has(ownerId)) {
        event.sender.once('destroyed', () => requestedCaptureDisplayIds.delete(ownerId))
      }
      requestedCaptureDisplayIds.set(ownerId, displayId)
      return { success: true }
    }
  )

  const captureHostBridge = new RemoteCaptureHostBridge({
    sendCommandToHost: (hostWebContentsId, commandEvent) => {
      const senderContents = webContents.fromId(hostWebContentsId)
      const ownerWindow =
        senderContents && !senderContents.isDestroyed()
          ? BrowserWindow.fromWebContents(senderContents)
          : null
      if (!ownerWindow || ownerWindow.isDestroyed()) return false
      return safeSendMessagePackToWindow(
        ownerWindow,
        IPC.REMOTE_CAPTURE_HOST_COMMAND_EVENT,
        commandEvent
      )
    },
    broadcastState: (state) => {
      safeSendMessagePackToAllWindows(IPC.REMOTE_CAPTURE_STATE_CHANGED, state)
    }
  })
  const captureHostDestroyBound = new Set<number>()
  const validCaptureHostActions = new Set<RemoteCaptureHostCommandAction>([
    'start',
    'stop',
    'load-sources',
    'select-source',
    'disconnect-inbound'
  ])

  registerTrustedRemoteMessagePackHandler<undefined, { success: true }>(
    'remote:capture:host-register',
    (_args, event) => {
      const hostId = getRemoteSessionOwner(event)
      if (!captureHostDestroyBound.has(hostId)) {
        captureHostDestroyBound.add(hostId)
        event.sender.once('destroyed', () => {
          captureHostDestroyBound.delete(hostId)
          captureHostBridge.unregisterHost(hostId)
        })
      }
      captureHostBridge.registerHost(hostId)
      return { success: true }
    }
  )

  registerTrustedRemoteMessagePackHandler<
    Omit<RemoteCaptureHostState, 'hostAvailable'>,
    { success: boolean }
  >('remote:capture:state-publish', (args, event) => {
    const value = requireExactObject(
      args,
      [
        'status',
        'error',
        'permissionBlocked',
        'accessibilityGranted',
        'isPackaged',
        'label',
        'width',
        'height',
        'startedAt',
        'sources',
        'selectedSourceId',
        'displayId',
        'inboundPeerStatus',
        'inboundSessionId',
        'inboundPeerDeviceName'
      ],
      'remote capture host state'
    )
    const published = captureHostBridge.publishState(
      getRemoteSessionOwner(event),
      value as Omit<RemoteCaptureHostState, 'hostAvailable'>
    )
    return { success: published }
  })

  registerTrustedRemoteMessagePackHandler<undefined, RemoteCaptureHostState>(
    'remote:capture:state-get',
    () => captureHostBridge.getState()
  )

  registerTrustedRemoteMessagePackHandler<
    RemoteCaptureHostCommandRequest,
    RemoteCaptureHostCommandResponse
  >('remote:capture:host-command', (args, event) => {
    const value = requireExactObject(args, ['action', 'sourceId'], 'remote capture host command')
    const action = value.action as RemoteCaptureHostCommandAction
    if (!validCaptureHostActions.has(action)) {
      throw new Error('Invalid remote capture host command action')
    }
    if (
      value.sourceId !== undefined &&
      (typeof value.sourceId !== 'string' || value.sourceId.length > 256)
    ) {
      throw new Error('Invalid remote capture source ID')
    }
    return captureHostBridge.dispatchCommand(getRemoteSessionOwner(event), {
      action,
      ...(typeof value.sourceId === 'string' ? { sourceId: value.sourceId } : {})
    })
  })

  registerTrustedRemoteMessagePackHandler<RemoteCaptureHostCommandResult, { success: boolean }>(
    'remote:capture:host-command-result',
    (args, event) => {
      const value = requireExactObject(
        args,
        ['requestId', 'ok', 'error'],
        'remote capture host command result'
      )
      if (typeof value.requestId !== 'string' || !value.requestId || value.requestId.length > 128) {
        throw new Error('Invalid remote capture host command request ID')
      }
      if (typeof value.ok !== 'boolean') {
        throw new Error('Invalid remote capture host command status')
      }
      if (value.error !== undefined && typeof value.error !== 'string') {
        throw new Error('Invalid remote capture host command error')
      }
      const resolved = captureHostBridge.resolveCommandResult(getRemoteSessionOwner(event), {
        requestId: value.requestId,
        ok: value.ok,
        ...(typeof value.error === 'string' ? { error: value.error } : {})
      })
      return { success: resolved }
    }
  )

  // Chromium's media machinery gates the renderer's getUserMedia call even
  // when the OS-level (TCC) screen-recording grant is already verified above.
  // Without an explicit handler the stream dies with a bare "Permission
  // denied" — and screen capture is its own permission type (`display-capture`),
  // separate from camera/microphone (`media`). Only these two are allowed on
  // trusted main window webContents; webviews keep Chromium's stricter default.
  const captureAllowed = (
    sender: Electron.WebContents | null | undefined,
    permission: string
  ): boolean => {
    if (
      permission !== 'media' &&
      permission !== 'display-capture' &&
      permission !== 'clipboard-sanitized-write' &&
      permission !== 'clipboard-read'
    ) {
      return false
    }
    if (!sender || sender.isDestroyed()) return false
    const ownerWindow = BrowserWindow.fromWebContents(sender)
    return Boolean(ownerWindow && !ownerWindow.isDestroyed() && ownerWindow.webContents === sender)
  }
  session.defaultSession.setPermissionCheckHandler((sender, permission) =>
    captureAllowed(sender, permission)
  )
  session.defaultSession.setPermissionRequestHandler((sender, permission, callback) => {
    callback(captureAllowed(sender, permission))
  })
  // The modern path: getDisplayMedia resolves through Main, which answers with the
  // display the requesting window selected. No system picker is shown, so unattended
  // capture is never blocked waiting for someone to choose a screen. Legacy
  // `chromeMediaSource` callers keep working because this handler is only
  // consulted for getDisplayMedia requests.
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    const senderId =
      (request.frame ? webContents.fromFrame(request.frame)?.id : undefined) ??
      BrowserWindow.getFocusedWindow()?.webContents.id
    const selectedDisplayId =
      senderId !== undefined ? (requestedCaptureDisplayIds.get(senderId) ?? null) : null
    void desktopCapturer
      .getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
      .then((sources) => {
        const primaryDisplayId = String(screen.getPrimaryDisplay().id)
        const selected =
          sources.find((source) => source.display_id === selectedDisplayId) ??
          sources.find((source) => source.display_id === primaryDisplayId) ??
          sources[0]
        // An empty answer rejects the renderer's promise. Leaving it unanswered
        // would hang unattended capture instead of letting it fall back.
        callback(selected ? { video: selected } : {})
      })
      .catch(() => callback({}))
  })

  const rpcSessionOwners = new Map<string, number>()

  const getDesktopProjects = async (): Promise<RemoteWorkspaceProject[]> => {
    const rows = await listProjects('local-personal').catch(() => [])
    const projects: RemoteWorkspaceProject[] = rows
      .filter(
        (row) => typeof row.working_folder === 'string' && row.working_folder.trim().length > 0
      )
      .map((row) => ({
        id: row.id,
        name: row.name,
        rootPath: row.working_folder as string
      }))
    if (projects.length === 0) {
      projects.push({ id: 'default', name: 'Home', rootPath: process.cwd() })
    }
    return projects
  }

  const sendRpcFrame = (remoteSessionId: string, frame: unknown): void => {
    const ownerWebContentsId = rpcSessionOwners.get(remoteSessionId)
    if (ownerWebContentsId === undefined) return
    const senderContents = webContents.fromId(ownerWebContentsId)
    const ownerWindow =
      senderContents && !senderContents.isDestroyed()
        ? BrowserWindow.fromWebContents(senderContents)
        : null
    if (!ownerWindow || ownerWindow.isDestroyed()) return
    safeSendMessagePackToWindow(ownerWindow, IPC.REMOTE_RPC_EVENT, {
      sessionId: remoteSessionId,
      frame
    })
  }

  const desktopAcpAdapter = createDesktopAcpAdapter(async () => {
    const projects = await getDesktopProjects()
    return projects[0]?.rootPath ?? process.cwd()
  })

  activeAgentGatewayBundle?.dispose()
  const agentGatewayBundle = createDesktopAgentGateway({
    getNodeId: getActiveRemoteNodeId,
    acpAdapter: desktopAcpAdapter,
    getProjects: getDesktopProjects,
    send: sendRpcFrame,
    getControlPlanePublicKey: getCachedControlPlanePublicKey,
    ensureVerificationKey: async () => {
      await ensureControlPlanePublicKey()
    },
    onNotificationAck: async (notificationId) => {
      await acknowledgeRemoteAgentNotification(notificationId)
    },
    publishNotification: async (payload) => {
      return await publishRemoteAgentNotification(payload)
    }
  })
  activeAgentGatewayBundle = agentGatewayBundle

  const rpcDispatcher = new RemoteRpcDispatcher({
    terminal: {
      list: (): RemoteTerminalSummary[] =>
        listAllTerminalSessions().map((session) => ({
          id: session.id,
          workspaceId: session.workspaceId,
          title: session.title,
          cwd: session.cwd,
          shell: session.shell,
          cols: session.cols,
          rows: session.rows,
          exited: session.exitCode !== undefined
        })),
      create: async (args) => {
        const created = await createTerminalSession({
          workspaceId: args.workspaceId ?? 'local-personal',
          cwd: args.cwd,
          title: args.title,
          cols: args.cols,
          rows: args.rows
        })
        if (created.error || !created.id) {
          throw new Error(created.error ?? 'Failed to create terminal session')
        }
        return {
          id: created.id,
          workspaceId: created.workspaceId ?? 'local-personal',
          title: created.title ?? 'shell',
          cwd: created.cwd ?? process.cwd(),
          shell: created.shell ?? 'shell',
          cols: created.cols ?? 80,
          rows: created.rows ?? 24,
          exited: false
        }
      },
      getSnapshot: async (terminalId) => {
        const snap = await getTerminalSessionSnapshot(terminalId)
        if (!snap) return undefined
        return {
          terminal: {
            id: snap.id,
            workspaceId: snap.workspaceId,
            title: snap.title,
            cwd: snap.cwd,
            shell: snap.shell,
            cols: snap.cols,
            rows: snap.rows,
            exited: snap.exitCode !== undefined
          },
          buffer: snap.buffer ?? []
        }
      },
      input: (terminalId, data) => writeTerminalSession(terminalId, data),
      resize: (terminalId, cols, rows) => resizeTerminalSession(terminalId, cols, rows),
      onOutput: onTerminalSessionOutput,
      onExit: (listener) =>
        onTerminalSessionExit((ev) => listener({ id: ev.id, exitCode: ev.exitCode }))
    },
    acp: desktopAcpAdapter,
    workspace: createLocalWorkspaceAdapter(getDesktopProjects),
    agentGateway: agentGatewayBundle.gateway,
    send: (remoteSessionId, frame: RemoteRpcMessage) => sendRpcFrame(remoteSessionId, frame)
  })

  registerTrustedRemoteMessagePackHandler<
    { sessionId: string; peerDeviceId?: string | null; message: unknown },
    { success: boolean; error?: string }
  >('remote:rpc:dispatch', async (args, event) => {
    const value = requireExactObject(
      args,
      ['sessionId', 'peerDeviceId', 'message'],
      'remote rpc dispatch request'
    )
    if (typeof value.sessionId !== 'string' || !value.sessionId || value.sessionId.length > 128) {
      throw new Error('Invalid remote session ID')
    }
    const ownerWebContentsId = getRemoteSessionOwner(event)
    if (!remoteControlEngine.sessions.isOwnedBy(value.sessionId, ownerWebContentsId)) {
      try {
        remoteControlEngine.createIncomingOlaDeviceSession(
          value.sessionId,
          ownerWebContentsId,
          typeof value.peerDeviceId === 'string' && value.peerDeviceId.trim()
            ? value.peerDeviceId
            : 'Ola device'
        )
      } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : String(error) }
      }
    }
    if (!rpcSessionOwners.has(value.sessionId)) {
      event.sender.once('destroyed', () => {
        for (const [sid, ownerId] of rpcSessionOwners.entries()) {
          if (ownerId === ownerWebContentsId) {
            rpcSessionOwners.delete(sid)
            rpcDispatcher.closeSession(sid)
          }
        }
      })
    }
    rpcSessionOwners.set(value.sessionId, ownerWebContentsId)
    await rpcDispatcher.dispatch(value.sessionId, value.message)
    return { success: true }
  })

  registerTrustedRemoteMessagePackHandler<{ sessionId: string }, { success: boolean }>(
    'remote:rpc:close',
    (args, event) => {
      const value = requireExactObject(args, ['sessionId'], 'remote rpc close request')
      if (typeof value.sessionId !== 'string' || !value.sessionId || value.sessionId.length > 128) {
        throw new Error('Invalid remote session ID')
      }
      const ownerWebContentsId = getRemoteSessionOwner(event)
      if (
        remoteControlEngine.sessions.isOwnedBy(value.sessionId, ownerWebContentsId) ||
        rpcSessionOwners.get(value.sessionId) === ownerWebContentsId
      ) {
        rpcSessionOwners.delete(value.sessionId)
        rpcDispatcher.closeSession(value.sessionId)
        remoteControlEngine.disconnectIncomingOlaDeviceSession(value.sessionId, ownerWebContentsId)
        return { success: true }
      }
      return { success: false }
    }
  )
}
