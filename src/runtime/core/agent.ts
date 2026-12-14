import { RuntimeError, type RunSpec } from '../../shared/runtime/contracts'
import {
  evaluateAcpDelegationEvidence,
  extractAcpDelegationRecord,
  type AcpDelegationRecord
} from '../../shared/runtime/acp-delegation'
import type { ExecutionContext } from '../scheduler/run-scheduler'
import type { AgentToolExecutor, ToolCall } from '../tools/tool-executor'

import type {
  AgentMessage,
  ModelUsage,
  ProviderAdapter,
  ProviderReplay
} from '../../shared/runtime/model'
export type { AgentMessage, ModelDelta, ProviderAdapter } from '../../shared/runtime/model'

export type ToolExecutorResolver =
  | AgentToolExecutor
  | ((run: RunSpec) => Promise<AgentToolExecutor>)

export function createAgentExecutor(
  provider: ProviderAdapter,
  tools: ToolExecutorResolver,
  defaultMaxTurns = 64
) {
  return async (run: RunSpec, context: ExecutionContext): Promise<void> => {
    const toolExecutor = typeof tools === 'function' ? await tools(run) : tools
    const executedToolIds = new Set<string>()
    const acpDelegationRecords: AcpDelegationRecord[] = []
    const maxTurns = run.maxTurns ?? defaultMaxTurns
    const maxToolCalls = run.maxToolCalls ?? 256
    const messages: AgentMessage[] = [
      ...(run.history ?? []).map((message): AgentMessage => {
        if (message.role === 'tool') {
          return {
            role: 'tool',
            results: message.results
          }
        }
        if (message.role === 'assistant') {
          return {
            role: 'assistant',
            text: message.text,
            toolCalls: message.toolCalls ?? [],
            ...(message.reasoning ? { reasoning: message.reasoning } : {}),
            ...(message.images ? { images: message.images } : {})
          }
        }
        return {
          role: message.role,
          text: message.text,
          ...(message.images ? { images: message.images } : {})
        }
      }),
      { role: 'user', text: run.prompt, ...(run.promptImages ? { images: run.promptImages } : {}) }
    ]
    for (let turn = 0; turn < maxTurns; turn++) {
      context.signal.throwIfAborted()
      await context.emit('turn.started', { turn })
      let text = ''
      let reasoning = ''
      const toolCalls: ToolCall[] = []
      let replay: ProviderReplay | undefined
      let usage: ModelUsage | undefined
      const requestStartedAt = performance.now()
      let firstOutputAt: number | undefined
      for await (const delta of provider.stream({
        run,
        messages,
        tools: toolExecutor.catalog(),
        signal: context.signal
      })) {
        context.signal.throwIfAborted()
        if (
          ((delta.type === 'text' || delta.type === 'thinking') && delta.text) ||
          delta.type === 'tool.start' ||
          delta.type === 'tool'
        ) {
          firstOutputAt ??= performance.now()
        }
        if (delta.type === 'text') {
          text += delta.text
          if (new TextEncoder().encode(text).byteLength > 128 * 1024)
            throw new RuntimeError('MODEL_OUTPUT_TOO_LARGE')
          await context.emit('message.delta', { text: delta.text })
        } else if (delta.type === 'tool') toolCalls.push(delta.call)
        else if (delta.type === 'thinking') {
          // Reasoning providers (e.g. DeepSeek thinking mode) require the thinking text to be
          // passed back on the assistant message that carries tool_calls. Keep a bounded copy
          // in the model context so the next request can replay it.
          if (new TextEncoder().encode(reasoning).byteLength <= 128 * 1024) reasoning += delta.text
          await context.emit('thinking.delta', { text: delta.text })
        } else if (delta.type === 'replay') replay = delta.replay
        else if (delta.type === 'tool.start' || delta.type === 'tool.arguments')
          await context.emit(delta.type, delta)
        else {
          usage = {
            inputTokens: delta.inputTokens,
            outputTokens: delta.outputTokens,
            ...(delta.cacheReadTokens !== undefined
              ? { cacheReadTokens: delta.cacheReadTokens }
              : {}),
            ...(delta.cacheCreationTokens !== undefined
              ? { cacheCreationTokens: delta.cacheCreationTokens }
              : {}),
            ...(delta.reasoningTokens !== undefined
              ? { reasoningTokens: delta.reasoningTokens }
              : {})
          }
          await context.emit('usage', {
            ...usage
          })
        }
      }
      messages.push({
        role: 'assistant',
        text,
        toolCalls,
        ...(reasoning ? { reasoning } : {}),
        ...(replay ? { replay } : {})
      })
      const requestEndedAt = performance.now()
      const totalMs = requestEndedAt - requestStartedAt
      const ttftMs = firstOutputAt === undefined ? undefined : firstOutputAt - requestStartedAt
      // Signed provider replay belongs to model context, not the public UI event stream.
      await context.emit('message.completed', {
        turn,
        text,
        toolCalls,
        ...(usage ? { usage } : {}),
        timing: {
          totalMs,
          ...(ttftMs !== undefined ? { ttftMs } : {}),
          ...(usage && usage.outputTokens > 0 && ttftMs !== undefined && totalMs > ttftMs
            ? { tps: (usage.outputTokens * 1000) / (totalMs - ttftMs) }
            : {})
        }
      })
      if (!toolCalls.length) {
        if (run.conversationMode === 'acp') {
          const evidence = evaluateAcpDelegationEvidence(acpDelegationRecords)
          if (!evidence.ok) {
            throw new RuntimeError(evidence.reason ?? 'MISSING_VERIFICATION_EVIDENCE')
          }
        }
        return
      }
      if (executedToolIds.size + toolCalls.length > maxToolCalls)
        throw new RuntimeError('TOOL_CALL_LIMIT_EXCEEDED')
      for (const call of toolCalls) {
        if (executedToolIds.has(call.id)) throw new RuntimeError('DUPLICATE_TOOL_CALL')
        executedToolIds.add(call.id)
        await context.emit('tool.generated', { id: call.id, name: call.name, input: call.input })
      }
      const results = await toolExecutor.executeAll(
        toolCalls,
        {
          run,
          signal: context.signal,
          requestInteraction: context.requestInteraction,
          ...(context.runNested ? { runNested: context.runNested } : {}),
          ...(context.submitNested ? { submitNested: context.submitNested } : {})
        },
        context.emit
      )
      if (run.conversationMode === 'acp') {
        const callsById = new Map(toolCalls.map((call) => [call.id, call]))
        for (let i = 0; i < results.length; i += 1) {
          const result = results[i]
          const call = callsById.get(result.id) ?? toolCalls[i]
          if (!call) continue
          const record = extractAcpDelegationRecord(call, result)
          if (record) acpDelegationRecords.push(record)
        }
      }
      messages.push({ role: 'tool', results })
    }
    throw new RuntimeError('TURN_LIMIT_EXCEEDED')
  }
}
