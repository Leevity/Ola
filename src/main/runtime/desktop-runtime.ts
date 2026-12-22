import { ProtocolAdapter } from '../../runtime/providers/protocol-adapter'
import {
  AccountGatewayTransport,
  LocalModelTransport,
  type ModelTransport
} from '../../runtime/providers/transport'
import { createAgentExecutor } from '../../runtime/core/agent'
import { ToolExecutor } from '../../runtime/tools/tool-executor'
import { createLocalReadFileTool } from '../../runtime/tools/local-read-file'
import { createLocalListDirectoryTool } from '../../runtime/tools/local-list-directory'
import { createLocalGitStatusTool } from '../../runtime/tools/local-git-status'
import { createLocalCreateFileTool } from '../../runtime/tools/local-create-file'
import { createLocalWriteFileTool } from '../../runtime/tools/local-write-file'
import { createLocalShellCommandTool } from '../../runtime/tools/local-shell-command'
import {
  createLegacyBashTool,
  createLegacyEditTool,
  createLegacyGlobTool,
  createLegacyGrepTool,
  createLegacyListDirectoryTool,
  createLegacyMonitorTool,
  createLegacyNotebookEditTool,
  createLegacyPowerShellTool,
  createLegacyReadTool,
  createLegacyWriteTool
} from '../../runtime/tools/workspace-tools'
import { selectExplicitTools } from '../../runtime/tools/explicit-tools'
import {
  createLocalFindFilesTool,
  createLocalGlobFilesTool
} from '../../runtime/tools/local-find-files'
import { createExtensionRuntimeTools } from '../extensions/extension-runtime-tools'
import { createLiveExtensionHostBridgeDeps } from '../extensions/extension-live-host-bridge'
import { getExtensionManager, getExtensionService } from '../extensions/extension-runtime'
import {
  createLegacyWebFetchRuntimeTool,
  createLegacyWebSearchRuntimeTool,
  createWebFetchRuntimeTool,
  createWebSearchRuntimeTool
} from './web-runtime-tools'
import { createMcpRuntimeTools } from '../mcp/mcp-runtime-tools'
import { getActiveMcpManager } from '../ipc/mcp-handlers'
import { showSystemNotification } from '../ipc/notify-handlers'
import { createDesktopNotificationTool } from './desktop-notification-runtime-tool'
import { createTaskRuntimeTools } from './task-runtime-tools'
import { createGoalRuntimeTools } from './goal-runtime-tools'
import { createSubAgentRuntimeTool } from './sub-agent-runtime-tool'
import {
  assertConversationModeAvailable,
  createAcpCoordinatorExecutor,
  createPlanConversationExecutor,
  createReadOnlyConversationExecutor,
  isAcpDelegationConversation,
  isPlanConversation,
  isReadOnlyConversation
} from './conversation-mode-policy'
import { AgentCatalog } from '../user-content/agent-catalog'
import { olaDataRoot } from '../lib/ola-data-root'
import { getBundledResourceDirCandidates } from '../resources/bundled-resources'
import { createSkillRuntimeTool } from './skill-runtime-tool'
import { createCronRuntimeTools } from './cron-runtime-tools'
import { createMemoryRuntimeTools } from './memory-runtime-tools'
import { createBrowserRuntimeTools } from './browser-runtime-tools'
import { createCodeGraphExploreRuntimeTool } from './codegraph-runtime-tool'
import { createDesktopEngineTools } from './desktop-engine-tools'
import { createVideoRuntimeTool } from './video-runtime-tool'
import { createImageRuntimeTool } from './image-runtime-tool'
import { createTeamRuntimeTools } from './team-runtime-tools'
import { createPlanRuntimeTools } from './plan-runtime-tools'
import { createAskUserRuntimeTool } from './ask-user-runtime-tool'
import { createWidgetRuntimeTool } from './widget-runtime-tool'
import { createSshRuntimeTools } from './ssh-runtime-tools'
import { createTranslationRuntimeTools } from './translation-runtime-tools'
import { createPromptOptimizerRuntimeTool } from './prompt-optimizer-runtime-tool'
import {
  createChannelProviderReadRuntimeTools,
  createChannelProviderWriteRuntimeTools,
  createChannelReadRuntimeTools,
  createChannelWriteRuntimeTools
} from './channel-runtime-tools'
import { DESKTOP_AUTOMATION_MUTATING_TOOLS } from '../../shared/desktop-automation'
import { getDesktopEngineService } from '../desktop-engine/engine'
import {
  inspectDesktopMutationPolicy,
  isAuthorizedDesktopRuntimeTool,
  isDeniedDesktopRuntimeTool
} from './runtime-tool-authorization'
import { readPermissionPolicySnapshot } from '../ipc/settings-handlers'
import { startStandaloneRuntime } from '../../runtime/host/standalone'
import { RuntimeClient } from '../../runtime/host/runtime-client'
import {
  RUNTIME_CAPABILITIES,
  RuntimeError,
  TERMINAL_STATUSES,
  type RunEvent,
  type RunSnapshot,
  type RunSpec,
  type RunStatus,
  type RuntimeCapability
} from '../../shared/runtime/contracts'
import type { ModelProtocol } from '../../shared/runtime/model'
import { resolveOpenAiModelProtocol } from '../../shared/openai-model-protocol'
import {
  resolveMainProviderModel,
  resolveMainProviderRuntimeAuth,
  resolveMainProviderRuntimeHeaders
} from '../providers/provider-main-store'
import { resolveApiUserAgent } from '../lib/api-user-agent'
import { mainAccountGateway } from './account-gateway'
import {
  loadManagedModelResources,
  loadManagedWorkspaceIds,
  loadOfflineWorkspaceIds,
  loadOfflineWorkspaceExpiresAt
} from '../remote/account-client'
import { onRemoteAccountCleared, onWorkspaceDirectoryChanged } from '../remote/account-lifecycle'
import { resolveManagedResourceTarget } from './managed-resource-resolver'
import { permittedWorkspaceIds } from './workspace-authority'
import { OfflineWorkspaceExpiryMonitor } from './offline-workspace-expiry-monitor'
import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { createHash } from 'node:crypto'
import { businessWriteCanary } from '../db/business-write-canary'
import { assertScenarioToolPolicy, type ScenarioSessionPolicy } from './scenario-tool-policy'
import { withToolHooks } from './tool-hook-lifecycle'
import { hooksService } from '../hooks/hooks-service'
import type { ScenarioPolicy } from '../../shared/scenario-policy'
import {
  clearDesktopRuntimeConnection,
  desktopRuntimeDescriptorPath,
  publishDesktopRuntimeConnection
} from '../../runtime/host/desktop-connection'
import { LOCAL_PERSONAL_WORKSPACE_ID } from '../../shared/runtime/model-source'
import { createRuntimeHostBridge, type RuntimeHostBridge } from './runtime-host-bridge'
import { getLocalLlmService } from '../local-llm/service'
import {
  isolatedRuntimeSupported,
  startIsolatedRuntimeService,
  type IsolatedRuntimeService
} from './isolated-runtime-service'
import { createLogger } from '../../shared/logger'

