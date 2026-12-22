import { ClientApp, ndJsonStream } from '@agentclientprotocol/sdk'
import { app } from 'electron'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { Readable, Writable } from 'node:stream'
import { RuntimeError } from '../../shared/runtime/contracts'
import type { ToolContext } from '../../runtime/tools/tool-executor'
import { getAcpMcpServerConfigs } from '../ipc/mcp-handlers'
import { buildShellEnvironment } from '../ipc/shell-environment'
import { olaDataRoot } from '../lib/ola-data-root'
import { resolveExternalAcpAgent } from './acp-config-store'
import { materializeAcpMcpConfig, removeAcpMcpConfig } from './mcp-config-file'
import { sanitizeNdjson } from './ndjson-sanitizer'
import { killProcessTree } from './process-tree'

export interface ExternalAcpDelegationInput {
  agentId: string
  prompt: string
  workingDirectory?: string
  context: ToolContext
}

export interface ExternalAcpDelegationOutput {
  runId: string
  agentId: string
  agentName: string
  status: 'completed' | 'failed' | 'cancelled'
  report?: string
  reason?: string
}

function extractTextContent(content: unknown): string {
  if (!content || typeof content !== 'object') return ''
  const record = content as Record<string, unknown>
  if (typeof record.text === 'string') return record.text
  return ''
}

