import { cn } from '@renderer/lib/utils'
import type { DrawGraphEdge, DrawGraphNode } from '../../../../../shared/draw-graph'
import { buildBezierEdgePath } from './canvas-geometry'

interface GraphEdgesLayerProps {
  edges: DrawGraphEdge[]
  nodeMap: Map<string, DrawGraphNode>
  selectedEdgeId: string | null
  draftEdge: { sourceId: string; x: number; y: number } | null
  onSelectEdge: (edgeId: string) => void
}

export function GraphEdgesLayer({
  edges,
  nodeMap,
  selectedEdgeId,
  draftEdge,
  onSelectEdge
}: GraphEdgesLayerProps): React.JSX.Element {
  return (
    <svg
      className="pointer-events-none absolute left-0 top-0 overflow-visible"
      width="1"
      height="1"
    >
      {edges.map((edge) => {
        const source = nodeMap.get(edge.source)
        const target = nodeMap.get(edge.target)
        if (!source || !target) return null
        const sx = source.x + source.width
        const sy = source.y + Math.max(source.height, 120) / 2
        const tx = target.x
        const ty = target.y + Math.max(target.height, 120) / 2
        const d = buildBezierEdgePath(sx, sy, tx, ty)
        const isSelectedEdge = selectedEdgeId === edge.id
        return (
          <g key={edge.id} data-graph-edge="true" className="pointer-events-auto cursor-pointer">
            <path
              d={d}
              fill="none"
              stroke="transparent"
              strokeWidth="14"
              onClick={(event) => {
                event.stopPropagation()
                onSelectEdge(edge.id)
              }}
            />
            <path
              d={d}
              fill="none"
              stroke="currentColor"
              strokeWidth={isSelectedEdge ? 3 : 2}
              className={cn(
                'transition-colors',
                isSelectedEdge ? 'text-primary' : 'text-primary/55 hover:text-primary'
              )}
            />
          </g>
        )
      })}
      {draftEdge
        ? (() => {
            const source = nodeMap.get(draftEdge.sourceId)
            if (!source) return null
            const sx = source.x + source.width
            const sy = source.y + Math.max(source.height, 120) / 2
            return (
              <path
                d={buildBezierEdgePath(sx, sy, draftEdge.x, draftEdge.y)}
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeDasharray="6 4"
                className="text-primary"
              />
            )
          })()
        : null}
    </svg>
  )
}
