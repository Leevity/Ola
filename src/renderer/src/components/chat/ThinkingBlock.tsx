import { memo, useState, useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { BrainCircuit } from 'lucide-react'
import Markdown from 'react-markdown'
import { MONO_FONT } from '@renderer/lib/constants'
import { cn } from '@renderer/lib/utils'
import { useSettingsStore } from '@renderer/stores/settings-store'
import {
  getLiveOutputComponentClass,
  getLiveOutputCursorClass,
  getLiveOutputDotClass,
  getLiveOutputSurfaceClass,
  getLiveOutputThinkingClass
} from '@renderer/lib/live-output-animation'
import {
  openMarkdownHref,
  resolveLocalFilePath,
  openLocalFilePath,
  MARKDOWN_REHYPE_PLUGINS,
  MARKDOWN_REMARK_PLUGINS
} from '@renderer/lib/preview/viewers/markdown-components'
import { useStreamingRenderPool } from '@renderer/hooks/use-typewriter'
import { CollapsibleHeightPanel } from './CollapsibleHeightPanel'
import { ExecutionSurface, RowChevron, RowIcon, RowText } from './ExecutionSurface'

interface ThinkingBlockProps {
  thinking: string
  isStreaming?: boolean
  startedAt?: number
  completedAt?: number
}

export const ThinkingBlock = memo(function ThinkingBlock({
  thinking,
  isStreaming = false,
  startedAt,
  completedAt
}: ThinkingBlockProps): React.JSX.Element | null {
  const { t } = useTranslation('chat')
  const liveOutputAnimationStyle = useSettingsStore((s) => s.liveOutputAnimationStyle)
  const isThinking = isStreaming && !completedAt
  const renderPool = useStreamingRenderPool(thinking, isThinking, liveOutputAnimationStyle)
  const liveComponentClassName = isThinking
    ? getLiveOutputComponentClass(liveOutputAnimationStyle)
    : ''
  const hasThinkingContent = thinking.trim().length > 0
  const defaultCollapsed = !isThinking && hasThinkingContent

  const [collapsed, setCollapsed] = useState(defaultCollapsed)
  const [liveElapsed, setLiveElapsed] = useState(0)
  const contentRef = useRef<HTMLDivElement>(null)

  // Live timer while thinking
  useEffect(() => {
    if (!isThinking || !startedAt) return
    const tick = (): void => setLiveElapsed(Math.round((Date.now() - startedAt) / 1000))
    tick()
    const interval = setInterval(tick, 1000)
    return () => clearInterval(interval)
  }, [isThinking, startedAt])

  useEffect(() => {
    if (!isThinking || !hasThinkingContent || !contentRef.current) return
    contentRef.current.scrollTop = contentRef.current.scrollHeight
  }, [hasThinkingContent, isThinking, renderPool.text])

  if (!isThinking && !hasThinkingContent) {
    return null
  }

  const expanded = isThinking || (hasThinkingContent && !collapsed)

  // Compute duration label from persisted timestamps
  const persistedDuration =
    startedAt && completedAt ? Math.round((completedAt - startedAt) / 1000) : null

  const durationLabel =
    persistedDuration !== null
      ? t('thinking.thoughtFor', { seconds: persistedDuration })
      : isThinking && liveElapsed > 0
        ? t('thinking.thinkingFor', { seconds: liveElapsed })
        : isThinking
          ? t('thinking.thinkingEllipsis')
          : t('thinking.thoughts')
  const headerLabel = isThinking
    ? t('thinking.deepThinking', { defaultValue: 'Thinking deeply' })
    : t('thinking.deepThought', { defaultValue: 'Thought deeply' })

  const compactElapsedLabel =
    liveElapsed > 0 ? t('thinking.elapsedSeconds', { seconds: liveElapsed }) : ''

  return (
    <ExecutionSurface className={cn('my-1', liveComponentClassName)}>
      <button
        type="button"
        onClick={() => {
          if (isThinking) return
          setCollapsed((v) => !v)
        }}
        title={durationLabel}
        aria-expanded={expanded}
        className="group/row flex min-h-[26px] w-full items-center gap-2 bg-transparent py-0.5 pl-[21px] pr-1 text-left transition-colors hover:bg-foreground/5 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        <RowIcon
          className={cn('text-muted-foreground', isThinking && 'animate-pulse text-foreground')}
        >
          <BrainCircuit className="size-[13px]" />
        </RowIcon>
        <RowText tone="action" className="min-w-0 flex-1 truncate">
          {headerLabel}
        </RowText>
        <RowChevron expanded={expanded} />
      </button>

      <CollapsibleHeightPanel
        open={expanded}
        collapseMotion="scroll-up"
        className="mt-1 overflow-hidden"
      >
        {/* The one border thinking keeps: a thin vertical rule that separates it from the answer. */}
        <div className="max-w-full border-l border-(--workbench-stroke) pb-1 pl-3 text-sm leading-7 text-muted-foreground/75">
          {hasThinkingContent ? (
            <div ref={contentRef} className="max-h-80 overflow-y-auto">
              {isThinking ? (
                <div
                  className={`${getLiveOutputSurfaceClass(liveOutputAnimationStyle)} whitespace-pre-wrap break-words leading-relaxed`}
                  data-render-pool-size={renderPool.poolSize}
                  data-rendered-length={renderPool.renderedLength}
                  data-target-length={renderPool.targetLength}
                >
                  {renderPool.text}
                  <span className={getLiveOutputCursorClass(liveOutputAnimationStyle)} />
                </div>
              ) : (
                <div className="[&_ol]:my-3 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-2 [&_ul]:my-3 [&_ul]:list-disc [&_ul]:pl-5 [&_li]:my-1">
                  <Markdown
                    remarkPlugins={MARKDOWN_REMARK_PLUGINS}
                    rehypePlugins={MARKDOWN_REHYPE_PLUGINS}
                    components={{
                      a: ({ href, children, ...props }) => (
                        <a
                          {...props}
                          href={href}
                          className="text-primary underline underline-offset-2 hover:text-primary/80 break-all"
                          onClick={(event) => {
                            if (!href) return
                            const handled = openMarkdownHref(href)
                            if (handled) event.preventDefault()
                          }}
                        >
                          {children}
                        </a>
                      ),
                      code: ({ children, className, ...props }) => {
                        const isInline = !className
                        if (isInline) {
                          const code = String(children ?? '').replace(/\n$/, '')
                          const resolvedPath = resolveLocalFilePath(code)
                          if (resolvedPath) {
                            return (
                              <button
                                type="button"
                                className="cursor-pointer rounded bg-muted px-1 py-0.5 text-xs font-mono text-primary underline-offset-2 hover:underline"
                                style={{ fontFamily: MONO_FONT }}
                                title={resolvedPath}
                                onClick={() => {
                                  void openLocalFilePath(code)
                                }}
                              >
                                {children}
                              </button>
                            )
                          }
                          return (
                            <code
                              className="rounded bg-muted px-1 py-0.5 text-xs font-mono"
                              style={{ fontFamily: MONO_FONT }}
                              {...props}
                            >
                              {children}
                            </code>
                          )
                        }
                        return (
                          <code className={className} style={{ fontFamily: MONO_FONT }} {...props}>
                            {children}
                          </code>
                        )
                      }
                    }}
                  >
                    {thinking}
                  </Markdown>
                </div>
              )}
            </div>
          ) : (
            <div
              role="status"
              aria-live="polite"
              className={`thinking-live-status ${getLiveOutputThinkingClass(liveOutputAnimationStyle)}`}
            >
              <span className="thinking-live-dots" aria-hidden="true">
                <span
                  className={getLiveOutputDotClass(liveOutputAnimationStyle)}
                  style={{ animationDelay: '0ms' }}
                />
                <span
                  className={getLiveOutputDotClass(liveOutputAnimationStyle)}
                  style={{ animationDelay: '150ms' }}
                />
                <span
                  className={getLiveOutputDotClass(liveOutputAnimationStyle)}
                  style={{ animationDelay: '300ms' }}
                />
              </span>
              <span className="thinking-live-label">
                {t('thinking.pending', { defaultValue: 'Thinking' })}
              </span>
              {liveElapsed > 0 && (
                <span className="thinking-live-meta" aria-label={durationLabel}>
                  {compactElapsedLabel}
                </span>
              )}
            </div>
          )}
        </div>
      </CollapsibleHeightPanel>
    </ExecutionSurface>
  )
})

ThinkingBlock.displayName = 'ThinkingBlock'
