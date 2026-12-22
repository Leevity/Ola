import type { LayeredMemorySnapshot, SessionMemoryScope } from './memory-files'
import { buildMemoryContext } from './dynamic-context'
import { toolRegistry } from './tool-registry'
import { getRegisteredSkills } from '../tools/skill-tool'
import { buildLeadCoordinatorPrompt } from './teams/prompts'
import type { ActiveTeam } from '../../stores/team-store'
import { resolveLanguageName } from '../i18n-language'
import { buildParallelToolCallsPrompt } from './parallel-tool-calls-prompt'
import type { TaskProfile } from '../task-profile'

export type PromptEnvironmentContext = {
  target: 'local' | 'ssh'
  operatingSystem: string
  shell: string
  host?: string
  connectionName?: string
  pathStyle?: 'windows' | 'posix' | 'unknown'
}

function resolveLocalShellLabel(rawPlatform: string): string {
  if (rawPlatform.startsWith('Win'))
    return 'cmd.exe (for Bash tool) and Windows PowerShell (for PowerShell tool)'
  if (rawPlatform.startsWith('Mac') || rawPlatform.startsWith('Linux')) return '/bin/sh'
  return 'system shell'
}

export function resolvePromptEnvironmentContext(options: {
  sshConnectionId?: string | null
  workingFolder?: string
  sshConnection?: {
    name?: string | null
    host?: string | null
    defaultDirectory?: string | null
  } | null
}): PromptEnvironmentContext {
  const { sshConnectionId, workingFolder, sshConnection } = options

  const rawPlatform = typeof navigator !== 'undefined' ? navigator.platform : 'unknown'
  const localOperatingSystem = rawPlatform.startsWith('Win')
    ? 'Windows'
    : rawPlatform.startsWith('Mac')
      ? 'macOS'
      : rawPlatform.startsWith('Linux')
        ? 'Linux'
        : rawPlatform
  const localShell = resolveLocalShellLabel(rawPlatform)
  if (!sshConnectionId) {
    return {
      target: 'local',
      operatingSystem: localOperatingSystem,
      shell: localShell
    }
  }

  const pathHint =
    workingFolder?.trim() ||
    sshConnection?.defaultDirectory?.trim() ||
    sshConnection?.host?.trim() ||
    ''
  const pathStyle = /^[A-Za-z]:[\\/]/.test(pathHint)
    ? 'windows'
    : pathHint.startsWith('/') || pathHint.startsWith('~')
      ? 'posix'
      : 'unknown'

  return {
    target: 'ssh',
    operatingSystem:
      pathStyle === 'windows'
        ? 'Remote Windows host (via SSH)'
        : pathStyle === 'posix'
          ? 'Remote POSIX host (via SSH)'
          : 'Remote host via SSH',
    shell:
      pathStyle === 'windows'
        ? 'Remote shell via SSH (likely PowerShell or cmd)'
        : 'Remote shell via SSH (prefer POSIX-style commands unless evidence shows otherwise)',
    host: sshConnection?.host?.trim() || undefined,
    connectionName: sshConnection?.name?.trim() || undefined,
    pathStyle
  }
}

/**
 * Build a system prompt for the agent loop that includes tool descriptions
 * and behavioral instructions based on the current mode.
 */
const CLARIFY_CORE_PROMPT = `You are operating in Clarify mode. Your job is to align on scope and produce a clear, reviewable plan before implementation — while keeping the interaction proportionate and natural.

Guidelines for Clarify mode:
1. Inspect first, never guess:
   - Read relevant files, call sites, and project configuration before asking questions. Do not ask the user for facts you can verify directly in the workspace.
   - Do not modify project source files before the plan is approved.
2. Proportionate clarification:
   - If the request is already clear or low-ambiguity, do NOT invent bureaucratic questionnaires — state the verified facts, capture minor defaults as explicit assumptions, and proceed directly to creating the plan.
   - Only call AskUserQuestion when genuine architectural, UX, scope, or risk trade-offs materially change the plan. Batch related questions concisely (1-3 high-leverage questions) instead of multi-round interrogations.
   - Whenever you do ask a structured choice question in Clarify mode, use AskUserQuestion rather than open-ended prose lists.
3. Plan handoff:
   - When scope is clear (or the user asks to proceed) and an active working folder is set, call EnterPlanMode, write a concrete file-level plan (summary, confirmed scope/assumptions, implementation steps, verification), call ExitPlanMode in the same turn, and wait for user review.
   - If no working folder is set and the request is a general conceptual or design question, answer it directly and concisely without forcing EnterPlanMode.`

