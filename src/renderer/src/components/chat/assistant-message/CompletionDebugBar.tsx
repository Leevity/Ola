import type * as React from 'react'
import { useState, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { Bug, CircleHelp, Info } from 'lucide-react'
import type {
  ContentBlock,
  TokenUsage,
  ToolResultContent,
  RequestDebugInfo
} from '@renderer/lib/api/types'
import { formatCacheHitRate } from '@renderer/lib/format-tokens'
import { formatDurationMs } from '@renderer/lib/format-duration'
import { readRuntimeDebugBody } from '@renderer/lib/ipc/agent-bridge'
import { MONO_FONT } from '@renderer/lib/constants'
import { runCapabilityLabels } from '@renderer/lib/run-capability-labels'
import { LazySyntaxHighlighter } from '../LazySyntaxHighlighter'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@renderer/components/ui/dialog'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@renderer/components/ui/hover-card'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { ModelIcon } from '@renderer/components/settings/provider-icons'
import { CopyButton } from './MarkdownBody'

export function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

export interface CompletionTokenSegment {
  key: string
  label: string
  value: number
  color: string
}

export interface CompletionDetailRow {
  key: string
  label: string
  value: string
  color?: string
  hint?: string
}

export interface CompletionSummaryData {
  totalTokens: number
  totalValue: string
  estimated: boolean
  modelName?: string | null
  modelId?: string | null
  modelIcon?: string
  providerName?: string | null
  providerBuiltinId?: string
  segments: CompletionTokenSegment[]
  tokenRows: CompletionDetailRow[]
  metricRows: CompletionDetailRow[]
}

export function formatTokenMetric(value: number): string {
  const safeValue = Number.isFinite(value) ? Math.max(0, value) : 0
  if (safeValue < 1_000) return String(Math.round(safeValue))
  if (safeValue < 1_000_000) return `${(safeValue / 1_000).toFixed(1)}K`
  return `${(safeValue / 1_000_000).toFixed(safeValue < 10_000_000 ? 2 : 1)}M`
}

export function hasAccountingUsage(usage: TokenUsage | undefined): usage is TokenUsage {
  if (!usage) return false
  return [
    usage.inputTokens,
    usage.outputTokens,
    usage.billableInputTokens,
    usage.cacheCreationTokens,
    usage.cacheCreation5mTokens,
    usage.cacheCreation1hTokens,
    usage.cacheReadTokens,
    usage.reasoningTokens
  ].some((value) => typeof value === 'number' && Number.isFinite(value) && value > 0)
}

export function formatPreciseDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0s'
  if (ms < 10_000) return `${(ms / 1000).toFixed(2)}s`
  return formatDurationMs(ms)
}

export function formatThroughput(value: number): string {
  if (!Number.isFinite(value)) return '0'
  return value >= 100 ? value.toFixed(1) : value.toFixed(2)
}

/** Whole-turn span for the process fold header: `41m52s`, `12s` or `850ms`. */
export function formatTurnElapsed(durationMs: number | undefined): string | null {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 0) return null
  if (durationMs < 1000) return `${Math.round(durationMs)}ms`
  const totalSeconds = Math.round(durationMs / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return minutes > 0 ? `${minutes}m${seconds}s` : `${seconds}s`
}

