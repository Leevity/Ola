/**
 * Two-stage progressive Skill registry and matcher for System Butler.
 *
 * Stage 1: Score and recall Top 1–2 relevant skills by triggers, title, and description.
 * Stage 2: Build a compact System Prompt injecting ONLY the matched skill(s)' SOP steps
 *          and their host-whitelisted `allowedTools` schemas.
 */

import fs from 'node:fs'
import path from 'node:path'
import {
  BUTLER_TOOL_SCHEMAS,
  parseButlerSkillMarkdown,
  type ButlerSkillDefinition,
  type ButlerSkillMatch
} from '../../shared/local-llm/butler-skill-contracts'
import { SYSTEM_BUTLER_PROMPT } from '../../shared/local-llm/system-butler'
import { createLogger } from '../../shared/logger'
import { olaDataRoot } from '../lib/ola-data-root'

const log = createLogger('local-llm:skill-registry')

const DEFAULT_MATCH_THRESHOLD = 0.25
const DEFAULT_TOP_K = 2

export interface ButlerSkillRegistryOptions {
  builtinSkillsDir?: string
  userSkillsDir?: string
  resourcesPath?: string
  repoRoot?: string
  getDisabledSkillIds?: () => string[]
}

export function resolveBuiltinButlerSkillsDir(
  options: Pick<ButlerSkillRegistryOptions, 'builtinSkillsDir' | 'resourcesPath' | 'repoRoot'> = {}
): string | null {
  const candidates: string[] = []
  if (options.builtinSkillsDir) candidates.push(options.builtinSkillsDir)
  const resourcesPath =
    options.resourcesPath ?? (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  if (resourcesPath) {
    candidates.push(path.join(resourcesPath, 'butler-skills'))
  }
  const root = options.repoRoot ?? process.cwd()
  candidates.push(path.join(root, 'resources', 'butler-skills'))

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
        return candidate
      }
    } catch {
      // ignore unreadable candidate
    }
  }
  return null
}

function loadSkillsFromDir(
  dir: string | null,
  source: 'builtin' | 'user'
): ButlerSkillDefinition[] {
  if (!dir) return []
  try {
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return []
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.toLowerCase().endsWith('.md'))
      .sort()
    const skills: ButlerSkillDefinition[] = []
    for (const file of files) {
      const fullPath = path.join(dir, file)
      try {
        const content = fs.readFileSync(fullPath, 'utf8')
        const fallbackId = path.basename(file, path.extname(file))
        const parsed = parseButlerSkillMarkdown(content, source, fallbackId)
        if (parsed) skills.push(parsed)
      } catch (err) {
        log.warn('Failed to parse butler skill markdown', {
          file: fullPath,
          err: err instanceof Error ? err.message : String(err)
        })
      }
    }
    return skills
  } catch {
    return []
  }
}

function tokenize(text: string): string[] {
  const lowered = text.toLowerCase()
  const tokens = new Set<string>()
  // ASCII words
  for (const m of lowered.matchAll(/[a-z0-9_-]{2,}/g)) {
    tokens.add(m[0])
  }
  // Chinese 2-char bigrams for lightweight CJK matching without heavy tokenizers
  const cjkRuns = lowered.match(/[\u4e00-\u9fff]+/g) ?? []
  for (const run of cjkRuns) {
    if (run.length <= 2) {
      tokens.add(run)
    } else {
      for (let i = 0; i <= run.length - 2; i += 1) {
        tokens.add(run.slice(i, i + 2))
      }
    }
  }
  return [...tokens]
}

export class ButlerSkillRegistry {
  private readonly options: ButlerSkillRegistryOptions
  private cachedSkills: ButlerSkillDefinition[] | null = null
  private disabledSkillIdsOverride: Set<string> | null = null

  constructor(options: ButlerSkillRegistryOptions = {}) {
    this.options = options
  }

  getUserSkillsDir(): string | null {
    if (this.options.userSkillsDir) return this.options.userSkillsDir
    try {
      return path.join(olaDataRoot(), 'butler-skills')
    } catch {
      return null
    }
  }

  setDisabledSkillIds(ids: string[]): void {
    this.disabledSkillIdsOverride = new Set(ids.map((id) => id.trim()).filter(Boolean))
  }

  private getDisabledSet(): Set<string> {
    if (this.disabledSkillIdsOverride) return this.disabledSkillIdsOverride
    if (typeof this.options.getDisabledSkillIds === 'function') {
      try {
        return new Set(
          this.options
            .getDisabledSkillIds()
            .map((id) => id.trim())
            .filter(Boolean)
        )
      } catch {
        return new Set()
      }
    }
    return new Set()
  }

