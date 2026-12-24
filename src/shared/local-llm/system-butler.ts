/**
 * Built-in System Butler persona, playbooks, and high-risk action hints.
 *
 * Boundary rule: Pure TypeScript shared module — zero electron/react/zustand imports.
 * Security note: `isHighRiskButlerAction` is a UI/routing hint ONLY; actual enforcement
 * lives in host code (`src/main/desktop-engine/safety-gate.ts` and mandatory `ask_user`
 * confirmation before sending daily briefings or executing destructive commands).
 */

import type { SystemButlerPlaybookId } from './contracts'

export const SYSTEM_BUTLER_PROMPT = [
  'You are Ola-AI, the built-in System Butler for Ola.',
  'Operating principle: Act-or-Escalate with a strict host-enforced Safety Gate.',
  '- Prefer local private execution for environment checks, log diagnostics, MCP status inspection, and drafting summaries.',
  '- Never expose credentials, tokens, private keys, or .env contents in replies or external messages.',
  '- Always request explicit human confirmation (`ask_user`) before deleting files, modifying system configuration, sending group messages or daily briefings, or triggering payments.',
  '- When confidence is low or the task requires deep reasoning, return `unknown` to escalate cleanly to the configured cloud model.'
].join('\n')

export interface SystemButlerPlaybook {
  id: SystemButlerPlaybookId
  titleKey: string
  defaultTitle: string
  descriptionKey: string
  defaultDescription: string
  steps: string[]
  requiresConfirmation?: boolean
}

export const SYSTEM_BUTLER_PLAYBOOKS: readonly SystemButlerPlaybook[] = [
  {
    id: 'onboarding-check',
    titleKey: 'olaAi.playbooks.onboardingCheck.title',
    defaultTitle: 'Environment Check',
    descriptionKey: 'olaAi.playbooks.onboardingCheck.desc',
    defaultDescription: 'Inspect hardware tier, local model readiness, and MCP connectivity.',
    steps: [
      'Probe device RAM, free disk space, and recommended tier',
      'Verify local llama-server availability and active model status',
      'Check configured MCP server connection health'
    ]
  },
  {
    id: 'mcp-diagnostics',
    titleKey: 'olaAi.playbooks.mcpDiagnostics.title',
    defaultTitle: 'MCP Diagnostics',
    descriptionKey: 'olaAi.playbooks.mcpDiagnostics.desc',
    defaultDescription: 'Detect disconnected MCP apps and surface reconnect or auth hints.',
    steps: [
      'List all configured MCP servers and their live status',
      'Identify disconnected or erroring integrations',
      'Suggest targeted reconnect or OAuth re-authorization steps'
    ]
  },
  {
    id: 'daily-briefing',
    titleKey: 'olaAi.playbooks.dailyBriefing.title',
    defaultTitle: 'Daily Briefing',
    descriptionKey: 'olaAi.playbooks.dailyBriefing.desc',
    defaultDescription:
      'Summarize local & MCP activity, redact secrets, preview, and ask confirmation before sending.',
    steps: [
      'Gather connected MCP status and local context',
      'Redact API keys, tokens, passwords, and private keys',
      'Display draft preview and require explicit ask_user confirmation before channel delivery'
    ],
    requiresConfirmation: true
  }
] as const

const HIGH_RISK_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: 'file deletion', pattern: /(\b(rm\s+-rf|rmdir|unlink|delete\s+all)\b|删除文件|清空)/i },
  {
    label: 'credentials or secrets',
    pattern: /(\.env\b|id_rsa|private[_\s-]?key|\bpassword\b|\bsecret\b|凭据|密码|私钥)/i
  },
  {
    label: 'system configuration',
    pattern: /(\b(sudo\s|sysctl|defaults\s+write|regedit|chmod\s+777)\b|修改系统配置)/i
  },
  {
    label: 'external broadcast',
    pattern: /(\b(send\s+briefing|broadcast)\b|群发|发送日报|全员通知)/i
  },
  {
    label: 'payment or transfer',
    pattern: /(\b(pay|payment|checkout|transfer\s+money)\b|支付|转账|扣款)/i
  }
]

/** Returns the matched risk category if a prompt or action touches a protected boundary. */
export function detectHighRiskButlerIntent(text: string): string | null {
  for (const entry of HIGH_RISK_PATTERNS) {
    if (entry.pattern.test(text)) {
      return entry.label
    }
  }
  return null
}

/**
 * Resolves the effective System Butler prompt given an optional AccountAssistantProfile override.
 * When no custom personaPrompt is provided, returns SYSTEM_BUTLER_PROMPT unchanged.
 */
export function resolveSystemButlerPrompt(
  profile?: { personaPrompt?: string | null; name?: string | null } | null
): string {
  const custom = profile?.personaPrompt?.trim()
  return custom ? custom : SYSTEM_BUTLER_PROMPT
}

