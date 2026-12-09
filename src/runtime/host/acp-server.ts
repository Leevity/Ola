import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import type { RuntimeTextMessage } from '../../shared/runtime/contracts'
import type { ModelProtocol } from '../../shared/runtime/model'
import { createAgentExecutor } from '../core/agent'
import { ProtocolAdapter } from '../providers/protocol-adapter'
import { LocalModelTransport } from '../providers/transport'
import { createLocalCreateFileTool } from '../tools/local-create-file'
import { createLocalFindFilesTool, createLocalGlobFilesTool } from '../tools/local-find-files'
import { createLocalGitStatusTool } from '../tools/local-git-status'
import { createLocalListDirectoryTool } from '../tools/local-list-directory'
import { createLocalReadFileTool } from '../tools/local-read-file'
import { createLocalShellCommandTool } from '../tools/local-shell-command'
import { createLocalWriteFileTool } from '../tools/local-write-file'
import { ToolExecutor } from '../tools/tool-executor'
import { ManagedGatewayResolver, readCliAuthState } from './cli-auth'

export interface AcpServerOptions {
  dataDirectory: string
  version: string
  baseUrl?: string
  model?: string
  apiKeyEnv?: string
  protocol?: ModelProtocol
  workspaceId?: string
  allowWrite?: boolean
}

interface JsonRpcRequest {
  jsonrpc?: string
  id?: string | number | null
  method?: string
  params?: Record<string, unknown>
}

interface AcpSession {
  id: string
  cwd: string
  mode: string
  history: RuntimeTextMessage[]
  abortController: AbortController | null
}

function sendJsonRpc(message: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
}

function sendResult(id: string | number, result: unknown): void {
  sendJsonRpc({ id, result })
}

function sendError(id: string | number, code: number, message: string): void {
  sendJsonRpc({ id, error: { code, message } })
}

function sendNotification(method: string, params: Record<string, unknown>): void {
  sendJsonRpc({ method, params })
}

function extractPromptText(promptBlocks: unknown): string {
  if (typeof promptBlocks === 'string') return promptBlocks
  if (!Array.isArray(promptBlocks)) return ''
  const parts: string[] = []
  for (const item of promptBlocks) {
    if (!item || typeof item !== 'object') continue
    const block = item as { type?: unknown; text?: unknown; resource?: { text?: unknown } }
    if (block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text)
    } else if (block.type === 'resource' && typeof block.resource?.text === 'string') {
      parts.push(block.resource.text)
    }
  }
  return parts.join('\n').trim()
}

