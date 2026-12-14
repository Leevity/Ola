/**
 * Unified DataChannel / WebSocket JSON RPC protocol (`ola-remote-rpc/v1`)
 * shared between Ola Desktop, Ola CLI daemon, Ola-admin Web, and Ola Mobile.
 */
export const OLA_REMOTE_RPC_VERSION = 'ola-remote-rpc/v1'

export const REMOTE_HOST_CAPABILITIES = [
  'mesh.event.receive',
  'task.execute',
  'terminal.attach',
  'acp.attach',
  'workspace.read',
  'agent.discovery'
] as const

export type RemoteHostCapability = (typeof REMOTE_HOST_CAPABILITIES)[number]

export type RemoteTerminalSummary = {
  id: string
  workspaceId: string
  title: string
  cwd: string
  shell: string
  cols: number
  rows: number
  exited: boolean
}

export type RemoteAcpApproval = {
  requestId: string
  toolName: string
  summary: string
}

export type RemoteAcpSnapshot = {
  sessionId: string
  title: string
  status: 'idle' | 'working' | 'waiting_approval' | 'error'
  seq: number
  entries: Array<{
    id: string
    role: 'user' | 'assistant' | 'tool' | 'approval'
    text: string
    timestamp: number
  }>
  pendingApproval?: RemoteAcpApproval | null
}

export type RemoteAcpSessionSummary = {
  sessionId: string
  title: string
  status: RemoteAcpSnapshot['status']
  updatedAt: number
  messageCount: number
  preview?: string
  workingFolder?: string | null
}

export type RemoteWorkspaceProject = {
  id: string
  name: string
  rootPath: string
}

export type RemoteWorkspaceFileEntry = {
  name: string
  path: string
  kind: 'file' | 'dir'
  size?: number
}

export type RemoteWorkspaceGitStatus = {
  branch: string
  dirty: boolean
  summary: string
  files: Array<{ path: string; status: string }>
}

export type RemoteSmartDeviceAction = {
  name: string
  label: string
  paramsSchema?: Record<string, string>
}

export type RemoteSmartDeviceSummary = {
  id: string
  name: string
  kind: string
  room?: string
  online: boolean
  state: Record<string, unknown>
  actions: RemoteSmartDeviceAction[]
}

export type RemoteSmartDeviceInvokeResult = {
  targetId: string
  action: string
  ok: boolean
  state?: Record<string, unknown>
  message?: string
}

export type RemoteRpcMessage =
  | { version: typeof OLA_REMOTE_RPC_VERSION; kind: 'terminal.list'; requestId: string }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'terminal.list.ok'
      requestId: string
      terminals: RemoteTerminalSummary[]
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'terminal.create'
      requestId?: string
      workspaceId?: string
      cwd?: string
      title?: string
      cols?: number
      rows?: number
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'terminal.create.ok'
      requestId?: string
      terminal: RemoteTerminalSummary
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'terminal.attach'
      terminalId: string
      lastSeq?: number
    }
  | { version: typeof OLA_REMOTE_RPC_VERSION; kind: 'terminal.detach'; terminalId: string }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'terminal.input'
      terminalId: string
      data: string
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'terminal.resize'
      terminalId: string
      cols: number
      rows: number
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'terminal.output'
      terminalId: string
      seq: number
      data: string
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'terminal.exit'
      terminalId: string
      exitCode: number
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'acp.attach'
      sessionId?: string
      lastSeq?: number
    }
  | { version: typeof OLA_REMOTE_RPC_VERSION; kind: 'acp.sessions'; requestId: string }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'acp.sessions.ok'
      requestId: string
      sessions: RemoteAcpSessionSummary[]
    }
  | { version: typeof OLA_REMOTE_RPC_VERSION; kind: 'acp.prompt'; sessionId: string; text: string }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'acp.respond'
      requestId: string
      approved: boolean
    }
  | { version: typeof OLA_REMOTE_RPC_VERSION; kind: 'acp.cancel'; sessionId: string }
  | { version: typeof OLA_REMOTE_RPC_VERSION; kind: 'acp.snapshot'; snapshot: RemoteAcpSnapshot }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'acp.update'
      sessionId: string
      seq: number
      text: string
      status: RemoteAcpSnapshot['status']
      pendingApproval?: RemoteAcpApproval | null
    }
  | { version: typeof OLA_REMOTE_RPC_VERSION; kind: 'workspace.projects'; requestId: string }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'workspace.projects.ok'
      requestId: string
      projects: RemoteWorkspaceProject[]
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'workspace.files'
      requestId: string
      path: string
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'workspace.files.ok'
      requestId: string
      path: string
      kindType: 'dir' | 'file'
      entries?: RemoteWorkspaceFileEntry[]
      content?: string
      truncated?: boolean
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'workspace.gitStatus'
      requestId: string
      projectId: string
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'workspace.gitStatus.ok'
      requestId: string
      projectId: string
      status: RemoteWorkspaceGitStatus
    }
  | { version: typeof OLA_REMOTE_RPC_VERSION; kind: 'device.list'; requestId: string }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'device.list.ok'
      requestId: string
      devices: RemoteSmartDeviceSummary[]
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'device.describe'
      requestId: string
      targetId: string
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'device.describe.ok'
      requestId: string
      device: RemoteSmartDeviceSummary
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'device.state'
      requestId: string
      targetId: string
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'device.state.ok'
      requestId: string
      targetId: string
      state: Record<string, unknown>
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'device.invoke'
      requestId: string
      targetId: string
      action: string
      params?: Record<string, unknown>
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'device.invoke.ok'
      requestId: string
      result: RemoteSmartDeviceInvokeResult
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'rpc.error'
      requestId?: string
      code: string
      message: string
    }
