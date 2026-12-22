import { nanoid } from 'nanoid'
import type {
  AIModelConfig,
  AIProvider,
  ProviderConfig,
  ResponsesImageGenerationQuality,
  StreamEvent
} from '@renderer/lib/api/types'
import type { ImageAttachment } from '@renderer/lib/image-attachments'
import type { DrawGifInputSnapshot, DrawRun, DrawRunImage } from '@renderer/lib/draw-history'
import { isProviderAvailableForModelSelection } from '@renderer/stores/provider-store'
import { resolveDrawProviderConfig } from '@renderer/lib/draw-model-resolver'

export interface ProviderModelGroup {
  provider: AIProvider
  models: AIModelConfig[]
}

export function toOptionValue(providerId: string, modelId: string): string {
  return `${providerId}::${modelId}`
}

export function fromOptionValue(value: string): { providerId: string; modelId: string } {
  const separatorIndex = value.indexOf('::')
  if (separatorIndex === -1) {
    return { providerId: '', modelId: '' }
  }

  return {
    providerId: value.slice(0, separatorIndex),
    modelId: value.slice(separatorIndex + 2)
  }
}

export function normalizeImageSrc(event: StreamEvent): DrawRunImage | null {
  const imageBlock = event.imageBlock
  if (!imageBlock) return null

  const src =
    imageBlock.source.type === 'base64'
      ? `data:${imageBlock.source.mediaType || 'image/png'};base64,${imageBlock.source.data}`
      : (imageBlock.source.url ?? '')

  if (!src) return null

  return {
    id: nanoid(),
    src,
    mediaType: imageBlock.source.mediaType,
    filePath: imageBlock.source.filePath
  }
}

export function appendPreviewImageFallback(run: DrawRun): DrawRunImage[] {
  if (!run.previewImage) {
    return run.images
  }

  if (run.images.some((image) => image.src === run.previewImage?.src)) {
    return run.images
  }

  return [
    ...run.images,
    {
      ...run.previewImage,
      id: nanoid(),
      kind: run.previewImage.kind ?? 'generated'
    }
  ]
}

export function pickFastTextModel(
  providers: AIProvider[]
): { provider: AIProvider; model: AIModelConfig; config: ProviderConfig } | null {
  const enabledProviders = providers.filter(
    (provider) =>
      isProviderAvailableForModelSelection(provider) &&
      provider.models.some((model) => model.enabled && (model.category ?? 'chat') === 'chat')
  )

  const provider =
    enabledProviders.find((candidate) =>
      candidate.models.some(
        (model) =>
          model.enabled &&
          (model.category ?? 'chat') === 'chat' &&
          (model.id.includes('haiku') ||
            model.id.includes('4o-mini') ||
            model.id.includes('gpt-4o-mini'))
      )
    ) ?? enabledProviders[0]

  if (!provider) return null

  const model =
    provider.models.find(
      (candidate) =>
        candidate.enabled &&
        (candidate.category ?? 'chat') === 'chat' &&
        (candidate.id.includes('haiku') ||
          candidate.id.includes('4o-mini') ||
          candidate.id.includes('gpt-4o-mini'))
    ) ??
    provider.models.find(
      (candidate) => candidate.enabled && (candidate.category ?? 'chat') === 'chat'
    )

  if (!model) return null

  const config = resolveDrawProviderConfig(provider.id, model.id)
  if (!config) return null

  return { provider, model, config }
}

export function formatTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit'
  })
}

export function formatElapsedSeconds(elapsedMs: number): string {
  const seconds = Math.max(0, elapsedMs) / 1000
  return seconds < 10 ? seconds.toFixed(1) : Math.round(seconds).toString()
}

