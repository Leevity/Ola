import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { Copy, Check, Square, FileCode, Search, FolderTree, Folder, File } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@renderer/lib/utils'
import type { ToolCallStatus } from '@renderer/lib/agent/types'
import type { ImageBlock, TextBlock, ToolResultContent } from '@renderer/lib/api/types'
import { decodeStructuredToolResult } from '@renderer/lib/tools/tool-result-format'
import { MONO_FONT } from '@renderer/lib/constants'
import { estimateTokens, formatTokens } from '@renderer/lib/format-tokens'
import { writeSvgStringToClipboard } from '@renderer/lib/utils/image-clipboard'
import { writeTextToClipboard } from '@renderer/lib/utils/clipboard'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { IPC } from '@renderer/lib/ipc/channels'
import { useAgentStore } from '@renderer/stores/agent-store'
import { useUIStore } from '@renderer/stores/ui-store'
import { Button } from '@renderer/components/ui/button'
import { useChatActions } from '@renderer/hooks/use-chat-actions'
import { LazySyntaxHighlighter } from '../LazySyntaxHighlighter'
import { ImagePreview } from '../ImagePreview'
import {
  WIDGET_BRIDGE_SOURCE,
  appendLiveShellOutput,
  buildShellPromptLine,
  buildStoredShellOutput,
  buildWidgetDocument,
  detectLang,
  formatSearchEngineLabel,
  getBashInputTerminalId,
  getImageBlockPreviewSrc,
  getSearchVisualState,
  getShellCwd,
  getShellInputCommand,
  normalizeLiveShellChunk,
  normalizeShellResult,
  normalizeWidgetPayload,
  parseGlobOutput,
  parseGrepOutput,
  parseLsEntries,
  stripReadLineNumbers,
  type LiveShellOutputState,
  type SearchOutputMeta,
  type SearchVisualState
} from './tool-call-formatters'

export function CopyBtn({ text, title }: { text: string; title?: string }): React.JSX.Element {
  const [copied, setCopied] = React.useState(false)
  return (
    <button
      onClick={() => {
        void writeTextToClipboard(text).then((ok) => {
          if (!ok) return
          setCopied(true)
          setTimeout(() => setCopied(false), 1500)
        })
      }}
      className="ml-auto rounded p-0.5 text-muted-foreground hover:text-foreground transition-colors"
      title={title ?? 'Copy'}
    >
      {copied ? <Check className="size-3 text-green-500" /> : <Copy className="size-3" />}
    </button>
  )
}

export function ImageOutputBlock({
  output
}: {
  output: ToolResultContent
}): React.JSX.Element | null {
  const { t } = useTranslation('chat')
  if (!Array.isArray(output)) return null
  const images = output.filter((b): b is ImageBlock => b.type === 'image')
  const notes = output.filter((b): b is TextBlock => b.type === 'text' && b.text.trim().length > 0)
  if (images.length === 0) return null
  return (
    <div className="space-y-3">
      {images.map((img, i) => {
        const src = getImageBlockPreviewSrc(img)
        if (!src && !img.source.filePath) return null
        return (
          <div
            key={`${img.source.filePath ?? img.source.url ?? img.source.data?.slice(0, 48) ?? i}-${i}`}
          >
            <div className="mb-1 flex items-center gap-1.5">
              <p className="text-xs font-medium text-muted-foreground">{t('toolCall.image')}</p>
              <span className="text-[9px] text-muted-foreground/55">{img.source.mediaType}</span>
            </div>
            <ImagePreview src={src} alt="Tool output" filePath={img.source.filePath} />
          </div>
        )
      })}
      {notes.length > 0 && (
        <div className="space-y-1">
          {notes.map((note, index) => (
            <p
              key={`${note.text}-${index}`}
              className="rounded-md bg-muted/20 px-2.5 py-2 text-xs leading-relaxed text-muted-foreground whitespace-pre-wrap break-words"
            >
              {note.text}
            </p>
          ))}
        </div>
      )}
    </div>
  )
}

