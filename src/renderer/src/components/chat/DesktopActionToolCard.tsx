import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AnimatePresence, motion } from 'framer-motion'
import {
  ChevronDown,
  Eye,
  ExternalLink,
  Loader2,
  MousePointerClick,
  OctagonX,
  Sparkles,
  TriangleAlert
} from 'lucide-react'
import type { ToolCallStatus } from '@renderer/lib/agent/types'
import type { ImageBlock, TextBlock, ToolResultContent } from '@renderer/lib/api/types'
import { decodeStructuredToolResult } from '@renderer/lib/tools/tool-result-format'
import { ImagePreview } from './ImagePreview'

export const DESKTOP_ENGINE_TOOL_NAMES = new Set([
  'desktop_observe',
  'desktop_act',
  'desktop_open',
  'desktop_guide',
  'desktop_stop'
])

export function isDesktopEngineToolName(name: string): boolean {
  return DESKTOP_ENGINE_TOOL_NAMES.has(name)
}

interface DesktopActionToolCardProps {
  name: string
  input: Record<string, unknown>
  output?: ToolResultContent
  status: ToolCallStatus | 'completed'
  error?: string
}

const CONTENT_TRANSITION = {
  duration: 0.22,
  ease: 'easeInOut' as const
}

const ITEM_TRANSITION = {
  duration: 0.2,
  ease: 'easeOut' as const
}

function parseErrorMessage(output: ToolResultContent | undefined): string | null {
  if (typeof output !== 'string') return null
  const parsed = decodeStructuredToolResult(output)
  if (parsed && !Array.isArray(parsed) && typeof parsed.error === 'string' && parsed.error.trim()) {
    return parsed.error
  }
  return null
}

function parseStructuredOutput(
  output: ToolResultContent | undefined
): Record<string, unknown> | null {
  if (typeof output !== 'string') return null
  const parsed = decodeStructuredToolResult(output)
  return parsed && !Array.isArray(parsed) ? parsed : null
}

function getToolIcon(name: string): React.JSX.Element {
  if (name === 'desktop_observe') return <Eye className="size-4" />
  if (name === 'desktop_act') return <MousePointerClick className="size-4" />
  if (name === 'desktop_open') return <ExternalLink className="size-4" />
  if (name === 'desktop_guide') return <Sparkles className="size-4" />
  return <OctagonX className="size-4" />
}

