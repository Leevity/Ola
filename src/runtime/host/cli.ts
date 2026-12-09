import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { homedir, hostname } from 'node:os'
import { join, resolve } from 'node:path'
import {
  type RunRecord,
  type RunSnapshot,
  type RunSpec,
  RuntimeError,
  TERMINAL_STATUSES
} from '../../shared/runtime/contracts'
import type { ModelProtocol } from '../../shared/runtime/model'
import { createAgentExecutor } from '../core/agent'
import { ProtocolAdapter } from '../providers/protocol-adapter'
import { LocalModelTransport } from '../providers/transport'
import {
  createLegacyDatabaseHandoverSnapshot,
  createLegacyRollbackDrill,
  verifyLegacyBusinessDatabaseContract,
  verifyLegacyDatabaseHandoverSnapshot
} from '../storage/legacy-database-handover'
import { selectExplicitTools } from '../tools/explicit-tools'
import { createLocalCreateFileTool } from '../tools/local-create-file'
import { createLocalFindFilesTool, createLocalGlobFilesTool } from '../tools/local-find-files'
import { createLocalGitStatusTool } from '../tools/local-git-status'
import { createLocalListDirectoryTool } from '../tools/local-list-directory'
import { createLocalReadFileTool } from '../tools/local-read-file'
import { createLocalShellCommandTool } from '../tools/local-shell-command'
import { createLocalWriteFileTool } from '../tools/local-write-file'
import { ToolExecutor } from '../tools/tool-executor'
import {
  createLegacyBashTool,
  createLegacyEditTool,
  createLegacyGlobTool,
  createLegacyGrepTool,
  createLegacyListDirectoryTool,
  createLegacyReadTool,
  createLegacyWriteTool
} from '../tools/workspace-tools'
import {
  type CliAuthState,
  ManagedGatewayResolver,
  OlaAdminClient,
  clearCliAuthState,
  ensureCliIdentity,
  normalizeServerUrl,
  readCliAuthState,
  writeCliAuthState
} from './cli-auth'
import { runAcpServer } from './acp-server'
import { runCliDaemon } from './cli-daemon'
import { runInteractiveCli } from './cli-repl'
import { readDesktopRuntimeConnection } from './desktop-connection'
import { RuntimeClient } from './runtime-client'
import { startStandaloneRuntime } from './standalone'

const CLI_VERSION = '1.0.9'
const args = process.argv.slice(2)

function option(name: string): string | undefined {
  const index = args.indexOf(name)
  return index < 0 ? undefined : args[index + 1]
}

function hasFlag(name: string): boolean {
  return args.includes(name)
}

function requestedToolNames(): string[] | undefined {
  const raw = option('--tools')
  if (raw === undefined) return undefined
  const names = raw
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean)
  if (!names.length) throw new RuntimeError('INVALID_TOOL_SNAPSHOT')
  return names
}

function tryOpenBrowser(url: string): void {
  const command =
    process.platform === 'darwin'
      ? { bin: 'open', cmdArgs: [url] }
      : process.platform === 'win32'
        ? { bin: 'cmd', cmdArgs: ['/c', 'start', '', url] }
        : { bin: 'xdg-open', cmdArgs: [url] }
  const child = spawn(command.bin, command.cmdArgs, {
    stdio: 'ignore',
    detached: true
  })
  child.on('error', () => undefined)
  child.unref()
}

function canOpenBrowser(): boolean {
  if (hasFlag('--no-browser')) return false
  if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    return false
  }
  return true
}

function requireCliAuth(state: CliAuthState | null): CliAuthState {
  if (!state) {
    throw new Error('Not logged in. Run `ola login` first.')
  }
  return state
}