export const GIF_GRID_SIZE = 768
export const GIF_FRAME_DURATION_MS = 120
export const DRAW_STREAM_STORAGE_KEY = 'ola.draw.stream-preview-enabled'
export const DRAW_STREAM_PARTIAL_IMAGES = 2
export const DRAW_IMAGE_QUALITY_OPTIONS: ResponsesImageGenerationQuality[] = [
  'auto',
  'low',
  'medium',
  'high'
]
export type DrawImageSizeOption = 'auto' | '1024x1024' | '1536x1024' | '1024x1536'
export const DRAW_IMAGE_SIZE_OPTIONS: DrawImageSizeOption[] = [
  'auto',
  '1024x1024',
  '1536x1024',
  '1024x1536'
]
export const MAX_REFERENCE_IMAGES = 4
export const DRAW_PROMPT_STYLE_OPTIONS = [
  {
    id: 'photoreal',
    description: 'photorealistic photography, natural lens proportions, real materials and texture'
  },
  {
    id: 'cinematic',
    description:
      'cinematic shot design, clear depth layers, motivated lighting, dramatic composition'
  },
  {
    id: 'editorial',
    description:
      'editorial art direction, refined layout, premium color palette, magazine-ready polish'
  },
  {
    id: 'product',
    description:
      'commercial product photography, precise material finish, controlled reflections and shadows'
  },
  {
    id: 'minimalist',
    description:
      'minimal composition, ample negative space, restrained palette, clean visual hierarchy'
  },
  {
    id: 'anime',
    description:
      'anime-inspired character design, expressive silhouette, clean linework, vivid color accents'
  },
  {
    id: 'conceptArt',
    description:
      'concept art mood frame, strong silhouette, environment storytelling, painterly atmosphere'
  },
  {
    id: 'threeD',
    description:
      'stylized 3D render, tactile forms, controlled studio lighting, polished material shaders'
  },
  {
    id: 'watercolor',
    description: 'watercolor illustration, soft pigment edges, paper texture, gentle color bleeding'
  },
  {
    id: 'ink',
    description: 'ink illustration, confident line weight, high-contrast shapes, graphic detail'
  },
  {
    id: 'cyberpunk',
    description: 'cyberpunk atmosphere, neon lighting, dense urban detail, wet reflective surfaces'
  },
  {
    id: 'pixelArt',
    description:
      'pixel art style, crisp low-resolution shapes, deliberate limited palette, readable silhouette'
  }
] as const

export type DrawPromptStyleId = (typeof DRAW_PROMPT_STYLE_OPTIONS)[number]['id']

export type GenerateTarget = {
  provider: AIProvider
  model: AIModelConfig
  config: ProviderConfig
}

export interface PersistedImageAsset {
  filePath: string
  data: string
  mediaType: string
}

export interface GifPostprocessResult {
  success: boolean
  error?: string
  grid?: PersistedImageAsset
  frames?: PersistedImageAsset[]
  gif?: PersistedImageAsset
}

export function isOpenAiTransparentProvider(config: ProviderConfig): boolean {
  return (
    config.type === 'openai-images' ||
    (config.type === 'openai-responses' && config.responsesImageGeneration?.enabled !== false)
  )
}

export function supportsImageStreamPreview(config?: ProviderConfig | null): boolean {
  if (!config) return false
  return (
    config.type === 'openai-images' ||
    (config.type === 'openai-responses' && config.responsesImageGeneration?.enabled !== false)
  )
}

export function withImageStreamPreviewConfig(
  config: ProviderConfig,
  enabled: boolean
): ProviderConfig {
  if (!supportsImageStreamPreview(config)) return config

  const imageGenerationStream = {
    enabled,
    partialImages: enabled ? DRAW_STREAM_PARTIAL_IMAGES : 0
  }

  if (config.type === 'openai-responses') {
    return {
      ...config,
      imageGenerationStream,
      responsesImageGeneration: {
        ...(config.responsesImageGeneration ?? {}),
        partialImages: imageGenerationStream.partialImages
      }
    }
  }

  return {
    ...config,
    imageGenerationStream
  }
}

export function supportsImageQuality(config?: ProviderConfig | null): boolean {
  if (!config) return false
  return (
    config.type === 'openai-images' ||
    (config.type === 'openai-responses' && config.responsesImageGeneration?.enabled !== false)
  )
}

