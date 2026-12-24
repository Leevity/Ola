export type EntryRoutingMode = 'separate' | 'merge_main'

export interface ChannelEntryRoutingRule {
  pluginId: string
  /** Default is always false ('separate'). */
  mergeIntoMainSession: boolean
  /** Group chats stay separate by default even if DM merging is enabled. */
  allowGroupMerge?: boolean
  /** Optional explicit main session ID; if omitted, uses workspace/account default main session. */
  mainSessionId?: string | null
}

export interface EntryRoutingConfig {
  defaultMainSessionId: string | null
  rules: Record<string, ChannelEntryRoutingRule>
}

export interface EntryRoutingInput {
  pluginId: string
  chatId: string
  chatType?: string | null
  workspaceId: string
}

export interface EntryRoutingDecision {
  mode: EntryRoutingMode
  targetSessionId: string | null
  reason: string
}

export const DEFAULT_ENTRY_ROUTING_CONFIG: EntryRoutingConfig = {
  defaultMainSessionId: null,
  rules: {}
}

export function isGroupChatType(chatType?: string | null): boolean {
  if (!chatType) return false
  const normalized = chatType.trim().toLowerCase()
  return normalized === 'group' || normalized === 'supergroup' || normalized === 'channel'
}

export function resolveEntrySessionTarget(
  config: EntryRoutingConfig,
  input: EntryRoutingInput
): EntryRoutingDecision {
  const rule = config.rules[input.pluginId]
  if (!rule || !rule.mergeIntoMainSession) {
    return {
      mode: 'separate',
      targetSessionId: null,
      reason: 'Channel main-session merge is disabled (default)'
    }
  }

  if (isGroupChatType(input.chatType) && !rule.allowGroupMerge) {
    return {
      mode: 'separate',
      targetSessionId: null,
      reason: 'Group chats stay in separate sessions unless explicitly opted in'
    }
  }

  const targetSessionId = rule.mainSessionId?.trim() || config.defaultMainSessionId?.trim() || null
  if (!targetSessionId) {
    return {
      mode: 'separate',
      targetSessionId: null,
      reason: 'No unified main session configured; falling back to per-chat session'
    }
  }

  return {
    mode: 'merge_main',
    targetSessionId,
    reason: `Merged into unified main session ${targetSessionId}`
  }
}
