import { randomUUID } from 'node:crypto'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { RuntimeError } from '../../shared/runtime/contracts'
import type { ToolContext, ToolDefinition } from '../../runtime/tools/tool-executor'
import {
  resolveMainImageProviderModel,
  resolveMainProviderSecret
} from '../providers/provider-main-store'
import { loadManagedModelResources, openManagedModelRequest } from '../remote/account-client'
import { ensureGeneratedImagesDirectory } from '../lib/generated-image-path'
import { olaDataRoot } from '../lib/ola-data-root'

const MAX_PROMPT_LENGTH = 16 * 1024
const MAX_IMAGES = 4
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new RuntimeError('INVALID_TOOL_INPUT')
  return value as Record<string, unknown>
}

function validateInput(value: unknown): {
  prompt: string
  count: number
  size?: string
  quality?: string
} {
  const input = record(value)
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : ''
  if (!prompt || prompt.length > MAX_PROMPT_LENGTH) throw new RuntimeError('INVALID_TOOL_INPUT')
  const count = input.count === undefined ? 1 : input.count
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1 || count > MAX_IMAGES)
    throw new RuntimeError('INVALID_TOOL_INPUT')
  const size = input.size === undefined ? undefined : String(input.size)
  const quality = input.quality === undefined ? undefined : String(input.quality)
  if (size !== undefined && !['auto', '1024x1024', '1024x1536', '1536x1024'].includes(size))
    throw new RuntimeError('INVALID_TOOL_INPUT')
  if (quality !== undefined && !['auto', 'low', 'medium', 'high'].includes(quality))
    throw new RuntimeError('INVALID_TOOL_INPUT')
  return { prompt, count, ...(size ? { size } : {}), ...(quality ? { quality } : {}) }
}

function requestBody(
  input: { prompt: string; count: number; size?: string; quality?: string },
  includeResponseFormat: boolean
) {
  return {
    prompt: input.prompt,
    n: input.count,
    ...(includeResponseFormat ? { response_format: 'b64_json' } : {}),
    ...(input.size && input.size !== 'auto' ? { size: input.size } : {}),
    ...(input.quality && input.quality !== 'auto' ? { quality: input.quality } : {})
  }
}

/** GPT image models reject `response_format`; the drawing page omits it for them as well. */
function isGptImageModel(modelId: string | undefined): boolean {
  return /^gpt-image/i.test((modelId ?? '').trim().split('/').pop() ?? '')
}

async function readBoundedBody(response: Response): Promise<Uint8Array> {
  const length = Number(response.headers.get('content-length'))
  if (Number.isFinite(length) && length > MAX_RESPONSE_BYTES)
    throw new RuntimeError('IMAGE_RESPONSE_TOO_LARGE')
  const body = new Uint8Array(await response.arrayBuffer())
  if (body.byteLength > MAX_RESPONSE_BYTES) throw new RuntimeError('IMAGE_RESPONSE_TOO_LARGE')
  return body
}

async function responseJson(response: Response): Promise<Record<string, unknown>> {
  const body = await readBoundedBody(response)
  const value: unknown = JSON.parse(new TextDecoder().decode(body))
  return record(value)
}

/** Extracts a short, credential-free provider error message from a failed response body. */
function providerErrorMessage(text: string): string {
  const trimmed = text.trim()
  if (!trimmed) return ''
  try {
    const parsed = JSON.parse(trimmed) as {
      error?: { message?: unknown } | string
      message?: unknown
    }
    const message =
      typeof parsed.error === 'string'
        ? parsed.error
        : typeof parsed.error?.message === 'string'
          ? parsed.error.message
          : typeof parsed.message === 'string'
            ? parsed.message
            : ''
    return message.slice(0, 200)
  } catch {
    return trimmed.slice(0, 200)
  }
}

function mediaTypeFromContentType(value: string | null): string {
  const mediaType = value?.split(';')[0].trim().toLowerCase() ?? ''
  return ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mediaType)
    ? mediaType
    : 'image/png'
}

async function downloadImageUrl(
  rawUrl: string,
  signal: AbortSignal
): Promise<{ data: string; mediaType: string }> {
  if (rawUrl.startsWith('data:')) {
    const match = rawUrl.match(/^data:(image\/[a-z0-9.+-]+);base64,(.+)$/is)
    if (!match) throw new RuntimeError('IMAGE_RESPONSE_INVALID')
    return { data: match[2], mediaType: match[1].toLowerCase() }
  }
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw new RuntimeError('IMAGE_RESPONSE_INVALID')
  }
  if (url.protocol !== 'https:') throw new RuntimeError('IMAGE_RESPONSE_INVALID')
  const response = await fetch(url, { signal, redirect: 'follow' })
  if (!response.ok) throw new RuntimeError('IMAGE_PROVIDER_FAILED')
  const bytes = await readBoundedBody(response)
  return {
    data: Buffer.from(bytes).toString('base64'),
    mediaType: mediaTypeFromContentType(response.headers.get('content-type'))
  }
}

