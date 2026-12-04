import { describe, expect, it } from 'vitest'
import { executeJsExtensionToolInMain } from '../../src/main/ipc/extension-js-runtime'

describe('Isolated JS extension sandbox', () => {
  it('executes module exports functions and returns structured output', async () => {
    const result = await executeJsExtensionToolInMain({
      code: 'module.exports = async (input) => ({ doubled: Number(input.value) * 2 })',
      input: { value: 21 }
    })

    expect(result).toEqual({
      success: true,
      content: JSON.stringify({ doubled: 42 })
    })
  })

  it('propagates thrown runtime errors cleanly', async () => {
    const result = await executeJsExtensionToolInMain({
      code: 'throw new Error("boom in extension")'
    })

    expect(result.success).toBe(false)
    expect(result.error).toContain('boom in extension')
  })

  it('strips host environment secrets and blocks require inside the child process', async () => {
    process.env.OLA_SANDBOX_SECRET_CANARY = 'top-secret-value'
    try {
      const envResult = await executeJsExtensionToolInMain({
        code: 'return { seen: process.env.OLA_SANDBOX_SECRET_CANARY ?? null }'
      })
      expect(envResult).toEqual({
        success: true,
        content: JSON.stringify({ seen: null })
      })

      const requireResult = await executeJsExtensionToolInMain({
        code: 'const fs = require("node:fs"); return fs.readdirSync(".")'
      })
      expect(requireResult.success).toBe(false)
      expect(requireResult.error).toContain('not permitted')
    } finally {
      delete process.env.OLA_SANDBOX_SECRET_CANARY
    }
  })

  it('terminates runaway code cleanly when timeoutMs expires', async () => {
    const result = await executeJsExtensionToolInMain({
      code: 'while (true) {}',
      timeoutMs: 150
    })

    expect(result.success).toBe(false)
    expect(result.error).toContain('timed out')
  })
})
