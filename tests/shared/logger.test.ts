import { describe, expect, it, vi } from 'vitest'
import {
  createLogger,
  redactSensitiveText,
  redactSensitiveValue,
  setGlobalLogLevel
} from '../../src/shared/logger'

describe('shared/logger', () => {
  it('redacts common API keys, bearer tokens, and key-value secrets in text', () => {
    const raw =
      'Authorization: Bearer abcdefgh12345678 key=sk-proj-1234567890abcdefghij api_key=mysecretvalue123'
    const sanitized = redactSensitiveText(raw)
    expect(sanitized).not.toContain('abcdefgh12345678')
    expect(sanitized).not.toContain('sk-proj-1234567890abcdefghij')
    expect(sanitized).not.toContain('mysecretvalue123')
    expect(sanitized).toContain('[REDACTED]')
  })

  it('redacts sensitive object keys recursively and handles circular references', () => {
    const payload: Record<string, unknown> = {
      apiKey: 'secret-api-key',
      nested: {
        password: 'super-secret-password',
        safeField: 'hello'
      }
    }
    payload.self = payload

    const sanitized = redactSensitiveValue(payload) as Record<string, unknown>
    expect(sanitized.apiKey).toBe('[REDACTED]')
    expect((sanitized.nested as Record<string, unknown>).password).toBe('[REDACTED]')
    expect((sanitized.nested as Record<string, unknown>).safeField).toBe('hello')
    expect(sanitized.self).toBe('[Circular]')
  })

  it('filters log output according to configured level and supports child scopes', () => {
    const sink = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn()
    }

    const logger = createLogger('Main', { level: 'warn', sink })
    logger.debug('hidden debug')
    logger.info('hidden info')
    logger.warn('visible warn', { accessToken: 'tok_1234567890' })
    logger.child('IPC').error('failed with Bearer secret_token_12345')

    expect(sink.debug).not.toHaveBeenCalled()
    expect(sink.info).not.toHaveBeenCalled()
    expect(sink.warn).toHaveBeenCalledWith('[Main] visible warn', { accessToken: '[REDACTED]' })
    expect(sink.error).toHaveBeenCalledWith('[Main:IPC] failed with Bearer [REDACTED]')
  })

  it('respects global log level override when no per-logger level is set', () => {
    const sink = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn()
    }
    try {
      setGlobalLogLevel('error')
      const logger = createLogger('App', { sink })
      logger.warn('suppressed')
      logger.error('shown')
      expect(sink.warn).not.toHaveBeenCalled()
      expect(sink.error).toHaveBeenCalledTimes(1)
    } finally {
      setGlobalLogLevel(null)
    }
  })
})