async function handleLogin(dataDirectory: string): Promise<void> {
  const serverUrl = normalizeServerUrl(
    option('--server') ?? process.env.OLA_API_URL?.trim() ?? 'http://localhost:7300'
  )
  const identity = await ensureCliIdentity(dataDirectory)
  const client = new OlaAdminClient(serverUrl)
  const deviceName = option('--device-name')?.trim() || hostname() || 'Ola CLI'
  const started = await client.startDeviceAuth({
    clientId: 'ola-cli',
    deviceName,
    platform: process.platform,
    hostname: hostname(),
    deviceFingerprint: identity.deviceFingerprint,
    publicKey: identity.publicKey,
    runtimeVersion: CLI_VERSION
  })
  console.log(`Verification URL: ${started.verificationUriComplete}`)
  console.log(`User Code: ${started.userCode}`)
  if (canOpenBrowser()) {
    tryOpenBrowser(started.verificationUriComplete)
  }
  const pollMs = Math.max(250, Number(option('--poll-ms') ?? started.interval * 1000))
  const deadline = Date.now() + started.expiresIn * 1000
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, pollMs))
    const poll = await client.pollDeviceToken(started.deviceCode)
    if (poll.status === 'pending') continue
    if (poll.status === 'denied') throw new Error('Authorization denied by user')
    if (poll.status === 'expired') throw new Error('Authorization code expired')
    if (poll.status !== 'approved') throw new Error('Authorization failed')
    const authState: CliAuthState = {
      ...identity,
      apiBaseUrl: serverUrl,
      accessToken: poll.payload.accessToken,
      accountId: poll.payload.accountId,
      email: poll.payload.email,
      displayName: poll.payload.displayName,
      deviceId: poll.payload.deviceId,
      ...(poll.payload.nodeId ? { nodeId: poll.payload.nodeId } : {})
    }
    try {
      const workspaces = await client.listWorkspaces(authState.accessToken)
      if (workspaces.length > 0) {
        authState.defaultWorkspaceId = workspaces[0].id
      }
    } catch {
      // Optional best-effort default workspace discovery
    }
    await writeCliAuthState(dataDirectory, authState)
    console.log(
      JSON.stringify(
        {
          loggedIn: true,
          email: authState.email,
          accountId: authState.accountId,
          deviceId: authState.deviceId,
          nodeId: authState.nodeId ?? null,
          defaultWorkspaceId: authState.defaultWorkspaceId ?? null
        },
        null,
        2
      )
    )
    return
  }
  throw new Error('Authorization timed out')
}

async function handleWorkspaceCommand(dataDirectory: string): Promise<void> {
  const sub = args[1]
  const authState = requireCliAuth(await readCliAuthState(dataDirectory))
  const client = new OlaAdminClient(authState.apiBaseUrl)
  if (!sub || sub === 'list') {
    const workspaces = await client.listWorkspaces(authState.accessToken)
    console.log(
      JSON.stringify(
        { defaultWorkspaceId: authState.defaultWorkspaceId ?? null, workspaces },
        null,
        2
      )
    )
    return
  }
  if (sub === 'use') {
    const workspaceId = args[2]
    if (!workspaceId) throw new Error('Workspace ID is required')
    const workspaces = await client.listWorkspaces(authState.accessToken)
    const match = workspaces.find((w) => w.id === workspaceId)
    if (!match) throw new Error(`Workspace not found: ${workspaceId}`)
    authState.defaultWorkspaceId = match.id
    await writeCliAuthState(dataDirectory, authState)
    console.log(JSON.stringify({ defaultWorkspaceId: match.id, name: match.name }, null, 2))
    return
  }
  throw new RuntimeError('UNKNOWN_COMMAND')
}

async function handleModelCommand(dataDirectory: string): Promise<void> {
  const sub = args[1]
  const authState = requireCliAuth(await readCliAuthState(dataDirectory))
  const client = new OlaAdminClient(authState.apiBaseUrl)
  const workspaceId = option('--workspace') ?? authState.defaultWorkspaceId
  if (!workspaceId) throw new Error('No workspace selected. Run `ola workspace use <id>` first.')
  const resources = await client.listWorkspaceModels(authState.accessToken, workspaceId)
  if (!sub || sub === 'list') {
    console.log(
      JSON.stringify(
        {
          workspaceId,
          defaultModelResourceId: authState.defaultModelResourceId ?? null,
          resources
        },
        null,
        2
      )
    )
    return
  }
  if (sub === 'use') {
    const targetId = args[2]
    if (!targetId) throw new Error('Model resource ID or name is required')
    const match = resources.find((r) => r.id === targetId || r.model === targetId)
    if (!match) throw new Error(`Model not found in workspace ${workspaceId}: ${targetId}`)
    authState.defaultWorkspaceId = workspaceId
    authState.defaultModelResourceId = match.id
    authState.defaultModelName = match.model
    authState.defaultModelProtocol = match.protocol ?? 'openai-chat'
    await writeCliAuthState(dataDirectory, authState)
    console.log(
      JSON.stringify(
        {
          workspaceId,
          resourceId: match.id,
          model: match.model,
          protocol: authState.defaultModelProtocol
        },
        null,
        2
      )
    )
    return
  }
  throw new RuntimeError('UNKNOWN_COMMAND')
}