function SvgWidgetCopyButton({ svg }: { svg: string }): React.JSX.Element {
  const { t } = useTranslation('chat')
  const [copied, setCopied] = React.useState(false)
  const [copying, setCopying] = React.useState(false)
  const resetTimerRef = React.useRef<number | null>(null)

  React.useEffect(() => {
    return () => {
      if (resetTimerRef.current != null) {
        window.clearTimeout(resetTimerRef.current)
      }
    }
  }, [])

  const handleCopy = React.useCallback(async (): Promise<void> => {
    if (copying || !svg.trim()) return

    try {
      setCopying(true)
      await writeSvgStringToClipboard(svg)
      setCopied(true)
      toast.success(t('toolCall.widget.imageCopied'))

      if (resetTimerRef.current != null) {
        window.clearTimeout(resetTimerRef.current)
      }
      resetTimerRef.current = window.setTimeout(() => {
        setCopied(false)
        resetTimerRef.current = null
      }, 1500)
    } catch (error) {
      console.error('[Widget] Copy SVG image failed:', error)
      toast.error(t('toolCall.widget.copyImageFailed'))
    } finally {
      setCopying(false)
    }
  }, [copying, svg, t])

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      className="absolute right-2 top-2 z-20 size-8 border border-border/60 bg-background/85 text-muted-foreground shadow-sm backdrop-blur hover:bg-background hover:text-foreground disabled:opacity-60"
      onClick={() => void handleCopy()}
      disabled={copying || !svg.trim()}
      title={copied ? t('toolCall.widget.copied') : t('toolCall.widget.copyImage')}
      aria-label={copied ? t('toolCall.widget.copied') : t('toolCall.widget.copyImage')}
    >
      {copied ? <Check className="size-3.5 text-green-500" /> : <Copy className="size-3.5" />}
    </Button>
  )
}

