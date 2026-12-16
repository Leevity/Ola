import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, CheckCircle2, XCircle } from 'lucide-react'
import { cn } from '@renderer/lib/utils'
import type { ToolCallStatus } from '@renderer/lib/agent/types'
import type { ToolResultContent } from '@renderer/lib/api/types'
import { decodeStructuredToolResult } from '@renderer/lib/tools/tool-result-format'
import { MONO_FONT } from '@renderer/lib/constants'
import { parseExtensionToolResult } from '@renderer/lib/extensions/extension-result'
import { parseMcpExternalToolName } from '../../../../shared/mcp-tool-policy'
import { LazySyntaxHighlighter } from './LazySyntaxHighlighter'
import { inputSummary } from './tool-call-summary'
import { ExtensionToolResultCard } from './ExtensionToolResultCard'
import { CompactToolCallHeader } from './CompactToolCallHeader'
import { BashArtifactsCard } from './BashArtifactsCard'
import { CodeGraphToolCard } from './CodeGraphToolCard'
import { WebSearchBlock } from './WebSearchBlock'
import { VideoGenerationTaskCard } from './VideoGenerationTaskCard'
import {
  COMMAND_TOOL_NAMES,
  COMPACT_BUILTIN_TOOL_NAMES,
  deriveOutputError,
  detectLang,
  getBashInputTerminalId,
  getShellInputCommand,
  getToolNamespace,
  hasImageBlocks,
  isErrorOnlyOutput,
  isStructuredBashResult,
  outputAsString,
  shallowEqualRecord,
  toolResultContentEqual
} from './tool-call/tool-call-formatters'
import {
  BashOutputBlock,
  CopyBtn,
  GlobOutputBlock,
  GrepOutputBlock,
  ImageOutputBlock,
  LSOutputBlock,
  OutputBlock,
  ReadOutputBlock,
  WidgetOutputBlock
} from './tool-call/ToolCallOutputRenderers'
import { StructuredInput, ToolDetailSectionHeader } from './tool-call/ToolCallInputRenderers'
import {
  ToolStatusDot,
  buildCompactToolHeaderModel,
  compactStatusLabel,
  hasFocusedExpandedOutput
} from './tool-call/ToolCallHeaderModel'

export { ToolStatusDot, WidgetOutputBlock }

interface ToolCallCardProps {
  toolUseId?: string
  name: string
  input: Record<string, unknown>
  output?: ToolResultContent
  status: ToolCallStatus | 'completed'
  error?: string
  startedAt?: number
  completedAt?: number
  displayMode?: 'full' | 'summary' | 'hidden-detail'
}

function areToolCallCardPropsEqual(prev: ToolCallCardProps, next: ToolCallCardProps): boolean {
  return (
    prev.toolUseId === next.toolUseId &&
    prev.name === next.name &&
    prev.status === next.status &&
    prev.error === next.error &&
    prev.startedAt === next.startedAt &&
    prev.completedAt === next.completedAt &&
    prev.displayMode === next.displayMode &&
    shallowEqualRecord(prev.input, next.input) &&
    toolResultContentEqual(prev.output, next.output)
  )
}