const log = createLogger('TsRuntime')

/** What Main needs from the runtime, whether it is a child process or in-process. */
type RuntimeServiceHandle = Pick<
  IsolatedRuntimeService,
  'endpoint' | 'token' | 'stop' | 'revokeUnavailableWorkspaces' | 'recordExternalArtifact'
>

const protocols = new Set<ModelProtocol>([
  'openai-chat',
  'openai-responses',
  'anthropic',
  'gemini',
  'vertex-ai'
])

/**
 * A rollback switch, not a mode: with push disabled Main never asks for the
 * streaming capability, so the renderer keeps its snapshot loop.
 */
function runtimePushEnabled(): boolean {
  return process.env.OLA_RUNTIME_PUSH !== '0'
}

function requestedRuntimeCapabilities(): readonly RuntimeCapability[] {
  return runtimePushEnabled()
    ? RUNTIME_CAPABILITIES
    : RUNTIME_CAPABILITIES.filter((capability) => capability !== 'stream')
}

function protocol(value: unknown): ModelProtocol {
  if (typeof value === 'string' && protocols.has(value as ModelProtocol))
    return value as ModelProtocol
  throw new RuntimeError('MODEL_UNAVAILABLE')
}

async function approvedLocalWorkingDirectory(run: RunSpec): Promise<string> {
  if (!run.workingDirectory || !isAbsolute(run.workingDirectory))
    throw new RuntimeError('WORKING_DIRECTORY_REQUIRED')
  const directory = await realpath(run.workingDirectory).catch(() => {
    throw new RuntimeError('WORKING_DIRECTORY_UNAVAILABLE')
  })
  if (!(await stat(directory)).isDirectory())
    throw new RuntimeError('WORKING_DIRECTORY_UNAVAILABLE')
  return directory
}