export function WidgetOutputBlock({
  input,
  status
}: {
  input: Record<string, unknown>
  status: ToolCallStatus | 'completed'
}): React.JSX.Element | null {
  const { t } = useTranslation('chat')
  const isExecuting = status === 'streaming' || status === 'running'
  const payload = normalizeWidgetPayload(input)
  const hasPayload = Boolean(payload)
  const defaultLoadingMessage = t('toolCall.widget.rendering')
  const loadingMessages =
    payload?.loadingMessages && payload.loadingMessages.length > 0
      ? payload.loadingMessages
      : [defaultLoadingMessage]
  const iframeRef = React.useRef<HTMLIFrameElement>(null)
  const resizeRafRef = React.useRef<number | null>(null)
  const lastAppliedHeightRef = React.useRef<number>(0)
  const [loaded, setLoaded] = React.useState(false)
  const [frameHeight, setFrameHeight] = React.useState(240)
  const [loadingIndex, setLoadingIndex] = React.useState(0)
  const frameKey = payload ? `${payload.title}:${payload.kind}` : 'widget-empty'
  const pendingWidgetCodeRef = React.useRef('')
  const lastPostedWidgetCodeRef = React.useRef('')
  const { sendMessage } = useChatActions()

  const postWidgetCode = React.useCallback((code: string): void => {
    const frameWindow = iframeRef.current?.contentWindow
    if (!frameWindow || !code || code === lastPostedWidgetCodeRef.current) return
    lastPostedWidgetCodeRef.current = code
    frameWindow.postMessage(
      {
        source: WIDGET_BRIDGE_SOURCE,
        type: 'update_code',
        code
      },
      '*'
    )
  }, [])

  React.useEffect(() => {
    setLoaded(false)
    setLoadingIndex(0)
    setFrameHeight(payload?.kind === 'svg' ? 320 : 420)
    lastPostedWidgetCodeRef.current = ''
  }, [payload?.kind])

  React.useEffect(() => {
    pendingWidgetCodeRef.current = payload?.widgetCode ?? ''
    if (loaded && payload?.widgetCode) {
      postWidgetCode(payload.widgetCode)
    }
  }, [loaded, payload?.widgetCode, postWidgetCode])

  React.useEffect(() => {
    if (!hasPayload || loadingMessages.length <= 1 || loaded) return
    const timer = window.setInterval(() => {
      setLoadingIndex((index) => (index + 1) % loadingMessages.length)
    }, 1400)
    return () => window.clearInterval(timer)
  }, [hasPayload, loaded, loadingMessages.length])

  React.useEffect(() => {
    const handleMessage = (event: MessageEvent): void => {
      if (event.source !== iframeRef.current?.contentWindow) return
      const data = event.data
      if (!data || typeof data !== 'object') return
      if ((data as { source?: unknown }).source !== WIDGET_BRIDGE_SOURCE) return

      const type = (data as { type?: unknown }).type
      if (type === 'ready') {
        setLoaded(true)
        postWidgetCode(pendingWidgetCodeRef.current)
        return
      }

      if (type === 'resize') {
        const nextHeight = (data as { height?: unknown }).height
        if (typeof nextHeight === 'number' && Number.isFinite(nextHeight)) {
          const normalizedHeight = Math.max(80, nextHeight)
          if (Math.abs(normalizedHeight - lastAppliedHeightRef.current) >= 0.5) {
            lastAppliedHeightRef.current = normalizedHeight
            if (resizeRafRef.current != null) {
              window.cancelAnimationFrame(resizeRafRef.current)
            }
            resizeRafRef.current = window.requestAnimationFrame(() => {
              setFrameHeight(normalizedHeight)
              resizeRafRef.current = null
            })
          }
        }
        return
      }

      if (type === 'send_prompt') {
        const text = (data as { text?: unknown }).text
        if (typeof text === 'string' && text.trim()) {
          void sendMessage(text.trim())
        }
      }
    }

    window.addEventListener('message', handleMessage)
    return () => {
      window.removeEventListener('message', handleMessage)
      if (resizeRafRef.current != null) {
        window.cancelAnimationFrame(resizeRafRef.current)
        resizeRafRef.current = null
      }
    }
  }, [postWidgetCode, sendMessage])

  if (!payload) return null
  if (!payload.widgetCode) {
    return isExecuting ? null : (
      <div className="my-2 text-xs text-muted-foreground/60">
        {t('toolCall.widget.waitingCode')}
      </div>
    )
  }

  const isPending = isExecuting && !loaded
  const loadingMessage = loadingMessages[loadingIndex] ?? defaultLoadingMessage

  return (
    <div className="my-2">
      <div
        className="relative overflow-hidden bg-transparent"
        style={{ width: '100%', border: 'none', backgroundColor: 'transparent' }}
      >
        <div
          className="w-full overflow-hidden bg-transparent leading-none"
          style={{ lineHeight: 0, fontSize: 0 }}
        >
          <iframe
            key={frameKey}
            ref={iframeRef}
            title={payload.title}
            sandbox="allow-scripts allow-forms"
            srcDoc={buildWidgetDocument(payload)}
            className="block border-0 bg-transparent transition-[height] duration-200"
            style={{
              width: 'calc(100% + 1px)',
              height: `${frameHeight}px`,
              marginRight: '-1px',
              verticalAlign: 'top',
              backgroundColor: 'transparent',
              colorScheme: 'dark'
            }}
          />
          {payload.kind === 'svg' ? <SvgWidgetCopyButton svg={payload.widgetCode} /> : null}
        </div>
        {isPending && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-background/70 backdrop-blur-[1px]">
            <div className="rounded-md bg-background/90 px-3 py-2 text-xs text-muted-foreground shadow-sm">
              {loadingMessage}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

export function OutputBlock({ output }: { output: string }): React.JSX.Element {
  const { t } = useTranslation('chat')
  const [expanded, setExpanded] = React.useState(false)
  const isLong = output.length > 500
  const displayed = isLong && !expanded ? output.slice(0, 500) + '…' : output
  return (
    <div>
      <div className="mb-1 flex items-center">
        <p className="text-xs font-medium text-muted-foreground">{t('toolCall.output')}</p>
        <CopyBtn text={output} />
      </div>
      <pre
        className="max-h-48 overflow-auto whitespace-pre-wrap break-words text-xs font-mono"
        style={{ fontFamily: MONO_FONT }}
      >
        {displayed}
      </pre>
      {isLong && (
        <button
          onClick={() => setExpanded(!expanded)}
          className="mt-1 text-[10px] text-muted-foreground hover:text-foreground transition-colors"
        >
          {expanded
            ? t('action.showLess', { ns: 'common' })
            : t('toolCall.showAll', { chars: output.length, lines: output.split('\n').length })}
        </button>
      )}
    </div>
  )
}

export function ReadOutputBlock({
  output,
  filePath
}: {
  output: string
  filePath: string
}): React.JSX.Element {
  const { t } = useTranslation('chat')
  const [expanded, setExpanded] = React.useState(false)
  // fs:read-file may prefix each line as "1\tcode"; the visible preview should stay copyable.
  const rawContent = stripReadLineNumbers(output)
  const lines = rawContent.split('\n')
  const isLong = lines.length > 40
  const displayed = isLong && !expanded ? lines.slice(0, 40).join('\n') : rawContent
  const lang = detectLang(filePath)
  return (
    <div>
      <div className="mb-1 flex items-center gap-1.5">
        <FileCode className="size-3 text-blue-500 dark:text-blue-400" />
        <span
          className="cursor-pointer truncate text-xs font-medium text-sky-600 transition-colors hover:text-sky-700 dark:text-muted-foreground dark:hover:text-blue-400"
          title={t('toolCall.clickToInsert', { path: filePath })}
          onClick={() => {
            const short = filePath.split(/[\\/]/).slice(-2).join('/')
            import('@renderer/stores/ui-store').then(({ useUIStore }) =>
              useUIStore.getState().setPendingInsertText(short)
            )
          }}
        >
          {filePath.split(/[\\/]/).slice(-2).join('/')}
        </span>
        <span className="text-[9px] text-muted-foreground/55 font-mono">
          {lang} · {t('toolCall.lineCount', { count: lines.length })}
        </span>
        <CopyBtn text={rawContent} />
      </div>
      <LazySyntaxHighlighter
        language={lang}
        showLineNumbers
        customStyle={{
          margin: 0,
          padding: '0.5rem',
          borderRadius: '0.375rem',
          fontSize: '11px',
          maxHeight: '300px',
          overflow: 'auto',
          fontFamily: MONO_FONT
        }}
        codeTagProps={{ style: { fontFamily: 'inherit' } }}
      >
        {displayed}
      </LazySyntaxHighlighter>
      {isLong && (
        <button
          onClick={() => setExpanded(!expanded)}
          className="mt-1 text-[10px] text-muted-foreground hover:text-foreground transition-colors"
        >
          {expanded
            ? t('toolCall.showFirst40')
            : t('toolCall.showAllLines', { count: lines.length })}
        </button>
      )}
    </div>
  )
}

export function BashOutputBlock({
  name,
  output,
  input,
  toolUseId,
  status
}: {
  name: string
  output: string
  input: Record<string, unknown>
  toolUseId?: string
  status: ToolCallStatus | 'completed'
}): React.JSX.Element {
  const { t } = useTranslation('chat')
  const openDetailPanel = useUIStore((s) => s.openDetailPanel)
  const sendBackgroundProcessInput = useAgentStore((s) => s.sendBackgroundProcessInput)
  const stopBackgroundProcess = useAgentStore((s) => s.stopBackgroundProcess)
  const abortForegroundShellExec = useAgentStore((s) => s.abortForegroundShellExec)
  const foregroundExec = useAgentStore((s) =>
    toolUseId ? s.foregroundShellExecByToolUseId[toolUseId] : undefined
  )
  const foregroundExecId =
    foregroundExec?.execId ??
    ((status === 'running' || status === 'streaming') && toolUseId ? toolUseId : undefined)
  const [liveShellOutput, setLiveShellOutput] = React.useState<LiveShellOutputState>({
    execId: null,
    text: ''
  })
  const terminalRef = React.useRef<HTMLPreElement>(null)

  React.useEffect(() => {
    if (!foregroundExecId || (status !== 'running' && status !== 'streaming')) {
      setLiveShellOutput((current) =>
        current.execId === null ? current : { execId: null, text: '' }
      )
      return
    }

    setLiveShellOutput({ execId: foregroundExecId, text: '' })
    return ipcClient.on(IPC.SHELL_OUTPUT, (payload) => {
      const data = payload as { execId?: unknown; chunk?: unknown; stream?: unknown }
      const chunk = data.chunk
      if (data.execId !== foregroundExecId || typeof chunk !== 'string') return
      setLiveShellOutput((current) => appendLiveShellOutput(current, foregroundExecId, chunk))
    })
  }, [foregroundExecId, status])

  const parsed = React.useMemo(() => {
    const obj = decodeStructuredToolResult(output)
    return normalizeShellResult(obj)
  }, [output])

  const processId = parsed?.processId ? String(parsed.processId) : null
  const process = useAgentStore((s) => (processId ? s.backgroundProcesses[processId] : undefined))
  const inputTerminalId = React.useMemo(() => getBashInputTerminalId(input), [input])
  const isProcessRunning = process?.status === 'running'
  const exitCode = process?.exitCode ?? parsed?.exitCode
  const statusText = process ? t(`toolCall.processStatus.${process.status}`) : null
  const canStopForegroundExec =
    !process && status === 'running' && !!toolUseId && !!foregroundExecId

  const liveText = liveShellOutput.execId === foregroundExecId ? liveShellOutput.text : ''
  const storedText = parsed ? buildStoredShellOutput(parsed) : normalizeLiveShellChunk(output)
  const rawText = process
    ? process.output
    : liveText.length > storedText.length
      ? liveText
      : storedText
  const command = getShellInputCommand(input, foregroundExec?.command ?? parsed?.command)
  const cwd = getShellCwd(input, foregroundExec?.cwd ?? parsed?.cwd)
  const promptLine = buildShellPromptLine(name, cwd, command)
  const text = rawText ? `${promptLine}\n${rawText.replace(/^\n+/, '')}` : promptLine
  const lineCount = text.split('\n').length
  const tokenCount = React.useMemo(() => estimateTokens(text), [text])

  React.useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const el = terminalRef.current
      if (!el) return
      el.scrollTop = el.scrollHeight
    })
    return () => window.cancelAnimationFrame(frame)
  }, [])

  return (
    <div className="space-y-2">
      <div className="overflow-hidden rounded-xl border border-zinc-800 bg-[#0b0d10] shadow-none">
        <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] bg-[#111418] px-3 py-2">
          <div className="flex items-center gap-2">
            <span className="text-[12px] font-medium text-zinc-200">{t('toolCall.shell')}</span>
            {processId ? (
              <span className="rounded-md border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.5 text-[9px] text-zinc-500">
                {processId}
              </span>
            ) : null}
            {inputTerminalId ? (
              <span className="rounded-md border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.5 text-[9px] text-zinc-500">
                {inputTerminalId}
              </span>
            ) : null}
          </div>
          <div className="flex items-center gap-1.5">
            <CopyBtn text={text} />
          </div>
        </div>

        <pre
          ref={terminalRef}
          className="max-h-[360px] min-h-[220px] overflow-auto whitespace-pre-wrap break-words px-3 py-2.5 text-[11px] leading-5 text-zinc-100"
          style={{ fontFamily: MONO_FONT }}
        >
          {text}
        </pre>

        {(statusText || exitCode !== undefined || lineCount > 0) && (
          <div className="flex items-center justify-between gap-2 border-t border-white/[0.08] bg-[#111418] px-3 py-2">
            <span className="text-[10px] text-zinc-500">
              {t('toolCall.lineCount', { count: lineCount })} ·{' '}
              {t('toolCall.tokenCount', { value: formatTokens(tokenCount) })}
            </span>
            <div className="flex items-center gap-2 text-[11px]">
              {statusText && exitCode === undefined ? (
                <span
                  className={cn(
                    'rounded-full px-2 py-0.5',
                    process?.status === 'running'
                      ? 'bg-blue-500/12 text-blue-300'
                      : process?.status === 'error'
                        ? 'bg-destructive/10 text-destructive'
                        : 'bg-white/[0.06] text-zinc-400'
                  )}
                >
                  {statusText}
                </span>
              ) : null}
              {exitCode !== undefined ? (
                exitCode === 0 ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-emerald-300">
                    <Check className="size-3" />
                    {t('toolCall.success')}
                  </span>
                ) : (
                  <span className="rounded-full bg-destructive/10 px-2 py-0.5 text-destructive">
                    {t('toolCall.exitCode', { code: exitCode })}
                  </span>
                )
              ) : null}
            </div>
          </div>
        )}
      </div>

      {process ? (
        <div className="mt-2 flex items-center gap-1.5">
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-[10px]"
            onClick={() => openDetailPanel({ type: 'terminal', processId: process.id })}
          >
            {t('toolCall.openSession')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="h-6 px-2 text-[10px]"
            disabled={!isProcessRunning}
            onClick={() => void sendBackgroundProcessInput(process.id, '\u0003', false)}
          >
            {t('toolCall.sendCtrlC')}
          </Button>
          <Button
            variant="destructive"
            size="sm"
            className="h-6 gap-1 px-2 text-[10px]"
            disabled={!isProcessRunning}
            onClick={() => void stopBackgroundProcess(process.id)}
          >
            <Square className="size-2.5 fill-current" />
            {t('toolCall.stopProcess')}
          </Button>
        </div>
      ) : null}

      {canStopForegroundExec ? (
        <div className="mt-2 flex items-center gap-1.5">
          <Button
            variant="destructive"
            size="sm"
            className="h-6 gap-1 px-2 text-[10px]"
            onClick={() => {
              if (!toolUseId) return
              void abortForegroundShellExec(toolUseId)
            }}
          >
            <Square className="size-2.5 fill-current" />
            {t('toolCall.stopProcess')}
          </Button>
        </div>
      ) : null}
    </div>
  )
}

