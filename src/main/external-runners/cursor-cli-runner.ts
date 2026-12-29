import { spawn } from 'node:child_process'
import {
  redactRunnerText,
  resolveEffectivePermissionMode,
  type ExternalCliRunner,
  type ExternalRunnerDescriptor,
  type ExternalRunnerResult,
  type ExternalRunnerRunRequest,
  type NormalizedRunnerEvent
} from './external-cli-runner'
import { normalizeRunnerChunk } from './runner-event-normalizer'

/**
 * WP-4.4: Cursor Agent CLI Runner (`cursor-agent -p --output-format stream-json`).
 * Default permission mode is 'standard' (never passes --force unless full-access is explicitly opted in).
 */
export class CursorCliRunner implements ExternalCliRunner {
  readonly descriptor: ExternalRunnerDescriptor
  private readonly executablePath: string

  constructor(
    options: { executablePath?: string; available?: boolean; version?: string | null } = {}
  ) {
    this.executablePath = options.executablePath ?? 'cursor-agent'
    this.descriptor = {
      id: 'cursor',
      name: 'Cursor Agent',
      protocol: 'cli',
      executable: this.executablePath,
      available: options.available ?? true,
      version: options.version ?? null,
      defaultPermissionMode: 'standard',
      supportedPermissionModes: ['standard', 'read-only', 'full-access']
    }
  }

  buildArgs(request: ExternalRunnerRunRequest): string[] {
    const mode = resolveEffectivePermissionMode(request.permissionMode, request.allowFullAccess)
    const args = ['-p', request.prompt, '--output-format', 'stream-json']
    if (mode === 'full-access') {
      args.push('--force')
    }
    return args
  }

  async run(
    request: ExternalRunnerRunRequest,
    onEvent?: (event: NormalizedRunnerEvent) => void
  ): Promise<ExternalRunnerResult> {
    const startedAt = Date.now()
    const permissionMode = resolveEffectivePermissionMode(
      request.permissionMode,
      request.allowFullAccess
    )
    const events: NormalizedRunnerEvent[] = []
    const emit = (ev: NormalizedRunnerEvent): void => {
      events.push(ev)
      onEvent?.(ev)
    }

    emit({
      type: 'started',
      runnerId: this.descriptor.id,
      timestamp: startedAt,
      status: permissionMode
    })

    const args = this.buildArgs(request)
    const outputChunks: string[] = []

    return new Promise<ExternalRunnerResult>((resolve) => {
      const child = spawn(this.executablePath, args, {
        cwd: request.cwd,
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe']
      })

      const timer =
        request.timeoutMs && request.timeoutMs > 0
          ? setTimeout(() => {
              child.kill('SIGTERM')
            }, request.timeoutMs)
          : null

      child.stdout.on('data', (buf: Buffer) => {
        const text = redactRunnerText(buf.toString('utf8'))
        outputChunks.push(text)
        emit(normalizeRunnerChunk(this.descriptor.id, text))
      })

      child.stderr.on('data', (buf: Buffer) => {
        const text = redactRunnerText(buf.toString('utf8'))
        outputChunks.push(text)
      })

      child.once('error', (err) => {
        if (timer) clearTimeout(timer)
        const error = redactRunnerText(err.message)
        emit({ type: 'failed', runnerId: this.descriptor.id, timestamp: Date.now(), error })
        resolve({
          ok: false,
          runnerId: this.descriptor.id,
          permissionMode,
          exitCode: null,
          output: outputChunks.join(''),
          events,
          durationMs: Date.now() - startedAt,
          error
        })
      })

      child.once('close', (code) => {
        if (timer) clearTimeout(timer)
        const ok = code === 0
        emit({
          type: ok ? 'completed' : 'failed',
          runnerId: this.descriptor.id,
          timestamp: Date.now(),
          ...(ok ? {} : { error: `exitCode=${code}` })
        })
        resolve({
          ok,
          runnerId: this.descriptor.id,
          permissionMode,
          exitCode: code,
          output: outputChunks.join(''),
          events,
          durationMs: Date.now() - startedAt
        })
      })
    })
  }
}
