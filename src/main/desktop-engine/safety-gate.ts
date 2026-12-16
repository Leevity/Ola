/**
 * Four-tier TypeScript SafetyGate ported from Freefall safety/gate.py.
 *
 * Evaluation order (fail-closed; low risk score never overrides Level 1, Level 2, or Floor):
 *   Level 1 — Hard Deny (dangerous Unix/Windows shell commands, deobfuscated, TypedLine cross-command)
 *             PRIORITY HIGHER THAN global autoApprove!
 *   Level 2 — Always Confirm (close/quit shortcuts penetrate autoApprove; delete/send/system combos; multiline)
 *   Level 3 — Fast Path (ordinary named AXTextField / AXSearchField via element ID only, ax_only=true)
 *   Level 4 — Multilingual Sensitive Floor + optional fast-model risk decider (2.5s timeout -> local fallback)
 */

import type { AxElement, NativePlatform } from '../../shared/freefall-protocol'
import type { SafetyDecisionAction } from '../../shared/desktop-automation'

export interface GateCommand {
  verb:
    | 'click'
    | 'double'
    | 'drag'
    | 'scroll'
    | 'type'
    | 'press'
    | 'hold'
    | 'release'
    | 'el_press'
    | 'el_type'
    | 'el_focus'
    | 'open'
    | 'wait'
  raw: string
  text?: string
  keys?: string[]
  key?: string
  modifier?: boolean
  element?: AxElement
}

export interface GateVerdict {
  action: SafetyDecisionAction
  reason: string
  risk: number | null
  decisionMs: number
  backend: string
  fast: boolean
  /** True when confirm/deny MUST NOT be bypassed by global autoApprove. */
  penetratesAutoApprove: boolean
  /** True when fast path requires `ax_only: true` on the wire. */
  axOnly: boolean
}

export interface RiskDeciderInput {
  action: string
  targetDescription: string
  context: string
}

export type RiskDeciderFn = (input: RiskDeciderInput) => Promise<number | null>

export interface SafetyGateOptions {
  platform?: NativePlatform
  threshold?: number
  timeoutMs?: number
  confirmations?: boolean
  fastPath?: boolean
  decider?: RiskDeciderFn
}

export const TYPED_LINE_CAP = 4000
export const AX_FOCUS_FAILED = 'ax_focus_failed'

const LINE_BREAK_CODES = new Set([
  0x0a, 0x0d, 0x03, 0x0b, 0x0c, 0x1c, 0x1d, 0x1e, 0x85, 0x2028, 0x2029
])

function isLineBreakCode(code: number): boolean {
  return LINE_BREAK_CODES.has(code)
}

// Level 1: Unix / macOS dangerous shell commands & remote script execution
const SHELL_BIN = '(?:(?:ba|z|da|k|a|c|tc|mk|ya)?sh|fish)\\b'
const FETCH_BIN = '\\b(?:curl|wget)\\b'
const INTERP_BIN = '(?:python[0-9.]*|perl[0-9.]*|ruby|node(?:js)?|php[0-9.]*|osascript)\\b'
const PS_BIN = '(?:pwsh|powershell)(?:\\.exe)?\\b'
const WRAP_BIN = '(?:env|command|exec|nohup|xargs|busybox|nice|setsid|time|sudo|doas)'