export function withImageQualityConfig(
  config: ProviderConfig,
  quality: ResponsesImageGenerationQuality
): ProviderConfig {
  if (!supportsImageQuality(config) || quality === 'auto') return config

  if (config.type === 'openai-responses') {
    return {
      ...config,
      responsesImageGeneration: {
        ...(config.responsesImageGeneration ?? {}),
        quality
      }
    }
  }

  const requestOverrides = config.requestOverrides
  return {
    ...config,
    requestOverrides: {
      headers: requestOverrides?.headers,
      omitBodyKeys: requestOverrides?.omitBodyKeys,
      body: {
        ...(requestOverrides?.body ?? {}),
        quality
      }
    }
  }
}

export function withImageSizeConfig(
  config: ProviderConfig,
  size: DrawImageSizeOption
): ProviderConfig {
  if (size === 'auto') return config

  if (config.type === 'openai-responses') {
    return {
      ...config,
      responsesImageGeneration: {
        ...(config.responsesImageGeneration ?? {}),
        size
      }
    }
  }

  const requestOverrides = config.requestOverrides
  return {
    ...config,
    requestOverrides: {
      headers: requestOverrides?.headers,
      omitBodyKeys: requestOverrides?.omitBodyKeys,
      body: {
        ...(requestOverrides?.body ?? {}),
        size
      }
    }
  }
}

export function buildGifProviderConfig(config: ProviderConfig): ProviderConfig {
  if (!isOpenAiTransparentProvider(config)) {
    return config
  }

  const requestOverrides = config.requestOverrides
  return {
    ...config,
    requestOverrides: {
      headers: requestOverrides?.headers,
      omitBodyKeys: requestOverrides?.omitBodyKeys,
      body: {
        ...(requestOverrides?.body ?? {}),
        output_format: 'png'
      }
    }
  }
}

export function toDataUrl(data: string, mediaType: string): string {
  return `data:${mediaType};base64,${data}`
}

export function attachmentToPersistableReference(image: ImageAttachment | null): {
  dataUrl: string
  mediaType: string
} | null {
  if (!image) return null
  return {
    dataUrl: image.dataUrl,
    mediaType: image.mediaType
  }
}

export function readStoredStreamPreviewEnabled(): boolean {
  try {
    return window.localStorage.getItem(DRAW_STREAM_STORAGE_KEY) === 'true'
  } catch {
    return false
  }
}

export function writeStoredStreamPreviewEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(DRAW_STREAM_STORAGE_KEY, enabled ? 'true' : 'false')
  } catch {
    // Storage can be unavailable in unusual embedded contexts; the switch still works in memory.
  }
}

export function buildGifPrompt(
  input: DrawGifInputSnapshot,
  options?: { transparentBackgroundRequested?: boolean }
): string {
  const referenceInstruction =
    input.inputMode === 'reference'
      ? `Use the attached reference image as the primary character reference. Preserve identity, silhouette, clothing, colors, and facial traits across all nine panels. Additional character notes: ${input.characterPrompt || 'none'}.`
      : `Character design: ${input.characterPrompt}.`

  return [
    'Create one single square 3x3 animation sprite sheet for a GIF workflow.',
    'Exactly 9 panels arranged in 3 columns and 3 rows.',
    'One character only, full body visible in every panel.',
    ...(options?.transparentBackgroundRequested
      ? [
          'The output must be a real PNG sprite sheet with a true alpha channel and a fully transparent background.',
          'Do not draw checkerboards, transparency grids, matte patterns, colored backdrops, shadows on a floor, or any fake transparency indicator.',
          'This is a hard requirement: output a true transparent PNG asset with alpha pixels, not a simulated transparent background.'
        ]
      : ['Use a plain, clean, uniform background with no texture or distracting pattern.']),
    'No borders, no gutters, no spacing, no captions, no text, no speech bubbles, no watermarks.',
    'Do not place panel numbers, frame markers, labels, badges, corner tags, or any text such as P1, P2, 1, 2, frame1, frame 01 in any corner or panel.',
    'Keep the same camera angle, framing, lighting, composition, character size, center position, and foot baseline across all 9 panels.',
    'The action must be a single simple continuous motion only.',
    'Do not combine multiple actions, do not switch to a second action, and do not create complex choreography.',
    'Interpret the user action as one simple motion arc and spread it across 9 consecutive frames.',
    'Each adjacent panel must differ only slightly from the previous one.',
    'Use micro-movements only: very small pose changes, very small limb displacement, very small head movement.',
    'Avoid large pose changes, big swings, jumps, squash and stretch, dramatic anticipation, or abrupt transitions.',
    'Prioritize maximum continuity and smoothness over dramatic expression.',
    'Each panel must be equal-sized and perfectly aligned for precise slicing.',
    referenceInstruction,
    `Style direction: ${input.stylePrompt}.`,
    `Single simple action to animate continuously: ${input.actionPrompt}.`,
    `The final output must be a single square image designed for exact ${GIF_GRID_SIZE}x${GIF_GRID_SIZE} normalization and left-to-right, top-to-bottom playback.`
  ].join(' ')
}