async function handleNodeCommand(dataDirectory: string): Promise<void> {
  const sub = args[1] ?? 'status'
  const authState = requireCliAuth(await readCliAuthState(dataDirectory))
  if (sub === 'status') {
    console.log(
      JSON.stringify(
        {
          deviceId: authState.deviceId,
          nodeId: authState.nodeId ?? null,
          publicKey: authState.publicKey,
          apiBaseUrl: authState.apiBaseUrl
        },
        null,
        2
      )
    )
    return
  }
  if (sub === 'heartbeat') {
    const client = new OlaAdminClient(authState.apiBaseUrl)
    const device = await client.heartbeatDevice(authState.accessToken, authState.deviceId)
    console.log(JSON.stringify({ ok: true, deviceId: authState.deviceId, device }, null, 2))
    return
  }
  throw new RuntimeError('UNKNOWN_COMMAND')
}

async function handlePrint(dataDirectory: string, prompt: string): Promise<void> {
  if (!prompt.trim()) throw new RuntimeError('RUN_CONFIGURATION_REQUIRED')
  const outputFormat = option('--output-format') ?? 'text'
  const baseUrl = option('--base-url')
  const explicitModel = option('--model')
  const authState = await readCliAuthState(dataDirectory)
  const sessionId = option('--session') ?? randomUUID()
  const runId = randomUUID()
  const workspaceId = option('--workspace') ?? authState?.defaultWorkspaceId ?? 'local-personal'

  let transport: LocalModelTransport
  let providerId = 'ola-admin'
  let modelId = explicitModel ?? authState?.defaultModelName ?? ''

  if (baseUrl && explicitModel) {
    const environmentKey = option('--api-key-env')
    const apiKey = environmentKey ? process.env[environmentKey] : undefined
    if (environmentKey && !apiKey) throw new RuntimeError('PROVIDER_AUTH_REQUIRED')
    const protocol = (option('--protocol') ?? 'openai-chat') as ModelProtocol
    providerId = option('--provider') ?? 'local'
    transport = new LocalModelTransport(async () => ({
      baseUrl,
      model: explicitModel,
      apiKey,
      protocol
    }))
  } else if (authState) {
    const resolver = new ManagedGatewayResolver(authState)
    const resourceId = explicitModel ?? authState.defaultModelResourceId
    const resolvedModelName = authState.defaultModelName ?? explicitModel ?? resourceId ?? ''
    modelId = resolvedModelName
    transport = new LocalModelTransport(async () =>
      resolver.resolveTarget({
        workspaceId,
        resourceId,
        modelName: resolvedModelName,
        sessionId
      })
    )
  } else {
    throw new RuntimeError('PROVIDER_CONFIGURATION_REQUIRED')
  }

  const adapter = new ProtocolAdapter(transport)
  const workspaceRoot = option('--workspace-root')
  const allowWrite = hasFlag('--allow-write')
  const definitions = workspaceRoot
    ? [
        createLocalReadFileTool(resolve(workspaceRoot)),
        createLocalListDirectoryTool(resolve(workspaceRoot)),
        createLocalFindFilesTool(resolve(workspaceRoot)),
        createLocalGlobFilesTool(resolve(workspaceRoot)),
        createLocalGitStatusTool(resolve(workspaceRoot)),
        ...(allowWrite
          ? [
              createLocalCreateFileTool(resolve(workspaceRoot)),
              createLocalWriteFileTool(resolve(workspaceRoot)),
              createLocalShellCommandTool(resolve(workspaceRoot))
            ]
          : [])
      ]
    : []
  const toolNames = requestedToolNames()
  const tools = new ToolExecutor(
    selectExplicitTools(definitions, toolNames),
    async (tool) => tool.effect === 'read' || allowWrite
  )
  const executor = createAgentExecutor(adapter, tools)
  const controller = new AbortController()
  let text = ''
  const events: Array<{ type: string; payload: unknown }> = []
  await executor(
    {
      runId,
      requestId: runId,
      traceId: runId,
      taskId: runId,
      workspaceId,
      sessionId,
      environmentId: 'local',
      prompt,
      ...(toolNames?.length ? { toolNames } : {}),
      unattended: true,
      modelSource: { kind: 'local', providerId, modelId }
    },
    {
      signal: controller.signal,
      emit: async (type, payload) => {
        events.push({ type, payload })
        if (type === 'message.delta' && payload && typeof payload === 'object') {
          const delta = (payload as { text?: string }).text ?? ''
          text += delta
          if (outputFormat === 'text') process.stdout.write(delta)
        }
      },
      requestInteraction: async () => ({
        approved: false,
        reason: 'Unattended print mode does not support interactive prompts'
      })
    }
  )
  if (outputFormat === 'json') {
    console.log(JSON.stringify({ runId, sessionId, text, events }, null, 2))
  } else if (text && !text.endsWith('\n')) {
    process.stdout.write('\n')
  }
}

