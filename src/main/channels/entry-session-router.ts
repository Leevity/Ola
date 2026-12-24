import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  DEFAULT_ENTRY_ROUTING_CONFIG,
  resolveEntrySessionTarget,
  type ChannelEntryRoutingRule,
  type EntryRoutingConfig,
  type EntryRoutingDecision,
  type EntryRoutingInput
} from '../../shared/assistant/entry-routing'

export class EntrySessionRouter {
  private readonly filePath: string
  private cached: EntryRoutingConfig | null = null

  constructor(filePath?: string) {
    this.filePath = filePath ?? path.join(os.homedir(), '.ola', 'entry-routing.json')
  }

  getConfig(): EntryRoutingConfig {
    if (this.cached) return this.cached
    try {
      if (!fs.existsSync(this.filePath)) {
        this.cached = { ...DEFAULT_ENTRY_ROUTING_CONFIG, rules: {} }
        return this.cached
      }
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'))
      this.cached = {
        defaultMainSessionId:
          typeof parsed?.defaultMainSessionId === 'string' && parsed.defaultMainSessionId.trim()
            ? parsed.defaultMainSessionId.trim()
            : null,
        rules:
          parsed?.rules && typeof parsed.rules === 'object' && !Array.isArray(parsed.rules)
            ? (parsed.rules as Record<string, ChannelEntryRoutingRule>)
            : {}
      }
      return this.cached
    } catch {
      this.cached = { ...DEFAULT_ENTRY_ROUTING_CONFIG, rules: {} }
      return this.cached
    }
  }

  setDefaultMainSessionId(sessionId: string | null): EntryRoutingConfig {
    const config = this.getConfig()
    const next: EntryRoutingConfig = {
      ...config,
      defaultMainSessionId: sessionId?.trim() || null
    }
    this.persist(next)
    return next
  }

  setChannelRule(rule: ChannelEntryRoutingRule): EntryRoutingConfig {
    const config = this.getConfig()
    const next: EntryRoutingConfig = {
      ...config,
      rules: {
        ...config.rules,
        [rule.pluginId]: {
          pluginId: rule.pluginId,
          mergeIntoMainSession: Boolean(rule.mergeIntoMainSession),
          allowGroupMerge: Boolean(rule.allowGroupMerge),
          mainSessionId: rule.mainSessionId?.trim() || null
        }
      }
    }
    this.persist(next)
    return next
  }

  resolve(input: EntryRoutingInput): EntryRoutingDecision {
    return resolveEntrySessionTarget(this.getConfig(), input)
  }

  private persist(config: EntryRoutingConfig): void {
    this.cached = config
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
    fs.writeFileSync(this.filePath, `${JSON.stringify(config, null, 2)}\n`, 'utf8')
  }
}

let activeEntrySessionRouter: EntrySessionRouter | null = null

export function setEntrySessionRouter(router: EntrySessionRouter | null): void {
  activeEntrySessionRouter = router
}

export function getEntrySessionRouter(): EntrySessionRouter | null {
  return activeEntrySessionRouter
}
