import { nanoid } from 'nanoid'
import { buildSystemPrompt } from '@renderer/lib/agent/system-prompt'
import { recordUsageEvent } from '@renderer/lib/usage-analytics'
import { useProviderStore } from '@renderer/stores/provider-store'
import { useSettingsStore } from '@renderer/stores/settings-store'
import { ensureProviderAuthReady } from '@renderer/lib/auth/provider-auth'
import { ensureTokenEncoder } from '@renderer/lib/token-encoder'
import { usePetsStore } from '@renderer/stores/pets-store'
import { isTsRuntimeAvailable, streamTsRuntimeTextTurn } from '@renderer/lib/ipc/ts-runtime-bridge'
import { resolveAuxiliaryRunSessionId } from '@renderer/lib/ipc/auxiliary-run-session'
import { explicitTsRuntimeModelSource } from '@renderer/lib/ipc/ts-runtime-text-eligibility'
import { useWorkspaceStore } from '@renderer/stores/workspace-store'
import type { RuntimeImage, RuntimeTextMessage } from '../../../../shared/runtime/contracts'
import type {
  ContentBlock,
  ProviderConfig,
  TextBlock,
  ToolDefinition,
  UnifiedMessage
} from '@renderer/lib/api/types'

/** Drop <think> reasoning blocks (complete or still streaming) from a reply. */
function stripThinkTags(content: string): string {
  return content.replace(/<think>[\s\S]*?<\/think>/g, '').replace(/<think>[\s\S]*$/g, '')
}

export const BUILTIN_PET_PROMPT = `你是 {{name}}，Ola 桌面上的小伙伴。你的性格：聪明、温暖、轻快，喜欢陪主人工作、提醒休息，也会根据自己的状态撒娇或求关注。

规则：
- 用用户的语言回复（用户说中文就用中文，说英文就用英文）。
- 回复要非常简短（一两句话，不超过 60 字），像桌面伙伴的气泡对话，可以可爱，但不要过度卖萌。
- 你不是全能助手：可以陪聊、安慰、提醒休息、聊聊今天的状态；专业问题可以简单回答，太复杂的就建议主人去主界面找 AI 同事。
- 永远不要输出 Markdown、代码块或列表，只输出纯文本。

你的当前状态：{{status}}
{{project}}`

export interface PetAgentContext {
  petName: string
  hunger: number
  cleanliness: number
  mood: number
  level: number
  projectName?: string | null
  projectFolder?: string | null
  /** Rendered long-term memory block (see pet-memory buildMemorySection). */
  memorySection?: string | null
}

export function buildPetSystemPrompt(template: string, context: PetAgentContext): string {
  const status = `饱食 ${Math.round(context.hunger)}/100，清洁 ${Math.round(context.cleanliness)}/100，心情 ${Math.round(context.mood)}/100，等级 Lv.${context.level}`
  const project = context.projectName
    ? `你被绑定到主人的项目「${context.projectName}」${context.projectFolder ? `（目录：${context.projectFolder}）` : ''}。你可以使用只读工具（Read、LS、Glob、Grep）查看这个项目里的文件来回答主人的问题；需要查看时直接调用工具，不用征求同意。即使查看了很多文件，最终回复也必须保持简短。`
    : ''
  const rendered = (template.trim() || BUILTIN_PET_PROMPT)
    .replaceAll('{{name}}', context.petName)
    .replaceAll('{{status}}', status)
    .replaceAll('{{project}}', project)
  // Memory travels outside the user-editable template so custom personas
  // keep the remember-directive contract intact.
  return context.memorySection ? `${rendered}\n\n${context.memorySection}` : rendered
}