function resolvePrintPrompt(): string | undefined {
  if (args[0] === 'print') {
    return option('--prompt') ?? (args[1] && !args[1].startsWith('-') ? args[1] : undefined)
  }
  const p = option('-p') ?? option('--print')
  if (p && !p.startsWith('-')) return p
  if (hasFlag('-p') || hasFlag('--print')) {
    const last = args.find((item) => !item.startsWith('-'))
    return last
  }
  return undefined
}

async function main(): Promise<void> {
  const command = args[0]
  if (command === '--version' || command === '-v' || command === 'version') {
    console.log(CLI_VERSION)
    return
  }
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    console.log(
      'Ola staged TS runtime (Node 24+, local model protocols & Ola-admin managed gateway)\n\n' +
        'login [--server <url>] [--no-browser] [--device-name <name>] [--data-dir <dir>]\n' +
        'logout [--data-dir <dir>]\n' +
        'whoami [--data-dir <dir>]\n' +
        'workspace list | use <id> [--data-dir <dir>]\n' +
        'model list | use <resourceId> [--workspace <id>] [--data-dir <dir>]\n' +
        'node status | heartbeat [--data-dir <dir>]\n' +
        'chat [--workspace <id>] [--model <id>] [--allow-write] [--data-dir <dir>]\n' +
        'doctor [--data-dir <dir>]\n' +
        'print|-p "<prompt>" [--output-format text|json] [--workspace <id>] [--model <id>] [--data-dir <dir>]\n' +
        '--acp [--base-url <url>] [--model <id>] [--workspace <id>] [--allow-write] [--data-dir <dir>]\n' +
        'serve --data-dir <isolated-dir> --provider <id> --model <id> --base-url <url> [--api-key-env <name>] [--workspace-root <path>] [--allow-write] [--protocol openai-chat|openai-responses|anthropic|gemini|vertex-ai]\n' +
        'run [--data-dir <dir>] --provider <id> --model <id> --prompt-file <file> [--session <id>] [--tools name[,name…]]\n' +
        'list [--data-dir <dir>]\n' +
        'watch [--data-dir <dir>] --run <id>\n' +
        'cancel [--data-dir <dir>] --run <id>\n' +
        'backup-legacy-db [--data-dir <dir>] [--source <data.db>] [--backup-dir <dir>]\n' +
        'verify-legacy-handover --manifest <manifest.json>\n' +
        'drill-legacy-rollback --manifest <manifest.json> --restore-dir <isolated-dir>\n\n' +
        'Without --data-dir, CLI connects to the running desktop Runtime through its protected local descriptor. Keys stay in the service environment; do not pass keys as CLI arguments. --workspace-root registers confined tools, but each run must explicitly opt in through --tools. --allow-write additionally makes create_text_file and write_text_file available for unattended runs in that root. backup-legacy-db first verifies the legacy business-schema contract, then creates a writable handover copy plus an independent read-only rollback baseline; it does not alter the live database. verify-legacy-handover is a read-only check for a completed handover manifest. drill-legacy-rollback creates a separate writable copy of the immutable baseline without touching the live source.'
    )
    return
  }
  const directory = option('--data-dir')
  if (command === 'serve' && !directory) throw new RuntimeError('EXPLICIT_DATA_DIRECTORY_REQUIRED')
  const dataDirectory = resolve(
    directory ?? (process.env.OLA_DATA_DIR?.trim() || join(homedir(), '.ola'))
  )

  if (command === 'login') {
    await handleLogin(dataDirectory)
    return
  }
  if (command === 'logout') {
    const authState = await readCliAuthState(dataDirectory)
    if (authState) {
      await new OlaAdminClient(authState.apiBaseUrl).logout(authState.accessToken)
    }
    await clearCliAuthState(dataDirectory)
    console.log(JSON.stringify({ loggedOut: true }))
    return
  }
  if (command === 'whoami') {
    const authState = requireCliAuth(await readCliAuthState(dataDirectory))
    console.log(
      JSON.stringify(
        {
          apiBaseUrl: authState.apiBaseUrl,
          accountId: authState.accountId,
          email: authState.email,
          displayName: authState.displayName,
          deviceId: authState.deviceId,
          nodeId: authState.nodeId ?? null,
          defaultWorkspaceId: authState.defaultWorkspaceId ?? null,
          defaultModelResourceId: authState.defaultModelResourceId ?? null,
          defaultModelName: authState.defaultModelName ?? null
        },
        null,
        2
      )
    )
    return
  }
  if (command === 'workspace') {
    await handleWorkspaceCommand(dataDirectory)
    return
  }
  if (command === 'model') {
    await handleModelCommand(dataDirectory)
    return
  }
  if (command === 'node') {
    await handleNodeCommand(dataDirectory)
    return
  }
  if (command === 'doctor') {
    const authState = await readCliAuthState(dataDirectory)
    const desktopConnection = await readDesktopRuntimeConnection(
      process.env.OLA_DESKTOP_RUNTIME_DESCRIPTOR?.trim() || undefined
    )
    let serverReachable: boolean | null = null
    let serverError: string | null = null
    if (authState) {
      try {
        await new OlaAdminClient(authState.apiBaseUrl).whoami(authState.accessToken)
        serverReachable = true
      } catch (error) {
        serverReachable = false
        serverError = error instanceof Error ? error.message : String(error)
      }
    }
    console.log(
      JSON.stringify(
        {
          version: CLI_VERSION,
          nodeVersion: process.version,
          platform: process.platform,
          dataDirectory,
          loggedIn: Boolean(authState),
          apiBaseUrl: authState?.apiBaseUrl ?? null,
          accountEmail: authState?.email ?? null,
          deviceId: authState?.deviceId ?? null,
          nodeId: authState?.nodeId ?? null,
          defaultWorkspaceId: authState?.defaultWorkspaceId ?? null,
          defaultModelResourceId: authState?.defaultModelResourceId ?? null,
          defaultModelName: authState?.defaultModelName ?? null,
          serverReachable,
          serverError,
          desktopRuntimeConnected: Boolean(desktopConnection)
        },
        null,
        2
      )
    )
    return
  }
  if (command === 'chat' || command === 'interactive') {
    const protocol = (option('--protocol') ?? 'openai-chat') as ModelProtocol
    await runInteractiveCli({
      dataDirectory,
      version: CLI_VERSION,
      baseUrl: option('--base-url'),
      model: option('--model'),
      apiKeyEnv: option('--api-key-env'),
      protocol,
      workspaceId: option('--workspace'),
      allowWrite: hasFlag('--allow-write')
    })
    return
  }
  if (command === 'acp' || hasFlag('--acp')) {
    const protocol = (option('--protocol') ?? 'openai-chat') as ModelProtocol
    await runAcpServer({
      dataDirectory,
      version: CLI_VERSION,
      baseUrl: option('--base-url'),
      model: option('--model'),
      apiKeyEnv: option('--api-key-env'),
      protocol,
      workspaceId: option('--workspace'),
      allowWrite: hasFlag('--allow-write')
    })
    return
  }
  const printPrompt = resolvePrintPrompt()
  if (printPrompt !== undefined) {
    await handlePrint(dataDirectory, printPrompt)
    return
  }
  if (command === 'backup-legacy-db') {
    const sourcePath = resolve(option('--source') ?? join(dataDirectory, 'data.db'))
    const contract = await verifyLegacyBusinessDatabaseContract({ sourcePath })
    const snapshot = await createLegacyDatabaseHandoverSnapshot({
      sourcePath,
      backupDirectory: resolve(
        option('--backup-dir') ?? join(dataDirectory, 'backups', 'ts-handover')
      )
    })
    console.log(JSON.stringify({ contract, snapshot }, null, 2))
    return
  }
  if (command === 'verify-legacy-handover') {
    const manifestPath = option('--manifest')
    if (!manifestPath) throw new RuntimeError('LEGACY_DATABASE_HANDOVER_MANIFEST_REQUIRED')
    console.log(
      JSON.stringify(
        await verifyLegacyDatabaseHandoverSnapshot({ manifestPath: resolve(manifestPath) }),
        null,
        2
      )
    )
    return
  }
  if (command === 'drill-legacy-rollback') {
    const manifestPath = option('--manifest')
    const restoreDirectory = option('--restore-dir')
    if (!manifestPath) throw new RuntimeError('LEGACY_DATABASE_HANDOVER_MANIFEST_REQUIRED')
    if (!restoreDirectory) throw new RuntimeError('LEGACY_DATABASE_RESTORE_DIRECTORY_REQUIRED')
    console.log(
      JSON.stringify(
        await createLegacyRollbackDrill({
          manifestPath: resolve(manifestPath),
          restoreDirectory: resolve(restoreDirectory)
        }),
        null,
        2
      )
    )
    return
  }
  if (command === 'serve') {
    const provider = option('--provider'),
      model = option('--model'),
      baseUrl = option('--base-url')
    if (!provider || !model || !baseUrl) throw new RuntimeError('PROVIDER_CONFIGURATION_REQUIRED')
    const environmentKey = option('--api-key-env')
    const apiKey = environmentKey ? process.env[environmentKey] : undefined
    if (environmentKey && !apiKey) throw new RuntimeError('PROVIDER_AUTH_REQUIRED')
    const authorize = async (run: RunSpec): Promise<void> => {
      if (
        run.workspaceId !== 'local-personal' ||
        run.modelSource.kind !== 'local' ||
        run.modelSource.providerId !== provider ||
        run.modelSource.modelId !== model ||
        run.environmentId !== 'local'
      )
        throw new RuntimeError('MODEL_UNAVAILABLE')
    }
    const protocol = option('--protocol') ?? 'openai-chat'
    if (!['openai-chat', 'openai-responses', 'anthropic', 'gemini', 'vertex-ai'].includes(protocol))
      throw new RuntimeError('INVALID_MODEL_PROTOCOL')
    const adapter = new ProtocolAdapter(
      new LocalModelTransport(async (run) => {
        await authorize(run)
        return { baseUrl, model, apiKey, protocol: protocol as ModelProtocol }
      })
    )
    const workspaceRoot = option('--workspace-root')
    const allowWrite = hasFlag('--allow-write')
    if (allowWrite && !workspaceRoot) throw new RuntimeError('WORKING_DIRECTORY_REQUIRED')
    const definitions = workspaceRoot
      ? [
          createLocalReadFileTool(resolve(workspaceRoot)),
          createLocalListDirectoryTool(resolve(workspaceRoot)),
          createLocalFindFilesTool(resolve(workspaceRoot)),
          createLocalGlobFilesTool(resolve(workspaceRoot)),
          createLocalGitStatusTool(resolve(workspaceRoot)),
          createLegacyReadTool(resolve(workspaceRoot)),
          createLegacyListDirectoryTool(resolve(workspaceRoot)),
          createLegacyGlobTool(resolve(workspaceRoot)),
          createLegacyGrepTool(resolve(workspaceRoot)),
          ...(allowWrite
            ? [
                createLocalCreateFileTool(resolve(workspaceRoot)),
                createLocalWriteFileTool(resolve(workspaceRoot)),
                createLocalShellCommandTool(resolve(workspaceRoot)),
                createLegacyBashTool(resolve(workspaceRoot)),
                createLegacyWriteTool(resolve(workspaceRoot)),
                createLegacyEditTool(resolve(workspaceRoot))
              ]
            : [])
        ]
      : []
    const tools = async (run: RunSpec): Promise<ToolExecutor> =>
      new ToolExecutor(
        selectExplicitTools(definitions, run.toolNames),
        async (tool) => tool.effect === 'read' || allowWrite
      )
    const service = await startStandaloneRuntime({
      dataDirectory,
      execute: createAgentExecutor(adapter, tools),
      authorize,
      authority: { workspaceIds: async () => new Set(['local-personal']) }
    })
    console.log('Ola TS runtime ready')
    const stop = (): void => {
      void service.stop().then(
        () => {
          process.exitCode = 0
        },
        () => {
          process.exitCode = 1
        }
      )
    }
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
    return
  }
  if (command === 'daemon' || command === 'node') {
    await runCliDaemon({ dataDirectory, cliVersion: CLI_VERSION })
    return
  }
  const desktopDescriptorPath = process.env.OLA_DESKTOP_RUNTIME_DESCRIPTOR?.trim() || undefined
  const connection =
    (!directory && (await readDesktopRuntimeConnection(desktopDescriptorPath))) ||
    (JSON.parse(await readFile(join(dataDirectory, 'runtime-v2', 'connection.json'), 'utf8')) as {
      endpoint: string
      token: string
    })
  const client = new RuntimeClient()
  try {
    await client.connect(connection.endpoint, connection.token)
    if (command === 'list')
      console.log(
        JSON.stringify(await client.request('run.list', { workspaceId: 'local-personal' }), null, 2)
      )
    else if (command === 'run') {
      const promptFile = option('--prompt-file'),
        providerId = option('--provider'),
        modelId = option('--model')
      if (!promptFile || !providerId || !modelId)
        throw new RuntimeError('RUN_CONFIGURATION_REQUIRED')
      const id = randomUUID()
      const toolNames = requestedToolNames()
      const run = await client.request<RunRecord>('run.submit', {
        runId: id,
        requestId: id,
        traceId: id,
        taskId: id,
        workspaceId: 'local-personal',
        sessionId: option('--session') ?? id,
        environmentId: 'local',
        prompt: await readFile(promptFile, 'utf8'),
        ...(toolNames?.length ? { toolNames } : {}),
        unattended: true,
        modelSource: { kind: 'local', providerId, modelId }
      })
      console.log(run.runId)
    } else if (command === 'cancel')
      await client.request('run.cancel', { workspaceId: 'local-personal', runId: option('--run') })
    else if (command === 'watch') {
      let seq = 0
      for (;;) {
        const snapshot = await client.request<RunSnapshot | null>('run.snapshot', {
          workspaceId: 'local-personal',
          runId: option('--run'),
          afterSeq: seq
        })
        if (!snapshot) throw new RuntimeError('RUN_NOT_FOUND')
        for (const event of snapshot.events) {
          console.log(JSON.stringify(event))
          seq = event.seq
        }
        if (TERMINAL_STATUSES.has(snapshot.run.status) && seq >= snapshot.run.seq) break
        if (seq < snapshot.run.seq) continue
        await new Promise((r) => setTimeout(r, 100))
      }
    } else throw new RuntimeError('UNKNOWN_COMMAND')
  } finally {
    client.close()
  }
}

void main().catch((error) => {
  console.error(
    error instanceof RuntimeError
      ? error.code
      : error instanceof Error
        ? error.message
        : 'RUNTIME_COMMAND_FAILED'
  )
  process.exitCode = 1
})
