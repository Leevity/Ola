import * as React from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { cn } from '@renderer/lib/utils'

export type TurnRailMarkerKind = 'assistant' | 'streaming' | 'summary' | 'user'

export interface TurnNavigationRailItem {
  id: string
  index: number
  preview: string
  summary: string
  sortOrder: number
  kind: TurnRailMarkerKind
  messageIds: string[]
}

const RAIL_DENSE_THRESHOLD = 28
const PREVIEW_GAP = 10
const PREVIEW_EDGE = 12

function getCompactRailGapPx(total: number): number {
  return Math.max(3.5, Math.min(9, 176 / (Math.max(2, total) - 1)))
}

function getCompactRailMarkerTop(index: number, total: number): string {
  const safeTotal = Math.max(1, total)
  const offsetPx = (index - (safeTotal - 1) / 2) * getCompactRailGapPx(safeTotal)
  return `calc(50% + ${Number(offsetPx.toFixed(2))}px)`
}

function TurnPreviewPortal({
  anchorRect,
  item
}: {
  anchorRect: DOMRect
  item: TurnNavigationRailItem
}): React.JSX.Element {
  const cardRef = React.useRef<HTMLDivElement | null>(null)
  const [position, setPosition] = React.useState<{ left: number; top: number } | null>(null)

  React.useLayoutEffect(() => {
    const place = (): void => {
      const card = cardRef.current
      if (!card) return
      const cardRect = card.getBoundingClientRect()
      const left = Math.min(
        anchorRect.right + PREVIEW_GAP,
        window.innerWidth - cardRect.width - PREVIEW_EDGE
      )
      const idealTop = anchorRect.top + anchorRect.height / 2 - cardRect.height / 2
      const top = Math.max(
        PREVIEW_EDGE,
        Math.min(idealTop, window.innerHeight - cardRect.height - PREVIEW_EDGE)
      )
      setPosition({ left, top })
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [anchorRect, item])

  return createPortal(
    <div
      ref={cardRef}
      role="tooltip"
      data-testid="turn-navigation-preview"
      style={{
        left: position ? `${position.left}px` : `${anchorRect.right + PREVIEW_GAP}px`,
        top: position ? `${position.top}px` : `${anchorRect.top}px`,
        visibility: position ? 'visible' : 'hidden'
      }}
      className="pointer-events-none fixed z-50 w-[min(280px,calc(100vw-4rem))] animate-in fade-in-0 duration-100"
    >
      <div className="overflow-hidden rounded-xl border border-border/70 bg-popover/95 px-3 py-2.5 text-popover-foreground shadow-xl backdrop-blur-xl">
        <div className="flex items-center gap-2">
          <span
            className={cn(
              'h-1.5 w-1.5 shrink-0 rounded-full',
              item.kind === 'summary'
                ? 'bg-amber-500/80'
                : item.kind === 'user' || item.kind === 'streaming'
                  ? 'bg-primary/80'
                  : 'bg-muted-foreground/70'
            )}
          />
          <div className="min-w-0 flex-1 line-clamp-1 text-[12px] font-semibold leading-5">
            {item.preview}
          </div>
        </div>
        {item.summary ? (
          <div className="mt-0.5 line-clamp-2 text-[11px] leading-[18px] text-muted-foreground">
            {item.summary}
          </div>
        ) : null}
      </div>
    </div>,
    document.body
  )
}

export function TurnNavigationRail({
  items,
  activeMessageIds,
  onJump
}: {
  items: TurnNavigationRailItem[]
  activeMessageIds: Set<string>
  onJump: (item: TurnNavigationRailItem) => void
}): React.JSX.Element | null {
  const { t } = useTranslation('chat')
  const [previewState, setPreviewState] = React.useState<{
    id: string
    rect: DOMRect
  } | null>(null)
  const dense = items.length >= RAIL_DENSE_THRESHOLD

  if (items.length < 2) return null

  const previewItem = previewState
    ? (items.find((item) => item.id === previewState.id) ?? null)
    : null

  const nearestItem = (
    clientY: number,
    target: HTMLElement
  ): { item: TurnNavigationRailItem; rect: DOMRect } | null => {
    const rect = target.getBoundingClientRect()
    if (rect.height <= 0) return null

    let nearest = items[0] ?? null
    let nearestDistance = Number.POSITIVE_INFINITY
    let nearestMarkerY = rect.top + rect.height / 2
    for (let index = 0; index < items.length; index += 1) {
      const markerY =
        rect.top +
        rect.height / 2 +
        (index - (items.length - 1) / 2) * getCompactRailGapPx(items.length)
      const distance = Math.abs(markerY - clientY)
      if (distance < nearestDistance) {
        nearestDistance = distance
        nearest = items[index] ?? null
        nearestMarkerY = markerY
      }
    }
    if (!nearest) return null
    return {
      item: nearest,
      rect: new DOMRect(rect.left, nearestMarkerY - 6, rect.width, 12)
    }
  }

  const label = (item: TurnNavigationRailItem): string => {
    const key = activeMessageIds.has(item.id)
      ? 'currentLabel'
      : item.kind === 'user'
        ? 'userLabel'
        : item.kind === 'streaming'
          ? 'streamingLabel'
          : item.kind === 'summary'
            ? 'summaryLabel'
            : 'jumpLabel'
    return t(`messageList.assistantRail.${key}`, {
      index: item.index,
      preview: item.preview,
      defaultValue: 'Jump to message {{index}}: {{preview}}'
    })
  }

  return (
    <div className="pointer-events-none absolute bottom-5 left-2 top-5 z-20 hidden md:block">
      <div className="pointer-events-none relative h-full w-6">
        {previewItem && previewState ? (
          <TurnPreviewPortal anchorRect={previewState.rect} item={previewItem} />
        ) : null}

        <div
          className={cn(
            'pointer-events-auto absolute left-0 top-0 h-full w-6',
            dense && 'cursor-pointer'
          )}
          onPointerMove={(event) => {
            if (!dense) return
            const hit = nearestItem(event.clientY, event.currentTarget)
            setPreviewState(hit ? { id: hit.item.id, rect: hit.rect } : null)
          }}
          onPointerLeave={() => dense && setPreviewState(null)}
          onClick={
            dense
              ? (event) => {
                  const hit = nearestItem(event.clientY, event.currentTarget)
                  if (hit) onJump(hit.item)
                }
              : undefined
          }
        >
          {items.map((item, index) => {
            const previewing = previewState?.id === item.id
            const marker = (
              <span
                className={cn(
                  'block h-0.5 w-3 origin-left rounded-full transition-all duration-100',
                  item.kind === 'summary'
                    ? 'bg-amber-500/55'
                    : item.kind === 'user' || item.kind === 'streaming'
                      ? 'bg-primary/65'
                      : 'bg-muted-foreground/35',
                  item.kind === 'streaming' && 'animate-pulse',
                  activeMessageIds.has(item.id)
                    ? 'scale-x-150 bg-foreground/85 opacity-100'
                    : 'opacity-65',
                  previewing && 'scale-x-[1.8] bg-foreground/95 opacity-100'
                )}
              />
            )
            return dense ? (
              <span
                key={item.id}
                className="absolute left-0 flex h-3 w-6 -translate-y-1/2 items-center justify-start"
                style={{ top: getCompactRailMarkerTop(index, items.length) }}
              >
                {marker}
              </span>
            ) : (
              <button
                key={item.id}
                type="button"
                aria-current={activeMessageIds.has(item.id) ? 'true' : undefined}
                aria-label={label(item)}
                title={item.preview}
                className="pointer-events-auto absolute left-0 flex h-4 w-6 -translate-y-1/2 items-center justify-start rounded-sm outline-none"
                style={{ top: getCompactRailMarkerTop(index, items.length) }}
                onPointerEnter={(event) =>
                  setPreviewState({
                    id: item.id,
                    rect: event.currentTarget.getBoundingClientRect()
                  })
                }
                onPointerLeave={() => setPreviewState(null)}
                onFocus={(event) =>
                  setPreviewState({
                    id: item.id,
                    rect: event.currentTarget.getBoundingClientRect()
                  })
                }
                onBlur={() => setPreviewState(null)}
                onClick={() => onJump(item)}
              >
                {marker}
              </button>
            )
          })}
        </div>
        {dense ? (
          <div className="sr-only">
            {items.map((item) => (
              <button
                key={`assistant-rail-${item.id}`}
                type="button"
                aria-label={label(item)}
                onFocus={(event) =>
                  setPreviewState({
                    id: item.id,
                    rect: event.currentTarget.getBoundingClientRect()
                  })
                }
                onBlur={() => setPreviewState(null)}
                onClick={() => onJump(item)}
              >
                {item.preview}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  )
}