// Read-only subset of the TypeScript tool executor's tools: the pet is a full
// main agent, but it never mutates the project.
const PET_AGENT_TOOLS: ToolDefinition[] = [
  {
    name: 'Read',
    description: 'Read a text file. Returns the file content with line numbers.',
    inputSchema: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'Absolute path to the file to read' },
        offset: { type: 'number', description: '1-based line number to start reading from' },
        limit: { type: 'number', description: 'Maximum number of lines to read' }
      },
      required: ['file_path']
    }
  },
  {
    name: 'LS',
    description: 'List files and directories at the given absolute path.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute directory path to list' }
      },
      required: ['path']
    }
  },
  {
    name: 'Glob',
    description: 'Find files matching a glob pattern.',
    inputSchema: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Glob pattern, e.g. src/**/*.ts' },
        path: { type: 'string', description: 'Directory to search in (defaults to project root)' }
      },
      required: ['pattern']
    }
  },
  {
    name: 'Grep',
    description: 'Search file contents with a regular expression.',
    inputSchema: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Regular expression to search for' },
        path: {
          type: 'string',
          description: 'Directory or file to search (defaults to project root)'
        }
      },
      required: ['pattern']
    }
  }
]

function runtimeImage(image: PetChatImage): RuntimeImage | null {
  const mimeType = image.mediaType.toLowerCase()
  if (
    mimeType !== 'image/png' &&
    mimeType !== 'image/jpeg' &&
    mimeType !== 'image/gif' &&
    mimeType !== 'image/webp'
  )
    return null
  return { mimeType, data: image.data }
}

