import { RuntimeError } from '../../shared/runtime/contracts'
import type {
  ModelDelta,
  ModelInput,
  ModelProtocol,
  ProviderAdapter
} from '../../shared/runtime/model'
import { anthropicCodec } from './anthropic-codec'
import { chatCodec } from './chat-codec'
import type { ModelCodec } from './codec'
import { geminiCodec } from './gemini-codec'
import { responsesCodec } from './responses-codec'
import type { ModelTransport } from './transport'

const codecs: Record<ModelProtocol, ModelCodec> = {
  'openai-chat': chatCodec,
  'openai-responses': responsesCodec,
  anthropic: anthropicCodec,
  gemini: geminiCodec,
  'vertex-ai': geminiCodec
}

function hasToolResultImages(messages: ModelInput['messages']): boolean {
  return messages.some(
    (message) =>
      message.role === 'tool' && message.results.some((result) => (result.images?.length ?? 0) > 0)
  )
}

function stripToolResultImages(messages: ModelInput['messages']): ModelInput['messages'] {
  return messages.map((message) => {
    if (message.role !== 'tool' || !message.results.some((result) => result.images?.length)) {
      return message
    }
    return {
      ...message,
      results: message.results.map((result) => {
        if (!result.images?.length) return result
        const { images: _dropped, ...rest } = result
        return rest
      })
    }
  })
}

export class ProtocolAdapter implements ProviderAdapter {
  constructor(private readonly transport: ModelTransport) {}
  async *stream(input: ModelInput): AsyncGenerator<ModelDelta> {
    const target = await this.transport.resolve(input.run)
    input.signal.throwIfAborted()
    const codec = codecs[target.protocol]
    const executeAttempt = async function* (
      transport: ModelTransport,
      attemptInput: ModelInput
    ): AsyncGenerator<ModelDelta> {
      const request = codec.encode(attemptInput, target)
      const response = await transport.request(
        attemptInput.run,
        target,
        request,
        attemptInput.signal
      )
      if (attemptInput.signal.aborted) {
        await response.body?.cancel().catch(() => undefined)
        attemptInput.signal.throwIfAborted()
      }
      yield* codec.decode(response, attemptInput, target)
    }

    let emitted = false
    try {
      for await (const delta of executeAttempt(this.transport, input)) {
        emitted = true
        yield delta
      }
    } catch (error) {
      if (
        !emitted &&
        hasToolResultImages(input.messages) &&
        !input.signal.aborted &&
        error instanceof RuntimeError &&
        error.code === 'PROVIDER_REQUEST_FAILED'
      ) {
        const fallbackInput: ModelInput = {
          ...input,
          messages: stripToolResultImages(input.messages)
        }
        yield* executeAttempt(this.transport, fallbackInput)
        return
      }
      throw error
    }
  }
}
