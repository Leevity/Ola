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

export type AcpPromptExecutor = (input: {
  runnerId: string
  cwd: string
  prompt: string
  permissionMode: string
  onChunk: (chunk: string) => void
}) => Promise<{ exitCode: number; output?: string }>

/**
 * WP-4.4: Adapts ACP-compatible external CLIs (Claude Code, Codex, Gemini CLI, Ola CLI, etc.)
 * into the unified ExternalCliRunner interface.
 */
export class AcpRunnerAdapter implements ExternalCliRunner {
  readonly descriptor: ExternalRunnerDescriptor
  private readonly execute: AcpPromptExecutor

  constructor(descriptor: ExternalRunnerDescriptor, execute: AcpPromptExecutor) {
    this.descriptor = descriptor
    this.execute = execute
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

    const chunks: string[] = []
    try {
      const res = await this.execute({
        runnerId: this.descriptor.id,
        cwd: request.cwd,
        prompt: request.prompt,
        permissionMode,
        onChunk: (chunk) => {
          const safe = redactRunnerText(chunk)
          chunks.push(safe)
          emit(normalizeRunnerChunk(this.descriptor.id, safe))
        }
      })
      const output = redactRunnerText(res.output ?? chunks.join(''))
      const ok = res.exitCode === 0
      emit({
        type: ok ? 'completed' : 'failed',
        runnerId: this.descriptor.id,
        timestamp: Date.now(),
        ...(ok ? {} : { error: `exitCode=${res.exitCode}` })
      })
      return {
        ok,
        runnerId: this.descriptor.id,
        permissionMode,
        exitCode: res.exitCode,
        output,
        events,
        durationMs: Date.now() - startedAt
      }
    } catch (err) {
      const error = redactRunnerText(err instanceof Error ? err.message : String(err))
      emit({
        type: 'failed',
        runnerId: this.descriptor.id,
        timestamp: Date.now(),
        error
      })
      return {
        ok: false,
        runnerId: this.descriptor.id,
        permissionMode,
        exitCode: 1,
        output: chunks.join(''),
        events,
        durationMs: Date.now() - startedAt,
        error
      }
    }
  }
}