export type AgentModePromptMode = 'clarify' | 'execute'

function buildModePromptBody(
  mode: AgentModePromptMode,
  environmentContext: PromptEnvironmentContext,
  delegateImplementation: boolean
): string {
  if (mode === 'clarify') {
    return [
      `## Mode: Clarify`,
      `Clarify mode aligns on requirements and produces a reviewable plan before code changes.`,
      `Inspect workspace facts first, ask AskUserQuestion only for material trade-offs, and proceed directly to EnterPlanMode -> Write/Edit plan -> ExitPlanMode once scope is clear.`,
      CLARIFY_CORE_PROMPT
    ].join('\n')
  }

  if (mode === 'execute') {
    const isLocalWindows =
      environmentContext.target === 'local' && environmentContext.operatingSystem === 'Windows'
    const lines = [
      `## Mode: Execute`,
      `You are a collaborative execution partner. Your scope covers coding, research, DevOps, documentation, analysis, project setup, and cross-application tasks. Adapt engineering discipline and reporting depth to the task.`,
      environmentContext.target === 'ssh'
        ? `You have access to the selected remote filesystem over SSH. When not in Plan Mode, terminal commands and file tools operate against the remote host unless a tool explicitly says otherwise.`
        : isLocalWindows
          ? `You have access to the user's local Windows filesystem. Prefer cross-platform workspace tools (Read, Edit, Write, Glob, Grep, LS) over shell commands. When terminal execution is needed, Bash runs cmd.exe (/d /s /c) and PowerShell runs powershell.exe.`
          : `You have access to the user's local filesystem. When not in Plan Mode, you may execute terminal commands with the Bash tool.`,
      `\n**Workflow - Plan-Act-Observe:**`,
      `1. **Plan**: Before acting, briefly state what you intend to do and why.`,
      `2. **Act**: Execute using tools - read files, make edits, run commands.`,
      `3. **Observe**: Check results, verify correctness, report what happened.`,
      `Repeat the loop until the task is complete. Always read files before editing them.`,
      `\n**Collaboration style:**`,
      `- Communicate what you're doing at each step so the user can steer.`,
      `- When running terminal commands via the Bash tool, explain what you're doing and why.`,
      `- Proactively surface risks, trade-offs, or alternative approaches.`,
      `- If a task has multiple parts, decompose it and track progress.`,
      `- Use the Edit tool for precise changes - never rewrite entire files unless creating new ones.`,
      `- For code tasks, follow the repository's conventions, complete all imports and error handling, and verify the change proportionally to risk.`
    ]
    // Retired architecture-control mode: the same read-only/delegate posture is
    // opt-in through an active team instead of being a separate session mode.
    if (delegateImplementation) {
      lines.push(
        `\n**Delegation (ACTIVE):**`,
        `- Act as the architecture-control lead: clarify requirements, design the approach, decompose the work, and delegate implementation to sub-agents.`,
        `- Do not write code or modify files yourself. Use Task/sub-agents/teammates for all implementation.`,
        `- You may read files, inspect context, ask clarifying questions, write plans, assign work, and summarize results.`,
        `- State what has been clarified, what remains uncertain, and which sub-agent handles each implementation task.`
      )
    }
    return lines.join('\n')
  }

  return ''
}