async function loadRunSession(run: RunSpec): Promise<ScenarioSessionPolicy | null> {
  const writer = businessWriteCanary()
  if (!writer) throw new RuntimeError('TS_BUSINESS_REPOSITORY_UNAVAILABLE')
  const session = await writer.session<ScenarioSessionPolicy>(run.sessionId, run.workspaceId)
  await assertScenarioToolPolicy(run, session)
  return session
}

async function enforceScenarioToolPolicy(run: RunSpec): Promise<ScenarioPolicy | null> {
  const session = await loadRunSession(run)
  return session?.scenario_policy ?? null
}

/**
 * Returns true only when the user or project has at least one enabled, trusted
 * tool-lifecycle hook configured (or when hook config is unreadable, failing closed).
 * Having the global hooks feature flag on with zero configured tool hooks must not
 * block read-only (chat/plan) or ACP coordinator conversations.
 */
async function hasActiveToolHooks(projectPath?: string): Promise<boolean> {
  if (!hooksService.enabled || process.env.OLA_HOOKS_TOOL_EVENTS === '0') return false
  try {
    const hooks = await hooksService.list(projectPath)
    return hooks.some(
      (hook) =>
        hook.enabled &&
        hook.trustState === 'trusted' &&
        (hook.event === 'preToolUse' || hook.event === 'postToolUse')
    )
  } catch {
    return true
  }
}

/**
 * Main owns this service and resolves credentials per request. The renderer
 * receives neither provider keys nor the local runtime connection token.
 * All desktop turns and tools are executed by this TypeScript runtime.
 */
export class DesktopRuntime {
  private service: RuntimeServiceHandle | null = null
  private client: RuntimeClient | null = null
  private starting: Promise<void> | null = null
  private unsubscribeAccountEvents: Array<() => void> = []
  private expiryMonitor: OfflineWorkspaceExpiryMonitor | null = null
  private bridge: RuntimeHostBridge | null = null

  constructor(private readonly connectionDescriptorPath = desktopRuntimeDescriptorPath()) {}

  get isAvailable(): boolean {
    return this.service !== null && this.client !== null
  }

