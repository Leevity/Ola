import { registerMessagePackHandler } from './messagepack-handler'

interface ImageInputPayload {
  dataUrl: string
  mediaType?: string
}

type ImageGenerationArgs = {
  provider: {
    type?: string
    baseUrl?: string
    apiKey?: string
    model?: string
    responsesImageGeneration?: {
      enabled?: boolean
      quality?: string
      size?: string
      background?: string
    }
    requestOverrides?: {
      headers?: Record<string, string>
      body?: Record<string, unknown>
      omitBodyKeys?: string[]
    }
  }
  prompt: string
  images?: ImageInputPayload[]
  count?: number
}

type ImageGenerationResult = {
  sourceType: 'base64' | 'url'
  data: string
  mediaType: string
}

function parseDataUrl(dataUrl: string, fallbackMediaType = 'image/png'): {
  mediaType: string
  base64: string
} | null {
  const match = dataUrl.match(/^data:([^;,]+);base64,(.+)$/s)
  if (match) {
    return { mediaType: match[1] || fallbackMediaType, base64: match[2] }
  }
  const trimmed = dataUrl.trim()
  if (!trimmed || trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return null
  }
  return { mediaType: fallbackMediaType, base64: trimmed }
}

function isGoogleNativeProvider(type?: string, baseUrl?: string): boolean {
  if (type === 'google') return true
  const lower = (baseUrl ?? '').toLowerCase()
  return lower.includes('generativelanguage.googleapis.com') && !lower.includes('/openai')
}

function normalizeOpenAIBaseUrl(rawBaseUrl: string): string {
  const cleaned = rawBaseUrl
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/images\/(generations|edits)$/i, '')
    .replace(/\/responses$/i, '')
    .replace(/\/chat\/completions$/i, '')
  return cleaned
}

function extractOpenAIImages(payload: {
  data?: Array<{ b64_json?: string; url?: string }>
}): ImageGenerationResult[] {
  const results: ImageGenerationResult[] = []
  for (const item of payload.data ?? []) {
    if (typeof item.b64_json === 'string' && item.b64_json.trim()) {
      results.push({
        sourceType: 'base64',
        data: item.b64_json,
        mediaType: 'image/png'
      })
    } else if (typeof item.url === 'string' && item.url.trim()) {
      results.push({
        sourceType: 'url',
        data: item.url.trim(),
        mediaType: 'image/png'
      })
    }
  }
  return results
}