export function DesktopActionToolCard({
  name,
  input,
  output,
  status,
  error
}: DesktopActionToolCardProps): React.JSX.Element {
  const { t } = useTranslation('chat')
  const parsedError = error || parseErrorMessage(output)
  const isRunning = status === 'streaming' || status === 'pending_approval' || status === 'running'
  const [collapsed, setCollapsed] = useState(!isRunning)
  const hasError = status === 'error' || Boolean(parsedError)
  const jsonOutput = parseStructuredOutput(output)

  const { images, notes } = useMemo(() => {
    if (!Array.isArray(output)) {
      return { images: [] as ImageBlock[], notes: [] as TextBlock[] }
    }

    return {
      images: output.filter((block): block is ImageBlock => block.type === 'image'),
      notes: output.filter((block): block is TextBlock => block.type === 'text')
    }
  }, [output])

  const summary = (() => {
    if (name === 'desktop_observe') {
      const app =
        typeof jsonOutput?.frontmostApp === 'string'
          ? jsonOutput.frontmostApp
          : typeof jsonOutput?.app === 'string'
            ? jsonOutput.app
            : typeof input.app === 'string'
              ? input.app
              : typeof input.target === 'string'
                ? input.target
                : ''
      return app
        ? t('toolCall.desktop.desktop_observe.summaryApp', {
            app,
            defaultValue: 'Observe {{app}}'
          })
        : t('toolCall.desktop.desktop_observe.summary', { defaultValue: 'Inspect screen' })
    }
    if (name === 'desktop_act') {
      if (input.desktopInteractionKind === 'takeover_confirm') {
        const target = typeof input.targetApp === 'string' ? input.targetApp : 'target app'
        return t('toolCall.desktop.desktop_act.takeoverConfirm', {
          target,
          defaultValue: 'Foreground takeover: {{target}}'
        })
      }
      if (input.desktopInteractionKind === 'paused_for_user') {
        return t('toolCall.desktop.desktop_act.pausedForUser', {
          defaultValue: 'Paused for your manual operation'
        })
      }
      const steps = Array.isArray(input.steps) ? input.steps : []
      const firstKind =
        steps.length > 0 &&
        steps[0] &&
        typeof steps[0] === 'object' &&
        typeof (steps[0] as Record<string, unknown>).kind === 'string'
          ? String((steps[0] as Record<string, unknown>).kind)
          : ''
      const action =
        steps.length > 1 && firstKind
          ? `${firstKind} (+${steps.length - 1})`
          : firstKind || (typeof input.action === 'string' ? input.action : 'act')
      return t('toolCall.desktop.desktop_act.summary', {
        action,
        defaultValue: 'Action: {{action}}'
      })
    }
    if (name === 'desktop_open') {
      const target =
        typeof input.target === 'string'
          ? input.target
          : typeof input.app === 'string'
            ? input.app
            : typeof input.url === 'string'
              ? input.url
              : ''
      return t('toolCall.desktop.desktop_open.summary', {
        target: target || 'target',
        defaultValue: 'Open {{target}}'
      })
    }
    if (name === 'desktop_guide') {
      const count = Array.isArray(input.shapes)
        ? input.shapes.length
        : Array.isArray(input.markers)
          ? input.markers.length
          : 1
      return t('toolCall.desktop.desktop_guide.summary', {
        count,
        defaultValue: 'Guide ({{count}})'
      })
    }
    return t('toolCall.desktop.desktop_stop.summary', { defaultValue: 'Emergency stop' })
  })()

  return (
    <motion.div
      layout
      className="overflow-hidden rounded-xl border bg-background shadow-sm transition-shadow hover:shadow-md"
      transition={CONTENT_TRANSITION}
    >
      <div className="flex items-center justify-between border-b bg-muted/30 px-4 py-3">
        <div className="flex items-center gap-2">
          <motion.span
            className="rounded-lg bg-primary/10 p-2 text-primary"
            animate={
              isRunning
                ? {
                    scale: [1, 1.06, 1],
                    rotate: [0, -4, 4, 0]
                  }
                : { scale: 1, rotate: 0 }
            }
            transition={
              isRunning ? { duration: 1.8, repeat: Infinity, ease: 'easeInOut' } : ITEM_TRANSITION
            }
          >
            {getToolIcon(name)}
          </motion.span>
          <div>
            <p className="text-sm font-medium">
              {t(`toolCall.desktop.${name}.title`, { defaultValue: name })}
            </p>
            <motion.p
              key={`${name}-${status}-${hasError ? 'error' : 'ok'}`}
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              transition={ITEM_TRANSITION}
              className="text-[11px] text-muted-foreground"
            >
              {isRunning
                ? t('toolCall.desktop.running', { defaultValue: 'Running' })
                : hasError
                  ? t('toolCall.desktop.failed', { defaultValue: 'Failed' })
                  : t('toolCall.desktop.completed', { defaultValue: 'Completed' })}
            </motion.p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">
            {summary}
          </span>
          <motion.button
            type="button"
            whileTap={{ scale: 0.96 }}
            onClick={() => setCollapsed((value) => !value)}
            className="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <span>
              {collapsed
                ? t('action.showMore', { ns: 'common', defaultValue: 'Show more' })
                : t('action.showLess', { ns: 'common', defaultValue: 'Show less' })}
            </span>
            <motion.span animate={{ rotate: collapsed ? 0 : 180 }} transition={ITEM_TRANSITION}>
              <ChevronDown className="size-3" />
            </motion.span>
          </motion.button>
        </div>
      </div>

      <AnimatePresence initial={false}>
        {!collapsed ? (
          <motion.div
            key="desktop-tool-content"
            layout
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={CONTENT_TRANSITION}
            className="overflow-hidden"
          >
            <div className="space-y-4 px-4 py-4">
              {isRunning ? (
                <motion.div
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={ITEM_TRANSITION}
                  className="flex items-center gap-2 rounded-lg border border-dashed px-3 py-3 text-sm text-muted-foreground"
                >
                  <Loader2 className="size-4 animate-spin" />
                  <span>
                    {t('toolCall.desktop.executing', {
                      defaultValue: 'Executing desktop action...'
                    })}
                  </span>
                </motion.div>
              ) : null}

              {hasError ? (
                <motion.div
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={ITEM_TRANSITION}
                  className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-3 text-sm text-destructive"
                >
                  <div className="flex items-center gap-2">
                    <TriangleAlert className="size-4" />
                    <span>{parsedError}</span>
                  </div>
                </motion.div>
              ) : null}

              {images.length > 0 ? (
                <div className="space-y-3">
                  <p className="text-xs font-medium text-muted-foreground">
                    {t('toolCall.desktop.screenshot.preview', { defaultValue: 'Screen preview' })}
                  </p>
                  {images.map((image, index) => {
                    const src =
                      image.source.type === 'base64' && image.source.data
                        ? `data:${image.source.mediaType || 'image/png'};base64,${image.source.data}`
                        : (image.source.url ?? '')
                    if (!src && !image.source.filePath) return null
                    return (
                      <ImagePreview
                        key={`${image.source.filePath ?? src}-${index}`}
                        src={src}
                        alt={`Desktop screenshot ${index + 1}`}
                        filePath={image.source.filePath}
                      />
                    )
                  })}
                </div>
              ) : null}

              <div className="space-y-2">
                <p className="text-xs font-medium text-muted-foreground">
                  {t('toolCall.desktop.input', { defaultValue: 'Input' })}
                </p>
                <pre className="overflow-x-auto rounded-lg bg-muted/20 px-3 py-2 text-xs text-foreground whitespace-pre-wrap break-words">
                  {JSON.stringify(input, null, 2)}
                </pre>
              </div>

              {jsonOutput ? (
                <div className="space-y-2">
                  <p className="text-xs font-medium text-muted-foreground">
                    {t('toolCall.desktop.output', { defaultValue: 'Output' })}
                  </p>
                  <pre className="overflow-x-auto rounded-lg bg-muted/20 px-3 py-2 text-xs text-foreground whitespace-pre-wrap break-words">
                    {JSON.stringify(jsonOutput, null, 2)}
                  </pre>
                </div>
              ) : null}

              {notes.length > 0 ? (
                <div className="space-y-2">
                  <p className="text-xs font-medium text-muted-foreground">
                    {t('toolCall.desktop.notes', { defaultValue: 'Notes' })}
                  </p>
                  {notes.map((note, index) => (
                    <p
                      key={`${note.text}-${index}`}
                      className="rounded-lg bg-muted/20 px-3 py-2 text-xs leading-relaxed text-muted-foreground whitespace-pre-wrap break-words"
                    >
                      {note.text}
                    </p>
                  ))}
                </div>
              ) : null}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </motion.div>
  )
}