function ToolCallCardInner({
  toolUseId,
  name,
  input,
  output,
  status,
  error,
  startedAt,
  completedAt,
  displayMode = 'full'
}: ToolCallCardProps): React.JSX.Element {
  const { t } = useTranslation('chat')
  const isProcessing = status === 'streaming' || status === 'running'
  const isActive = isProcessing || status === 'pending_approval'
  const isCommandTool = COMMAND_TOOL_NAMES.has(name)
  const isLiveCommandTool = isCommandTool && isProcessing
  const toolNamePulseClass =
    status === 'running'
      ? 'tool-name-live-pulse tool-name-live-pulse--running'
      : status === 'streaming'
        ? 'tool-name-live-pulse tool-name-live-pulse--streaming'
        : null
  const hasVisualOutput = hasImageBlocks(output)
  const isReadTextTool = name === 'Read' && !hasVisualOutput
  const shouldForceOpen =
    displayMode === 'full' || isActive || hasVisualOutput || status === 'error' || Boolean(error)
  const [open, setOpen] = React.useState(shouldForceOpen && !isReadTextTool)
  // Text Read output can be large; only mount it after the user opens the Read card.
  const [readTextOutputRevealed, setReadTextOutputRevealed] = React.useState(false)
  const prevIsActiveRef = React.useRef(isActive)
  const wasLiveCommandToolRef = React.useRef(isLiveCommandTool)
  const toggleOpen = React.useCallback(() => {
    if (isLiveCommandTool) return
    if (name === 'Read' && !open) {
      setReadTextOutputRevealed(true)
    }
    setOpen((current) => !current)
  }, [isLiveCommandTool, name, open])

  React.useEffect(() => {
    if (shouldForceOpen && !isReadTextTool) {
      setOpen(true)
      prevIsActiveRef.current = isActive
      wasLiveCommandToolRef.current = isLiveCommandTool
      return
    }
    if (isLiveCommandTool) {
      setOpen(true)
      prevIsActiveRef.current = isActive
      wasLiveCommandToolRef.current = true
      return
    }
    if (wasLiveCommandToolRef.current) {
      setOpen(false)
      wasLiveCommandToolRef.current = false
      prevIsActiveRef.current = isActive
      return
    }
    if (isReadTextTool) {
      if (!readTextOutputRevealed) {
        setOpen(false)
      }
      prevIsActiveRef.current = isActive
      wasLiveCommandToolRef.current = isLiveCommandTool
      return
    }
    if (prevIsActiveRef.current && !isActive) {
      setOpen(false)
    }
    prevIsActiveRef.current = isActive
    wasLiveCommandToolRef.current = isLiveCommandTool
  }, [isActive, isLiveCommandTool, isReadTextTool, readTextOutputRevealed, shouldForceOpen])
  const outputText = React.useMemo(() => outputAsString(output), [output])
  const extensionToolResult = React.useMemo(
    () => (open ? parseExtensionToolResult(output) : null),
    [open, output]
  )
  const summary = React.useMemo(
    () => inputSummary(name, input, outputText),
    [input, name, outputText]
  )
  const displayName = React.useMemo(() => {
    // `mcp__<alias>__<tool>` reads as noise in a card; show `alias · tool` instead.
    const mcp = parseMcpExternalToolName(name)
    if (mcp) return `${mcp.alias} · ${mcp.toolSegment}`
    return t(`permission.toolLabels.${name}`, { defaultValue: name })
  }, [name, t])
  const headerSummary = React.useMemo(() => {
    if (name !== 'TaskList') return summary
    if (!outputText) return null

    const data = decodeStructuredToolResult(outputText)
    if (!data || Array.isArray(data) || !Array.isArray(data.tasks)) return null

    const completed = data.tasks.filter(
      (task) =>
        task && typeof task === 'object' && (task as { status?: unknown }).status === 'completed'
    ).length
    return t('todo.tasksDone', { completed, total: data.tasks.length })
  }, [name, outputText, summary, t])
  const outputIsErrorOnly = React.useMemo(() => isErrorOnlyOutput(outputText), [outputText])
  const outputError = React.useMemo(() => deriveOutputError(outputText), [outputText])
  const suppressErrorPanel = isCommandTool && isStructuredBashResult(outputText)
  const displayError = suppressErrorPanel
    ? null
    : error || (status === 'error' ? outputError : null)
  const shouldRenderOutputPanels = !displayError || !outputIsErrorOnly
  const hideLivePayload =
    isProcessing &&
    (name === 'Write' || name === 'Edit') &&
    input.content_hidden_until_complete === true
  const showSettledWriteContent =
    name === 'Write' &&
    status !== 'streaming' &&
    status !== 'running' &&
    !!(input.content || input.content_preview)
  const elapsed =
    startedAt && completedAt ? ((completedAt - startedAt) / 1000).toFixed(1) + 's' : null
  const useCompactToolHeader = COMPACT_BUILTIN_TOOL_NAMES.has(name)
  const compactHeader = React.useMemo(() => {
    const model = buildCompactToolHeaderModel({
      name,
      input,
      output,
      outputText,
      displayName,
      summary,
      t
    })
    return {
      ...model,
      toolLabel: displayName,
      namespace: getToolNamespace(name)
    }
  }, [displayName, input, name, output, outputText, summary, t])
  const compactStatus = compactStatusLabel(status, t)
  const compactHeaderError = Boolean(displayError) || (status === 'error' && !!outputError)
  const bashHasFocusedOutput =
    shouldRenderOutputPanels &&
    isCommandTool &&
    Boolean(
      status === 'running' ||
        status === 'streaming' ||
        outputText ||
        getBashInputTerminalId(input) ||
        getShellInputCommand(input)
    )
  const hasFocusedOutput =
    shouldRenderOutputPanels &&
    (hasFocusedExpandedOutput(name, output, outputText) || bashHasFocusedOutput)
  const suppressSkillOutput = name === 'Skill'
  const shouldShowStructuredInput = !(showSettledWriteContent || hasFocusedOutput)
  const shouldShowResultHeader =
    !suppressSkillOutput &&
    shouldRenderOutputPanels &&
    (Boolean(output) ||
      (isCommandTool &&
        Boolean(
          status === 'running' ||
            status === 'streaming' ||
            getBashInputTerminalId(input) ||
            getShellInputCommand(input)
        )))

  return (
    <div
      className={cn(
        useCompactToolHeader ? 'my-1 min-w-0 overflow-hidden' : 'my-5 min-w-0 overflow-hidden'
      )}
    >
      {/* Header — click to toggle */}
      <button
        onClick={toggleOpen}
        className={cn(
          useCompactToolHeader
            ? 'group w-full rounded-lg p-0 text-left transition-colors'
            : 'flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground'
        )}
      >
        {useCompactToolHeader ? (
          <CompactToolCallHeader
            model={compactHeader}
            status={status}
            statusLabel={compactStatus}
            hasError={compactHeaderError}
            errorTitle={displayError ?? outputError ?? t('error.label')}
            elapsed={elapsed}
            open={open}
          />
        ) : (
          <>
            <ToolStatusDot status={status} />
            <span className={cn('font-medium', toolNamePulseClass)}>{displayName}</span>
            {isProcessing && !error && (
              <>
                {name === 'Write' && (input.file_path || input.path) ? (
                  <span className="text-blue-500/80 text-[10px] animate-pulse dark:text-blue-400/70">
                    Write:{' '}
                    {String(input.file_path || input.path)
                      .split(/[\\/]/)
                      .slice(-2)
                      .join('/')}
                    {typeof input.content_lines === 'number'
                      ? ` (${t('toolCall.lineCount', { count: input.content_lines })})`
                      : ''}
                  </span>
                ) : name === 'Edit' && (input.file_path || input.path) ? (
                  <span className="text-amber-600/80 text-[10px] animate-pulse dark:text-amber-400/70">
                    Edit:{' '}
                    {String(input.file_path || input.path)
                      .split(/[\\/]/)
                      .slice(-2)
                      .join('/')}
                  </span>
                ) : (
                  <span className="text-violet-500/80 text-[10px] animate-pulse dark:text-violet-400/70">
                    {status === 'streaming'
                      ? t('toolCall.receivingArgs')
                      : headerSummary || t('toolCall.executing')}
                  </span>
                )}
              </>
            )}
            {error && status === 'streaming' && (
              <span className="text-red-500/80 text-[10px] animate-pulse dark:text-red-400/70">
                {t('error.label')}
              </span>
            )}
            {status !== 'streaming' && headerSummary && !open && (
              <span className="max-w-[300px] truncate text-muted-foreground/70">
                {headerSummary}
              </span>
            )}
            {elapsed && (
              <span className="text-[10px] tabular-nums text-muted-foreground/55">{elapsed}</span>
            )}
            <ChevronDown
              className={cn(
                'size-3 text-muted-foreground/55 transition-transform duration-200',
                !open && '-rotate-90'
              )}
            />
          </>
        )}
      </button>

      {/* Expanded details */}
      {open && (
        <div
          className={cn(
            'min-w-0 overflow-hidden',
            useCompactToolHeader
              ? 'ml-3 mt-1.5 border-l border-border/45 pl-5 dark:border-white/[0.08]'
              : 'mt-1.5 pl-5'
          )}
        >
          <div
            className={cn(
              'space-y-2 pb-0.5',
              // The left rail above is the detail's single boundary: a second frame around the
              // content would stack two borders on one row.
              useCompactToolHeader && 'py-1'
            )}
          >
            {hideLivePayload ? (
              <div className="space-y-2">
                <StructuredInput name={name} input={input} status={status} />
                <div className="rounded-md border border-border/70 bg-muted/20 px-3 py-2 text-[11px] text-muted-foreground/70">
                  {t('toolCall.hiddenLivePayload')}
                </div>
              </div>
            ) : (
              <>
                {/* Write: show content with syntax highlighting */}
                {showSettledWriteContent &&
                  name === 'Write' &&
                  (() => {
                    const writeContent = typeof input.content === 'string' ? input.content : null
                    const writePreview =
                      typeof input.content_preview === 'string' ? input.content_preview : null
                    const writePreviewTail =
                      typeof input.content_preview_tail === 'string'
                        ? input.content_preview_tail
                        : null
                    const displayContent =
                      writeContent ??
                      (writePreviewTail
                        ? `${writePreview}\n…\n${writePreviewTail}`
                        : writePreview) ??
                      ''
                    const isOmitted = !writeContent && !!input.content_omitted
                    const totalLines =
                      typeof input.content_lines === 'number'
                        ? input.content_lines
                        : writeContent
                          ? writeContent.split('\n').length
                          : null
                    return (
                      <div>
                        <div className="mb-1 flex items-center gap-1.5">
                          <p className="text-xs font-medium text-muted-foreground">
                            {t('toolCall.content')}
                          </p>
                          <span className="text-[9px] text-muted-foreground/55 font-mono">
                            {detectLang(String(input.file_path ?? input.path ?? ''))}
                            {totalLines !== null
                              ? ` · ${t('toolCall.lineCount', { count: totalLines })}`
                              : ''}
                          </span>
                          {isOmitted && (
                            <span className="rounded bg-muted px-1 py-0.5 text-[9px] text-muted-foreground/60">
                              {t('toolCall.preview')}
                            </span>
                          )}
                          {writeContent && <CopyBtn text={writeContent} />}
                        </div>
                        <LazySyntaxHighlighter
                          language={detectLang(String(input.file_path ?? input.path ?? ''))}
                          wrapLongLines
                          customStyle={{
                            margin: 0,
                            padding: '0.5rem',
                            borderRadius: '0.375rem',
                            fontSize: '11px',
                            maxHeight: '200px',
                            overflow: 'auto',
                            fontFamily: MONO_FONT
                          }}
                          codeTagProps={{ style: { fontFamily: 'inherit' } }}
                        >
                          {displayContent}
                        </LazySyntaxHighlighter>
                      </div>
                    )
                  })()}
                {/* Structured Input — tool-specific rendering */}
                {shouldShowStructuredInput && (
                  <div className="space-y-2">
                    <ToolDetailSectionHeader label={t('toolCall.parameters')} />
                    <StructuredInput name={name} input={input} status={status} />
                  </div>
                )}
                {shouldShowResultHeader && <ToolDetailSectionHeader label={t('toolCall.result')} />}
                {/* Output — tool-specific rendering */}
                {output && name === 'Read' && hasImageBlocks(output) && (
                  <ImageOutputBlock output={output} />
                )}
                {shouldRenderOutputPanels &&
                  output &&
                  name === 'Read' &&
                  !hasImageBlocks(output) &&
                  readTextOutputRevealed &&
                  outputText && (
                    <ReadOutputBlock
                      output={outputText}
                      filePath={String(input.file_path ?? input.path ?? '')}
                    />
                  )}
                {shouldRenderOutputPanels &&
                  isCommandTool &&
                  (status === 'running' ||
                    status === 'streaming' ||
                    outputText ||
                    getBashInputTerminalId(input) ||
                    getShellInputCommand(input)) && (
                    <BashOutputBlock
                      name={name}
                      output={outputText ?? ''}
                      input={input}
                      toolUseId={toolUseId}
                      status={status}
                    />
                  )}
                {shouldRenderOutputPanels && isCommandTool && outputText ? (
                  <BashArtifactsCard output={outputText} />
                ) : null}
                {shouldRenderOutputPanels && name === 'WebSearch' && outputText ? (
                  <WebSearchBlock output={outputText} />
                ) : null}
                {shouldRenderOutputPanels && name === 'codegraph_explore' && outputText ? (
                  <CodeGraphToolCard output={outputText} />
                ) : null}
                {shouldRenderOutputPanels && name === 'GenerateVideo' && output ? (
                  <VideoGenerationTaskCard output={output} />
                ) : null}
                {shouldRenderOutputPanels && output && name === 'Grep' && outputText && (
                  <GrepOutputBlock output={outputText} pattern={String(input.pattern ?? '')} />
                )}
                {shouldRenderOutputPanels && output && name === 'Glob' && outputText && (
                  <GlobOutputBlock output={outputText} />
                )}
                {shouldRenderOutputPanels && output && name === 'LS' && outputText && (
                  <LSOutputBlock output={outputText} />
                )}
                {shouldRenderOutputPanels &&
                  output &&
                  ['Edit', 'Write', 'Delete'].includes(name) &&
                  (() => {
                    const s = outputText ?? ''
                    const parsed = decodeStructuredToolResult(s)
                    const success = !!(parsed && !Array.isArray(parsed) && parsed.success === true)
                    return (
                      <div className="flex items-center gap-1.5 text-xs">
                        {success ? (
                          <>
                            <CheckCircle2 className="size-3 text-green-500" />
                            <span className="text-green-500/70">
                              {t('toolCall.appliedSuccessfully')}
                            </span>
                          </>
                        ) : (
                          <>
                            <XCircle className="size-3 text-destructive" />
                            <span className="text-destructive/70 font-mono truncate">
                              {s.slice(0, 100)}
                            </span>
                          </>
                        )}
                      </div>
                    )
                  })()}
                {shouldRenderOutputPanels && output && extensionToolResult && (
                  <ExtensionToolResultCard output={output} />
                )}
                {shouldRenderOutputPanels &&
                  output &&
                  !extensionToolResult &&
                  ![
                    'Read',
                    'Bash',
                    'Shell',
                    'PowerShell',
                    'Grep',
                    'Glob',
                    'LS',
                    'TaskCreate',
                    'TaskUpdate',
                    'TaskGet',
                    'TaskList',
                    'Edit',
                    'Write',
                    'Delete',
                    'AskUserQuestion',
                    'Skill',
                    'visualize_show_widget',
                    'WebSearch',
                    'codegraph_explore',
                    'GenerateVideo'
                  ].includes(name) &&
                  (hasImageBlocks(output) ? (
                    <ImageOutputBlock output={output} />
                  ) : outputText ? (
                    <OutputBlock output={outputText} />
                  ) : null)}
                {/* Error */}
                {displayError && (
                  <div>
                    <p className="mb-1 text-xs font-medium text-destructive">{t('error.label')}</p>
                    <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-words text-xs text-destructive font-mono">
                      {displayError}
                    </pre>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

export const ToolCallCard = React.memo(ToolCallCardInner, areToolCallCardPropsEqual)
ToolCallCard.displayName = 'ToolCallCard'
