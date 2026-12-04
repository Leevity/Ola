import { spawn } from 'node:child_process'

export interface IsolatedJsExtensionRequest {
  code: string
  input?: unknown
  timeoutMs?: number
  maxOutputBytes?: number
}

export interface IsolatedJsExtensionResult {
  success: boolean
  content?: string
  error?: string
}

const DEFAULT_TIMEOUT_MS = 15_000
const MIN_TIMEOUT_MS = 100
const MAX_TIMEOUT_MS = 60_000
const DEFAULT_MAX_OUTPUT_BYTES = 256 * 1024

const SANDBOX_BOOTSTRAP = `
'use strict';
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  raw += chunk;
  if (raw.length > 1024 * 1024) {
    process.stdout.write(JSON.stringify({ ok: false, error: 'Input payload exceeded 1 MB limit' }));
    process.exit(0);
  }
});
process.stdin.on('end', async () => {
  try {
    const payload = JSON.parse(raw || '{}');
    const code = typeof payload.code === 'string' ? payload.code : '';
    const mod = { exports: {} };
    const blockedRequire = (id) => {
      throw new Error('Module "' + id + '" is not permitted in isolated JS extension sandbox');
    };
    const fn = new Function('exports', 'require', 'module', 'input', code);
    let result = fn(mod.exports, blockedRequire, mod, payload.input);
    if (typeof mod.exports === 'function') {
      result = await mod.exports(payload.input);
    } else if (mod.exports && typeof mod.exports.run === 'function') {
      result = await mod.exports.run(payload.input);
    } else {
      result = await result;
    }
    const content =
      result === undefined
        ? ''
        : typeof result === 'string'
          ? result
          : JSON.stringify(result);
    process.stdout.write(JSON.stringify({ ok: true, content }));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stdout.write(JSON.stringify({ ok: false, error: message }));
  }
});
`.trim()

function clampTimeout(timeoutMs?: number): number {
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs)) {
    return DEFAULT_TIMEOUT_MS
  }
  return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.floor(timeoutMs)))
}

/**
 * Execute extension JavaScript code in a stripped child Node process (`ELECTRON_RUN_AS_NODE=1`)
 * with empty host environment, disabled `require`, output size limit, and hard kill timeout.
 */
export async function runIsolatedJsExtensionTool(
  request: IsolatedJsExtensionRequest
): Promise<IsolatedJsExtensionResult> {
  const code = request.code.trim()
  if (!code) {
    return { success: false, error: 'Extension JavaScript code must be non-empty' }
  }

  const timeoutMs = clampTimeout(request.timeoutMs)
  const maxOutputBytes = request.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES

  return await new Promise<IsolatedJsExtensionResult>((resolve) => {
    const child = spawn(process.execPath, ['-e', SANDBOX_BOOTSTRAP], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        NODE_ENV: 'production'
      }
    })

    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let stdoutBytes = 0
    let stderrBytes = 0
    let settled = false
    let timedOut = false
    let outputExceeded = false

    const finish = (result: IsolatedJsExtensionResult): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }

    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, timeoutMs)

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length
      if (stdoutBytes > maxOutputBytes) {
        outputExceeded = true
        child.kill('SIGKILL')
        return
      }
      stdoutChunks.push(chunk)
    })

    child.stderr.on('data', (chunk: Buffer) => {
      stderrBytes += chunk.length
      if (stderrBytes <= maxOutputBytes) {
        stderrChunks.push(chunk)
      }
    })

    child.once('error', (error) => {
      finish({ success: false, error: error.message })
    })

    child.once('close', (exitCode) => {
      if (timedOut) {
        finish({
          success: false,
          error: `JS extension execution timed out after ${timeoutMs}ms`
        })
        return
      }
      if (outputExceeded) {
        finish({
          success: false,
          error: `JS extension output exceeded ${maxOutputBytes} bytes limit`
        })
        return
      }

      const rawStdout = Buffer.concat(stdoutChunks).toString('utf8').trim()
      if (rawStdout) {
        try {
          const parsed = JSON.parse(rawStdout) as {
            ok?: boolean
            content?: string
            error?: string
          }
          if (parsed.ok) {
            finish({ success: true, content: parsed.content ?? '' })
            return
          }
          finish({ success: false, error: parsed.error || 'JS extension execution failed' })
          return
        } catch {
          finish({ success: false, error: `Invalid sandbox response: ${rawStdout.slice(0, 200)}` })
          return
        }
      }

      const stderrText = Buffer.concat(stderrChunks).toString('utf8').trim()
      finish({
        success: false,
        error: stderrText || `JS extension exited with code ${exitCode ?? 'unknown'}`
      })
    })

    child.stdin.end(JSON.stringify({ code, input: request.input ?? null }))
  })
}
