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
import {
  type CliAuthState,
  ManagedGatewayResolver,
  OlaAdminClient,
  readCliAuthState,
  writeCliAuthState
} from './cli-auth'

export interface InteractiveCliOptions {
  dataDirectory: string
  version: string
  baseUrl?: string
  model?: string
  apiKeyEnv?: string
  protocol?: ModelProtocol
  workspaceId?: string
  allowWrite?: boolean
  cwd?: string
}

function colorize(code: string, text: string): string {
  if (process.env.NO_COLOR || !process.stdout.isTTY) return text
  return `\x1b[${code}m${text}\x1b[0m`
}

export async function runInteractiveCli(options: InteractiveCliOptions): Promise<void> {
  const cwd = resolve(options.cwd ?? process.cwd())
  let authState: CliAuthState | null = await readCliAuthState(options.dataDirectory)
  let activeWorkspaceId = options.workspaceId ?? authState?.defaultWorkspaceId ?? 'local-personal'
  let activeModelResourceId = authState?.defaultModelResourceId
  let activeModelName = options.model ?? authState?.defaultModelName
  let activeModelProtocol: ModelProtocol =
    options.protocol ?? authState?.defaultModelProtocol ?? 'openai-chat'
  const sessionId = randomUUID()
  const history: RuntimeTextMessage[] = []

  const explicitBaseUrl =
    options.baseUrl ?? process.env.OLA_BASE_URL?.trim() ?? process.env.OPENAI_BASE_URL?.trim()
  const explicitKey =
    (options.apiKeyEnv ? process.env[options.apiKeyEnv] : undefined) ??
    process.env.OLA_API_KEY?.trim() ??
    process.env.OPENAI_API_KEY?.trim()

  console.log(colorize('1;36', `Ola CLI v${options.version}`))
  console.log(`Account: ${authState ? `${authState.email} (${authState.deviceId})` : 'local/BYOK'}`)
  console.log(
    `Workspace: ${activeWorkspaceId} | Model: ${activeModelName ?? activeModelResourceId ?? '(not set)'}`
  )
  if (authState?.nodeId) {
    console.log(`Mesh Node: ${authState.nodeId}`)
  }
  console.log(`Working Dir: ${cwd}`)
  console.log('Type /help for commands, /exit to quit.\n')

  const printHelp = (): void => {
    console.log(
      [
        '/help                 Show available commands',
        '/status               Show current account, workspace, model, and session info',
        '/workspace            List workspaces',
        '/workspace use <id>   Switch active workspace',
        '/model                List models in active workspace',
        '/model use <id>       Switch active model',
        '/clear                Clear conversation history',
        '/exit                 Exit interactive session'
      ].join('\n')
    )
  }

  const resolveExecutor = async (): Promise<ReturnType<typeof createAgentExecutor>> => {
    let transport: LocalModelTransport
    if (explicitBaseUrl && activeModelName) {
      const modelName = activeModelName
      transport = new LocalModelTransport(async () => ({
        baseUrl: explicitBaseUrl,
        model: modelName,
        apiKey: explicitKey,
        protocol: activeModelProtocol
      }))
    } else if (authState) {
      const resolver = new ManagedGatewayResolver(authState)
      const resourceId = activeModelResourceId ?? activeModelName
      const modelName = activeModelName ?? resourceId ?? ''
      transport = new LocalModelTransport(async () =>
        resolver.resolveTarget({
          workspaceId: activeWorkspaceId,
          resourceId,
          modelName,
          protocol: activeModelProtocol,
          sessionId
        })
      )
    } else {
      throw new Error('No model configured. Run `ola login` or pass --base-url and --model.')
    }

    const allowWrite = Boolean(options.allowWrite)
    const definitions = [
      createLocalReadFileTool(cwd),
      createLocalListDirectoryTool(cwd),
      createLocalFindFilesTool(cwd),
      createLocalGlobFilesTool(cwd),
      createLocalGitStatusTool(cwd),
      ...(allowWrite
        ? [
            createLocalCreateFileTool(cwd),
            createLocalWriteFileTool(cwd),
            createLocalShellCommandTool(cwd)
          ]
        : [])
    ]
    const tools = new ToolExecutor(
      definitions,
      async (tool) => tool.effect === 'read' || allowWrite
    )
    return createAgentExecutor(new ProtocolAdapter(transport), tools)
  }

  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: colorize('32', 'ola> ')
  })

  const handleSlash = async (line: string): Promise<'continue' | 'exit'> => {
    const parts = line.trim().split(/\s+/)
    const cmd = parts[0]
    if (cmd === '/exit' || cmd === '/quit') return 'exit'
    if (cmd === '/help') {
      printHelp()
      return 'continue'
    }
    if (cmd === '/clear') {
      history.length = 0
      console.log('Conversation history cleared.')
      return 'continue'
    }
    if (cmd === '/status') {
      console.log(
        JSON.stringify(
          {
            sessionId,
            turns: Math.floor(history.length / 2),
            account: authState?.email ?? null,
            deviceId: authState?.deviceId ?? null,
            nodeId: authState?.nodeId ?? null,
            workspaceId: activeWorkspaceId,
            model: activeModelName ?? activeModelResourceId ?? null,
            cwd
          },
          null,
          2
        )
      )
      return 'continue'
    }
    if (cmd === '/workspace') {
      if (!authState) {
        console.log('Not logged in. Run `ola login` first.')
        return 'continue'
      }
      const client = new OlaAdminClient(authState.apiBaseUrl)
      const workspaces = await client.listWorkspaces(authState.accessToken)
      if (parts[1] === 'use' && parts[2]) {
        const match = workspaces.find((w) => w.id === parts[2])
        if (!match) {
          console.log(`Workspace not found: ${parts[2]}`)
          return 'continue'
        }
        activeWorkspaceId = match.id
        authState = { ...authState, defaultWorkspaceId: match.id }
        await writeCliAuthState(options.dataDirectory, authState)
        console.log(`Switched workspace to ${match.name} (${match.id})`)
      } else {
        console.log(JSON.stringify(workspaces, null, 2))
      }
      return 'continue'
    }
    if (cmd === '/model') {
      if (!authState) {
        if (parts[1] === 'use' && parts[2]) {
          activeModelName = parts[2]
          console.log(`Switched local model to ${activeModelName}`)
        } else {
          console.log(`Current local model: ${activeModelName ?? '(not set)'}`)
        }
        return 'continue'
      }
      const client = new OlaAdminClient(authState.apiBaseUrl)
      const resources = await client.listWorkspaceModels(authState.accessToken, activeWorkspaceId)
      if (parts[1] === 'use' && parts[2]) {
        const match = resources.find((r) => r.id === parts[2] || r.model === parts[2])
        if (!match) {
          console.log(`Model not found: ${parts[2]}`)
          return 'continue'
        }
        activeModelResourceId = match.id
        activeModelName = match.model
        activeModelProtocol = match.protocol ?? 'openai-chat'
        authState = {
          ...authState,
          defaultWorkspaceId: activeWorkspaceId,
          defaultModelResourceId: match.id,
          defaultModelName: match.model,
          defaultModelProtocol: activeModelProtocol
        }
        await writeCliAuthState(options.dataDirectory, authState)
        console.log(`Switched model to ${match.model} (${match.id})`)
      } else {
        console.log(JSON.stringify(resources, null, 2))
      }
      return 'continue'
    }
    console.log(`Unknown command: ${cmd}. Type /help for help.`)
    return 'continue'
  }

  rl.prompt()
  for await (const rawLine of rl) {
    const line = rawLine.trim()
    if (!line) {
      rl.prompt()
      continue
    }
    if (line.startsWith('/')) {
      try {
        const action = await handleSlash(line)
        if (action === 'exit') {
          rl.close()
          break
        }
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error))
      }
      rl.prompt()
      continue
    }

    const controller = new AbortController()
    const onSigint = (): void => controller.abort()
    process.once('SIGINT', onSigint)
    try {
      const executor = await resolveExecutor()
      const runId = randomUUID()
      let assistantText = ''
      await executor(
        {
          runId,
          requestId: runId,
          traceId: runId,
          taskId: runId,
          workspaceId: activeWorkspaceId,
          sessionId,
          environmentId: 'local',
          prompt: line,
          history,
          unattended: true,
          modelSource: {
            kind: 'local',
            providerId: authState ? 'ola-admin' : 'local',
            modelId: activeModelName ?? activeModelResourceId ?? ''
          }
        },
        {
          signal: controller.signal,
          emit: async (type, payload) => {
            if (type === 'message.delta' && payload && typeof payload === 'object') {
              const text = (payload as { text?: string }).text ?? ''
              assistantText += text
              process.stdout.write(text)
            }
          },
          requestInteraction: async () => ({
            approved: Boolean(options.allowWrite),
            reason: options.allowWrite ? undefined : 'Pass --allow-write to enable file writes'
          })
        }
      )
      if (!assistantText.endsWith('\n')) process.stdout.write('\n')
      history.push({ role: 'user', text: line })
      if (assistantText) history.push({ role: 'assistant', text: assistantText, toolCalls: [] })
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error))
    } finally {
      process.removeListener('SIGINT', onSigint)
    }
    rl.prompt()
  }
}