function CompletionTokenSummary({
  summary,
  inline = false
}: {
  summary: CompletionSummaryData
  inline?: boolean
}): React.JSX.Element {
  const { t } = useTranslation('chat')
  const totalForSegments = summary.segments.reduce((sum, segment) => sum + segment.value, 0)
  const showDetails = summary.tokenRows.length > 0 || summary.metricRows.length > 0
  const triggerTitle = t('assistantMessage.tokenTotal', {
    defaultValue: 'Token total'
  })
  const trigger = (
    <button
      type="button"
      className="inline-flex h-6 items-center rounded-md px-1.5 text-[11px] font-medium tabular-nums text-muted-foreground/65 transition-colors hover:bg-muted/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/50"
      title={`${triggerTitle}: ${new Intl.NumberFormat().format(summary.totalTokens)}`}
    >
      {summary.estimated ? '~' : ''}
      {summary.totalValue}
    </button>
  )

  const content = !showDetails ? (
    trigger
  ) : (
    <HoverCard openDelay={120} closeDelay={120}>
      <HoverCardTrigger asChild>{trigger}</HoverCardTrigger>
      <HoverCardContent
        side="top"
        align="end"
        sideOffset={6}
        className="w-[280px] rounded-2xl border-border/60 bg-popover p-3 text-popover-foreground shadow-lg"
      >
        <div className="mb-3 flex min-w-0 items-center gap-2">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted ring-1 ring-border/60">
            <ModelIcon
              icon={summary.modelIcon}
              modelId={summary.modelId ?? undefined}
              providerBuiltinId={summary.providerBuiltinId}
              size={18}
            />
          </span>
          <div className="min-w-0">
            <div className="truncate text-xs font-medium leading-4 text-foreground">
              {summary.modelName ||
                t('assistantMessage.tokenUsage', { defaultValue: 'Token usage' })}
            </div>
            {summary.providerName || summary.modelId ? (
              <div className="truncate text-[10px] leading-3 text-muted-foreground">
                {summary.providerName ?? summary.modelId}
              </div>
            ) : null}
          </div>
        </div>

        {totalForSegments > 0 ? (
          <div className="mb-2 flex h-1.5 overflow-hidden rounded-full bg-muted">
            {summary.segments.map((segment) => {
              const width = Math.max(0, (segment.value / totalForSegments) * 100)
              if (width <= 0) return null
              return (
                <span
                  key={segment.key}
                  className="h-full"
                  title={`${segment.label}: ${segment.value}`}
                  style={{ width: `${width}%`, backgroundColor: segment.color }}
                />
              )
            })}
          </div>
        ) : null}

        <div className="space-y-1">
          {summary.tokenRows.map((row) => (
            <div key={row.key} className="flex items-center justify-between gap-4 text-xs">
              <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                {row.color ? (
                  <span
                    className="size-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: row.color }}
                  />
                ) : null}
                <span className="truncate">{row.label}</span>
              </span>
              <span className="shrink-0 font-semibold tabular-nums text-foreground">
                {row.value}
              </span>
            </div>
          ))}
        </div>

        {summary.metricRows.length > 0 ? (
          <div className="mt-2 space-y-1 border-t border-border/60 pt-2">
            {summary.metricRows.map((row) => (
              <div key={row.key} className="flex items-center justify-between gap-4 text-xs">
                <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                  <span className="truncate">{row.label}</span>
                  {row.hint ? (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <CircleHelp
                          className="size-3 shrink-0 text-muted-foreground/70"
                          aria-label={row.hint}
                        />
                      </TooltipTrigger>
                      <TooltipContent side="top" className="max-w-[220px] text-center text-xs">
                        {row.hint}
                      </TooltipContent>
                    </Tooltip>
                  ) : null}
                </span>
                <span className="shrink-0 font-semibold tabular-nums text-foreground">
                  {row.value}
                </span>
              </div>
            ))}
          </div>
        ) : null}
      </HoverCardContent>
    </HoverCard>
  )

  if (inline) return content
  return <div className="mt-1.5 flex justify-end">{content}</div>
}

export function RunCapabilityNotice({
  toolNames
}: {
  toolNames: string[]
}): React.JSX.Element | null {
  const { t } = useTranslation('chat')
  const labels = runCapabilityLabels(toolNames, (key) => t(key))
  if (!labels.length) return null
  return (
    <div className="my-2 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-border bg-muted/25 px-3 py-2 text-[12px]">
      <Info className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="font-medium text-foreground">
        {t('runCapability.notice', { defaultValue: 'Not available in this run' })}
      </span>
      <span className="text-muted-foreground">
        {t('runCapability.detail', {
          tools: labels.join(', '),
          defaultValue: 'This run left out {{tools}}; the TS runtime has no tool for it yet.'
        })}
      </span>
    </div>
  )
}

export function CompletionSummaryBar({
  summary,
  inline = false
}: {
  summary: CompletionSummaryData
  inline?: boolean
}): React.JSX.Element {
  return <CompletionTokenSummary summary={summary} inline={inline} />
}

interface DebugToolCallEntry {
  id: string
  name: string
  input: Record<string, unknown>
  result?: ToolResultContent
  isError?: boolean
}