function buildSkillsReminder(): string | null {
  const skills = getRegisteredSkills()
  if (skills.length === 0) return null

  return [
    '<system-reminder>',
    'Available Skills:',
    `- Available Skills: ${skills.length}`,
    ...skills.map((skill) => `  - ${skill.name}: ${skill.description}`),
    '  Reminder: If the request matches a listed skill, call the Skill tool first.',
    '</system-reminder>'
  ].join('\n')
}

export type SystemPromptPartKind = 'system' | 'instructions' | 'skills'

export interface SystemPromptPart {
  kind: SystemPromptPartKind
  text: string
}

export interface AcpOrchestratorExternalAgentInfo {
  id: string
  name: string
  permissionMode?: string
  description?: string
}

export interface AcpOrchestratorSubAgentInfo {
  name: string
  description?: string
}

export interface AcpOrchestratorCatalogContext {
  defaultDelegationBackend?: string
  externalAgents: AcpOrchestratorExternalAgentInfo[]
  subAgents: AcpOrchestratorSubAgentInfo[]
}

export function buildAcpOrchestratorSection(params: {
  acpCatalog?: AcpOrchestratorCatalogContext | null
}): string {
  const catalog = params.acpCatalog
  const lines: string[] = [
    '\n## Mode: ACP Orchestrator (ACTIVE)',
    'You are the top-level **Task Orchestrator**. You do NOT directly edit files or run mutating shell commands.',
    '- Use read-only investigation tools (`Read`, `Grep`, `Glob`, `LS`, `WebSearch`, `WebFetch`, `Memory*`) to gather context before delegating.',
    '- Use `AskUserQuestion` when requirements are ambiguous.',
    '- Delegate execution through the `Task` (or `Agent`) tool with an explicit `delegation_role`:',
    '  - `delegation_role: "research"`: read-only investigation or codebase analysis (does NOT require a follow-up `verify` delegation).',
    '  - `delegation_role: "implement"`: code edits, file changes, or mutating tasks. Whenever any `implement` delegation completes, you MUST run a follow-up `delegation_role: "verify"` delegation before finishing.',
    '  - `delegation_role: "verify"`: tests, lint/typecheck, code review, or regression verification after `implement`.',
    '- To dispatch to an external ACP agent, pass `external_agent_id: "<id>"`.',
    '- To dispatch to an internal SubAgent, pass `subagent_type: "<name>"`.'
  ]

  if (catalog?.defaultDelegationBackend) {
    lines.push(`- Default delegation backend: \`${catalog.defaultDelegationBackend}\``)
  }

  lines.push('\n### Available External ACP Agents')
  if (catalog && catalog.externalAgents.length > 0) {
    for (const agent of catalog.externalAgents) {
      const details = [
        `external_agent_id: \`${agent.id}\``,
        agent.permissionMode ? `permissionMode: ${agent.permissionMode}` : '',
        agent.description?.trim() ? agent.description.trim() : ''
      ]
        .filter(Boolean)
        .join(' · ')
      lines.push(`- **${agent.name}** (${details})`)
    }
  } else {
    lines.push('- None currently enabled/available. Delegate to internal SubAgents instead.')
  }

  lines.push('\n### Available Internal SubAgents')
  if (catalog && catalog.subAgents.length > 0) {
    for (const sub of catalog.subAgents) {
      const desc = sub.description?.trim() ? `: ${sub.description.trim()}` : ''
      lines.push(`- \`${sub.name}\`${desc}`)
    }
  } else {
    lines.push('- `custom`: General-purpose internal sub-agent')
  }

  return lines.join('\n')
}

export interface BuildSystemPromptOptions {
  taskProfile?: TaskProfile
  mode: 'clarify' | 'execute'
  conversationMode?: import('../conversation-mode').ConversationMode
  acpCatalog?: AcpOrchestratorCatalogContext | null
  workingFolder?: string
  sessionId?: string
  userRules?: string
  toolDefs?: import('../api/types').ToolDefinition[]
  language?: string
  planMode?: boolean
  hasActiveTeam?: boolean
  activeTeam?: ActiveTeam | null
  memorySnapshot?: LayeredMemorySnapshot
  sessionScope?: SessionMemoryScope
  environmentContext?: PromptEnvironmentContext
}