export function buildGifRunSummary(input: DrawGifInputSnapshot): string {
  const parts = [
    input.inputMode === 'reference'
      ? 'Reference image mode'
      : `Character: ${input.characterPrompt}`,
    input.inputMode === 'reference' && input.characterPrompt
      ? `Character notes: ${input.characterPrompt}`
      : null,
    `Style: ${input.stylePrompt}`,
    `Action: ${input.actionPrompt}`
  ].filter(Boolean)

  return parts.join('｜')
}

export function drawRunImageFromAsset(
  asset: PersistedImageAsset,
  kind: DrawRunImage['kind'],
  label: string,
  frameIndex?: number
): DrawRunImage {
  return {
    id: nanoid(),
    src: toDataUrl(asset.data, asset.mediaType),
    mediaType: asset.mediaType,
    filePath: asset.filePath,
    kind,
    label,
    frameIndex
  }
}

export function getGifAssets(run: DrawRun): {
  grid: DrawRunImage | null
  gif: DrawRunImage | null
  frames: DrawRunImage[]
} {
  return {
    grid: run.images.find((image) => image.kind === 'gif-grid') ?? null,
    gif: run.images.find((image) => image.kind === 'gif-output') ?? null,
    frames: run.images.filter((image) => image.kind === 'gif-frame')
  }
}

export function getRunStatusLabel(
  run: DrawRun,
  t: (key: string, options?: Record<string, unknown>) => string
): string {
  if (!run.isGenerating) {
    return run.error ? t('drawPage.failed') : t('drawPage.completed')
  }

  if (run.mode === 'gif' && run.meta?.gif?.stage === 'processing') {
    return t('drawPage.processingGif')
  }

  if (run.previewImage) {
    return t('drawPage.streamingPreviewStatus')
  }

  return t('drawPage.generating')
}

export function buildNoImageOutputDetails(
  run: DrawRun,
  t: (key: string, options?: Record<string, unknown>) => string
): string {
  const providerIdSuffix = run.meta?.providerId ? ` (${run.meta.providerId})` : ''
  const modelIdSuffix = run.meta?.modelId ? ` (${run.meta.modelId})` : ''

  return t('drawPage.noImageOutputDetails', {
    providerName: run.providerName,
    providerIdSuffix,
    modelName: run.modelName,
    modelIdSuffix,
    requestType: run.meta?.requestType?.trim() || 'unknown',
    baseUrl: run.meta?.baseUrl?.trim() || 'default'
  })
}

export function isNoImageOutputErrorMessage(message: string): boolean {
  const normalized = message.trim().toLowerCase()
  return (
    normalized.includes('no image output') ||
    normalized.includes('no image block') ||
    normalized.includes('image output') ||
    normalized.includes('模型未返回任何图片内容') ||
    normalized.includes('未返回任何图片内容') ||
    normalized.includes('没有收到可识别的图片块')
  )
}