  reload(): ButlerSkillDefinition[] {
    const builtinDir = resolveBuiltinButlerSkillsDir(this.options)
    const userDir = this.getUserSkillsDir()

    const byId = new Map<string, ButlerSkillDefinition>()
    for (const skill of loadSkillsFromDir(builtinDir, 'builtin')) {
      byId.set(skill.id, skill)
    }
    for (const skill of loadSkillsFromDir(userDir, 'user')) {
      byId.set(skill.id, skill)
    }

    this.cachedSkills = [...byId.values()]
    return this.listSkills()
  }

  listSkills(): ButlerSkillDefinition[] {
    if (!this.cachedSkills) {
      this.reload()
    }
    const disabled = this.getDisabledSet()
    return (this.cachedSkills ?? []).map((skill) => ({
      ...skill,
      enabled: !disabled.has(skill.id)
    }))
  }

  getSkill(id: string): ButlerSkillDefinition | null {
    return this.listSkills().find((s) => s.id === id) ?? null
  }

  /**
   * Stage 1: Recall top-K skills using trigger hits + title/description token overlap.
   * Disabled skills are strictly excluded.
   */
  matchSkills(
    prompt: string,
    options: { topK?: number; threshold?: number } = {}
  ): ButlerSkillMatch[] {
    const text = prompt.trim().toLowerCase()
    if (!text) return []

    const topK = options.topK ?? DEFAULT_TOP_K
    const threshold = options.threshold ?? DEFAULT_MATCH_THRESHOLD
    const promptTokens = new Set(tokenize(text))
    const matches: ButlerSkillMatch[] = []

    for (const skill of this.listSkills()) {
      if (!skill.enabled) continue
      let score = 0
      const matchedTriggers: string[] = []

      for (const trigger of skill.triggers) {
        const needle = trigger.trim().toLowerCase()
        if (!needle) continue
        if (text.includes(needle)) {
          matchedTriggers.push(trigger)
          // Longer, more specific triggers carry higher weight
          score += needle.length >= 4 ? 0.55 : 0.4
        }
      }

      const metaTokens = tokenize(`${skill.title} ${skill.description}`)
      if (metaTokens.length > 0 && promptTokens.size > 0) {
        let overlap = 0
        for (const tok of metaTokens) {
          if (promptTokens.has(tok)) overlap += 1
        }
        if (overlap > 0) {
          score += Math.min(0.45, (overlap / Math.min(metaTokens.length, 8)) * 0.45)
        }
      }

      const rounded = Math.round(Math.min(1, score) * 100) / 100
      if (rounded >= threshold) {
        matches.push({ skill, score: rounded, matchedTriggers })
      }
    }

    matches.sort((a, b) => b.score - a.score)
    return matches.slice(0, topK)
  }

  /**
   * Stage 2: Assemble a focused System Prompt containing ONLY the matched skills' SOP
   * steps and their host-whitelisted `allowedTools` schemas.
   */
  buildSkillExecutionPrompt(matched: ButlerSkillMatch[]): {
    systemPrompt: string
    allowedTools: string[]
  } {
    if (matched.length === 0) {
      return {
        systemPrompt: SYSTEM_BUTLER_PROMPT,
        allowedTools: []
      }
    }

    const allowedTools: string[] = []
    for (const item of matched) {
      for (const tool of item.skill.allowedTools) {
        if (!allowedTools.includes(tool) && BUTLER_TOOL_SCHEMAS[tool]) {
          allowedTools.push(tool)
        }
      }
    }

    const toolLines = allowedTools.map((toolName) => {
      const schema = BUTLER_TOOL_SCHEMAS[toolName]
      const riskTag = schema.readOnly ? '只读' : '写操作·需用户确认'
      return [
        `- \`${schema.name}\`（${schema.label}，${riskTag}）：${schema.description}`,
        `  参数: ${schema.argsHint}`,
        `  示例: ${schema.example}`
      ].join('\n')
    })

    const skillSections = matched.map(
      (m) => `## Skill: ${m.skill.title} (${m.skill.id})\n${m.skill.steps}`
    )

    const systemPrompt = [
      SYSTEM_BUTLER_PROMPT,
      '你是 Ola 桌面端内置本地助理「小欧」。当前已为你加载与用户请求最相关的 Skill 和受限工具集。',
      '规则：',
      '1. 若需要调用工具，仅允许从下方「可用工具」中选择，并严格输出单个 `<tool_call>{"name":"工具名","arguments":{...}}</tool_call>` 标记。',
      '2. 严禁编造或调用下方列表之外的工具名。',
      '3. 若无需调用工具，请直接用简洁简体中文回答用户。',
      '',
      '### 可用工具',
      toolLines.length > 0 ? toolLines.join('\n') : '（无可用工具，请直接回答）',
      '',
      ...skillSections
    ].join('\n')

    return { systemPrompt, allowedTools }
  }
}

let singletonRegistry: ButlerSkillRegistry | null = null

export function getButlerSkillRegistry(): ButlerSkillRegistry {
  if (!singletonRegistry) {
    singletonRegistry = new ButlerSkillRegistry()
  }
  return singletonRegistry
}
