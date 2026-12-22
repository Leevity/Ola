import type { DrawGraphNode } from '../../../../../shared/draw-graph'
import type { CropAspectPreset } from './CanvasInspector'

export interface CanvasViewport {
  x: number
  y: number
  zoom: number
}

export function clampZoom(zoom: number): number {
  return Math.min(2.5, Math.max(0.25, zoom))
}

/**
 * Generates a smooth horizontal cubic Bézier SVG path from a source port to a target port.
 */
export function buildBezierEdgePath(sx: number, sy: number, tx: number, ty: number): string {
  const dx = Math.abs(tx - sx)
  const curvature = Math.max(48, Math.min(220, dx * 0.45))
  const c1x = sx + curvature
  const c2x = tx - curvature
  return `M ${sx} ${sy} C ${c1x} ${sy}, ${c2x} ${ty}, ${tx} ${ty}`
}

/**
 * Computes a bounding box covering all nodes with padding.
 */
export function computeCanvasBounds(nodes: DrawGraphNode[]): {
  minX: number
  minY: number
  maxX: number
  maxY: number
  width: number
  height: number
} {
  if (nodes.length === 0) {
    return { minX: 0, minY: 0, maxX: 1200, maxY: 800, width: 1200, height: 800 }
  }
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const node of nodes) {
    minX = Math.min(minX, node.x)
    minY = Math.min(minY, node.y)
    maxX = Math.max(maxX, node.x + node.width)
    maxY = Math.max(maxY, node.y + Math.max(node.height, 180))
  }
  const pad = 120
  minX -= pad
  minY -= pad
  maxX += pad
  maxY += pad
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: Math.max(400, maxX - minX),
    height: Math.max(300, maxY - minY)
  }
}

/**
 * Computes pan + zoom so all nodes fit nicely within the given container dimensions.
 */
export function computeFitViewTransform(
  nodes: DrawGraphNode[],
  containerWidth: number,
  containerHeight: number
): CanvasViewport {
  if (nodes.length === 0 || containerWidth <= 0 || containerHeight <= 0) {
    return { x: 0, y: 0, zoom: 1 }
  }
  const bounds = computeCanvasBounds(nodes)
  const zoom = clampZoom(
    Math.min(containerWidth / bounds.width, containerHeight / bounds.height, 1.2)
  )
  const centerX = (bounds.minX + bounds.maxX) / 2
  const centerY = (bounds.minY + bounds.maxY) / 2
  return {
    zoom,
    x: containerWidth / 2 - centerX * zoom,
    y: containerHeight / 2 - centerY * zoom
  }
}

/**
 * Computes centered crop coordinates for an image given a preset aspect ratio.
 */
export function computeCropRect(
  width: number,
  height: number,
  preset: CropAspectPreset
): { x: number; y: number; width: number; height: number } {
  if (preset === 'free') {
    return {
      x: Math.round(width * 0.1),
      y: Math.round(height * 0.1),
      width: Math.max(1, Math.round(width * 0.8)),
      height: Math.max(1, Math.round(height * 0.8))
    }
  }
  const ratioMap: Record<Exclude<CropAspectPreset, 'free'>, number> = {
    '1:1': 1,
    '16:9': 16 / 9,
    '9:16': 9 / 16,
    '4:3': 4 / 3
  }
  const targetRatio = ratioMap[preset]
  const currentRatio = width / height
  let cropW = width
  let cropH = height
  if (currentRatio > targetRatio) {
    cropW = Math.round(height * targetRatio)
  } else {
    cropH = Math.round(width / targetRatio)
  }
  cropW = Math.max(1, Math.min(width, cropW))
  cropH = Math.max(1, Math.min(height, cropH))
  return {
    x: Math.round((width - cropW) / 2),
    y: Math.round((height - cropH) / 2),
    width: cropW,
    height: cropH
  }
}
