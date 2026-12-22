import type {
  DrawGraphAssetRef,
  DrawGraphConfigData,
  DrawGraphNode,
  DrawGraphProject
} from './draw-graph'

export interface UpstreamPromptInput {
  nodeId: string
  title: string
  text: string
}

export interface UpstreamImageInput {
  nodeId: string
  title: string
  asset: DrawGraphAssetRef
}

export interface ResolvedNodeInputs {
  /** Direct upstream nodes in edge order */
  upstreamNodes: DrawGraphNode[]
  /** Prompt segments collected from upstream `text` nodes */
  upstreamPrompts: UpstreamPromptInput[]
  /** Combined prompt (upstream text prompts + target node's own content) */
  combinedPrompt: string
  /** Upstream image assets (usable as reference images or video first/last frames) */
  referenceImages: UpstreamImageInput[]
  /** First upstream image asset (convenience for image-to-video first frame) */
  firstFrameAsset?: DrawGraphAssetRef
  /** Second upstream image asset (convenience for image-to-video last frame) */
  lastFrameAsset?: DrawGraphAssetRef
  /** Merged structured overrides from upstream `config` nodes (later edges win) */
  configOverrides: DrawGraphConfigData
}

const VALID_CONFIG_KEYS = new Set<keyof DrawGraphConfigData>([
  'providerId',
  'model',
  'size',
  'quality',
  'aspectRatio',
  'durationSeconds',
  'resolution'
])

/**
 * Extracts structured configuration overrides from a `config` node.
 * Supports both `node.config` fields and fallback JSON / `key=value` lines in `node.content`.
 */
export function parseConfigNodeOverrides(node: DrawGraphNode): DrawGraphConfigData {
  const result: DrawGraphConfigData = {}
  const trimmed = node.content.trim()

  if (trimmed) {
    // 1. Try JSON object first
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          applyRawConfigRecord(result, parsed)
        }
      } catch {
        // Fall through to key=value parsing
      }
    } else {
      // 2. Parse `key=value` or `key: value` lines
      for (const rawLine of trimmed.split(/\r?\n/)) {
        const line = rawLine.trim()
        if (!line || line.startsWith('#')) continue
        const match = line.match(/^([a-zA-Z][a-zA-Z0-9_]*)\s*[:=]\s*(.+)$/)
        if (!match) continue
        const [, rawKey, rawVal] = match
        const value = rawVal.trim().replace(/^['"]|['"]$/g, '')
        applyRawConfigRecord(result, { [rawKey]: value })
      }
    }
  }

  // Structured `node.config` fields take precedence over text content
  if (node.config) {
    applyRawConfigRecord(result, node.config as Record<string, unknown>)
  }

  return result
}

function applyRawConfigRecord(target: DrawGraphConfigData, record: Record<string, unknown>): void {
  for (const [key, rawValue] of Object.entries(record)) {
    if (!VALID_CONFIG_KEYS.has(key as keyof DrawGraphConfigData)) continue
    if (rawValue === undefined || rawValue === null || rawValue === '') continue

    if (key === 'durationSeconds') {
      const num = typeof rawValue === 'number' ? rawValue : Number(rawValue)
      if (Number.isFinite(num) && num > 0) {
        target.durationSeconds = num
      }
      continue
    }

    if (typeof rawValue === 'string') {
      const trimmed = rawValue.trim()
      if (trimmed) {
        ;(target as Record<string, unknown>)[key] = trimmed
      }
    }
  }
}

/**
 * Resolves all direct upstream inputs connected into `nodeId`:
 * - `text` nodes -> prompt segments merged ahead of the target node's own prompt
 * - `image` nodes (with `asset`) -> reference images / first & last video frames
 * - `config` nodes -> structured parameter overrides (merged in edge order)
 */
export function resolveNodeInputs(project: DrawGraphProject, nodeId: string): ResolvedNodeInputs {
  const nodeMap = new Map(project.nodes.map((node) => [node.id, node]))
  const targetNode = nodeMap.get(nodeId)

  const seenSourceIds = new Set<string>()
  const upstreamNodes: DrawGraphNode[] = []

  for (const edge of project.edges) {
    if (edge.target !== nodeId) continue
    if (edge.source === nodeId || seenSourceIds.has(edge.source)) continue
    const source = nodeMap.get(edge.source)
    if (!source) continue
    seenSourceIds.add(source.id)
    upstreamNodes.push(source)
  }

  const upstreamPrompts: UpstreamPromptInput[] = []
  const referenceImages: UpstreamImageInput[] = []
  const configOverrides: DrawGraphConfigData = {}

  for (const upstream of upstreamNodes) {
    if (upstream.kind === 'text') {
      const text = upstream.content.trim()
      if (text) {
        upstreamPrompts.push({
          nodeId: upstream.id,
          title: upstream.title,
          text
        })
      }
    } else if (upstream.kind === 'image' && upstream.asset) {
      referenceImages.push({
        nodeId: upstream.id,
        title: upstream.title,
        asset: upstream.asset
      })
    } else if (upstream.kind === 'config') {
      Object.assign(configOverrides, parseConfigNodeOverrides(upstream))
    }
  }

  const ownPrompt = targetNode?.content.trim() ?? ''
  const combinedPrompt = [
    ...upstreamPrompts.map((item) => item.text),
    ...(ownPrompt ? [ownPrompt] : [])
  ].join('\n\n')

  return {
    upstreamNodes,
    upstreamPrompts,
    combinedPrompt,
    referenceImages,
    firstFrameAsset: referenceImages[0]?.asset,
    lastFrameAsset: referenceImages[1]?.asset,
    configOverrides
  }
}