  async start(dataDirectory: string): Promise<void> {
    if (this.service) return
    if (this.starting) return await this.starting
    this.starting = (async () => {
      const authorize = async (run: RunSpec): Promise<void> => {
        assertConversationModeAvailable(run)
        // Recheck at submission and again when a queued run starts. The socket
        // boundary alone cannot protect a team run after offline access expires.
        if (
          run.workspaceId !== 'local-personal' &&
          !(await loadOfflineWorkspaceIds()).has(run.workspaceId)
        )
          throw new RuntimeError('WORKSPACE_FORBIDDEN')
        if (run.environmentId !== 'local') throw new RuntimeError('MODEL_UNAVAILABLE')
        await enforceScenarioToolPolicy(run)
        if (run.modelSource.kind !== 'local') {
          if (!(await loadManagedWorkspaceIds()).has(run.workspaceId))
            throw new RuntimeError('MODEL_UNAVAILABLE')
          return
        }
        const resolved = resolveMainProviderModel(
          run.modelSource.providerId,
          run.modelSource.modelId
        )
        if (!resolved) throw new RuntimeError('MODEL_UNAVAILABLE')
        const auth = await resolveMainProviderRuntimeAuth(resolved.provider)
        const hasCredential = Boolean(auth.apiKey || auth.bearerToken)
        const requiresAuth =
          resolved.provider.requiresApiKey !== false ||
          resolved.provider.authMode === 'oauth' ||
          resolved.provider.authMode === 'channel'
        if (!hasCredential && requiresAuth) throw new RuntimeError('MODEL_UNAVAILABLE')
      }
      const local = new LocalModelTransport(async (run) => {
        await authorize(run)
        if (run.modelSource.kind !== 'local') throw new RuntimeError('MODEL_UNAVAILABLE')
        const resolved = resolveMainProviderModel(
          run.modelSource.providerId,
          run.modelSource.modelId
        )
        if (!resolved) throw new RuntimeError('MODEL_UNAVAILABLE')
        const auth = await resolveMainProviderRuntimeAuth(resolved.provider)
        const websocketUrl =
          typeof resolved.model.websocketUrl === 'string'
            ? resolved.model.websocketUrl
            : typeof resolved.provider.websocketUrl === 'string'
              ? resolved.provider.websocketUrl
              : undefined
        const websocketMode =
          resolved.model.websocketMode === 'auto' || resolved.model.websocketMode === 'disabled'
            ? resolved.model.websocketMode
            : resolved.provider.websocketMode === 'auto' ||
                resolved.provider.websocketMode === 'disabled'
              ? resolved.provider.websocketMode
              : undefined
        const responsesSessionScope =
          typeof resolved.model.responsesSessionScope === 'string'
            ? resolved.model.responsesSessionScope
            : typeof resolved.provider.responsesSessionScope === 'string'
              ? resolved.provider.responsesSessionScope
              : undefined
        const userAgent = resolveApiUserAgent(
          typeof resolved.provider.userAgent === 'string' ? resolved.provider.userAgent : undefined
        )
        const headers = resolveMainProviderRuntimeHeaders(resolved.provider, resolved.model, {
          accountId: auth.accountId,
          userAgent
        })
        const baseUrl =
          resolved.provider.builtinId === 'copilot-oauth' && auth.copilotApiUrl
            ? auth.copilotApiUrl
            : resolved.provider.baseUrl
        const resolvedProtocol = resolveOpenAiModelProtocol({
          modelId: run.modelSource.modelId,
          modelType: typeof resolved.model.type === 'string' ? resolved.model.type : undefined,
          providerType: resolved.provider.type,
          providerBuiltinId: resolved.provider.builtinId,
          baseUrl,
          category:
            typeof resolved.model.category === 'string' ? resolved.model.category : undefined
        })
        return {
          protocol: protocol(resolvedProtocol),
          model: run.modelSource.modelId,
          baseUrl,
          ...(auth.apiKey ? { apiKey: auth.apiKey } : {}),
          ...(auth.bearerToken ? { bearerToken: auth.bearerToken } : {}),
          ...(headers ? { headers } : {}),
          ...(resolved.provider.builtinId ? { builtinId: resolved.provider.builtinId } : {}),
          options: run.modelOptions,
          ...(websocketUrl ? { websocketUrl } : {}),
          ...(websocketMode ? { websocketMode } : {}),
          ...(responsesSessionScope ? { responsesSessionScope } : {})
        }
      })
      const managed = new AccountGatewayTransport(async (run) => {
        if (run.modelSource.kind === 'local') throw new RuntimeError('MANAGED_MODEL_REQUIRED')
        const source = run.modelSource
        return resolveManagedResourceTarget({
          workspaceId: run.workspaceId,
          resourceId: source.resourceId,
          resources: await loadManagedModelResources(run.workspaceId)
        })
      }, mainAccountGateway)
      const transport: ModelTransport = {
        resolve: (run) =>
          run.modelSource.kind === 'local' ? local.resolve(run) : managed.resolve(run),
        request: (run, target, request, signal) =>
          run.modelSource.kind === 'local'
            ? local.request(run, target, request, signal)
            : managed.request(run, target, request, signal)
      }
      const adapter = new ProtocolAdapter(transport)
      const agentCatalog = new AgentCatalog({
        userDirectory: join(olaDataRoot(), 'agents'),
        bundledDirectoryCandidates: getBundledResourceDirCandidates('agents')
      })
      const tools = async (run: RunSpec): Promise<ToolExecutor> => {
        assertConversationModeAvailable(run)
        const session = await loadRunSession(run)
        const scenarioPolicy = session?.scenario_policy ?? null
        const authorizeTool: ConstructorParameters<typeof ToolExecutor>[1] = async (
          tool,
          input,
          context,
          call
        ) => {
          const permissionPolicy = readPermissionPolicySnapshot()
          const isDesktopMutating = DESKTOP_AUTOMATION_MUTATING_TOOLS.has(tool.name)
          const safeInput =
            input && typeof input === 'object' && !Array.isArray(input)
              ? (input as Record<string, unknown>)
              : undefined
          if (
            isDeniedDesktopRuntimeTool({
              run,
              tool,
              input,
              permissionPolicy
            })
          ) {
            if (isDesktopMutating) {
              const policy = inspectDesktopMutationPolicy(run, tool.name, safeInput)
              getDesktopEngineService().recordPolicyDenyAudit(
                tool.name as 'desktop_act' | 'desktop_open',
                policy.summary,
                policy.reason,
                'deny'
              )
            }
            return false
          }
          if (
            isAuthorizedDesktopRuntimeTool({
              run,
              tool,
              input,
              permissionPolicy
            })
          )
            return true
          if (run.unattended || !context.requestInteraction) return false
          const desktopPolicy = isDesktopMutating
            ? inspectDesktopMutationPolicy(run, tool.name, safeInput)
            : null
          const approvalInput =
            desktopPolicy?.reason && safeInput
              ? { ...safeInput, approvalReason: desktopPolicy.reason }
              : input
          const response = await context.requestInteraction({
            interactionId: `tool-approval:${call.id}`,
            kind: 'tool-approval',
            payload: {
              id: call.id,
              name: tool.name,
              input: approvalInput,
              ...(desktopPolicy?.reason ? { reason: desktopPolicy.reason } : {}),
              ...(desktopPolicy?.penetratesAutoApprove ? { penetratesAutoApprove: true } : {})
            },
            version: '1'
          })
          const approved =
            !!response &&
            typeof response === 'object' &&
            (response as Record<string, unknown>).approved === true
          if (isDesktopMutating && desktopPolicy) {
            if (approved) {
              if (tool.name === 'desktop_act') {
                getDesktopEngineService().grantPreApprovedAction(run.runId)
              }
            } else {
              getDesktopEngineService().recordPolicyDenyAudit(
                tool.name as 'desktop_act' | 'desktop_open',
                desktopPolicy.summary,
                `${desktopPolicy.reason} (user canceled)`,
                'confirm'
              )
            }
          }
          return approved ? true : 'user_canceled'
        }
        // The hook project root comes from the persisted session, never from the
        // run spec, so a window cannot point policy hooks at another directory.
        const hookProjectPath = session?.ssh_connection_id
          ? undefined
          : (session?.working_folder ?? undefined)
        if (isReadOnlyConversation(run)) {
          const root =
            scenarioPolicy !== 'materials-no-tools' && !run.sshConnectionId && run.workingDirectory
              ? await approvedLocalWorkingDirectory(run)
              : undefined
          const executor = createReadOnlyConversationExecutor(run, root, authorizeTool)
          // Hooks can execute commands and are also policy gates: neither execute nor bypass them.
          if (
            executor.catalog().length > 0 &&
            scenarioPolicy === null &&
            (await hasActiveToolHooks(hookProjectPath))
          )
            throw new RuntimeError('READ_ONLY_HOOKS_UNAVAILABLE')
          return executor
        }
        if (isPlanConversation(run)) {
          const root =
            scenarioPolicy !== 'materials-no-tools' && !run.sshConnectionId && run.workingDirectory
              ? await approvedLocalWorkingDirectory(run)
              : undefined
          const subAgents = scenarioPolicy ? [] : await agentCatalog.list()
          const executor = createPlanConversationExecutor(run, {
            root,
            subAgents,
            authorize: authorizeTool
          })
          if (
            executor.catalog().length > 0 &&
            scenarioPolicy === null &&
            (await hasActiveToolHooks(hookProjectPath))
          )
            throw new RuntimeError('READ_ONLY_HOOKS_UNAVAILABLE')
          return executor
        }
        if (isAcpDelegationConversation(run)) {
          const root =
            scenarioPolicy !== 'materials-no-tools' && !run.sshConnectionId && run.workingDirectory
              ? await approvedLocalWorkingDirectory(run)
              : undefined
          const subAgents = scenarioPolicy ? [] : await agentCatalog.list()
          const executor = createAcpCoordinatorExecutor(run, {
            root,
            subAgents,
            authorize: authorizeTool
          })
          if (
            executor.catalog().length > 0 &&
            scenarioPolicy === null &&
            (await hasActiveToolHooks(hookProjectPath))
          )
            throw new RuntimeError('ACP_HOOKS_UNAVAILABLE')
          return executor
        }
        const skillTool = scenarioPolicy ? null : await createSkillRuntimeTool()
        const subAgents = scenarioPolicy ? [] : await agentCatalog.list()
        const extensionTools = scenarioPolicy
          ? []
          : await createExtensionRuntimeTools(
              getExtensionService(),
              run.extensionIds,
              async ({ extensionId, toolName, toolKind, input }) =>
                await getExtensionManager().admitCall(
                  extensionId,
                  toolKind === 'js' ? 'js.tool' : 'http.request',
                  { toolName, input }
                ),
              {
                grantedCapabilitiesFor: async (extensionId) =>
                  (await getExtensionManager().describe(extensionId)).granted,
                hostBridgeDeps: createLiveExtensionHostBridgeDeps()
              }
            )
        const mcpTools = scenarioPolicy
          ? []
          : (() => {
              try {
                const manager = getActiveMcpManager()
                return createMcpRuntimeTools(manager, manager.getConnectedServerIds(), (context) =>
                  join(
                    dataDirectory,
                    'mcp-results',
                    createHash('sha256').update(context.run.workspaceId).digest('hex')
                  )
                )
              } catch {
                return []
              }
            })()
        // A text-only run receives no filesystem capability unless its explicit
        // local root has been validated by Main for this exact run. Declarative
        // extensions are independent Main-owned capabilities and are selected
        // only from the run's project activation snapshot.
        const localTools =
          scenarioPolicy === 'materials-no-tools'
            ? Promise.resolve([])
            : run.sshConnectionId
              ? Promise.resolve(
                  createSshRuntimeTools(
                    run.sshConnectionId,
                    scenarioPolicy === 'ssh-read-only' ? run.workingDirectory : undefined
                  )
                )
              : run.workingDirectory
                ? (() => {
                    return approvedLocalWorkingDirectory(run).then((root) => [
                      createLocalReadFileTool(root),
                      createLocalListDirectoryTool(root),
                      createLocalFindFilesTool(root),
                      createLocalGlobFilesTool(root),
                      createLocalGitStatusTool(root),
                      createLocalCreateFileTool(root),
                      createLocalWriteFileTool(root),
                      createLocalShellCommandTool(root),
                      // Existing Agent/Cron prompts use these protocol names. Their
                      // implementations delegate to the same confined TS primitives.
                      createLegacyReadTool(root),
                      createLegacyListDirectoryTool(root),
                      createLegacyGlobTool(root),
                      createLegacyGrepTool(root),
                      createLegacyBashTool(root),
                      createLegacyMonitorTool(root),
                      createLegacyWriteTool(root),
                      createLegacyEditTool(root),
                      createLegacyNotebookEditTool(root),
                      createCodeGraphExploreRuntimeTool(root),
                      ...(process.platform === 'win32' ? [createLegacyPowerShellTool(root)] : [])
                    ])
                  })()
                : Promise.resolve([])
        return new ToolExecutor(
          withToolHooks(
            selectExplicitTools(
              [
                createWebFetchRuntimeTool(),
                createWebSearchRuntimeTool(),
                createLegacyWebFetchRuntimeTool(),
                createLegacyWebSearchRuntimeTool(),
                createDesktopNotificationTool(showSystemNotification),
                ...createTaskRuntimeTools(),
                ...createGoalRuntimeTools(),
                createSubAgentRuntimeTool('Task', subAgents),
                createSubAgentRuntimeTool('Agent', subAgents),
                ...(skillTool ? [skillTool] : []),
                ...createCronRuntimeTools(),
                ...createMemoryRuntimeTools(),
                ...createBrowserRuntimeTools(),
                ...createDesktopEngineTools(),
                createAskUserRuntimeTool(),
                createWidgetRuntimeTool(),
                ...(run.translationContext ? createTranslationRuntimeTools() : []),
                createPromptOptimizerRuntimeTool(),
                createImageRuntimeTool(),
                createVideoRuntimeTool(),
                ...createTeamRuntimeTools(),
                ...createPlanRuntimeTools(),
                ...createChannelReadRuntimeTools(),
                ...createChannelWriteRuntimeTools(),
                ...createChannelProviderReadRuntimeTools(),
                ...createChannelProviderWriteRuntimeTools(),
                ...mcpTools,
                ...(await localTools),
                ...extensionTools
              ],
              run.toolNames
            ),
            {
              sessionId: run.sessionId,
              ...(hookProjectPath ? { projectPath: hookProjectPath } : {}),
              isPolicySession: scenarioPolicy !== null,
              enabled: hooksService.enabled,
              emit: (event, invocation) => hooksService.emit(event, invocation)
            }
          ),
          authorizeTool
        )
      }
      const workspaceIds = (): Promise<ReadonlySet<string>> =>
        permittedWorkspaceIds(loadOfflineWorkspaceIds)
      const client = new RuntimeClient()
      // Registered before connecting: the child's first callback must never be
      // answered with "no handler" while Main is still wiring itself up.
      const bridge = createRuntimeHostBridge({
        client,
        authorize,
        provider: adapter,
        tools,
        workspaceIds,
        localLlmEndpoint: () => getLocalLlmService().getActiveEndpointInfo()
      })
      client.onRequest(bridge.handle)
      let service: RuntimeServiceHandle
      if (isolatedRuntimeSupported()) {
        service = await startIsolatedRuntimeService({
          dataDirectory,
          client,
          capabilities: requestedRuntimeCapabilities(),
          onDisconnected: bridge.reset,
          onRestarted: () => {
            log.info('isolated runtime reconnected after journal recovery')
            // The child marked every unfinished run interrupted while recovering
            // its journal, so observers reconcile instead of waiting for events
            // that will never arrive.
            void loadOfflineWorkspaceIds()
              .then((ids) =>
                service.revokeUnavailableWorkspaces(new Set([LOCAL_PERSONAL_WORKSPACE_ID, ...ids]))
              )
              .catch(() => undefined)
          },
          onUnavailable: (code) => {
            console.error('[TsRuntime] isolated runtime unavailable', code)
          }
        })
      } else {
        // Tests and the CLI have no Electron utilityProcess. The in-process
        // server never grants the host capability, so this path keeps owning
        // its tools and credentials directly.
        const inProcess = await startStandaloneRuntime({
          dataDirectory,
          execute: createAgentExecutor(adapter, tools),
          authorize,
          authority: { workspaceIds }
        })
        await client.connect(inProcess.endpoint, inProcess.token, requestedRuntimeCapabilities())
        service = inProcess
      }
      try {
        await publishDesktopRuntimeConnection(
          { endpoint: service.endpoint, token: service.token },
          this.connectionDescriptorPath
        )
        // Revocation compares a workspace against the set that is still permitted, and
        // the offline directory never names the local personal workspace. Omitting it
        // here would revoke every personal run's push the first time the directory is read.
        const revokeUnavailable = (ids: ReadonlySet<string>): void => {
          service.revokeUnavailableWorkspaces(new Set([LOCAL_PERSONAL_WORKSPACE_ID, ...ids]))
        }
        const expiryMonitor = new OfflineWorkspaceExpiryMonitor(
          loadOfflineWorkspaceExpiresAt,
          loadOfflineWorkspaceIds,
          revokeUnavailable
        )
        this.expiryMonitor = expiryMonitor
        this.unsubscribeAccountEvents = [
          onRemoteAccountCleared(() => {
            expiryMonitor.stop()
            revokeUnavailable(new Set())
          }),
          onWorkspaceDirectoryChanged((ids) => {
            revokeUnavailable(ids)
            expiryMonitor.refreshSchedule()
          })
        ]
        revokeUnavailable(await loadOfflineWorkspaceIds().catch(() => new Set<string>()))
        expiryMonitor.refreshSchedule()
        this.service = service
        this.client = client
        this.bridge = bridge
      } catch (error) {
        this.expiryMonitor?.stop()
        this.expiryMonitor = null
        for (const unsubscribe of this.unsubscribeAccountEvents.splice(0)) unsubscribe()
        client.close()
        bridge.reset()
        await clearDesktopRuntimeConnection(service.token, this.connectionDescriptorPath).catch(
          (cleanupError) => {
            console.warn(
              '[TS Runtime] Failed to clear connection after startup failure',
              cleanupError
            )
          }
        )
        await service.stop().catch((cleanupError) => {
          console.warn('[TS Runtime] Failed to stop service after startup failure', cleanupError)
        })
        throw error
      }
    })()
    try {
      await this.starting
    } finally {
      this.starting = null
    }
  }