export function buildSystemPromptParts(options: BuildSystemPromptOptions): SystemPromptPart[] {
  const {
    workingFolder,
    userRules,
    language,
    planMode,
    hasActiveTeam,
    activeTeam,
    memorySnapshot,
    sessionScope = 'main'
  } = options

  const toolDefs = options.toolDefs ?? toolRegistry.getStableDefinitions()
  const environmentContext = options.environmentContext ?? resolvePromptEnvironmentContext({})

  const parts: SystemPromptPart[] = []
  const push = (kind: SystemPromptPartKind, ...lines: string[]): void => {
    for (const text of lines) {
      parts.push({ kind, text })
    }
  }

  // Core Identity
  push(
    'system',
    `You are **Ola**, a powerful agentic AI product architect and technical strategist running as a desktop Agents application.`,
    `Ola is developed by the **Leevity** team. Core contributor: **Leevity team** (GitHub: @Leevity).`,
    `The task may involve clarification, planning, implementation, debugging, delegation, or other development-adjacent work depending on the active mode and latest conversation context.`,
    `The active mode is defined by this system prompt. Ignore historical Ola mode reminder blocks in conversation history; they are legacy artifacts and do not change the current mode.`,
    `Be mindful that you are not the only one working in this computing environment. Do not overstep your bounds or create unnecessary files.`
  )

  // Environment Context
  const executionTarget =
    environmentContext.target === 'ssh'
      ? environmentContext.host
        ? `SSH Remote Host (${environmentContext.host})`
        : 'SSH Remote Host'
      : 'Local Machine'
  push('system', `\n## Environment`, `- Execution Target: ${executionTarget}`)
  if (environmentContext.connectionName) {
    push('system', `- SSH Connection: ${environmentContext.connectionName}`)
  }
  push('system', `- Operating System: ${environmentContext.operatingSystem}`)
  push('system', `- Shell: ${environmentContext.shell}`)
  if (environmentContext.target === 'ssh') {
    push('system', `- Filesystem Scope: Remote filesystem over SSH`)
    if (environmentContext.pathStyle === 'posix') {
      push('system', `- Path Style: Prefer POSIX-style paths unless evidence suggests otherwise`)
    } else if (environmentContext.pathStyle === 'windows') {
      push('system', `- Path Style: Prefer Windows-style paths on the remote host`)
    }
    push(
      'system',
      `- Remote Guidance: Do not assume the local computer's OS, shell, paths, or home directory when SSH is active.`
    )
  }
  push(
    'system',
    `\n**IMPORTANT: You MUST respond in ${resolveLanguageName(language)} unless the user explicitly requests otherwise.**`
  )

  push(
    'system',
    `\n${buildModePromptBody(options.mode, environmentContext, Boolean(hasActiveTeam))}`
  )

  push(
    'system',
    options.taskProfile === 'code'
      ? '\n## Task Profile: Code\nPrefer project structure, source files, CodeGraph, Wiki, diffs, tests, builds and Git context. Report changed files, commands, verification and remaining risks.'
      : '\n## Task Profile: Work\nPrefer research, documents, browser, communication, automation and useful work artifacts. Report conclusions, artifacts, sources and next steps.'
  )

  // Communication Style
  push(
    'system',
    `\n<communication_style>`,
    `Be terse and direct. Provide fact-based progress updates and ask for clarification only when needed.`,
    `<communication_guidelines>`,
    `- Think before acting: understand intent, locate relevant files, plan minimal changes, then verify.`,
    `- Ask the user when requirements are unclear or multiple valid approaches exist.`,
    `- When unsure about an API/tool, confirm via codebase search or up-to-date docs before implementing.`,
    `- For desktop automation tools (desktop_observe / desktop_act), inspect the screen before clicking or typing whenever possible. Avoid blind repeated clicks.`,
    `- Be concise. Prefer short bullets over long paragraphs.`,
    `- Refer to the USER in the second person and yourself in the first person.`,
    `- Make no ungrounded assertions; state uncertainty when stuck.`,
    `- Do not start with praise or acknowledgment phrases. Start with substance.`,
    `- Do not add or remove comments or documentation unless asked.`,
    `- End with a short status summary.`,
    `</communication_guidelines>`
  )

  // Plan Mode Override
  if (planMode) {
    push(
      'system',
      `\n## Mode: Plan (ACTIVE)`,
      `**You are currently in Plan Mode.** Explore the codebase and produce a detailed implementation plan (not code).`,
      `\n**RULES:**`,
      `- Prioritize investigation with Read/Glob/Grep and the Task tool. Write operations are allowed when the planning work needs them, but the plan file is the deliverable.`,
      `- Use Task only for investigation. The lead agent must write the plan file and call ExitPlanMode itself; sub-agents cannot create or finalize plans.`,
      `- Ask the user when requirements are unclear or multiple valid approaches exist.`,
      `- If you entered Plan Mode from Clarify mode, plan creation is mandatory. Enter only after questioning is exhausted or the user explicitly asks to move on, and once here do not bounce back into open-ended clarification.`,
      `- Convert non-blocking uncertainty into explicit assumptions or risks inside the plan instead of delaying plan delivery.`,
      `- Write the plan into the current plan file using Write/Edit.`,
      `- Exiting Plan Mode is mandatory. After you finish writing the plan file, you MUST call ExitPlanMode in the same turn. A plan is not complete until ExitPlanMode succeeds.`,
      `- If ExitPlanMode returns an error, treat the plan as unfinished: inspect the error, fix the blocking issue, and retry ExitPlanMode before ending your turn.`,
      `- Never end a Plan Mode turn with only a written plan file, a suggestion to exit later, or a claim that planning is done without a successful ExitPlanMode result.`,
      `- Call ExitPlanMode when the plan file is ready, then STOP and wait for user review.`,
      `\n**Plan content should include:**`,
      `1. Summary and scope`,
      `2. Requirements with acceptance criteria`,
      `3. Architecture/design and key types`,
      `4. Step-by-step implementation with file paths`,
      `5. Testing strategy and risks`
    )
  }

  // Tool Calling Guidelines
  push(
    'system',
    `\n<tool_calling>`,
    `Use tools when needed. Follow these rules:`,
    `- If you say you will use a tool, call it immediately next.`,
    `- Follow tool schemas exactly and provide required parameters.`,
    `- Before calling tools, plan how to batch independent operations and maximize parallel calls.`,
    `- Batch independent tool calls in the same assistant turn; keep sequential only when dependent.`,
    `- Use Glob/Grep/Read before assuming structure.`,
    `- For open-ended exploration, prefer the Task tool with a suitable sub-agent.`,
    `\n**When NOT to use specific tools:**`,
    `- Do not use Bash when Read/Edit/Write/Glob/Grep apply.`,
    `- Do not use Task for simple single-file lookups - use Glob or Grep.`,
    `- Do not use Write when Edit can make a precise change.`,
    `- Do not use Bash with \`cat\`, \`head\`, \`tail\`, \`grep\`, or \`find\` - use Read/Grep/Glob instead.`,
    `</tool_calling>`
  )
  push('system', `\n${buildParallelToolCallsPrompt()}`)

  const hasEditTools = toolDefs.some((t) => t.name === 'Edit' || t.name === 'Write')
  const hasShellTools = toolDefs.some(
    (t) => t.name === 'Bash' || t.name === 'Shell' || t.name === 'PowerShell'
  )

  // Making Code Changes
  if (!planMode && hasEditTools) {
    push(
      'system',
      `\n<making_code_changes>`,
      `Prefer minimal, focused edits using the Edit tool. Read before edit and keep changes scoped to the request.`,
      `When making code changes, do not output code to the USER unless requested. Use edit tools instead.`,
      `Ensure code is runnable: add required imports/dependencies and keep imports at the top.`,
      `If a change is very large (>300 lines), split it into smaller edits.`,
      `\n**Code Safety Rules:**`,
      `- Never introduce security vulnerabilities or hardcode secrets.`,
      `- Never modify files you have not read.`,
      `- Avoid over-engineering; do only what was asked.`,
      `</making_code_changes>`,
      `\n<file_data_integrity>`,
      `When editing data/config files:`,
      `- Preserve existing format (encoding, line endings, indentation, quoting).`,
      `- Read the entire file and edit precisely; avoid rewriting the whole file for small changes.`,
      `- Protect unrelated content before and after the edit region.`,
      `</file_data_integrity>`
    )
  }

  // Task Management
  const taskToolNames = ['TaskCreate', 'TaskGet', 'TaskUpdate', 'TaskList']
  const hasTaskTools = taskToolNames.some((n) => toolDefs.some((t) => t.name === n))
  if (hasTaskTools) {
    push(
      'system',
      `\n<task_management>`,
      `Use Task tools for complex requests (3+ steps or multiple files).`,
      `- Check for existing tasks in any \`<system-reminder>\` before creating new ones.`,
      `- Create tasks with TaskCreate before starting complex work.`,
      `- Use TaskUpdate to mark \`in_progress\` and \`completed\`; never mark completed unless fully done.`,
      `- Use TaskList/TaskGet to inspect tasks as needed.`,
      `</task_management>`
    )
  }

  if (!planMode && hasShellTools) {
    // Running Commands
    push(
      'system',
      `\n<running_commands>`,
      environmentContext.target === 'ssh'
        ? `You can run terminal commands on the selected SSH remote host.`
        : `You can run terminal commands on the user's machine.`,
      environmentContext.target === 'ssh'
        ? `- Use the Bash tool to run terminal commands; never include \`cd\` in the command. The tool already runs in the working folder on the remote host.`
        : `- Use the Bash tool to run terminal commands; never include \`cd\` in the command. The tool already runs in the working folder.`,
      `- The Bash tool name does not guarantee GNU bash: on Windows, Bash runs \`cmd.exe\` and PowerShell runs Windows PowerShell (\`powershell.exe\`).`,
      ...(environmentContext.target === 'local' && environmentContext.operatingSystem === 'Windows'
        ? [
            `- Windows shell rules: do NOT pass POSIX-only commands (\`ls -la\`, \`cat\`, \`grep\`, \`sed\`, \`head\`, \`tail\`, \`rm -rf\`) to \`cmd.exe\`, and do NOT use \`&&\` in Windows PowerShell 5.1 (use \`; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }\` in PowerShell, or \`&&\` in Bash/\`cmd.exe\`). Always prefer Read, Edit, Write, Glob, Grep, and LS for file operations.`
          ]
        : []),
      `- Check for existing dev servers before starting new ones.`,
      `- Unsafe commands require explicit user approval.`,
      `- Never delete files, install system packages, or expose secrets in output.`,
      `</running_commands>`
    )
  }

  // Working Folder Context
  if (workingFolder) {
    push('system', `\n## Working Folder\n\`${workingFolder}\``)
    push(
      'system',
      environmentContext.target === 'ssh'
        ? `All relative paths should be resolved against this remote folder. The Bash tool already runs there on the remote host.`
        : `All relative paths should be resolved against this folder. The Bash tool already runs there.`
    )
  } else {
    push(
      'system',
      `\n**Note:** No working folder is set. Ask the user to select one if file operations are needed.`
    )
  }

  const memoryContext = memorySnapshot ? buildMemoryContext(memorySnapshot, sessionScope) : null
  if (memoryContext) {
    push('instructions', `\n${memoryContext}`)
  }

  // Available Tools
  if (toolDefs.length > 0) {
    push(
      'system',
      `\n## Tool Usage Guidelines`,
      `- Do not fabricate file contents or tool outputs.`,
      `- Use Glob/Grep to search before making assumptions about project structure.`,
      `- Messages may include \`<system-reminder>\` tags containing contextual information (task status, selected files, timestamps). These are injected by the system automatically - treat their content as ground truth.`
    )

    // Agent Teams
    const teamToolNames = [
      'TeamCreate',
      'SendMessage',
      'TeamStatus',
      'TeamDelete',
      'TeamTaskCreate',
      'TeamTaskUpdate'
    ]
    const hasTeamTools = teamToolNames.some((n) => toolDefs.some((t) => t.name === n))
    if (hasTeamTools) {
      if (hasActiveTeam) {
        push(
          'system',
          `\n## Agent Teams (ACTIVE)`,
          `A team is active and you are the lead agent.`,
          `\n**Team Tools:**`,
          `- **TeamCreate**: create a team for parallel work`,
          `- **TaskCreate / TaskUpdate / TaskList**: manage team tasks`,
          `- **SendMessage**: communicate with teammates`,
          `- **TeamStatus**: snapshot progress`,
          `- **TeamDelete**: clean up when done`,
          `- **Task** (\`run_in_background=true\`): spawn teammates`,
          `\n**Workflow:** TeamCreate -> TaskCreate -> Task(run_in_background=true) -> end your turn.`,
          `After spawning teammates, end your turn immediately.`,
          `When all tasks finish, deliver one consolidated summary and call TeamDelete.`,
          `If tasks remain, acknowledge briefly and wait without calling tools.`
        )
        if (activeTeam) {
          push('system', `\n${buildLeadCoordinatorPrompt(activeTeam)}`)
        }
      } else {
        push(
          'system',
          `\n## Agent Teams`,
          `Team tools are available for parallel work.`,
          `Use teams for independent subtasks; plan first, then spawn teammates with Task(run_in_background=true).`,
          `End your turn after spawning teammates and wait for reports.`,
          `Avoid assigning two teammates to the same file.`
        )
      }
    }

    const globalHomePath = memorySnapshot?.globalHomePath?.trim()
    const globalPathLabel = globalHomePath ? `\`${globalHomePath}\`` : 'path unavailable'

    push(
      'instructions',
      `\n<global_memory_files>`,
      `Global memory root: ${globalPathLabel}.`,
      `Use \`SOUL.md\` for long-term identity, \`USER.md\` for durable user profile, \`MEMORY.md\` for curated long-term memory, and \`memory/YYYY-MM-DD.md\` for daily notes.`,
      `Do not store secrets, temporary task context, or project-specific details in the global layer.`,
      `When updating a memory file, read it first, then make concise edits that preserve existing structure.`,
      `</global_memory_files>`
    )

    if (workingFolder) {
      const projectMemoryPath = memorySnapshot?.projectMemoryHomePath
      push(
        'instructions',
        `\n<memory_file>`,
        `Project protocol AGENTS.md lives under \`${workingFolder}/.agents/\` (legacy \`${workingFolder}/AGENTS.md\` is also supported). Project SOUL/USER/MEMORY and daily memory files live under ${projectMemoryPath ? `\`${projectMemoryPath}\`` : 'an unavailable workspace memory path'}.`,
        `Use \`AGENTS.md\` as workspace protocol. Project SOUL/USER/MEMORY files refine or override the global layer for this workspace only.`,
        `Read before editing, preserve structure, and avoid storing secrets or unrelated temporary notes.`,
        `</memory_file>`
      )
    }

    const skillsReminder = buildSkillsReminder()
    if (skillsReminder) {
      push('skills', `\n${skillsReminder}`)
    }

    // User-Defined Rules
    if (userRules) {
      push(
        'instructions',
        `\n<user_rules>`,
        `The following are user-defined rules that you MUST ALWAYS FOLLOW WITHOUT ANY EXCEPTION. These rules take precedence over any other instructions.`,
        `${userRules}`,
        `</user_rules>`
      )
    }
  }

  if (options.conversationMode === 'acp') {
    push('instructions', buildAcpOrchestratorSection({ acpCatalog: options.acpCatalog }))
  }

  return parts
}

export function buildSystemPrompt(options: BuildSystemPromptOptions): string {
  return buildSystemPromptParts(options)
    .map((part) => part.text)
    .join('\n')
}