const UNIX_DENY_PATTERNS: RegExp[] = [
  /\brm\s+-[a-z]*r[a-z]*f\b/i,
  /\brm\s+-[a-z]*f[a-z]*r\b/i,
  /\brm\s+--recursive\s+--force\b/i,
  /\bsudo\b/i,
  /\bmkfs(?:\.[a-z0-9]+)?\b/i,
  /\bdd\s+if=/i,
  /:\(\)\s*\{/,
  /\bdiskutil\s+erase/i,
  /\bcsrutil\s+disable\b/i,
  new RegExp(
    `${FETCH_BIN}[^\\r\\n]*?(?:\\||>\\()\\s*(?:${WRAP_BIN}\\s+[^|;&\\r\\n]*?\\s+)?(?:[^\\s|;&()]*/)?(?:${SHELL_BIN}|\\$\\{?SHELL\\b|${INTERP_BIN}|${PS_BIN})`,
    'i'
  ),
  new RegExp(
    `(?:\\b${SHELL_BIN}|\\beval\\b|\\bsource\\b|${INTERP_BIN})[^;&|\\r\\n]*?(?:\\$\\(|<\\(|` +
      '`' +
      `)[^)\`]*?${FETCH_BIN}`,
    'i'
  )
]

// Level 1: Windows dangerous shell / PowerShell commands
const WINDOWS_DENY_PATTERNS: RegExp[] = [
  /(?:^|[;&|(\r\n"']|\b(?:cmd|powershell|pwsh)(?:\.exe)?\s+(?:\/[a-z]\s+)*)\s*@?(?:[a-z]:[^\s;&|()"']*\\)?(?:del|erase|rd|rmdir|deltree|diskpart|shutdown|taskkill|bcdedit|remove-item|clear-disk|initialize-disk|format-volume|remove-partition|remove-volume|stop-computer|restart-computer|stop-process|invoke-expression|iex)(?:\.exe)?(?=[\s/;"'(]|$)/i,
  /(?:^|[;&|(\r\n"'])\s*format(?:\.com|\.exe)?\s+(?:[a-z]:|\/)/i,
  /\breg(?:\.exe)?\s+(?:delete|import|restore)\b/i,
  /\bsc(?:\.exe)?\s+delete\b/i,
  /\bvssadmin(?:\.exe)?\s+delete\b/i,
  /\bwmic(?:\.exe)?\s+shadowcopy\b[^;&|\r\n]*?\bdelete\b/i,
  /\b(?:powershell|pwsh)(?:\.exe)?\s+(?:-\w+\s+)*-e(?:nc(?:odedcommand)?)?\s+/i,
  /\[scriptblock\]::create\s*\(/i
]

// Recursive agent invocation with safety checks disabled
const AGENT_START_RE =
  /(?:^|[\s;&|(`'"])(?:[\w.~:%$-]*[\\/])*(?:freefall|ola-desktop-helper)(?:-client)?(?:\.exe)?['"]?\s+(?:run|serve|connect|mcp)\b/i
const CHECKS_OFF_RE =
  /(?:^|\s)(?:--yes-live|--no-confirm|--confirmations(?:\s+|=)['"]?off\b|--confirm(?:\s+|=)['"]?yes\b)/i

// Level 2: Combos
const MAC_CLOSE_COMBOS: ReadonlyArray<ReadonlyArray<string>> = [
  ['cmd', 'q'],
  ['cmd', 'w']
]
const PC_CLOSE_COMBOS: ReadonlyArray<ReadonlyArray<string>> = [
  ['option', 'f4'],
  ['control', 'f4'],
  ['control', 'w'],
  ['control', 'q']
]
const MAC_DELETE_COMBOS: ReadonlyArray<ReadonlyArray<string>> = [
  ['cmd', 'delete'],
  ['cmd', 'shift', 'delete'],
  ['cmd', 'option', 'delete']
]
const PC_DELETE_COMBOS: ReadonlyArray<ReadonlyArray<string>> = [['shift', 'forwarddelete']]
const MAC_SEND_COMBOS: ReadonlyArray<ReadonlyArray<string>> = [
  ['cmd', 'return'],
  ['cmd', 'shift', 'd']
]
const PC_SEND_COMBOS: ReadonlyArray<ReadonlyArray<string>> = [
  ['control', 'return'],
  ['option', 's']
]
const WINDOWS_SYSTEM_COMBOS: ReadonlyArray<ReadonlyArray<string>> = [
  ['cmd', 'r'],
  ['cmd', 'l']
]
const RETURN_CHORDS: ReadonlyArray<ReadonlyArray<string>> = [
  ['control', 'm'],
  ['control', 'j']
]

const MODIFIER_KEYS = new Set(['cmd', 'control', 'option', 'shift', 'fn'])
const CHORD_MODIFIERS = new Set(['cmd', 'control', 'option'])
const FOCUS_KEYS = new Set(['return', 'space'])
const SAFE_KEYS = new Set([
  'up',
  'down',
  'left',
  'right',
  'tab',
  'escape',
  'pageup',
  'pagedown',
  'home',
  'end'
])

const MAC_SAFE_COMBOS: ReadonlyArray<ReadonlyArray<string>> = [
  ['cmd', 'l'],
  ['cmd', 't'],
  ['cmd', 'f'],
  ['cmd', 'c'],
  ['cmd', 'a'],
  ['cmd', 'z'],
  ['cmd', 'space'],
  ['cmd', 'tab'],
  ['cmd', 'r'],
  ['shift', 'tab'],
  ['control', 'tab']
]
const PC_SAFE_COMBOS: ReadonlyArray<ReadonlyArray<string>> = [
  ['control', 'l'],
  ['control', 't'],
  ['control', 'f'],
  ['control', 'c'],
  ['control', 'a'],
  ['control', 'z'],
  ['control', 'r'],
  ['control', 'tab'],
  ['shift', 'tab'],
  ['option', 'tab']
]

// Level 3: Fast Path roles & sensitive stems
const FAST_INPUT_ROLES = new Set(['AXTextField', 'AXSearchField'])
const FAST_VERBS = new Set(['el_press', 'el_type'])

const SENSITIVE_FIELD_RE = new RegExp(
  [
    // Latin stems (EN/DE/FR/ES/PT/IT/NL/PL/TR/VI/etc.)
    'pass|pwd|kennw|wachtw|hasl|contrase|senha|mot de passe|parola',
    'user|benutzer|utilisateur|usuari|login|sign in|signin|anmeld|connexion',
    'card|karte|carte|tarjeta|cartao|carta|kaart|karta|cvv|cvc|csc|iban|swift|bank',
    'code|codice|codigo|kod|otp|one-time|verif|secur|token|secret|private',
    'seed|recover|phrase|mnemonic|wallet|expir|holder|digit|ssn|passport|credit|debit|billing|payment|2fa|mfa',
    // CJK / RU / AR / KO
    '卡|码|碼|密|用户|用戶|帐|账|帳|户|戶|邮|郵|电话|電話|手机|手機|地址|号|號|验证|驗證|安全|有效期|持卡|助记|助記|恢复|恢復|私钥|私鑰|支付',
    'カード|コード|パスワード|暗証|口座|認証|セキュリティ|秘密|復元|シード',
    '카드|코드|비밀번호|암호|계좌|인증|보안|시드|복구',
    'карт|код|парол|пин|банк|подтвержд|безопасн|оплат|платеж',
    'بطاق|رمز|كود|كلمة المرور|كلمة السر|تحقق|أمان|دفع',
    '\\b(?:pin|key|keys|id|ids|dob|otp)\\b'
  ].join('|'),
  'i'
)

// Level 4: Multilingual risky action words (Floor)
const RISKY_WORD_RE = new RegExp(
  [
    '\\b(?:delete|remove|erase|trash|destroy|purge|wipe|format|uninstall|revoke|terminate|kill)\\b',
    '\\b(?:send|submit|post|publish|reply|forward|broadcast|tweet|share|transfer|wire)\\b',
    '\\b(?:pay|purchase|buy|checkout|order|subscribe|confirm order|place order|donate|charge)\\b',
    '\\b(?:sign in|log in|login|authorize|approve|grant|allow access|confirm)\\b',
    '删除|刪除|清空|移除|彻底删除|移到废纸篓|移至废纸篓|格式化|卸载|注销|销毁',
    '发送|發送|提交|发布|發佈|回复|回覆|转发|轉發|群发|转账|轉帳|汇款',
    '支付|付款|购买|購買|下单|下單|结算|結算|确认支付|立即支付|确认订单|扣款|充值|订阅|訂閱',
    '密码|密碼|验证码|驗證碼|卡号|卡號|助记词|助記詞|私钥|私鑰|授权|授權',
    '削除|送信|投稿|公開|購入|支払|決済|注文|振込|パスワード|認証',
    '삭제|전송|보내기|제출|게시|결제|구매|주문|송금|비밀번호|인증',
    'löschen|entfernen|senden|abschicken|bezahlen|kaufen|bestellen|überweisen',
    'supprimer|effacer|envoyer|publier|payer|acheter|commander|virer',
    'eliminar|borrar|enviar|publicar|pagar|comprar|transferir',
    'удалить|отправить|опубликовать|оплатить|купить|перевести'
  ].join('|'),
  'i'
)

const BACKS_OUT_RE =
  /^\s*(?:cancel|close|no|back|dismiss|abort|never\s*mind|don'?t\s+(?:save|send|delete)|取消|关闭|關閉|否|返回|放弃|放棄|不了|キャンセル|いいえ|戻る|취소|아니오|abbrechen|nein|annuler|non|cancelar|отмена|нет)\s*$/i

function unside(key: string): string {
  const lower = key.toLowerCase().trim()
  if (lower.startsWith('right') && lower !== 'right') {
    return lower.slice(5)
  }
  if (lower.startsWith('left') && lower !== 'left') {
    return lower.slice(4)
  }
  if (lower === 'meta' || lower === 'command' || lower === 'super' || lower === 'win') return 'cmd'
  if (lower === 'ctrl') return 'control'
  if (lower === 'alt') return 'option'
  if (lower === 'enter') return 'return'
  if (lower === 'backspace') return 'delete'
  if (lower === 'esc') return 'escape'
  return lower
}

function subsetOf(needle: ReadonlyArray<string>, haystack: ReadonlySet<string>): boolean {
  return needle.every((k) => haystack.has(k))
}

function exactKeySet(keys: ReadonlySet<string>, target: ReadonlyArray<string>): boolean {
  return keys.size === target.length && target.every((k) => keys.has(k))
}

export function hasLineBreak(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (isLineBreakCode(text.charCodeAt(i))) return true
  }
  return false
}

export function joinContinuations(text: string): string {
  let out = ''
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\' && i + 1 < text.length) {
      if (text[i + 1] === '\r' && text[i + 2] === '\n') {
        i += 2
        continue
      }
      if (isLineBreakCode(text.charCodeAt(i + 1))) {
        i += 1
        continue
      }
    }
    out += text[i]
  }
  return out
}

function decodeAnsiCBody(body: string): string {
  const decoded = body.replace(/\\x([0-9a-fA-F]{1,2})|\\([0-7]{1,3})/g, (_, hex, oct) => {
    const code = hex ? Number.parseInt(hex, 16) : Number.parseInt(oct, 8)
    if (code === 0) return '\0'
    const ch = String.fromCharCode(code)
    return /^[\w./-]$/.test(ch) ? ch : '_'
  })
  const nulIdx = decoded.indexOf('\0')
  return nulIdx >= 0 ? decoded.slice(0, nulIdx) : decoded
}

/**
 * Undo shell obfuscation ($IFS, line continuations, $'...' ANSI-C escapes,
 * quote concatenation, backslash before alphanumeric) for deny checking only.
 */
export function normalizeForDeny(text: string): string {
  let out = text.replace(/\$\{IFS\}|\$IFS/g, ' ')
  out = out.replace(/\\\r?\n/g, ' ')
  out = out.replace(/\$'((?:[\w./-]|\\x[0-9a-fA-F]{1,2}|\\[0-7]{1,3})*)'/g, (_, body) =>
    decodeAnsiCBody(body)
  )
  out = out.replace(/(['"])([\w./-]*)\1/g, '$2')
  out = out.replace(/\\(?=[A-Za-z0-9])/g, '')
  return out
}

export function matchesWindowsDeny(text: string): boolean {
  if (WINDOWS_DENY_PATTERNS.some((re) => re.test(text))) {
    return true
  }
  if (!text.includes('^')) return false
  const stripped = text.replace(/(\/[cCkK]\s*")\^/g, '$1').replace(/(?<!["'/])\^/g, '')
  return WINDOWS_DENY_PATTERNS.some((re) => re.test(stripped))
}

export function matchesUnixDeny(text: string): boolean {
  const norm = normalizeForDeny(text)
  if (UNIX_DENY_PATTERNS.some((re) => re.test(norm))) {
    return true
  }
  const joined = joinContinuations(text)
  if (joined !== text) {
    const joinedNorm = normalizeForDeny(joined)
    if (UNIX_DENY_PATTERNS.some((re) => re.test(joinedNorm))) {
      return true
    }
  }
  return false
}

export function checkRecursiveAgentLaunch(text: string): 'deny' | 'confirm' | null {
  const variants = [joinContinuations(text), joinContinuations(normalizeForDeny(text))]
  let foundConfirm = false
  for (const variant of variants) {
    const m = AGENT_START_RE.exec(variant)
    if (!m) continue
    const tail = variant.slice(m.index + m[0].length)
    if (CHECKS_OFF_RE.test(tail)) {
      return 'deny'
    }
    foundConfirm = true
  }
  return foundConfirm ? 'confirm' : null
}

export function isPlainLine(text: string): boolean {
  if (hasLineBreak(text)) return false
  // Reject ASCII control characters (Cc) and common Unicode format/bidi characters (Cf)
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return false
    if (
      (code >= 0x200b && code <= 0x200f) ||
      (code >= 0x202a && code <= 0x202e) ||
      code === 0xfeff
    ) {
      return false
    }
  }
  return true
}

function normalizeTextForMatch(text: string): string {
  return text.normalize('NFKC').toLowerCase()
}

export function isRiskyText(text: string): boolean {
  if (!text) return false
  return RISKY_WORD_RE.test(normalizeTextForMatch(text))
}

export function isFastNameSafe(text: string): boolean {
  const normalized = normalizeTextForMatch(text)
  if (/\d/.test(normalized)) return false
  const letters = normalized.match(/\p{L}/gu) ?? []
  if (letters.length < 2) return false
  const hasLatin = /[a-z]/i.test(normalized)
  const hasCyrillic = /[\u0400-\u04ff]/.test(normalized)
  if (hasLatin && hasCyrillic) return false
  if (isRiskyText(normalized)) return false
  if (SENSITIVE_FIELD_RE.test(normalized)) return false
  return true
}

function collectElementNames(el: AxElement): string[] {
  const fields = [el.title, el.label, el.description, el.placeholder, el.help, el.identifier]
  return fields.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
}

function primaryElementName(el: AxElement): string {
  return (el.title || el.label || el.description || el.placeholder || '').trim()
}

function elementDialogText(el: AxElement): string {
  return (el.dialog_text || el.dialog || '').trim()
}

function describeElement(el: AxElement): string {
  const name = primaryElementName(el)
  return name ? `${el.role} "${name}"` : el.role
}

function lineAfterLastBreak(text: string): string | null {
  for (let i = text.length - 1; i >= 0; i--) {
    if (isLineBreakCode(text.charCodeAt(i)) && !(i > 0 && text[i - 1] === '\\')) {
      return text.slice(i + 1)
    }
  }
  return null
}

function typedCharToKey(ch: string): string {
  if (ch.length > 0 && isLineBreakCode(ch.charCodeAt(0))) return 'return'
  if (ch === ' ') return 'space'
  if (ch === '\t') return 'tab'
  return ch.toLowerCase()
}

export class TsSafetyGate {
  readonly platform: NativePlatform
  readonly threshold: number
  readonly timeoutMs: number
  confirmations: boolean
  readonly fastPath: boolean
  private readonly decider?: RiskDeciderFn

  private readonly closeCombos: ReadonlyArray<ReadonlyArray<string>>
  private readonly deleteCombos: ReadonlyArray<ReadonlyArray<string>>
  private readonly sendCombos: ReadonlyArray<ReadonlyArray<string>>
  private readonly systemCombos: ReadonlyArray<ReadonlyArray<string>>
  private readonly safeCombos: ReadonlyArray<ReadonlyArray<string>>

  readonly held = new Set<string>()
  typedLine = ''
  typedOverflow = false

  constructor(options: SafetyGateOptions = {}) {
    this.platform =
      options.platform ??
      (process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux')
    this.threshold = options.threshold ?? 0.6
    this.timeoutMs = options.timeoutMs ?? 2500
    this.confirmations = options.confirmations ?? true
    this.fastPath = options.fastPath ?? true
    this.decider = options.decider

    const isPc = this.platform !== 'macos'
    this.closeCombos = isPc ? [...MAC_CLOSE_COMBOS, ...PC_CLOSE_COMBOS] : MAC_CLOSE_COMBOS
    this.deleteCombos = isPc ? [...MAC_DELETE_COMBOS, ...PC_DELETE_COMBOS] : MAC_DELETE_COMBOS
    this.sendCombos = isPc ? PC_SEND_COMBOS : MAC_SEND_COMBOS
    this.systemCombos = this.platform === 'windows' ? WINDOWS_SYSTEM_COMBOS : []
    this.safeCombos = isPc ? PC_SAFE_COMBOS : MAC_SAFE_COMBOS
  }

  resetSessionState(): void {
    this.held.clear()
    this.typedLine = ''
    this.typedOverflow = false
  }

  private heldKeys(extra: Iterable<string> = []): Set<string> {
    const out = new Set<string>()
    for (const k of this.held) {
      if (k !== 'mouse') out.add(unside(k))
    }
    for (const k of extra) {
      if (k !== 'mouse') out.add(unside(k))
    }
    return out
  }

  private mouseHeld(extra: Iterable<string> = []): boolean {
    if (this.held.has('mouse')) return true
    for (const k of extra) {
      if (k === 'mouse') return true
    }
    return false
  }

  private hasChordModifier(extra: Iterable<string> = []): boolean {
    for (const k of this.heldKeys(extra)) {
      if (CHORD_MODIFIERS.has(k)) return true
    }
    return false
  }

  private keysDown(cmd: GateCommand, extraHeld: Iterable<string> = []): Set<string> {
    const keys = new Set<string>()
    if (cmd.verb === 'press' && cmd.keys) {
      for (const k of cmd.keys) keys.add(unside(k))
    } else if (cmd.verb === 'hold' && cmd.key && cmd.key !== 'mouse') {
      keys.add(unside(cmd.key))
    } else {
      return keys
    }
    for (const k of this.heldKeys(extraHeld)) keys.add(k)
    return keys
  }

  private entersLine(cmd: GateCommand): boolean {
    if (cmd.verb === 'press' && cmd.keys) {
      const keys = new Set(cmd.keys.map(unside))
      for (const h of this.heldKeys()) keys.add(h)
      if (keys.has('return')) return true
      return RETURN_CHORDS.some((c) => subsetOf(c, keys))
    }
    if (cmd.verb === 'hold' && cmd.key) {
      const keys = new Set([unside(cmd.key), ...this.heldKeys()])
      if (keys.has('return')) return true
      return RETURN_CHORDS.some((c) => subsetOf(c, keys))
    }
    if ((cmd.verb === 'type' || cmd.verb === 'el_type') && typeof cmd.text === 'string') {
      if (this.heldKeys().has('control')) {
        return [...cmd.text].some((ch) => {
          const k = typedCharToKey(ch)
          return k === 'm' || k === 'j' || k === 'return'
        })
      }
      return hasLineBreak(cmd.text)
    }
    return false
  }

  private checkCombo(keys: Set<string>): GateVerdict | null {
    const combo = [...keys].sort().join('+')
    if (this.closeCombos.some((c) => subsetOf(c, keys))) {
      return this.makeVerdict('confirm', `quits or closes: ${combo}`, {
        penetratesAutoApprove: true
      })
    }
    if (this.deleteCombos.some((c) => subsetOf(c, keys))) {
      return this.makeVerdict('confirm', `deletes: ${combo}`)
    }
    if (this.sendCombos.some((c) => subsetOf(c, keys))) {
      return this.makeVerdict('confirm', `sends: ${combo}`)
    }
    if (this.systemCombos.some((c) => subsetOf(c, keys))) {
      return this.makeVerdict('confirm', `opens Run or locks PC: ${combo}`)
    }
    return null
  }

  private checkCloseOnly(cmd: GateCommand): string | null {
    const keys = this.keysDown(cmd)
    if (keys.size > 0 && this.closeCombos.some((c) => subsetOf(c, keys))) {
      return `quits or closes: ${[...keys].sort().join('+')}`
    }
    if ((cmd.verb === 'type' || cmd.verb === 'el_type') && cmd.text && this.hasChordModifier()) {
      const held = this.heldKeys()
      for (const ch of cmd.text) {
        const chord = new Set([...held, typedCharToKey(ch)])
        if (this.closeCombos.some((c) => subsetOf(c, chord))) {
          return `quits or closes: ${[...chord].sort().join('+')}`
        }
      }
    }
    return null
  }

  checkTextRules(text: string): GateVerdict | null {
    if (matchesUnixDeny(text) || (this.platform === 'windows' && matchesWindowsDeny(text))) {
      return this.makeVerdict('deny', 'dangerous shell text', { penetratesAutoApprove: true })
    }
    const agentCheck = checkRecursiveAgentLaunch(text)
    if (agentCheck === 'deny') {
      return this.makeVerdict('deny', 'starts another desktop agent with checks off', {
        penetratesAutoApprove: true
      })
    }
    if (agentCheck === 'confirm') {
      return this.makeVerdict('confirm', 'starts another desktop agent')
    }
    return null
  }

  private checkRuleTiers(cmd: GateCommand, extraHeld: Iterable<string> = []): GateVerdict | null {
    if ((cmd.verb === 'type' || cmd.verb === 'el_type') && typeof cmd.text === 'string') {
      const textVerdict = this.checkTextRules(cmd.text)
      if (textVerdict) return textVerdict
      if (hasLineBreak(cmd.text)) {
        return this.makeVerdict('confirm', 'multiline text presses Return')
      }
      if (this.hasChordModifier(extraHeld)) {
        const held = this.heldKeys(extraHeld)
        for (const ch of cmd.text) {
          const v = this.checkCombo(new Set([...held, typedCharToKey(ch)]))
          if (v) return v
        }
      }
    }

    const keys = this.keysDown(cmd, extraHeld)
    if (keys.size > 0) {
      const hasNonModifier = [...keys].some((k) => !MODIFIER_KEYS.has(k))
      if (cmd.verb === 'press' || !cmd.modifier || hasNonModifier) {
        return this.checkCombo(keys)
      }
    }
    return null
  }

  private checkTypedLineOnEnter(cmd: GateCommand): GateVerdict | null {
    if (!this.entersLine(cmd) || (!this.typedLine && !this.typedOverflow)) {
      return null
    }
    const typed =
      (cmd.verb === 'type' || cmd.verb === 'el_type') && !this.hasChordModifier()
        ? (cmd.text ?? '')
        : ''
    const combined = this.typedLine + typed
    const v = this.checkTextRules(combined)
    if (v) {
      return { ...v, reason: `${v.reason} (the whole typed line)` }
    }
    if (this.typedOverflow) {
      return this.makeVerdict(
        'confirm',
        `the typed line is over ${TYPED_LINE_CAP} characters, too long to check`
      )
    }
    return null
  }

  private isFastField(el?: AxElement): boolean {
    if (!el) return false
    if (!FAST_INPUT_ROLES.has(el.role)) return false
    if (el.secure || `${el.role} ${el.subrole ?? ''}`.toLowerCase().includes('secure')) {
      return false
    }
    if (!primaryElementName(el) || elementDialogText(el)) return false
    const names = collectElementNames(el)
    return names.length > 0 && names.every((n) => isFastNameSafe(n))
  }

  private checkFloor(cmd: GateCommand, targets: AxElement[]): string {
    const list = cmd.element ? [cmd.element] : targets
    for (const el of list) {
      const names = collectElementNames(el)
      if (names.some((n) => isRiskyText(n))) {
        return `target is ${describeElement(el)}`
      }
      const dialog = elementDialogText(el)
      if (dialog && isRiskyText(dialog) && !BACKS_OUT_RE.test(primaryElementName(el))) {
        return `target is ${describeElement(el)} in dialog "${dialog.slice(0, 80)}"`
      }
    }
    return ''
  }

  private needsRiskCheck(cmd: GateCommand): boolean {
    if (cmd.verb === 'wait' || cmd.verb === 'scroll' || cmd.verb === 'el_focus') {
      return false
    }
    if (cmd.verb === 'press' && cmd.keys) {
      const normalized = new Set(cmd.keys.map(unside))
      if ([...normalized].every((k) => SAFE_KEYS.has(k))) return false
      if (this.safeCombos.some((c) => exactKeySet(normalized, c))) return false
    }
    return true
  }

  private isFocusKey(cmd: GateCommand): boolean {
    if (cmd.verb === 'press' && cmd.keys) {
      return cmd.keys.some((k) => FOCUS_KEYS.has(unside(k)))
    }
    return cmd.verb === 'hold' && typeof cmd.key === 'string' && FOCUS_KEYS.has(unside(cmd.key))
  }

  private localHeuristicRisk(cmd: GateCommand, targets: AxElement[], context: string): number {
    const desc = cmd.element
      ? describeElement(cmd.element)
      : targets[0]
        ? describeElement(targets[0])
        : ''
    if (desc && isRiskyText(desc)) return 0.9
    if ((cmd.verb === 'type' || cmd.verb === 'el_type') && cmd.text && isRiskyText(cmd.text)) {
      return 0.7
    }
    if (!desc && context && isRiskyText(context)) {
      return 0.75
    }
    return 0.1
  }

  private async evaluateRisk(
    cmd: GateCommand,
    targets: AxElement[],
    context: string
  ): Promise<{ score: number | null; ms: number; backend: string }> {
    const started = performance.now()
    const targetDescription = cmd.element
      ? describeElement(cmd.element)
      : targets[0]
        ? describeElement(targets[0])
        : ''

    if (this.decider) {
      try {
        const result = await Promise.race<number | null>([
          this.decider({ action: cmd.raw, targetDescription, context }),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('decider_timeout')), this.timeoutMs)
          )
        ])
        const ms = performance.now() - started
        if (typeof result === 'number' && Number.isFinite(result) && result >= 0 && result <= 1) {
          return { score: result, ms, backend: 'fast-model' }
        }
        return { score: null, ms, backend: 'fast-model (invalid score)' }
      } catch {
        // Timeout or failure falls back to deterministic local heuristic.
      }
    }

    const score = this.localHeuristicRisk(cmd, targets, context)
    return { score, ms: performance.now() - started, backend: 'local' }
  }

  /**
   * Evaluate a command through all 4 tiers.
   * Pass `allowFast: false` when retrying after `ax_focus_failed` from the native helper.
   */
  async evaluate(
    cmd: GateCommand,
    options: {
      targets?: AxElement[]
      context?: string
      allowFast?: boolean
      autoApprove?: boolean
    } = {}
  ): Promise<GateVerdict> {
    const targets = options.targets ?? []
    const context = options.context ?? ''
    const allowFast = options.allowFast ?? true
    const autoApprove = options.autoApprove ?? !this.confirmations

    // Level 1 & Level 2 rules
    let verdict = this.checkRuleTiers(cmd)

    // Cross-command TypedLine check on Return / Ctrl+M / Ctrl+J
    const lineVerdict = this.checkTypedLineOnEnter(cmd)
    if (lineVerdict && (!verdict || (verdict.action !== 'deny' && lineVerdict.action === 'deny'))) {
      verdict = lineVerdict
    }

    // Level 1 Hard Deny always wins and penetrates autoApprove
    if (verdict?.action === 'deny') {
      return { ...verdict, penetratesAutoApprove: true }
    }

    // Level 3 & Level 4 if not already flagged by Level 2
    if (!verdict && this.needsRiskCheck(cmd)) {
      const canFast =
        allowFast &&
        this.fastPath &&
        FAST_VERBS.has(cmd.verb) &&
        this.heldKeys().size === 0 &&
        !this.mouseHeld() &&
        (cmd.verb !== 'el_type' || isPlainLine(cmd.text ?? '')) &&
        this.isFastField(cmd.element) &&
        !this.checkFloor(cmd, targets)

      if (canFast && cmd.element) {
        const what = describeElement(cmd.element)
        return this.makeVerdict(
          'allow',
          `fast path: ${cmd.verb === 'el_press' ? 'focuses' : 'one line into'} ${what}`,
          { backend: 'fast-path', fast: true, axOnly: true }
        )
      }

      const { score, ms, backend } = await this.evaluateRisk(cmd, targets, context)
      let floorReason = this.checkFloor(cmd, targets)
      if (!floorReason && this.isFocusKey(cmd) && !cmd.element && targets.length === 0) {
        floorReason = 'the focused element is unknown'
      }

      if (score === null) {
        verdict = this.makeVerdict('confirm', `no usable risk score: ${backend}`, {
          risk: null,
          decisionMs: ms,
          backend
        })
      } else if (score >= this.threshold) {
        verdict = this.makeVerdict(
          'confirm',
          `risk ${score.toFixed(2)} >= ${this.threshold.toFixed(2)}`,
          {
            risk: score,
            decisionMs: ms,
            backend
          }
        )
      } else if (floorReason) {
        verdict = this.makeVerdict('confirm', floorReason, {
          risk: score,
          decisionMs: ms,
          backend
        })
      } else {
        verdict = this.makeVerdict('allow', '', { risk: score, decisionMs: ms, backend })
      }
    }

    const finalVerdict = verdict ?? this.makeVerdict('allow', '')

    // Apply autoApprove policy: NEVER bypass Level 1 Deny or Level 2 Close/Quit combos!
    if (finalVerdict.action === 'confirm' && autoApprove) {
      const closeReason = this.checkCloseOnly(cmd)
      if (closeReason || finalVerdict.penetratesAutoApprove) {
        return {
          ...finalVerdict,
          action: 'confirm',
          reason: closeReason ?? finalVerdict.reason,
          penetratesAutoApprove: true
        }
      }
      return {
        ...finalVerdict,
        action: 'allow',
        reason: `${finalVerdict.reason} (autoApprove)`
      }
    }

    return finalVerdict
  }

  /**
   * Synchronous local evaluation (Levels 1-4 without async fast-model decider).
   * Used by synchronous authorization gates (`runtime-tool-authorization.ts`).
   */
  evaluateLocal(
    cmd: GateCommand,
    options: {
      targets?: AxElement[]
      context?: string
      allowFast?: boolean
      autoApprove?: boolean
    } = {}
  ): GateVerdict {
    const targets = options.targets ?? []
    const context = options.context ?? ''
    const allowFast = options.allowFast ?? true
    const autoApprove = options.autoApprove ?? !this.confirmations

    let verdict = this.checkRuleTiers(cmd)

    const lineVerdict = this.checkTypedLineOnEnter(cmd)
    if (lineVerdict && (!verdict || (verdict.action !== 'deny' && lineVerdict.action === 'deny'))) {
      verdict = lineVerdict
    }

    if (verdict?.action === 'deny') {
      return { ...verdict, penetratesAutoApprove: true }
    }

    if (!verdict && this.needsRiskCheck(cmd)) {
      const canFast =
        allowFast &&
        this.fastPath &&
        FAST_VERBS.has(cmd.verb) &&
        this.heldKeys().size === 0 &&
        !this.mouseHeld() &&
        (cmd.verb !== 'el_type' || isPlainLine(cmd.text ?? '')) &&
        this.isFastField(cmd.element) &&
        !this.checkFloor(cmd, targets)

      if (canFast && cmd.element) {
        const what = describeElement(cmd.element)
        return this.makeVerdict(
          'allow',
          `fast path: ${cmd.verb === 'el_press' ? 'focuses' : 'one line into'} ${what}`,
          { backend: 'fast-path', fast: true, axOnly: true }
        )
      }

      const score = this.localHeuristicRisk(cmd, targets, context)
      let floorReason = this.checkFloor(cmd, targets)
      if (!floorReason && this.isFocusKey(cmd) && !cmd.element && targets.length === 0) {
        floorReason = 'the focused element is unknown'
      }

      if (score >= this.threshold) {
        verdict = this.makeVerdict(
          'confirm',
          `risk ${score.toFixed(2)} >= ${this.threshold.toFixed(2)}`,
          { risk: score, backend: 'local' }
        )
      } else if (floorReason) {
        verdict = this.makeVerdict('confirm', floorReason, { risk: score, backend: 'local' })
      } else {
        verdict = this.makeVerdict('allow', '', { risk: score, backend: 'local' })
      }
    }

    const finalVerdict = verdict ?? this.makeVerdict('allow', '')

    if (finalVerdict.action === 'confirm' && autoApprove) {
      const closeReason = this.checkCloseOnly(cmd)
      if (closeReason || finalVerdict.penetratesAutoApprove) {
        return {
          ...finalVerdict,
          action: 'confirm',
          reason: closeReason ?? finalVerdict.reason,
          penetratesAutoApprove: true
        }
      }
      return {
        ...finalVerdict,
        action: 'allow',
        reason: `${finalVerdict.reason} (autoApprove)`
      }
    }

    return finalVerdict
  }

  /**
   * Commit state updates (held keys and TypedLine buffer) once a command is approved to run.
   */
  recordExecuted(cmd: GateCommand): void {
    if (cmd.verb === 'hold' && cmd.key) {
      this.held.add(unside(cmd.key))
    } else if (cmd.verb === 'release' && cmd.key) {
      const k = unside(cmd.key)
      if (k === 'all') {
        this.held.clear()
      } else {
        this.held.delete(k)
      }
    }

    if ((cmd.verb === 'type' || cmd.verb === 'el_type') && cmd.text && !this.hasChordModifier()) {
      let line = this.typedLine + cmd.text
      const rest = lineAfterLastBreak(line)
      if (rest !== null) {
        line = rest
        this.typedOverflow = false
      }
      if (line.length > TYPED_LINE_CAP) {
        line = line.slice(-TYPED_LINE_CAP)
        this.typedOverflow = true
      }
      this.typedLine = line
      return
    }

    if (this.entersLine(cmd)) {
      if (this.typedLine.endsWith('\\')) {
        this.typedLine = `${this.typedLine}\n`
      } else {
        this.typedLine = ''
        this.typedOverflow = false
      }
      return
    }

    if (cmd.verb === 'press' && cmd.keys?.length === 1 && unside(cmd.keys[0]) === 'delete') {
      this.typedLine = this.typedLine.slice(0, -1)
    }
  }

  private makeVerdict(
    action: SafetyDecisionAction,
    reason: string,
    extra: Partial<GateVerdict> = {}
  ): GateVerdict {
    return {
      action,
      reason,
      risk: extra.risk ?? null,
      decisionMs: extra.decisionMs ?? 0,
      backend: extra.backend ?? 'rules',
      fast: extra.fast ?? false,
      penetratesAutoApprove: extra.penetratesAutoApprove ?? false,
      axOnly: extra.axOnly ?? false
    }
  }
}