function HighlightText({ text, pattern }: { text: string; pattern?: string }): React.JSX.Element {
  if (!pattern) return <>{text}</>
  let parts: string[] | null = null
  try {
    const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const re = new RegExp(`(${escaped})`, 'gi')
    parts = text.split(re)
  } catch {
    parts = null
  }
  if (!parts || parts.length <= 1) return <>{text}</>
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <span
            key={i}
            className="rounded-sm bg-amber-200/70 px-px text-amber-900 dark:bg-amber-500/25 dark:text-amber-200"
          >
            {part}
          </span>
        ) : (
          <span key={i}>{part}</span>
        )
      )}
    </>
  )
}

export function SearchStateBadge({ state }: { state: SearchVisualState }): React.JSX.Element {
  const { t } = useTranslation('chat')
  const config =
    state === 'error'
      ? {
          label: t('toolCall.searchState.error'),
          className: 'border-destructive/30 bg-destructive/10 text-destructive'
        }
      : state === 'warning'
        ? {
            label: t('toolCall.searchState.warning'),
            className: 'border-amber-400/30 bg-amber-400/10 text-amber-500'
          }
        : state === 'found'
          ? {
              label: t('toolCall.searchState.found'),
              className: 'border-emerald-400/30 bg-emerald-400/10 text-emerald-500'
            }
          : {
              label: t('toolCall.searchState.noMatches'),
              className: 'border-muted-foreground/20 bg-muted/40 text-muted-foreground'
            }

  return (
    <span
      className={cn('rounded-full border px-1.5 py-0.5 text-[9px] font-medium', config.className)}
    >
      {config.label}
    </span>
  )
}