async function imagePayload(
  value: Record<string, unknown>,
  signal: AbortSignal
): Promise<Array<{ data: string; mediaType: string }>> {
  if (!Array.isArray(value.data)) throw new RuntimeError('IMAGE_RESPONSE_INVALID')
  const images: Array<{ data: string; mediaType: string }> = []
  for (const item of value.data) {
    const row = record(item)
    const data = typeof row.b64_json === 'string' ? row.b64_json.trim() : ''
    if (data) {
      images.push({ data, mediaType: 'image/png' })
      continue
    }
    // Providers that do not accept `response_format` usually return a hosted URL instead.
    const url = typeof row.url === 'string' ? row.url.trim() : ''
    if (url) {
      images.push(await downloadImageUrl(url, signal))
      continue
    }
    throw new RuntimeError('IMAGE_RESPONSE_INVALID')
  }
  return images
}

interface ImageRequestTarget {
  model: string
  send: (body: Record<string, unknown>) => Promise<Response>
}

async function resolveTarget(
  context: ToolContext,
  input: ReturnType<typeof validateInput>
): Promise<ImageRequestTarget> {
  void input
  const source = context.run.imageModelSource ?? context.run.modelSource
  if (source.kind === 'local') {
    const resolved = resolveMainImageProviderModel()
    if (!resolved) throw new RuntimeError('MODEL_UNAVAILABLE')
    const apiKey = await resolveMainProviderSecret(resolved.provider.id, resolved.provider.apiKey)
    if (!apiKey) throw new RuntimeError('MODEL_UNAVAILABLE')
    const model = resolved.model
    const modelType = model.type ?? resolved.provider.type
    if (!String(modelType).includes('image')) throw new RuntimeError('MODEL_UNAVAILABLE')
    return {
      model: model.id,
      send: (body) =>
        fetch(`${resolved.provider.baseUrl.replace(/\/+$/, '')}/images/generations`, {
          method: 'POST',
          redirect: 'error',
          signal: context.signal,
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${apiKey}`
          },
          body: JSON.stringify({ model: model.id, ...body })
        })
    }
  }
  const resources = await loadManagedModelResources(context.run.workspaceId)
  const resource = resources.find(
    (value) =>
      value &&
      typeof value === 'object' &&
      (value as Record<string, unknown>).id === source.resourceId &&
      (value as Record<string, unknown>).enabled === true
  ) as Record<string, unknown> | undefined
  if (!resource || typeof resource.model !== 'string' || !resource.model)
    throw new RuntimeError('MODEL_UNAVAILABLE')
  const managedModel = resource.model
  return {
    model: managedModel,
    send: (body) =>
      openManagedModelRequest({
        workspaceId: context.run.workspaceId,
        resourceId: source.resourceId,
        sessionId: context.run.sessionId,
        endpoint: 'images/generations',
        body: new TextEncoder().encode(JSON.stringify({ model: managedModel, ...body })),
        contentType: 'application/json',
        signal: context.signal
      })
  }
}

async function requestImages(
  context: ToolContext,
  input: ReturnType<typeof validateInput>
): Promise<Array<{ data: string; mediaType: string }>> {
  const target = await resolveTarget(context, input)
  let includeResponseFormat = !isGptImageModel(target.model)
  let response = await target.send(requestBody(input, includeResponseFormat))
  if (
    !response.ok &&
    includeResponseFormat &&
    (response.status === 400 || response.status === 422)
  ) {
    const errText = await response
      .clone()
      .text()
      .catch(() => '')
    if (/response_format/i.test(errText)) {
      // Same compatibility retry as the drawing page: some OpenAI-compatible providers
      // reject `response_format` with "Unknown parameter: 'response_format'".
      includeResponseFormat = false
      response = await target.send(requestBody(input, false))
    }
  }
  if (!response.ok) {
    const errText = await response.text().catch(() => '')
    throw new RuntimeError(
      'IMAGE_PROVIDER_FAILED',
      undefined,
      response.status,
      providerErrorMessage(errText) || undefined
    )
  }
  return imagePayload(await responseJson(response), context.signal)
}

export function createImageRuntimeTool(): ToolDefinition {
  return {
    name: 'ImageGenerate',
    description: 'Generate images with the configured image model and save them to this workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', minLength: 1, maxLength: MAX_PROMPT_LENGTH },
        count: { type: 'integer', minimum: 1, maximum: MAX_IMAGES },
        size: { type: 'string', enum: ['auto', '1024x1024', '1024x1536', '1536x1024'] },
        quality: { type: 'string', enum: ['auto', 'low', 'medium', 'high'] }
      },
      required: ['prompt'],
      additionalProperties: false
    },
    effect: 'write',
    validate: validateInput,
    resources: async (_input, context) => [
      await realpath(ensureGeneratedImagesDirectory(olaDataRoot(), context.run.workspaceId))
    ],
    execute: async (rawInput, context) => {
      const input = rawInput as ReturnType<typeof validateInput>
      const images = await requestImages(context, input)
      const directory = ensureGeneratedImagesDirectory(olaDataRoot(), context.run.workspaceId)
      await mkdir(directory, { recursive: true })
      const saved: Array<{ filePath: string; mediaType: string }> = []
      for (const image of images.slice(0, input.count)) {
        const filePath = join(directory, `${context.run.runId}-${randomUUID()}.png`)
        await writeFile(filePath, Buffer.from(image.data, 'base64'), { mode: 0o600 })
        saved.push({ filePath, mediaType: image.mediaType })
      }
      return JSON.stringify({ __olaImageResult: true, images: saved })
    }
  }
}