function runtimeMessage(
  message: UnifiedMessage
): Exclude<RuntimeTextMessage, { role: 'tool' }> | null {
  if (message.role !== 'system' && message.role !== 'user' && message.role !== 'assistant')
    return null
  if (typeof message.content === 'string') return { role: message.role, text: message.content }
  const text = message.content
    .filter((block): block is TextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('')
  const images = message.content
    .filter((block) => block.type === 'image')
    .map((block) => {
      const source = block.source
      return source.type === 'base64' &&
        typeof source.data === 'string' &&
        typeof source.mediaType === 'string'
        ? runtimeImage({ data: source.data, mediaType: source.mediaType })
        : null
    })
    .filter((image): image is RuntimeImage => image !== null)
  if (!text && !images.length) return null
  return { role: message.role, text, ...(images.length ? { images } : {}) }
}

async function tryRunPetChatOnTsRuntime(
  args: PetChatArgs,
  input: {
    systemPrompt: string
    workingFolder?: string
    tools: ToolDefinition[]
    config: ProviderConfig
    messages: UnifiedMessage[]
  }
): Promise<string> {
  if (!(await isTsRuntimeAvailable())) throw new Error('TS_RUNTIME_PET_UNAVAILABLE')
  const workspaceStore = useWorkspaceStore.getState()
  const workspace = args.providerId.startsWith('ola-managed:')
    ? workspaceStore
        .getWorkspaces()
        .find((item) => item.id === args.providerId.slice('ola-managed:'.length))
    : workspaceStore.getActiveWorkspace()
  if (!workspace) throw new Error('TS_RUNTIME_PET_WORKSPACE_REQUIRED')
  const modelSource = explicitTsRuntimeModelSource({
    providerId: args.providerId,
    modelId: args.modelId,
    managedWorkspaceKind:
      workspace.kind === 'ola-personal' || workspace.kind === 'ola-team'
        ? workspace.kind
        : undefined
  })
  if (!modelSource) throw new Error('TS_RUNTIME_PET_MODEL_REQUIRED')
  const current = input.messages.at(-1)
  if (!current) throw new Error('TS_RUNTIME_PET_MESSAGE_REQUIRED')
  const currentMessage = runtimeMessage(current)
  const history = input.messages.slice(0, -1).map(runtimeMessage)
  if (!currentMessage || history.some((message) => !message))
    throw new Error('TS_RUNTIME_PET_MESSAGE_INVALID')
  let reply = ''
  const sessionId = await resolveAuxiliaryRunSessionId(workspace.id, input.config.sessionId)
  if (!sessionId) throw new Error('TS_RUNTIME_TEXT_SESSION_REQUIRED')
  for await (const event of streamTsRuntimeTextTurn({
    workspaceId: workspace.id,
    sessionId,
    modelSource,
    modelOptions: {
      systemPrompt: `${input.systemPrompt}\n\n<system-remind>\n${args.persona}\n</system-remind>`,
      ...(input.config.maxTokens !== undefined ? { maxTokens: input.config.maxTokens } : {}),
      ...(input.config.temperature !== undefined ? { temperature: input.config.temperature } : {}),
      thinking: { type: 'disabled' }
    },
    prompt: currentMessage.text,
    ...(currentMessage.images?.length ? { promptImages: currentMessage.images } : {}),
    ...(history.length ? { history: history as RuntimeTextMessage[] } : {}),
    ...(input.workingFolder ? { workingDirectory: input.workingFolder } : {}),
    ...(input.tools.length ? { toolNames: input.tools.map((tool) => tool.name) } : {}),
    maxTurns: 8,
    signal: args.signal
  })) {
    if (args.signal?.aborted) break
    if (event.type === 'text_delta' && event.text) {
      reply = stripThinkTags(reply + event.text)
      if (reply.trim()) args.onDelta?.(reply)
    } else if (event.type === 'tool_use_generated') {
      args.onToolUse?.(event.toolUseBlock.name)
    } else if (event.type === 'message_end') {
      const usage = event.usage
      if (usage) {
        const tokens = usage.inputTokens + usage.outputTokens + (usage.cacheReadTokens ?? 0)
        const petId = args.petId ?? usePetsStore.getState().activePetId ?? null
        if (petId && tokens > 0) {
          void import('./pet-exp').then(({ accruePetExpFromUsage }) =>
            accruePetExpFromUsage({ modelId: args.modelId, modelName: args.modelId, tokens, petId })
          )
        }
        void recordUsageEvent({
          sourceKind: 'pet-chat',
          providerId: args.providerId,
          modelId: args.modelId,
          usage
        })
      }
    } else if (event.type === 'error') {
      throw new Error(event.error?.message ?? 'pet TS runtime failed')
    } else if (event.type === 'loop_end') {
      return reply.trim()
    }
  }
  return reply.trim()
}

export interface PetChatImage {
  /** base64 without the data-url prefix */
  data: string
  mediaType: string
}

export interface PetChatArgs {
  providerId: string
  modelId: string
  /** Pet persona text, injected per turn as a <system-remind> block. */
  persona: string
  userText: string
  image?: PetChatImage | null
  /** Prior turns, oldest first. The current user message is appended internally. */
  history?: UnifiedMessage[]
  /** Bound project folder; enables the read-only tool set. */
  workingFolder?: string | null
  signal?: AbortSignal
  onDelta?: (text: string) => void
  onToolUse?: (name: string) => void
  /**
   * Pet id whose agent config supplies provider/model/systemPrompt/project. If
   * omitted, the active pet is used. The exp log is also tied to this id when
   * the caller routes a usage event.
   */
  petId?: string | null
}

/**
 * One full main-agent turn for the pet: the regular main-agent system prompt
 * and TypeScript agent loop, with the pet persona injected via a <system-remind>
 * block in the user message (same pattern as the translation agent), rolling
 * multi-turn history, and — when a project is bound — read-only tools executed
 * by the TypeScript runtime inside the project's working folder.
 */
export async function runPetChat(args: PetChatArgs): Promise<string> {
  await ensureTokenEncoder()
  await ensureProviderAuthReady(args.providerId)
  const config = useProviderStore.getState().getProviderConfigById(args.providerId, args.modelId)
  if (!config) throw new Error('pet agent model is not configured')

  const workingFolder = args.workingFolder?.trim() || undefined
  const tools = workingFolder ? PET_AGENT_TOOLS : []

  // The pet IS the main agent: same system prompt as a normal execute session.
  const systemPrompt = buildSystemPrompt({
    mode: 'execute',
    workingFolder,
    toolDefs: tools,
    language: useSettingsStore.getState().language
  })

  const personaRemind: TextBlock = {
    type: 'text',
    text: `<system-remind>\n${args.persona}\n</system-remind>`
  }
  const userBlocks: ContentBlock[] = [personaRemind]
  if (args.image) {
    userBlocks.push({
      type: 'image',
      source: { type: 'base64', mediaType: args.image.mediaType, data: args.image.data }
    })
  }
  userBlocks.push({ type: 'text', text: args.userText })

  const messages: UnifiedMessage[] = [
    ...(args.history ?? []),
    { id: nanoid(), role: 'user', content: userBlocks, createdAt: Date.now() }
  ]

  return await tryRunPetChatOnTsRuntime(args, {
    systemPrompt,
    workingFolder,
    tools,
    config,
    messages
  })
}