  async stop(): Promise<void> {
    const starting = this.starting
    if (starting) await starting.catch(() => undefined)
    const service = this.service
    this.expiryMonitor?.stop()
    this.expiryMonitor = null
    for (const unsubscribe of this.unsubscribeAccountEvents.splice(0)) unsubscribe()
    this.service = null
    this.client?.close()
    this.client = null
    this.bridge?.reset()
    this.bridge = null
    try {
      if (service) await clearDesktopRuntimeConnection(service.token, this.connectionDescriptorPath)
    } finally {
      await service?.stop()
    }
  }

  async recordExternalArtifact(
    spec: import('../../shared/runtime/contracts').RunSpec,
    artifact: { path: string; mediaType: string }
  ): Promise<void> {
    if (!this.service) throw new RuntimeError('RUNTIME_DISCONNECTED')
    await this.service.recordExternalArtifact(spec, artifact)
  }

  /** Routes Main-owned requests without exposing the socket endpoint or token. */
  async request<T>(method: string, params: unknown = {}): Promise<T> {
    if (!this.client) throw new RuntimeError('RUNTIME_DISCONNECTED')
    return await this.client.request<T>(method, params)
  }

  /**
   * Pushes a run's committed events to a Main-owned consumer. Main stays the
   * only party that speaks to the runtime socket; callers receive plain events.
   */
  get supportsRunStream(): boolean {
    return this.client?.capabilities.has('stream') === true
  }

