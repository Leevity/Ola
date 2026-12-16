import path from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO_ROOT = process.cwd()

class ContractExitSignal extends Error {
  readonly code: number

  constructor(code: number) {
    super(`Contract script exited with code ${code}`)
    this.code = code
  }
}

/**
 * Executes a pure-logic / static-contract verifier script from `tools/` inside
 * Vitest's native TypeScript runtime (no esbuild subprocess overhead).
 *
 * Intercepts `process.exit(...)` so `process.exit(0)` resolves cleanly while
 * non-zero exits surface as normal Vitest assertion failures.
 */
export async function runToolContract(scriptRelativePath: string): Promise<void> {
  const absolutePath = path.resolve(REPO_ROOT, scriptRelativePath)
  const moduleUrl = `${pathToFileURL(absolutePath).href}?contractRun=${Date.now()}_${Math.random().toString(36).slice(2)}`

  const originalExit = process.exit
  const originalExitCode = process.exitCode
  const originalLog = console.log

  process.exitCode = undefined
  console.log = () => {}
  process.exit = ((code?: string | number | null) => {
    const numericCode = typeof code === 'number' ? code : Number(code ?? 0)
    throw new ContractExitSignal(Number.isFinite(numericCode) ? numericCode : 1)
  }) as typeof process.exit

  try {
    await import(moduleUrl)
    if (process.exitCode && process.exitCode !== 0) {
      throw new Error(`${scriptRelativePath} set non-zero process.exitCode=${process.exitCode}`)
    }
  } catch (error) {
    if (error instanceof ContractExitSignal) {
      if (error.code === 0) return
      throw new Error(`${scriptRelativePath} failed with exit code ${error.code}`)
    }
    throw error
  } finally {
    process.exit = originalExit
    process.exitCode = originalExitCode
    console.log = originalLog
  }
}