function formatDebugJson(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

function collectDebugToolCalls(
  content: string | ContentBlock[],
  toolResults?: Map<string, { content: ToolResultContent; isError?: boolean }>
): DebugToolCallEntry[] {
  if (!Array.isArray(content)) return []

  const inlineResults = new Map<string, { content: ToolResultContent; isError?: boolean }>()
  for (const block of content) {
    if (block.type !== 'tool_result') continue
    inlineResults.set(block.toolUseId, {
      content: block.content,
      isError: block.isError
    })
  }

  return content
    .filter(
      (block): block is Extract<ContentBlock, { type: 'tool_use' }> => block.type === 'tool_use'
    )
    .map((block) => {
      const result = toolResults?.get(block.id) ?? inlineResults.get(block.id)
      return {
        id: block.id,
        name: block.name,
        input: block.input,
        ...(result
          ? {
              result: result.content,
              isError: result.isError
            }
          : {})
      }
    })
}

export function DebugToggleButton({
  debugInfo,
  content,
  toolResults
}: {
  debugInfo: RequestDebugInfo
  content: string | ContentBlock[]
  toolResults?: Map<string, { content: ToolResultContent; isError?: boolean }>
}): React.JSX.Element {
  const [show, setShow] = useState(false)
  const [bodyText, setBodyText] = useState<string | null>(null)
  const [bodyLoading, setBodyLoading] = useState(false)
  const [bodyLoadError, setBodyLoadError] = useState<string | null>(null)

  useEffect(() => {
    if (!show) {
      setBodyText(null)
      setBodyLoading(false)
      setBodyLoadError(null)
      return
    }

    let cancelled = false
    setBodyLoadError(null)

    if (debugInfo.body) {
      setBodyText(debugInfo.body)
      setBodyLoading(false)
      return
    }

    setBodyText(null)
    if (!debugInfo.bodyRef) {
      setBodyLoading(false)
      return
    }

    setBodyLoading(true)
    readRuntimeDebugBody(debugInfo.bodyRef)
      .then((body) => {
        if (!cancelled) {
          setBodyText(body)
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setBodyLoadError(error instanceof Error ? error.message : 'Debug body is unavailable')
        }
      })
      .finally(() => {
        if (!cancelled) {
          setBodyLoading(false)
        }
      })

    return () => {
      cancelled = true
    }
  }, [debugInfo.body, debugInfo.bodyRef, show])

  const bodyFormatted = (() => {
    if (!bodyText) return null
    try {
      return JSON.stringify(JSON.parse(bodyText), null, 2)
    } catch {
      return bodyText
    }
  })()
  const toolCalls = show ? collectDebugToolCalls(content, toolResults) : []
  const cacheShapeRows = [
    { label: 'Prompt cache key hash', value: debugInfo.promptCacheKeyHash },
    {
      label: 'Request body bytes',
      value: typeof debugInfo.bodyBytes === 'number' ? String(debugInfo.bodyBytes) : undefined
    },
    { label: 'System hash', value: debugInfo.systemHash },
    { label: 'Tools hash', value: debugInfo.toolsHash },
    { label: 'Message prefix hash', value: debugInfo.messagePrefixHash },
    {
      label: 'Tool count',
      value: typeof debugInfo.toolCount === 'number' ? String(debugInfo.toolCount) : undefined
    },
    {
      label: 'Cache read',
      value:
        typeof debugInfo.cacheReadRatio === 'number'
          ? formatCacheHitRate(debugInfo.cacheReadRatio)
          : undefined
    }
  ].filter(
    (row): row is { label: string; value: string } =>
      typeof row.value === 'string' && row.value.length > 0
  )

  return (
    <>
      <button
        type="button"
        onClick={() => setShow(true)}
        aria-label="Debug"
        title="Debug"
        className={`flex items-center gap-1 rounded px-1 py-0.5 text-[11px] transition-colors ${show ? 'bg-orange-500/10 text-orange-500' : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground'}`}
      >
        <Bug className="size-3.5" />
        <span>Debug</span>
      </button>
      <Dialog open={show} onOpenChange={setShow}>
        <DialogContent className="flex max-h-[80vh] max-w-[90vw] flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl">
          <DialogHeader className="border-b bg-muted/30 px-4 py-2.5 pr-10 text-left">
            <DialogTitle className="flex items-center gap-2 text-xs font-medium">
              <Bug className="size-3.5 text-orange-500" />
              <span>Request Debug</span>
            </DialogTitle>
          </DialogHeader>
          <div className="flex-1 overflow-y-auto">
            <div
              className="space-y-1.5 border-b px-4 py-2 text-[11px]"
              style={{ fontFamily: MONO_FONT }}
            >
              <div className="flex gap-2">
                <span className="text-muted-foreground/60 shrink-0">URL</span>
                <span className="text-foreground break-all">{debugInfo.url}</span>
              </div>
              <div className="flex gap-2">
                <span className="text-muted-foreground/60 shrink-0">Method</span>
                <span className="text-foreground">{debugInfo.method}</span>
              </div>
              <div className="flex gap-2">
                <span className="text-muted-foreground/60 shrink-0">Time</span>
                <span className="text-foreground">
                  {new Date(debugInfo.timestamp).toLocaleTimeString()}
                </span>
              </div>
            </div>
            {cacheShapeRows.length > 0 ? (
              <div
                className="space-y-1.5 border-b px-4 py-2 text-[11px]"
                style={{ fontFamily: MONO_FONT }}
              >
                <div className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  Cache Shape
                </div>
                <div className="grid gap-1 sm:grid-cols-2">
                  {cacheShapeRows.map((row) => (
                    <div key={row.label} className="flex min-w-0 gap-2">
                      <span className="shrink-0 text-muted-foreground/60">{row.label}</span>
                      <span className="min-w-0 break-all text-foreground">{row.value}</span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
            {bodyFormatted || bodyLoading || bodyLoadError ? (
              <div>
                <div className="flex items-center justify-between border-b bg-muted/20 px-4 py-1.5">
                  <span className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                    Last Request Body
                  </span>
                  {bodyFormatted ? <CopyButton text={bodyFormatted} /> : null}
                </div>
                {bodyFormatted ? (
                  <LazySyntaxHighlighter
                    language="json"
                    customStyle={{
                      margin: 0,
                      padding: '12px 16px',
                      fontSize: '11px',
                      fontFamily: MONO_FONT,
                      background: 'transparent',
                      wordBreak: 'break-all',
                      whiteSpace: 'pre-wrap'
                    }}
                    codeTagProps={{ style: { fontFamily: MONO_FONT } }}
                  >
                    {bodyFormatted}
                  </LazySyntaxHighlighter>
                ) : (
                  <div className="px-4 py-3 text-[11px] text-muted-foreground">
                    {bodyLoading ? 'Loading request body...' : bodyLoadError}
                  </div>
                )}
              </div>
            ) : null}
            <div>
              <div className="flex items-center justify-between border-b bg-muted/20 px-4 py-1.5">
                <span className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  Tool Calls In This Message
                </span>
                {toolCalls.length > 0 ? (
                  <span className="text-[10px] text-muted-foreground">
                    {toolCalls.length} call{toolCalls.length === 1 ? '' : 's'}
                  </span>
                ) : null}
              </div>
              {toolCalls.length === 0 ? (
                <div className="px-4 py-3 text-[11px] text-muted-foreground">
                  No tool calls were produced by this assistant message. The request body may still
                  contain available tool definitions; actual tool calls appear only after the model
                  emits them.
                </div>
              ) : (
                <div className="divide-y">
                  {toolCalls.map((toolCall) => {
                    const inputText = formatDebugJson(toolCall.input)
                    const resultText =
                      toolCall.result === undefined ? null : formatDebugJson(toolCall.result)
                    return (
                      <div key={toolCall.id} className="space-y-2 px-4 py-3">
                        <div className="flex min-w-0 items-center gap-2 text-[11px]">
                          <span className="rounded bg-orange-500/10 px-1.5 py-0.5 font-medium text-orange-500">
                            {toolCall.name}
                          </span>
                          <span className="min-w-0 break-all text-muted-foreground">
                            {toolCall.id}
                          </span>
                          {toolCall.isError ? (
                            <span className="ml-auto shrink-0 rounded bg-destructive/10 px-1.5 py-0.5 text-destructive">
                              error
                            </span>
                          ) : null}
                        </div>
                        <div className="overflow-hidden rounded border">
                          <div className="border-b bg-muted/20 px-2 py-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                            Input
                          </div>
                          <LazySyntaxHighlighter
                            language="json"
                            customStyle={{
                              margin: 0,
                              padding: '8px',
                              fontSize: '11px',
                              fontFamily: MONO_FONT,
                              background: 'transparent',
                              wordBreak: 'break-all',
                              whiteSpace: 'pre-wrap'
                            }}
                            codeTagProps={{ style: { fontFamily: MONO_FONT } }}
                          >
                            {inputText}
                          </LazySyntaxHighlighter>
                        </div>
                        {resultText !== null ? (
                          <div className="overflow-hidden rounded border">
                            <div className="border-b bg-muted/20 px-2 py-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                              Result
                            </div>
                            <LazySyntaxHighlighter
                              language="json"
                              customStyle={{
                                margin: 0,
                                padding: '8px',
                                fontSize: '11px',
                                fontFamily: MONO_FONT,
                                background: 'transparent',
                                wordBreak: 'break-all',
                                whiteSpace: 'pre-wrap'
                              }}
                              codeTagProps={{ style: { fontFamily: MONO_FONT } }}
                            >
                              {resultText}
                            </LazySyntaxHighlighter>
                          </div>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
