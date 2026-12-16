export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent'

const LOG_LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 50
}

const REDACTED = '[REDACTED]'

const SENSITIVE_KEY_RE =
  /(api[-_]?key|access[-_]?token|refresh[-_]?token|auth[-_]?token|id[-_]?token|bearer|secret|password|passwd|private[-_]?key|client[-_]?secret|authorization|cookie)/i

const SECRET_VALUE_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}\b/gi, `Bearer ${REDACTED}`],
  [/\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g, REDACTED],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, REDACTED],
  [/\bAIza[0-9A-Za-z_-]{25,}\b/g, REDACTED],
  [
    /((?:api[-_]?key|access[-_]?token|refresh[-_]?token|auth[-_]?token|client[-_]?secret|password|passwd|secret)\s*[:=]\s*["']?)([^\s"',;}{]{6,})(["']?)/gi,
    `$1${REDACTED}$3`
  ]
]

export function redactSensitiveText(input: string): string {
  let output = input
  for (const [pattern, replacement] of SECRET_VALUE_PATTERNS) {
    output = output.replace(pattern, replacement)
  }
  return output
}

export function redactSensitiveValue(value: unknown, depth = 0, seen?: WeakSet<object>): unknown {
  if (typeof value === 'string') {
    return redactSensitiveText(value)
  }
  if (value === null || value === undefined || typeof value !== 'object') {
    return value
  }
  if (depth >= 6) {
    return '[MaxDepth]'
  }

  const visited = seen ?? new WeakSet<object>()
  if (visited.has(value)) {
    return '[Circular]'
  }
  visited.add(value)

  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactSensitiveText(value.message),
      ...(value.stack ? { stack: redactSensitiveText(value.stack) } : {})
    }
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveValue(item, depth + 1, visited))
  }

  const result: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_RE.test(key)) {
      result[key] = REDACTED
    } else {
      result[key] = redactSensitiveValue(entry, depth + 1, visited)
    }
  }
  return result
}

function readEnv(name: string): string | undefined {
  if (typeof process === 'undefined' || !process.env) return undefined
  return process.env[name]
}

export function resolveDefaultLogLevel(): LogLevel {
  const configured = readEnv('OLA_LOG_LEVEL')?.trim().toLowerCase()
  if (
    configured === 'debug' ||
    configured === 'info' ||
    configured === 'warn' ||
    configured === 'error' ||
    configured === 'silent'
  ) {
    return configured
  }
  return readEnv('NODE_ENV') === 'production' ? 'info' : 'debug'
}

export interface LoggerSink {
  debug: (...args: unknown[]) => void
  info: (...args: unknown[]) => void
  warn: (...args: unknown[]) => void
  error: (...args: unknown[]) => void
}

export interface Logger {
  readonly scope: string
  debug: (message: string, ...meta: unknown[]) => void
  info: (message: string, ...meta: unknown[]) => void
  warn: (message: string, ...meta: unknown[]) => void
  error: (message: string, ...meta: unknown[]) => void
  child: (subScope: string) => Logger
}

export interface CreateLoggerOptions {
  level?: LogLevel
  sink?: LoggerSink
}

let globalLogLevelOverride: LogLevel | null = null

export function setGlobalLogLevel(level: LogLevel | null): void {
  globalLogLevelOverride = level
}

export function getEffectiveLogLevel(override?: LogLevel): LogLevel {
  return override ?? globalLogLevelOverride ?? resolveDefaultLogLevel()
}

export function createLogger(scope: string, options: CreateLoggerOptions = {}): Logger {
  const prefix = `[${scope}]`
  const sink: LoggerSink = options.sink ?? {
    debug: (...args) => console.debug(...args),
    info: (...args) => console.info(...args),
    warn: (...args) => console.warn(...args),
    error: (...args) => console.error(...args)
  }

  const emit = (level: Exclude<LogLevel, 'silent'>, message: string, meta: unknown[]): void => {
    const threshold = LOG_LEVEL_WEIGHT[getEffectiveLogLevel(options.level)]
    if (LOG_LEVEL_WEIGHT[level] < threshold) return

    const safeMessage = `${prefix} ${redactSensitiveText(message)}`
    if (meta.length === 0) {
      sink[level](safeMessage)
      return
    }
    const safeMeta = meta.map((item) => redactSensitiveValue(item))
    sink[level](safeMessage, ...safeMeta)
  }

  return {
    scope,
    debug: (message, ...meta) => emit('debug', message, meta),
    info: (message, ...meta) => emit('info', message, meta),
    warn: (message, ...meta) => emit('warn', message, meta),
    error: (message, ...meta) => emit('error', message, meta),
    child: (subScope: string) => createLogger(`${scope}:${subScope}`, options)
  }
}