export async function runAcpServer(options: AcpServerOptions): Promise<void> {
  const sessions = new Map<string, AcpSession>()

  const resolveTransport = async (
    sessionId: string
  ): Promise<{ transport: LocalModelTransport; workspaceId: string; modelId: string }> => {
    const explicitBaseUrl =
      options.baseUrl ?? process.env.OLA_BASE_URL?.trim() ?? process.env.OPENAI_BASE_URL?.trim()
    const explicitModel =
      options.model ?? process.env.OLA_MODEL?.trim() ?? process.env.OPENAI_MODEL?.trim()
    const explicitKey =
      (options.apiKeyEnv ? process.env[options.apiKeyEnv] : undefined) ??
      process.env.OLA_API_KEY?.trim() ??
      process.env.OPENAI_API_KEY?.trim()

    if (explicitBaseUrl && explicitModel) {
      return {
        workspaceId: options.workspaceId ?? 'local-personal',
        modelId: explicitModel,
        transport: new LocalModelTransport(async () => ({
          baseUrl: explicitBaseUrl,
          model: explicitModel,
          apiKey: explicitKey,
          protocol: options.protocol ?? 'openai-chat'
        }))
      }
    }

    const authState = await readCliAuthState(options.dataDirectory)
    if (!authState) {
      throw new Error(
        'No Ola credentials configured. Run `ola login` or set OLA_BASE_URL / OLA_MODEL.'
      )
    }
    const workspaceId = options.workspaceId ?? authState.defaultWorkspaceId ?? 'local-personal'
    const resourceId = options.model ?? authState.defaultModelResourceId
    const modelName = authState.defaultModelName ?? options.model ?? resourceId ?? ''
    const resolver = new ManagedGatewayResolver(authState)
    return {
      workspaceId,
      modelId: modelName,
      transport: new LocalModelTransport(async () =>
        resolver.resolveTarget({
          workspaceId,
          resourceId,
          modelName,
          sessionId
        })
      )
    }
  }

  const handleRequest = async (req: JsonRpcRequest): Promise<void> => {
    const { id, method, params = {} } = req
    if (!method) return

    if (method === 'initialize') {
      if (id !== undefined && id !== null) {
        sendResult(id, {
          protocolVersion: 1,
          agentInfo: {
            name: 'ola-cli',
            title: 'Ola CLI',
            version: options.version
          },
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: {
              image: false,
              audio: false,
              embeddedContext: true
            }
          }
        })
      }
      return
    }

    if (method === 'session/new') {
      const cwd =
        typeof params.cwd === 'string' && params.cwd.trim() ? resolve(params.cwd) : process.cwd()
      const sessionId = randomUUID()
      sessions.set(sessionId, {
        id: sessionId,
        cwd,
        mode: 'default',
        history: [],
        abortController: null
      })
      if (id !== undefined && id !== null) {
        sendResult(id, { sessionId })
      }
      return
    }

    if (method === 'session/load') {
      const sessionId =
        typeof params.sessionId === 'string' && params.sessionId.trim()
          ? params.sessionId.trim()
          : randomUUID()
      const cwd =
        typeof params.cwd === 'string' && params.cwd.trim() ? resolve(params.cwd) : process.cwd()
      if (!sessions.has(sessionId)) {
        sessions.set(sessionId, {
          id: sessionId,
          cwd,
          mode: 'default',
          history: [],
          abortController: null
        })
      }
      if (id !== undefined && id !== null) {
        sendResult(id, { sessionId })
      }
      return
    }

    if (method === 'session/set_mode') {
      const sessionId = typeof params.sessionId === 'string' ? params.sessionId : ''
      const session = sessions.get(sessionId)
      if (session && typeof params.modeId === 'string') {
        session.mode = params.modeId
      }
      if (id !== undefined && id !== null) {
        sendResult(id, {})
      }
      return
    }

    if (method === 'session/cancel') {
      const sessionId = typeof params.sessionId === 'string' ? params.sessionId : ''
      const session = sessions.get(sessionId)
      session?.abortController?.abort()
      if (id !== undefined && id !== null) {
        sendResult(id, {})
      }
      return
    }

    if (method === 'session/prompt') {
      const sessionId = typeof params.sessionId === 'string' ? params.sessionId : ''
      const session = sessions.get(sessionId)
      if (!session) {
        if (id !== undefined && id !== null) sendError(id, -32002, `Unknown session: ${sessionId}`)
        return
      }
      const promptText = extractPromptText(params.prompt)
      if (!promptText) {
        if (id !== undefined && id !== null) sendError(id, -32602, 'Empty prompt')
        return
      }
      const abortController = new AbortController()
      session.abortController = abortController
      try {
        const { transport, workspaceId, modelId } = await resolveTransport(sessionId)
        const adapter = new ProtocolAdapter(transport)
        const allowWrite =
          Boolean(options.allowWrite) ||
          session.mode === 'acceptEdits' ||
          session.mode === 'fullAccess'
        const definitions = [
          createLocalReadFileTool(session.cwd),
          createLocalListDirectoryTool(session.cwd),
          createLocalFindFilesTool(session.cwd),
          createLocalGlobFilesTool(session.cwd),
          createLocalGitStatusTool(session.cwd),
          ...(allowWrite
            ? [
                createLocalCreateFileTool(session.cwd),
                createLocalWriteFileTool(session.cwd),
                createLocalShellCommandTool(session.cwd)
              ]
            : [])
        ]
        const tools = new ToolExecutor(
          definitions,
          async (tool) => tool.effect === 'read' || allowWrite
        )
        const executor = createAgentExecutor(adapter, tools)
        const runId = randomUUID()
        let assistantText = ''
        await executor(
          {
            runId,
            requestId: runId,
            traceId: runId,
            taskId: runId,
            workspaceId,
            sessionId,
            environmentId: 'local',
            prompt: promptText,
            history: session.history,
            unattended: true,
            modelSource: { kind: 'local', providerId: 'ola-acp', modelId }
          },
          {
            signal: abortController.signal,
            emit: async (type, payload) => {
              const data = (payload && typeof payload === 'object' ? payload : {}) as Record<
                string,
                unknown
              >
              if (type === 'message.delta' && typeof data.text === 'string') {
                assistantText += data.text
                sendNotification('session/update', {
                  sessionId,
                  update: {
                    sessionUpdate: 'agent_message_chunk',
                    content: { type: 'text', text: data.text }
                  }
                })
              } else if (type === 'thinking.delta' && typeof data.text === 'string') {
                sendNotification('session/update', {
                  sessionId,
                  update: {
                    sessionUpdate: 'agent_thought_chunk',
                    content: { type: 'text', text: data.text }
                  }
                })
              } else if (type === 'tool.start') {
                sendNotification('session/update', {
                  sessionId,
                  update: {
                    sessionUpdate: 'tool_call',
                    toolCallId: String(data.callId ?? runId),
                    title: String(data.name ?? 'tool'),
                    status: 'in_progress'
                  }
                })
              } else if (type === 'tool.result') {
                sendNotification('session/update', {
                  sessionId,
                  update: {
                    sessionUpdate: 'tool_call_update',
                    toolCallId: String(data.callId ?? runId),
                    status: data.error ? 'failed' : 'completed'
                  }
                })
              }
            },
            requestInteraction: async () => ({
              approved: allowWrite,
              reason: allowWrite ? undefined : 'Write access disabled in current ACP mode'
            })
          }
        )
        session.history.push({ role: 'user', text: promptText })
        if (assistantText) {
          session.history.push({ role: 'assistant', text: assistantText, toolCalls: [] })
        }
        if (id !== undefined && id !== null) {
          sendResult(id, { stopReason: 'end_turn' })
        }
      } catch (error) {
        if (abortController.signal.aborted) {
          if (id !== undefined && id !== null) sendResult(id, { stopReason: 'cancelled' })
        } else if (id !== undefined && id !== null) {
          sendError(id, -32603, error instanceof Error ? error.message : 'ACP prompt failed')
        }
      } finally {
        if (session.abortController === abortController) {
          session.abortController = null
        }
      }
      return
    }

    if (id !== undefined && id !== null) {
      sendError(id, -32601, `Method not found: ${method}`)
    }
  }

  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
  for await (const line of rl) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed) as JsonRpcRequest
      await handleRequest(parsed)
    } catch (error) {
      process.stderr.write(
        `[ola-acp] invalid JSON-RPC message: ${error instanceof Error ? error.message : String(error)}\n`
      )
    }
  }
}