function SearchEmptyState(): React.JSX.Element {
  const { t } = useTranslation('chat')
  return (
    <div className="rounded-md border border-border/60 bg-muted/20 px-3 py-2 text-[11px] text-muted-foreground">
      {t('toolCall.searchState.noMatches')}
    </div>
  )
}

function SearchMetaHint({ meta }: { meta: SearchOutputMeta }): React.JSX.Element | null {
  const { t } = useTranslation('chat')
  const notes = [
    meta.error,
    meta.truncated
      ? t('toolCall.searchState.truncated', {
          reason: meta.limitReason ? `: ${meta.limitReason}` : ''
        })
      : null,
    meta.timedOut ? t('toolCall.searchState.timedOut') : null,
    ...meta.warnings
  ].filter((item): item is string => typeof item === 'string' && item.length > 0)

  if (notes.length === 0) return null

  return (
    <div className="mt-1 text-[10px] text-amber-600/80 dark:text-amber-400/80">
      {notes.join(' · ')}
    </div>
  )
}

export function GrepOutputBlock({
  output,
  pattern
}: {
  output: string
  pattern?: string
}): React.JSX.Element {
  const { t } = useTranslation('chat')
  const parsed = React.useMemo(() => parseGrepOutput(output), [output])

  // Group by file - must be called before early return to maintain hook order
  const groups = React.useMemo(() => {
    if (!parsed) return []
    const map = new Map<
      string,
      Array<{ line?: number; column?: number; text: string; count?: number }>
    >()
    for (const r of parsed.matches) {
      const list = map.get(r.file) ?? []
      list.push({ line: r.line, column: r.column, text: r.text, count: r.count })
      map.set(r.file, list)
    }
    return Array.from(map.entries())
  }, [parsed])

  if (!parsed) return <OutputBlock output={output} />
  if (parsed.matches.length === 0 && parsed.meta.error) return <OutputBlock output={output} />
  if (parsed.matches.length === 0 && parsed.output?.trim()) {
    return <OutputBlock output={parsed.output} />
  }

  const matchCount = parsed.matches.length
  const visualState = getSearchVisualState(parsed.meta, matchCount)
  const engineLabel = formatSearchEngineLabel(parsed.meta.engine)
  const copyText = output

  return (
    <div>
      <div className="mb-1 flex items-center gap-1.5">
        <Search className="size-3 text-amber-500 dark:text-amber-400" />
        <p className="text-xs font-medium text-muted-foreground">{t('toolCall.grepResults')}</p>
        <SearchStateBadge state={visualState} />
        {engineLabel && (
          <span className="rounded border border-border/70 bg-muted/40 px-1.5 py-0.5 text-[9px] text-muted-foreground">
            {engineLabel}
          </span>
        )}
        {pattern && (
          <span className="text-[9px] font-mono text-amber-600/70 dark:text-amber-400/50">
            /{pattern}/
          </span>
        )}
        <span className="text-[9px] text-muted-foreground/55">
          {t('toolCall.matchesInFiles', { matches: matchCount, files: groups.length })}
        </span>
        <CopyBtn text={copyText} />
      </div>
      <SearchMetaHint meta={parsed.meta} />
      {groups.length === 0 ? (
        <SearchEmptyState />
      ) : (
        <div
          className="max-h-72 overflow-auto rounded-md border border-border/70 bg-zinc-50 text-[11px] font-mono divide-y divide-border/70 dark:bg-zinc-950 dark:divide-zinc-800"
          style={{ fontFamily: MONO_FONT }}
        >
          {groups.map(([file, matches]) => (
            <div key={file} className="px-2 py-1.5">
              <div
                className="text-sky-600 truncate mb-0.5 cursor-pointer hover:text-sky-700 transition-colors dark:text-blue-400/70 dark:hover:text-blue-300"
                title={t('toolCall.clickToInsert', { path: file })}
                onClick={() => {
                  const short = file.split(/[\\/]/).slice(-2).join('/')
                  import('@renderer/stores/ui-store').then(({ useUIStore }) =>
                    useUIStore.getState().setPendingInsertText(short)
                  )
                }}
              >
                {file.split(/[\\/]/).slice(-3).join('/')}
              </div>
              {matches.map((m, i) => (
                <div key={i} className="flex gap-2 text-foreground/70 dark:text-zinc-400">
                  <span className="w-12 shrink-0 select-none text-right text-muted-foreground/70 dark:text-zinc-600">
                    {typeof m.count === 'number'
                      ? m.count
                      : typeof m.line === 'number'
                        ? m.column
                          ? `${m.line}:${m.column}`
                          : m.line
                        : ''}
                  </span>
                  <span className="truncate">
                    {m.text ? <HighlightText text={m.text} pattern={pattern} /> : null}
                  </span>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export function GlobOutputBlock({ output }: { output: string }): React.JSX.Element {
  const { t } = useTranslation('chat')
  const maxVisibleItems = 200
  const parsed = React.useMemo(() => parseGlobOutput(output), [output])
  if (!parsed) return <OutputBlock output={output} />
  if (parsed.matches.length === 0 && parsed.meta.error) return <OutputBlock output={output} />
  const visibleItems = parsed.matches.slice(0, maxVisibleItems)
  const hiddenCount = Math.max(0, parsed.matches.length - visibleItems.length)
  const visualState = getSearchVisualState(parsed.meta, parsed.matches.length)

  return (
    <div>
      <div className="mb-1 flex items-center gap-1.5">
        <span className="text-[10px] font-medium text-zinc-500 dark:text-zinc-400">
          {t('permission.toolLabels.Glob')}
        </span>
        <SearchStateBadge state={visualState} />
        <span className="text-[9px] text-muted-foreground">
          {t('toolCall.pathCount', { count: parsed.matches.length })}
        </span>
        <CopyBtn text={parsed.matches.join('\n')} />
      </div>
      <SearchMetaHint meta={parsed.meta} />
      {visibleItems.length === 0 ? (
        <SearchEmptyState />
      ) : (
        <div
          className="max-h-48 space-y-0.5 overflow-auto rounded-xl border border-border/70 bg-zinc-50 px-3 py-2 text-[11px] font-mono text-zinc-700 dark:border-white/[0.06] dark:bg-[#111214] dark:text-zinc-400"
          style={{ fontFamily: MONO_FONT }}
        >
          {visibleItems.map((p, i) => (
            <div
              key={i}
              className="truncate cursor-pointer text-sky-600 transition-colors hover:text-sky-700 dark:text-sky-300 dark:hover:text-sky-200"
              title={t('toolCall.clickToInsert', { path: p })}
              onClick={() => {
                const short = p.split(/[\\/]/).slice(-2).join('/')
                import('@renderer/stores/ui-store').then(({ useUIStore }) =>
                  useUIStore.getState().setPendingInsertText(short)
                )
              }}
            >
              {p}
            </div>
          ))}
          {hiddenCount > 0 && (
            <div className="pt-1 text-[10px] text-muted-foreground">
              {t('toolCall.moreResultsHidden', { shown: visibleItems.length, hidden: hiddenCount })}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export function LSOutputBlock({ output }: { output: string }): React.JSX.Element {
  const { t } = useTranslation('chat')
  const parsed = React.useMemo(() => parseLsEntries(output), [output])
  if (!parsed || !Array.isArray(parsed)) return <OutputBlock output={output} />

  const dirs = parsed.filter((e) => e.type === 'directory')
  const files = parsed.filter((e) => e.type === 'file')

  return (
    <div>
      <div className="mb-1 flex items-center gap-1.5">
        <FolderTree className="size-3 text-amber-500 dark:text-amber-400" />
        <p className="text-xs font-medium text-muted-foreground">
          {t('toolCall.directoryListing')}
        </p>
        <span className="text-[9px] text-muted-foreground/55">
          {t('toolCall.foldersAndFiles', { folders: dirs.length, files: files.length })}
        </span>
        <CopyBtn text={parsed.map((e) => e.name).join('\n')} />
      </div>
      <div
        className="max-h-48 overflow-auto rounded-md border border-border/70 bg-zinc-50 px-3 py-2 text-[11px] font-mono space-y-0.5 dark:bg-zinc-950"
        style={{ fontFamily: MONO_FONT }}
      >
        {dirs.map((e) => (
          <div
            key={e.name}
            className="flex items-center gap-1.5 text-amber-600/80 dark:text-amber-400/70"
          >
            <Folder className="size-3 shrink-0" />
            <span>{e.name}/</span>
          </div>
        ))}
        {files.map((e) => (
          <div
            key={e.name}
            className="flex cursor-pointer items-center gap-1.5 text-foreground/70 transition-colors hover:text-sky-600 dark:text-zinc-400 dark:hover:text-blue-400"
            title={t('toolCall.clickToInsert', { path: e.path || e.name })}
            onClick={() => {
              const short = (e.path || e.name).split(/[\\/]/).slice(-2).join('/')
              import('@renderer/stores/ui-store').then(({ useUIStore }) =>
                useUIStore.getState().setPendingInsertText(short)
              )
            }}
          >
            <File className="size-3 shrink-0 text-zinc-500" />
            <span>{e.name}</span>
          </div>
        ))}
      </div>
    </div>
  )
}