async function generateWithGoogleNative(
  provider: ImageGenerationArgs['provider'],
  prompt: string,
  images: ImageInputPayload[],
  count: number
): Promise<ImageGenerationResult[]> {
  const baseUrl = (provider.baseUrl || 'https://generativelanguage.googleapis.com/v1beta')
    .trim()
    .replace(/\/+$/, '')
  const model = provider.model!.trim().replace(/^models\//, '')
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-goog-api-key': provider.apiKey!,
    ...(provider.requestOverrides?.headers ?? {})
  }

  if (/^imagen-/i.test(model)) {
    const response = await fetch(`${baseUrl}/models/${encodeURIComponent(model)}:predict`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        instances: [{ prompt }],
        parameters: {
          sampleCount: count,
          ...(provider.requestOverrides?.body ?? {})
        }
      })
    })
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new Error(`IMAGE_RUNTIME_PROVIDER_FAILED_${response.status}: ${text.slice(0, 300)}`)
    }
    const payload = (await response.json()) as {
      predictions?: Array<{ bytesBase64Encoded?: string; mimeType?: string }>
    }
    const results: ImageGenerationResult[] = []
    for (const item of payload.predictions ?? []) {
      if (typeof item.bytesBase64Encoded === 'string' && item.bytesBase64Encoded.trim()) {
        results.push({
          sourceType: 'base64',
          data: item.bytesBase64Encoded,
          mediaType: item.mimeType || 'image/png'
        })
      }
    }
    if (results.length === 0) throw new Error('IMAGE_RUNTIME_EMPTY_RESULT')
    return results
  }

  const parts: Array<Record<string, unknown>> = []
  for (const image of images) {
    const parsed = parseDataUrl(image.dataUrl, image.mediaType || 'image/png')
    if (parsed) {
      parts.push({
        inlineData: {
          mimeType: parsed.mediaType,
          data: parsed.base64
        }
      })
    }
  }
  parts.push({ text: prompt })

  const response = await fetch(`${baseUrl}/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      contents: [{ role: 'user', parts }],
      generationConfig: {
        responseModalities: ['IMAGE', 'TEXT']
      }
    })
  })
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error(`IMAGE_RUNTIME_PROVIDER_FAILED_${response.status}: ${text.slice(0, 300)}`)
  }
  const payload = (await response.json()) as {
    candidates?: Array<{
      content?: {
        parts?: Array<{
          inlineData?: { data?: string; mimeType?: string }
          inline_data?: { data?: string; mime_type?: string }
        }>
      }
    }>
  }
  const results: ImageGenerationResult[] = []
  for (const candidate of payload.candidates ?? []) {
    for (const part of candidate.content?.parts ?? []) {
      const inline = part.inlineData ?? part.inline_data
      const data = inline?.data
      if (typeof data === 'string' && data.trim()) {
        results.push({
          sourceType: 'base64',
          data,
          mediaType:
            (part.inlineData?.mimeType ?? part.inline_data?.mime_type) || 'image/png'
        })
      }
    }
  }
  if (results.length === 0) throw new Error('IMAGE_RUNTIME_EMPTY_RESULT')
  return results
}

async function generateWithOpenAIResponses(
  provider: ImageGenerationArgs['provider'],
  prompt: string,
  images: ImageInputPayload[]
): Promise<ImageGenerationResult[]> {
  const baseUrl = normalizeOpenAIBaseUrl(provider.baseUrl!)
  const inputContent: Array<Record<string, unknown>> = []
  for (const image of images) {
    if (image.dataUrl.trim()) {
      inputContent.push({
        type: 'input_image',
        image_url: image.dataUrl
      })
    }
  }
  inputContent.push({ type: 'input_text', text: prompt })

  const imageTool: Record<string, unknown> = { type: 'image_generation' }
  const quality =
    provider.responsesImageGeneration?.quality ??
    (typeof provider.requestOverrides?.body?.quality === 'string'
      ? provider.requestOverrides.body.quality
      : undefined)
  const size =
    provider.responsesImageGeneration?.size ??
    (typeof provider.requestOverrides?.body?.size === 'string'
      ? provider.requestOverrides.body.size
      : undefined)
  if (quality && quality !== 'auto') imageTool.quality = quality
  if (size && size !== 'auto') imageTool.size = size

  const response = await fetch(`${baseUrl}/responses`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${provider.apiKey}`,
      ...(provider.requestOverrides?.headers ?? {})
    },
    body: JSON.stringify({
      model: provider.model,
      input: [{ role: 'user', content: inputContent }],
      tools: [imageTool]
    })
  })
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error(`IMAGE_RUNTIME_PROVIDER_FAILED_${response.status}: ${text.slice(0, 300)}`)
  }
  const payload = (await response.json()) as {
    output?: Array<{ type?: string; result?: string }>
  }
  const results: ImageGenerationResult[] = []
  for (const item of payload.output ?? []) {
    if (item.type === 'image_generation_call' && typeof item.result === 'string' && item.result) {
      results.push({
        sourceType: 'base64',
        data: item.result,
        mediaType: 'image/png'
      })
    }
  }
  if (results.length === 0) throw new Error('IMAGE_RUNTIME_EMPTY_RESULT')
  return results
}

