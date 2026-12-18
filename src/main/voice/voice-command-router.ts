import type { VoiceFastCommand, VoiceSessionTarget } from '../../shared/voice'

const MAX_CJK_OR_MIXED_CHARS = 12
const MAX_ASCII_WORDS = 4

const PUNCTUATION_RE = /[.,!?;:'"`~@#$%^&*()_+\-=[\]{}|\\/<>。，！？、；：“”‘’（）【】《》·—…]/g
const ASCII_ONLY_RE = /^[ -~]+$/

const FAST_COMMAND_PHRASES: Record<VoiceFastCommand, readonly string[]> = {
  stop: [
    '停止',
    '停下',
    '停',
    '别动了',
    '别动',
    '取消任务',
    '中止',
    'stop',
    'abort',
    'cancel',
    'halt'
  ],
  pause: ['暂停', '等一下', '等会', '先停一下', '让我来', 'pause', 'wait', 'hold on'],
  resume: ['继续', '继续执行', '接着做', '恢复', 'resume', 'continue', 'go ahead'],
  'focus-main': [
    '回到ola',
    '打开ola',
    '回到主界面',
    '回主界面',
    '看聊天',
    'show ola',
    'back to ola',
    'open ola'
  ]
}

const PHRASE_TO_COMMAND = new Map<string, VoiceFastCommand>()
for (const [command, phrases] of Object.entries(FAST_COMMAND_PHRASES) as Array<
  [VoiceFastCommand, readonly string[]]
>) {
  for (const phrase of phrases) {
    PHRASE_TO_COMMAND.set(phrase, command)
  }
}

export function normalizeVoiceCommandText(text: string): string {
  return text.toLowerCase().replace(PUNCTUATION_RE, ' ').replace(/\s+/g, ' ').trim()
}

export function matchVoiceFastCommand(
  text: string,
  target: VoiceSessionTarget
): VoiceFastCommand | null {
  if (target !== 'desktop-steer') return null
  if (typeof text !== 'string' || !text.trim()) return null

  const normalized = normalizeVoiceCommandText(text)
  if (!normalized) return null

  if (ASCII_ONLY_RE.test(normalized)) {
    const words = normalized.split(' ').filter(Boolean)
    if (words.length > MAX_ASCII_WORDS) return null
    return PHRASE_TO_COMMAND.get(normalized) ?? null
  }

  const compact = normalized.replace(/\s+/g, '')
  if (compact.length > MAX_CJK_OR_MIXED_CHARS) return null

  return PHRASE_TO_COMMAND.get(normalized) ?? PHRASE_TO_COMMAND.get(compact) ?? null
}