export async function runExternalAcpDelegation(
  input: ExternalAcpDelegationInput
): Promise<ExternalAcpDelegationOutput> {
  if (input.context.signal.aborted) {
    throw new RuntimeError('RUN_CANCELLED')
  }
  const agent = await resolveExternalAcpAgent(input.agentId)
  if (!agent) {
    throw new RuntimeError('ACP_EXTERNAL_AGENT_NOT_FOUND')
  }
  if (!agent.enabled) {
    throw new RuntimeError('ACP_EXTERNAL_AGENT_DISABLED')
  }

  const sessionUuid = randomUUID()
  const runId = `acp:${sessionUuid}`
  const cwd = input.workingDirectory
    ? await realpath(input.workingDirectory).catch(() => input.workingDirectory!)
    : process.cwd()

  const mcpServers = agent.mcpServerIds.length
    ? await getAcpMcpServerConfigs(agent.mcpServerIds).catch(() => [])
    : []
  let mcpConfigPath: string | undefined
  const args = [...agent.args]
  if (mcpServers.length > 0 && agent.supportsMcpConfig && agent.mcpConfigFlag) {
    mcpConfigPath = await materializeAcpMcpConfig(olaDataRoot(), sessionUuid, mcpServers)
    args.push(agent.mcpConfigFlag, mcpConfigPath)
  }

  const env = {
    ...buildShellEnvironment(),
    ...(agent.env ?? {})
  }

  const child = spawn(agent.command, args, {
    cwd,
    env,
    stdio: ['pipe', 'pipe', 'pipe']
  })

  let rejectSpawnError: ((error: Error) => void) | null = null
  const spawnErrorPromise = new Promise<never>((_resolve, reject) => {
    rejectSpawnError = reject
  })
  // Prevent unhandled rejection if spawn succeeds or fails after race settles.
  spawnErrorPromise.catch(() => undefined)
  child.on('error', (error: NodeJS.ErrnoException) => {
    const message =
      error.code === 'ENOENT'
        ? `ACP_CLI_NOT_FOUND: ${agent.command}`
        : `ACP_CLI_SPAWN_FAILED: ${error.message || agent.command}`
    rejectSpawnError?.(new Error(message))
  })

  const sanitizedStdout = sanitizeNdjson(child.stdout, () => undefined)
  const webOut = Writable.toWeb(child.stdin) as WritableStream<Uint8Array>
  const webIn = Readable.toWeb(sanitizedStdout) as ReadableStream<Uint8Array>
  const stream = ndJsonStream(webOut, webIn)

  let acpSessionId = ''
  const chunks: string[] = []
  let stderrTail = ''
  child.stderr.on('data', (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-2000)
  })

  let pendingProgressText = ''
  let progressTimer: ReturnType<typeof setTimeout> | null = null
  const flushProgressDelta = (): void => {
    if (progressTimer) {
      clearTimeout(progressTimer)
      progressTimer = null
    }
    if (!pendingProgressText) return
    const text = pendingProgressText
    pendingProgressText = ''
    input.context.emitProgress?.({
      backend: 'external-acp',
      agentId: agent.id,
      agentName: agent.name,
      kind: 'delta',
      text
    })
  }

  const client = new ClientApp({ name: 'Ola' })
  client.onNotification('session/update', ({ params }) => {
    if (!acpSessionId || params.sessionId !== acpSessionId) return
    const update = params.update as Record<string, unknown>
    if (update.sessionUpdate === 'agent_message_chunk') {
      const text = extractTextContent(update.content)
      if (text) {
        chunks.push(text)
        pendingProgressText += text
        if (pendingProgressText.length >= 256) {
          flushProgressDelta()
        } else if (!progressTimer) {
          progressTimer = setTimeout(flushProgressDelta, 250)
        }
      }
    } else if (
      update.sessionUpdate === 'tool_call' ||
      update.sessionUpdate === 'tool_call_update'
    ) {
      flushProgressDelta()
      const title =
        typeof update.title === 'string'
          ? update.title
          : typeof update.name === 'string'
            ? update.name
            : 'tool'
      const status = typeof update.status === 'string' ? update.status : update.sessionUpdate
      input.context.emitProgress?.({
        backend: 'external-acp',
        agentId: agent.id,
        agentName: agent.name,
        kind: 'tool_call',
        title,
        status
      })
    }
  })

  client.onRequest('session/request_permission', async ({ params }) => {
    if (!acpSessionId || params.sessionId !== acpSessionId) {
      return { outcome: { outcome: 'cancelled' } }
    }
    if (input.context.signal.aborted) {
      return { outcome: { outcome: 'cancelled' } }
    }
    if (agent.permissionMode === 'full-access') {
      const allow = params.options.find(
        (option) => option.kind === 'allow_once' || option.kind === 'allow_always'
      )
      if (allow) return { outcome: { outcome: 'selected', optionId: allow.optionId } }
    }
    if (agent.permissionMode === 'read-only') {
      const reject = params.options.find(
        (option) => option.kind === 'reject_once' || option.kind === 'reject_always'
      )
      return reject
        ? { outcome: { outcome: 'selected', optionId: reject.optionId } }
        : { outcome: { outcome: 'cancelled' } }
    }
    if (!input.context.requestInteraction) {
      return { outcome: { outcome: 'cancelled' } }
    }
    const response = await input.context.requestInteraction({
      interactionId: `acp-permission:${randomUUID()}`,
      kind: 'tool-approval',
      payload: {
        id: runId,
        name: `${agent.id}:${params.toolCall.name ?? 'tool'}`,
        input: {
          title: params.toolCall.title ?? params.toolCall.name ?? 'Permission required',
          rawInput: params.toolCall.rawInput
        }
      },
      version: '1'
    })
    const approved =
      Boolean(response) &&
      typeof response === 'object' &&
      (response as Record<string, unknown>).approved === true
    const targetKind = approved ? 'allow_once' : 'reject_once'
    const selected =
      params.options.find((option) => option.kind === targetKind) ??
      (approved
        ? params.options.find((option) => option.kind === 'allow_always')
        : params.options.find((option) => option.kind === 'reject_always'))
    return selected
      ? { outcome: { outcome: 'selected', optionId: selected.optionId } }
      : { outcome: { outcome: 'cancelled' } }
  })

  const connection = client.connect(stream)

  const onAbort = (): void => {
    if (acpSessionId) {
      void connection.agent
        .request('session/cancel', { sessionId: acpSessionId })
        .catch(() => undefined)
    }
    killProcessTree(child, 'SIGTERM')
  }
  input.context.signal.addEventListener('abort', onAbort, { once: true })

  try {
    const appVersion = typeof app?.getVersion === 'function' ? app.getVersion() : '1.0.0'
    await Promise.race([
      connection.agent.request(
        'initialize',
        {
          protocolVersion: 1,
          clientInfo: { name: 'Ola', version: appVersion },
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }
        },
        { cancellationSignal: AbortSignal.timeout(15_000), stopWaitingOnCancel: true }
      ),
      spawnErrorPromise
    ])

    const sessionResponse = await Promise.race([
      connection.agent.request(
        'session/new',
        { cwd, mcpServers: (mcpConfigPath ? [] : mcpServers) as never },
        { cancellationSignal: AbortSignal.timeout(30_000), stopWaitingOnCancel: true }
      ),
      spawnErrorPromise
    ])
    acpSessionId = sessionResponse.sessionId

    await Promise.race([
      connection.agent.request(
        'session/prompt',
        {
          sessionId: acpSessionId,
          prompt: [{ type: 'text', text: input.prompt }]
        },
        { cancellationSignal: input.context.signal, stopWaitingOnCancel: true }
      ),
      spawnErrorPromise
    ])

    flushProgressDelta()
    const report = chunks.join('').trim()
    return {
      runId,
      agentId: agent.id,
      agentName: agent.name,
      status: input.context.signal.aborted ? 'cancelled' : 'completed',
      ...(report ? { report } : {})
    }
  } catch (error) {
    flushProgressDelta()
    if (input.context.signal.aborted) {
      return {
        runId,
        agentId: agent.id,
        agentName: agent.name,
        status: 'cancelled',
        reason: 'RUN_CANCELLED'
      }
    }
    const detail = error instanceof Error ? error.message : String(error)
    const trimmedStderr = stderrTail.trim().slice(-500)
    const reason =
      detail && trimmedStderr && !detail.includes(trimmedStderr)
        ? `${detail} (stderr: ${trimmedStderr})`
        : detail || trimmedStderr || 'EXTERNAL_ACP_EXECUTION_FAILED'
    return {
      runId,
      agentId: agent.id,
      agentName: agent.name,
      status: 'failed',
      reason
    }
  } finally {
    if (progressTimer) {
      clearTimeout(progressTimer)
      progressTimer = null
    }
    input.context.signal.removeEventListener('abort', onAbort)
    connection.close()
    killProcessTree(child, 'SIGTERM')
    await removeAcpMcpConfig(mcpConfigPath).catch(() => undefined)
  }
}
