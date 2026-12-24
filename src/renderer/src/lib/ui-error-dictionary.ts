export type UiErrorCategory =
  | 'unconfigured'
  | 'auth'
  | 'not_found'
  | 'rate_limit'
  | 'html_response'
  | 'timeout'
  | 'network'
  | 'cancelled'
  | 'unknown'

export type UiErrorAction = 'retry' | 'openProvider' | 'openModel'

export type UiErrorContext = 'image' | 'video' | 'agent' | 'generic'

export interface LocalizedUiError {
  category: UiErrorCategory
  title: string
  summary: string
  suggestedActions: UiErrorAction[]
  rawDetails: string
  isCancelled: boolean
}

const CONTEXT_PREFIX: Record<UiErrorContext, string> = {
  image: '图片生成失败',
  video: '视频生成失败',
  agent: '执行失败',
  generic: '操作失败'
}

const TOOL_CALL_BLOCK_RE =
  /(?:<|&lt;)\s*(?:tool_call|function_call)\s*(?:>|&gt;)[\s\S]*?(?:(?:<|&lt;)\s*\/\s*(?:tool_call|function_call)\s*(?:>|&gt;)|$)/gi
const STRAY_TOOL_CALL_TAG_RE = /(?:<|&lt;)\s*\/?\s*(?:tool_call|function_call)\s*(?:>|&gt;)/gi

/**
 * Render-only sanitizer for historical chat messages that contain raw `<tool_call>` tags.
 * Never mutates persisted database records.
 */
export function sanitizeLegacyToolCallText(text: string): string {
  if (!text) return ''
  if (!/tool_call|function_call/i.test(text)) return text
  return text
    .replace(TOOL_CALL_BLOCK_RE, '')
    .replace(STRAY_TOOL_CALL_TAG_RE, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function classifyErrorCategory(rawError: string): UiErrorCategory {
  const lower = rawError.toLowerCase()

  if (/\bcancel(?:led|ed)?\b|\babort(?:ed)?\b|已取消/.test(lower)) {
    return 'cancelled'
  }
  if (
    /not configured|provider or model is unavailable|model_unavailable|no .*provider|disabled|尚未配置|未配置/.test(
      lower
    )
  ) {
    return 'unconfigured'
  }
  if (
    /<!doctype\s+html|<html\b|text\/html|unexpected token\s*['"]?<|returned html/.test(lower)
  ) {
    return 'html_response'
  }
  if (
    /\b401\b|\b403\b|unauthorized|forbidden|invalid[_ ]?api[_ ]?key|authentication|permission denied|鉴权/.test(
      lower
    )
  ) {
    return 'auth'
  }
  if (/\b404\b|not found|endpoint .*not exist|no route/.test(lower)) {
    return 'not_found'
  }
  if (/\b429\b|too many requests|rate ?limit|quota exceeded|限流/.test(lower)) {
    return 'rate_limit'
  }
  if (/\b408\b|\b504\b|timeout|timed out|etimedout|deadline exceeded|超时/.test(lower)) {
    return 'timeout'
  }
  if (
    /econnrefused|enotfound|econnreset|network|fetch failed|offline|socket|dns|tls|ssl|internet/.test(
      lower
    )
  ) {
    return 'network'
  }
  return 'unknown'
}

export function classifyAndLocalizeError(
  rawError: string | undefined | null,
  context: UiErrorContext = 'generic'
): LocalizedUiError {
  const raw = (rawError ?? '').trim()
  const prefix = CONTEXT_PREFIX[context]
  const category = classifyErrorCategory(raw)

  switch (category) {
    case 'unconfigured':
      return {
        category,
        title: `${prefix}：未配置服务商或模型`,
        summary: `${prefix}：尚未配置可用的服务商或模型，请先前往设置完成配置。`,
        suggestedActions: ['openProvider'],
        rawDetails: raw,
        isCancelled: false
      }
    case 'auth':
      return {
        category,
        title: `${prefix}：鉴权失败`,
        summary: `${prefix}：服务商拒绝了请求，请检查 API Key 或授权状态后重试。`,
        suggestedActions: ['openProvider', 'retry'],
        rawDetails: raw,
        isCancelled: false
      }
    case 'not_found':
      return {
        category,
        title: `${prefix}：接口地址不正确`,
        summary: `${prefix}：服务商接口地址不存在（404），请检查地址配置（含是否需要 /v1）。`,
        suggestedActions: ['openProvider'],
        rawDetails: raw,
        isCancelled: false
      }
    case 'rate_limit':
      return {
        category,
        title: `${prefix}：请求过于频繁`,
        summary: `${prefix}：触发服务商限流（429），请稍后重试。`,
        suggestedActions: ['retry'],
        rawDetails: raw,
        isCancelled: false
      }
    case 'html_response':
      return {
        category,
        title: `${prefix}：服务商返回了异常页面`,
        summary: `${prefix}：服务商返回了网页内容而非接口数据，请检查服务商地址与模型设置。`,
        suggestedActions: ['openProvider'],
        rawDetails: raw,
        isCancelled: false
      }
    case 'timeout':
      return {
        category,
        title: `${prefix}：处理超时`,
        summary: `${prefix}：上游处理耗时较长或已超时，可稍后查看结果或重试。`,
        suggestedActions: ['retry'],
        rawDetails: raw,
        isCancelled: false
      }
    case 'network':
      return {
        category,
        title: `${prefix}：网络不可用`,
        summary: `${prefix}：当前无法连接到服务商，请检查网络后重试。`,
        suggestedActions: ['retry'],
        rawDetails: raw,
        isCancelled: false
      }
    case 'cancelled':
      return {
        category,
        title: '已取消生成',
        summary: '已取消当前生成任务，可随时重新发起。',
        suggestedActions: ['retry'],
        rawDetails: raw,
        isCancelled: true
      }
    default:
      return {
        category: 'unknown',
        title: prefix,
        summary: `${prefix}，请重试或展开技术详情查看原因。`,
        suggestedActions: ['retry'],
        rawDetails: raw,
        isCancelled: false
      }
  }
}