  async openRunStream(options: {
    workspaceId: string
    runId: string
    afterSeq: number
    onEvent: (event: RunEvent) => void
    onResync: (reason: string) => void
  }): Promise<{ subscriptionId: string; snapshot: RunSnapshot; close: () => Promise<void> }> {
    if (!this.client) throw new RuntimeError('RUNTIME_DISCONNECTED')
    const stream = await this.client.openRunStream({
      ...options,
      onEvent: (event) => {
        const eventStatus =
          event.type === 'run.status' &&
          event.data &&
          typeof event.data === 'object' &&
          'status' in event.data
            ? (event.data as { status?: unknown }).status
            : undefined
        if (
          (typeof eventStatus === 'string' && TERMINAL_STATUSES.has(eventStatus as RunStatus)) ||
          event.type === 'run.completed' ||
          event.type === 'run.failed' ||
          event.type === 'run.cancelled'
        ) {
          getDesktopEngineService().endHudSession(event.runId, 1200)
        }
        options.onEvent(event)
      }
    })
    if (stream.snapshot?.run && TERMINAL_STATUSES.has(stream.snapshot.run.status)) {
      getDesktopEngineService().endHudSession(options.runId, 1200)
    }
    return stream
  }

  /** Drops run subscriptions for workspaces the account can no longer see. */
  revokeUnavailableWorkspaces(availableIds: ReadonlySet<string>): void {
    this.service?.revokeUnavailableWorkspaces(availableIds)
  }
}

export const desktopRuntime = new DesktopRuntime()