async function generateWithOpenAIImagesEdit(
  provider: ImageGenerationArgs['provider'],
  prompt: string,
  images: ImageInputPayload[],
  count: number
): Promise<ImageGenerationResult[]> {
  const baseUrl = normalizeOpenAIBaseUrl(provider.baseUrl!)
  const formData = new FormData()
  formData.append('model', provider.model!)
  formData.append('prompt', prompt)
  formData.append('n', String(count))

  const fieldName = images.length > 1 ? 'image[]' : 'image'
  let attachedCount = 0
  for (let index = 0; index < images.length; index++) {
    const parsed = parseDataUrl(images[index].dataUrl, images[index].mediaType || 'image/png')
    if (!parsed) continue
    const bytes = Buffer.from(parsed.base64, 'base64')
    const ext = parsed.mediaType.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'png'
    formData.append(
      fieldName,
      new Blob([bytes], { type: parsed.mediaType }),
      `reference-${index + 1}.${ext}`
    )
    attachedCount++
  }

  if (attachedCount === 0) {
    return generateWithOpenAIImagesGeneration(provider, prompt, count)
  }

  const overridesBody = provider.requestOverrides?.body ?? {}
  for (const [key, value] of Object.entries(overridesBody)) {
    if (value !== undefined && value !== null && key !== 'response_format') {
      formData.append(key, String(value))
    }
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${provider.apiKey}`,
    ...(provider.requestOverrides?.headers ?? {})
  }
  delete headers['Content-Type']
  delete headers['content-type']

  const response = await fetch(`${baseUrl}/images/edits`, {
    method: 'POST',
    headers,
    body: formData
  })
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error(`IMAGE_RUNTIME_PROVIDER_FAILED_${response.status}: ${text.slice(0, 300)}`)
  }
  const payload = (await response.json()) as {
    data?: Array<{ b64_json?: string; url?: string }>
  }
  const results = extractOpenAIImages(payload)
  if (results.length === 0) throw new Error('IMAGE_RUNTIME_EMPTY_RESULT')
  return results
}

async function generateWithOpenAIImagesGeneration(
  provider: ImageGenerationArgs['provider'],
  prompt: string,
  count: number
): Promise<ImageGenerationResult[]> {
  const baseUrl = normalizeOpenAIBaseUrl(provider.baseUrl!)
  const omitKeys = new Set(provider.requestOverrides?.omitBodyKeys ?? [])
  const isGptImageModel = /^gpt-image/i.test(provider.model ?? '')

  const buildBody = (includeResponseFormat: boolean): Record<string, unknown> => {
    const body: Record<string, unknown> = {
      model: provider.model,
      prompt,
      n: count,
      ...(includeResponseFormat ? { response_format: 'b64_json' } : {}),
      ...(provider.requestOverrides?.body ?? {})
    }
    for (const key of omitKeys) {
      delete body[key]
    }
    return body
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${provider.apiKey}`,
    ...(provider.requestOverrides?.headers ?? {})
  }

  const includeResponseFormat = !isGptImageModel && !omitKeys.has('response_format')
  let response = await fetch(`${baseUrl}/images/generations`, {
    method: 'POST',
    headers,
    body: JSON.stringify(buildBody(includeResponseFormat))
  })

  if (!response.ok && includeResponseFormat && response.status === 400) {
    const errText = await response.text().catch(() => '')
    if (/response_format/i.test(errText)) {
      response = await fetch(`${baseUrl}/images/generations`, {
        method: 'POST',
        headers,
        body: JSON.stringify(buildBody(false))
      })
    } else {
      throw new Error(`IMAGE_RUNTIME_PROVIDER_FAILED_${response.status}: ${errText.slice(0, 300)}`)
    }
  }

  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error(`IMAGE_RUNTIME_PROVIDER_FAILED_${response.status}: ${text.slice(0, 300)}`)
  }
  const payload = (await response.json()) as {
    data?: Array<{ b64_json?: string; url?: string }>
  }
  const results = extractOpenAIImages(payload)
  if (results.length === 0) throw new Error('IMAGE_RUNTIME_EMPTY_RESULT')
  return results
}

export function registerImageGenerationHandlers(): void {
  registerMessagePackHandler<ImageGenerationArgs>('image:generate', async (args) => {
    const provider = args?.provider
    const prompt = typeof args?.prompt === 'string' ? args.prompt.trim() : ''
    const images = Array.isArray(args?.images) ? args.images : []
    const count = Math.max(1, Math.min(args?.count ?? 1, 4))

    if (!provider?.apiKey || !provider.model || !prompt) {
      throw new Error('IMAGE_RUNTIME_INVALID_REQUEST')
    }

    if (isGoogleNativeProvider(provider.type, provider.baseUrl)) {
      return generateWithGoogleNative(provider, prompt, images, count)
    }

    if (!provider.baseUrl) {
      throw new Error('IMAGE_RUNTIME_INVALID_REQUEST')
    }

    if (provider.type === 'openai-responses') {
      return generateWithOpenAIResponses(provider, prompt, images)
    }

    if (images.length > 0) {
      return generateWithOpenAIImagesEdit(provider, prompt, images, count)
    }

    return generateWithOpenAIImagesGeneration(provider, prompt, count)
  })
}
