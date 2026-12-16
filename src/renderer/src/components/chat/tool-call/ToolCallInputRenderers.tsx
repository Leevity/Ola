import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { FileCode, Search, Folder, Clock, Bot, FileText } from 'lucide-react'
import { cn } from '@renderer/lib/utils'
import type { ToolCallStatus } from '@renderer/lib/agent/types'
import { MONO_FONT } from '@renderer/lib/constants'
import { LazySyntaxHighlighter } from '../LazySyntaxHighlighter'
import { CopyBtn } from './ToolCallOutputRenderers'
import {
  COMMAND_TOOL_NAMES,
  detectLang,
  extractReportHeadings,
  formatStructuredInputValue,
  getSkillNameFromInput,
  getSubmitReportText,
  lineCount,
  normalizeWidgetPayload
} from './tool-call-formatters'

function EditPayloadPane({
  label,
  value,
  language,
  tone = 'default',
  truncated
}: {
  label: string
  value: string
  language?: string
  tone?: 'default' | 'old' | 'new'
  truncated?: boolean
}): React.JSX.Element {
  const borderTone =
    tone === 'old'
      ? 'border-red-500/20'
      : tone === 'new'
        ? 'border-green-500/20'
        : 'border-border/60'
  const headerTone =
    tone === 'old'
      ? 'text-red-400/80'
      : tone === 'new'
        ? 'text-green-400/80'
        : 'text-muted-foreground/60'
  const { t } = useTranslation('chat')

  return (
    <div className={cn('rounded-md border bg-muted/20 dark:bg-zinc-950/70', borderTone)}>
      <div className="flex items-center gap-1.5 border-b border-border/50 px-2.5 py-1.5 text-[10px] uppercase tracking-wide">
        <span className={headerTone}>{label}</span>
        <span className="text-muted-foreground/55">
          {t('toolCall.lineCount', { count: lineCount(value) })}
        </span>
        <span className="text-muted-foreground/55">
          {t('toolCall.charCount', { count: value.length })}
        </span>
        {truncated && (
          <span className="rounded bg-muted px-1 py-0.5 text-[9px] normal-case text-muted-foreground/60">
            {t('toolCall.preview')}
          </span>
        )}
        <CopyBtn text={value} />
      </div>
      <LazySyntaxHighlighter
        language={language}
        showLineNumbers
        customStyle={{
          margin: 0,
          padding: '0.5rem',
          borderRadius: 0,
          fontSize: '11px',
          maxHeight: '12rem',
          overflow: 'auto',
          fontFamily: MONO_FONT
        }}
        codeTagProps={{ style: { fontFamily: 'inherit' } }}
      >
        {value}
      </LazySyntaxHighlighter>
    </div>
  )
}

function SubmitReportPreviewLine({ line }: { line: string }): React.JSX.Element | null {
  const trimmed = line.trim()
  if (!trimmed) return <div className="h-2" />

  const heading = trimmed.match(/^#{1,6}\s+(.+)/)?.[1]?.trim()
  if (heading) {
    return (
      <div className="mt-2 flex items-center gap-2 first:mt-0">
        <span className="h-4 w-1 rounded-full bg-violet-400/70" />
        <span className="min-w-0 flex-1 truncate text-[12px] font-semibold text-foreground/90">
          {heading}
        </span>
      </div>
    )
  }

  const bullet = trimmed.match(/^[-*]\s+(.+)/)?.[1]?.trim()
  if (bullet) {
    return (
      <div className="flex gap-2 text-[11px] leading-5 text-foreground/78">
        <span className="mt-2 size-1.5 shrink-0 rounded-full bg-emerald-400/70" />
        <span className="min-w-0 break-words">{bullet}</span>
      </div>
    )
  }

  return (
    <p className="whitespace-pre-wrap break-words text-[11px] leading-5 text-foreground/78">
      {line}
    </p>
  )
}

function SubmitReportInputBlock({
  input,
  status
}: {
  input: Record<string, unknown>
  status?: ToolCallStatus | 'completed'
}): React.JSX.Element {
  const { t } = useTranslation('chat')
  const report = getSubmitReportText(input)
  const isLive = status === 'streaming' || status === 'running'
  const isComplete = status === 'completed'
  const headings = extractReportHeadings(report.text)
  const visibleLines = report.text.split('\n').slice(0, 18)
  const density = Math.min(1, Math.max(0.08, report.chars / 6000))
  const blockCount =
    headings.length ||
    report.text
      .split(/\n\s*\n/)
      .map((block) => block.trim())
      .filter(Boolean).length
  const copyText = report.fullText || report.text

  return (
    <div className="overflow-hidden rounded-xl border border-violet-500/20 bg-violet-500/[0.04]">
      <div className="border-b border-violet-500/15 px-3 py-2.5">
        <div className="flex items-center gap-2">
          <div className="flex size-7 items-center justify-center rounded-lg border border-violet-400/25 bg-violet-400/10 text-violet-300">
            <FileText className="size-3.5" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="text-[12px] font-semibold text-foreground/90">
                {isComplete
                  ? t('toolCall.submitReport.submitted')
                  : t('toolCall.submitReport.submitting')}
              </span>
              {isLive ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-violet-400/25 bg-violet-400/10 px-1.5 py-0.5 text-[9px] text-violet-200">
                  <span className="size-1.5 rounded-full bg-violet-300 animate-pulse" />
                  {t('toolCall.submitReport.live')}
                </span>
              ) : null}
              {report.truncated ? (
                <span className="rounded-full border border-border/60 bg-background/60 px-1.5 py-0.5 text-[9px] text-muted-foreground/70">
                  {t('toolCall.submitReport.preview')}
                </span>
              ) : null}
            </div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-background/70">
              <div
                className="h-full rounded-full bg-violet-400/80 transition-[width] duration-300"
                style={{ width: `${Math.round(density * 100)}%` }}
              />
            </div>
          </div>
          {copyText ? <CopyBtn text={copyText} title={t('toolCall.submitReport.copy')} /> : null}
        </div>

        <div className="mt-2 grid grid-cols-3 gap-1.5">
          {[
            [t('toolCall.submitReport.chars'), report.chars.toLocaleString()],
            [t('toolCall.submitReport.lines'), report.lines.toLocaleString()],
            [t('toolCall.submitReport.blocks'), blockCount.toLocaleString()]
          ].map(([label, value]) => (
            <div
              key={label}
              className="rounded-md border border-border/50 bg-background/55 px-2 py-1.5"
            >
              <div className="text-[9px] uppercase tracking-wide text-muted-foreground/55">
                {label}
              </div>
              <div className="mt-0.5 text-[12px] font-semibold tabular-nums text-foreground/85">
                {value}
              </div>
            </div>
          ))}
        </div>

        {headings.length > 0 ? (
          <div className="mt-2 flex flex-wrap gap-1">
            {headings.map((heading) => (
              <span
                key={heading}
                className="max-w-[180px] truncate rounded-full border border-violet-400/20 bg-violet-400/10 px-2 py-0.5 text-[10px] text-violet-200/90"
              >
                {heading}
              </span>
            ))}
          </div>
        ) : null}
      </div>

      <div className="max-h-72 overflow-auto px-3 py-2.5">
        {report.text ? (
          <div className="space-y-1">
            {visibleLines.map((line, index) => (
              <SubmitReportPreviewLine key={`${index}:${line.slice(0, 16)}`} line={line} />
            ))}
            {(report.truncated || report.text.split('\n').length > visibleLines.length) && (
              <div className="pt-1 text-[10px] text-muted-foreground/60">
                {t('toolCall.submitReport.previewContinues')}
              </div>
            )}
          </div>
        ) : (
          <div className="flex items-center gap-2 text-[11px] text-muted-foreground/65">
            <span className="size-1.5 rounded-full bg-violet-300 animate-pulse" />
            {t('toolCall.submitReport.waiting')}
          </div>
        )}
      </div>
    </div>
  )
}

/** Structured input field row */
function InputField({
  label,
  value,
  mono,
  icon
}: {
  label: string
  value: string
  mono?: boolean
  icon?: React.ReactNode
}): React.JSX.Element | null {
  if (!value) return null
  return (
    <div className="flex items-start gap-2 text-[12px]">
      <span className="shrink-0 text-muted-foreground/50 min-w-[70px] text-right select-none flex items-center justify-end gap-1">
        {icon}
        {label}
      </span>
      <span
        className={cn('break-all', mono && 'font-mono text-[11px]')}
        style={mono ? { fontFamily: MONO_FONT } : undefined}
      >
        {value}
      </span>
    </div>
  )
}

export function ToolDetailSectionHeader({ label }: { label: string }): React.JSX.Element {
  return (
    <div className="flex items-center justify-between border-b border-border/45 pb-2 pt-0.5 text-[12px] font-semibold text-foreground/88 dark:border-white/[0.08]">
      <span>{label}</span>
    </div>
  )
}

/** Render tool input as structured UI instead of raw JSON */
export function StructuredInput({
  name,
  input,
  status
}: {
  name: string
  input: Record<string, unknown>
  status?: ToolCallStatus | 'completed'
}): React.JSX.Element {
  const { t } = useTranslation('chat')

  if (name === 'Skill') {
    const skillName = getSkillNameFromInput(input)
    return (
      <div className="flex items-center gap-2 rounded-md bg-muted/20 px-3 py-2 text-xs">
        <span className="shrink-0 text-muted-foreground/65">{t('toolCall.skillName')}</span>
        <span className="min-w-0 truncate font-mono text-foreground/85">{skillName || '-'}</span>
      </div>
    )
  }

  // Shell-like tools: command in terminal-style block + compact execution metadata.
  if (COMMAND_TOOL_NAMES.has(name)) {
    const command =
      typeof input.command === 'string'
        ? input.command
        : typeof input.command_preview === 'string'
          ? input.command_preview
          : ''
    const description = input.description ? String(input.description) : null
    const timeout = input.timeout ? String(input.timeout) : null
    const commandChars = typeof input.command_chars === 'number' ? input.command_chars : null
    const commandLines = typeof input.command_lines === 'number' ? input.command_lines : null
    const commandTruncated = input.command_truncated === true
    return (
      <div className="space-y-0.5">
        <div className="flex items-start gap-1.5 text-xs">
          <span className="shrink-0 select-none pt-0.5 font-mono text-[11px] text-zinc-500">$</span>
          <span
            className="break-all font-mono text-[11px] text-sky-600 dark:text-sky-300"
            style={{ fontFamily: MONO_FONT }}
          >
            {command}
          </span>
        </div>
        {(description ||
          timeout ||
          commandChars !== null ||
          commandLines !== null ||
          commandTruncated) && (
          <div className="flex flex-wrap items-center gap-2 pl-[18px]">
            {description && <p className="text-[10px] text-muted-foreground/60">{description}</p>}
            {commandLines !== null && (
              <span className="text-[10px] text-muted-foreground/55">
                {t('toolCall.lineCount', { count: commandLines })}
              </span>
            )}
            {commandChars !== null && (
              <span className="text-[10px] text-muted-foreground/55">
                {t('toolCall.charCount', { count: commandChars })}
              </span>
            )}
            {commandTruncated && (
              <span className="rounded border border-amber-500/20 bg-amber-500/10 px-1.5 py-0.5 text-[9px] font-medium text-amber-600 dark:text-amber-300">
                {t('toolCall.preview')}
              </span>
            )}
            {timeout && (
              <span className="text-[10px] text-muted-foreground/55">
                {t('toolCall.timeoutMs', { value: timeout })}
              </span>
            )}
          </div>
        )}
      </div>
    )
  }

  // Read: file path + optional offset/limit
  if (name === 'Read') {
    const filePath = String(input.file_path ?? input.path ?? '')
    const offset = input.offset != null ? String(input.offset) : null
    const limit = input.limit != null ? String(input.limit) : null
    return (
      <div className="space-y-0.5">
        <div className="flex items-center gap-1.5 text-xs">
          <FileCode className="size-3 text-blue-400" />
          <span className="font-mono text-[11px] break-all" style={{ fontFamily: MONO_FONT }}>
            {filePath}
          </span>
        </div>
        {(offset || limit) && (
          <div className="flex items-center gap-2 pl-[18px]">
            {offset && (
              <span className="text-[10px] text-muted-foreground/55">offset: {offset}</span>
            )}
            {limit && <span className="text-[10px] text-muted-foreground/55">limit: {limit}</span>}
          </div>
        )}
      </div>
    )
  }

  // Edit: show file path + counts during streaming, full payload when available
  if (name === 'Edit') {
    const filePath = String(input.file_path ?? input.path ?? '')
    const explanation = input.explanation ? String(input.explanation) : null
    const oldStr = typeof input.old_string === 'string' ? input.old_string : ''
    const newStr = typeof input.new_string === 'string' ? input.new_string : ''
    const oldPreview = typeof input.old_string_preview === 'string' ? input.old_string_preview : ''
    const newPreview = typeof input.new_string_preview === 'string' ? input.new_string_preview : ''
    const replaceAll = input.replace_all === true
    const visibleOld = oldStr || oldPreview
    const visibleNew = newStr || newPreview
    const oldTruncated = !oldStr && !!oldPreview
    const newTruncated = !newStr && !!newPreview
    const oldLineTotal =
      typeof input.old_string_lines === 'number'
        ? input.old_string_lines
        : visibleOld
          ? lineCount(visibleOld)
          : null
    const newLineTotal =
      typeof input.new_string_lines === 'number'
        ? input.new_string_lines
        : visibleNew
          ? lineCount(visibleNew)
          : null
    const oldCharTotal = typeof input.old_string_chars === 'number' ? input.old_string_chars : null
    const newCharTotal = typeof input.new_string_chars === 'number' ? input.new_string_chars : null

    return (
      <div className="space-y-1">
        {filePath && (
          <div className="flex items-center gap-1.5 text-xs">
            <FileCode className="size-3 text-amber-500 dark:text-amber-400" />
            <span className="font-mono text-[11px] break-all" style={{ fontFamily: MONO_FONT }}>
              {filePath}
            </span>
            {replaceAll && (
              <span className="rounded bg-amber-500/10 px-1 py-0.5 text-[9px] text-amber-600/80 dark:text-amber-400/80">
                replace_all
              </span>
            )}
          </div>
        )}
        {explanation && (
          <p className="pl-[18px] text-[11px] text-muted-foreground/60">{explanation}</p>
        )}
        {(oldLineTotal !== null ||
          newLineTotal !== null ||
          oldCharTotal !== null ||
          newCharTotal !== null) && (
          <div className="pl-[18px] text-[10px] text-muted-foreground/55">
            {t('toolCall.lineDelta', {
              old: oldLineTotal !== null ? oldLineTotal : '?',
              next: newLineTotal !== null ? newLineTotal : '?'
            })}
            {(oldCharTotal !== null || newCharTotal !== null) && (
              <>
                {' · '}
                {t('toolCall.charDelta', {
                  old: oldCharTotal !== null ? oldCharTotal : '?',
                  next: newCharTotal !== null ? newCharTotal : '?'
                })}
              </>
            )}
          </div>
        )}
        {(visibleOld || visibleNew) && (
          <div className="space-y-2 pl-[18px]">
            {visibleOld && (
              <EditPayloadPane
                label="old_string"
                value={visibleOld}
                language={detectLang(filePath)}
                tone="old"
                truncated={oldTruncated}
              />
            )}
            {visibleNew && (
              <EditPayloadPane
                label="new_string"
                value={visibleNew}
                language={detectLang(filePath)}
                tone="new"
                truncated={newTruncated}
              />
            )}
          </div>
        )}
      </div>
    )
  }

  // Write: lightweight preview while content is still streaming/running
  if (name === 'Write') {
    const filePath = String(input.file_path ?? input.path ?? '')
    const content = typeof input.content === 'string' ? input.content : null
    const preview = typeof input.content_preview === 'string' ? input.content_preview : null
    const lineTotal =
      typeof input.content_lines === 'number'
        ? input.content_lines
        : content !== null
          ? lineCount(content)
          : null
    const charTotal =
      typeof input.content_chars === 'number'
        ? input.content_chars
        : content !== null
          ? content.length
          : null
    const visiblePreview = content ?? preview

    if (!content) {
      return (
        <div className="space-y-1">
          {filePath && (
            <div className="flex items-center gap-1.5 text-xs">
              <FileCode className="size-3 text-emerald-500 dark:text-green-400" />
              <span className="font-mono text-[11px] break-all" style={{ fontFamily: MONO_FONT }}>
                {filePath}
              </span>
            </div>
          )}
          {(lineTotal !== null || charTotal !== null) && (
            <div className="pl-[18px] text-[10px] text-muted-foreground/55">
              {lineTotal !== null ? t('toolCall.lineCount', { count: lineTotal }) : ''}
              {lineTotal !== null && charTotal !== null ? ' · ' : ''}
              {charTotal !== null ? t('toolCall.charCount', { count: charTotal }) : ''}
            </div>
          )}
          {visiblePreview && (
            <pre
              className="max-h-36 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border/70 bg-zinc-50 px-2.5 py-2 text-[11px] text-foreground/80 dark:bg-zinc-950 dark:text-zinc-300/80"
              style={{ fontFamily: MONO_FONT }}
            >
              {visiblePreview}
              {input.content_truncated ? '\n…' : ''}
            </pre>
          )}
        </div>
      )
    }
  }

  if (name === 'SubmitReport') {
    return <SubmitReportInputBlock input={input} status={status} />
  }

  // SavePlan: preview-only rendering, always prefer content_preview then content
  if (name === 'SavePlan') {
    const preview =
      (typeof input.content_preview === 'string' && input.content_preview) ||
      (typeof input.content === 'string' && input.content) ||
      ''
    if (!preview) return <></>
    return (
      <div className="space-y-1">
        <pre
          className="max-h-36 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border/70 bg-zinc-50 px-2.5 py-2 text-[11px] text-foreground/80 dark:bg-zinc-950 dark:text-zinc-300/80"
          style={{ fontFamily: MONO_FONT }}
        >
          {preview}
        </pre>
      </div>
    )
  }

  // LS: path
  if (name === 'LS') {
    const path = String(input.path ?? '')
    return (
      <div className="flex items-center gap-1.5 text-xs">
        <Folder className="size-3 text-amber-400" />
        <span className="font-mono text-[11px]" style={{ fontFamily: MONO_FONT }}>
          {path}
        </span>
      </div>
    )
  }

  // Glob: pattern + optional path
  if (name === 'Glob') {
    const pattern = String(input.pattern ?? '')
    const path = input.path ? String(input.path) : null
    return (
      <div className="space-y-1">
        <div className="flex items-center gap-1.5 text-xs">
          <span className="shrink-0 text-[10px] font-medium text-zinc-500 dark:text-zinc-400">
            {t('permission.toolLabels.Glob')}
          </span>
          <span
            className="font-mono text-[11px] text-sky-600 dark:text-sky-300"
            style={{ fontFamily: MONO_FONT }}
          >
            {pattern}
          </span>
        </div>
        {path && (
          <div>
            <span className="text-[10px] text-zinc-500 font-mono" style={{ fontFamily: MONO_FONT }}>
              {path}
            </span>
          </div>
        )}
      </div>
    )
  }

  // Grep: pattern + path + optional include
  if (name === 'Grep') {
    const pattern = String(input.pattern ?? '')
    const path = input.path ? String(input.path) : null
    const include = input.include ? String(input.include) : null
    return (
      <div className="space-y-0.5">
        <div className="flex items-center gap-1.5 text-xs">
          <Search className="size-3 text-amber-500 dark:text-amber-400" />
          <span
            className="font-mono text-[11px] text-amber-600/80 dark:text-amber-400/80"
            style={{ fontFamily: MONO_FONT }}
          >
            /{pattern}/
          </span>
        </div>
        {(path || include) && (
          <div className="flex items-center gap-2 pl-[18px]">
            {path && (
              <span
                className="text-[10px] text-muted-foreground/55 font-mono"
                style={{ fontFamily: MONO_FONT }}
              >
                {t('toolCall.searchInPath', { path })}
              </span>
            )}
            {include && (
              <span
                className="text-[10px] text-muted-foreground/55 font-mono"
                style={{ fontFamily: MONO_FONT }}
              >
                {t('toolCall.includeGlob', { include })}
              </span>
            )}
          </div>
        )}
      </div>
    )
  }

  // Unified Task tool (SubAgents)
  if (name === 'Task') {
    return (
      <div className="space-y-0.5">
        <InputField label="subagent_type" value={String(input.subagent_type ?? '')} />
        <InputField label="description" value={String(input.description ?? '')} />
        {input.prompt != null && (
          <InputField
            label="prompt"
            value={
              String(input.prompt).length > 200
                ? String(input.prompt).slice(0, 200) + '…'
                : String(input.prompt)
            }
          />
        )}
      </div>
    )
  }

  // CronAdd: schedule kind + name + prompt
  if (name === 'CronAdd') {
    const jobName = input.name ? String(input.name) : null
    const schedule = input.schedule as
      | { kind?: string; at?: string; every?: number; expr?: string; tz?: string }
      | undefined
    const prompt = input.prompt ? String(input.prompt) : null
    const deleteAfterRun = Boolean(input.deleteAfterRun)
    const agentId = input.agentId ? String(input.agentId) : null
    const kindLabels: Record<string, string> = { at: 'Once', every: 'Interval', cron: 'Cron' }
    const kindColors: Record<string, string> = {
      at: 'bg-amber-500/10 text-amber-400',
      every: 'bg-cyan-500/10 text-cyan-400',
      cron: 'bg-violet-500/10 text-violet-400'
    }
    const kind = schedule?.kind ?? 'cron'
    return (
      <div className="space-y-1">
        <div className="flex items-center gap-1.5 text-xs">
          <Clock className="size-3 text-blue-400" />
          {schedule?.expr && (
            <span
              className="font-mono text-[11px] text-blue-400/80"
              style={{ fontFamily: MONO_FONT }}
            >
              {schedule.expr}
            </span>
          )}
          {schedule?.every && (
            <span
              className="font-mono text-[11px] text-cyan-400/80"
              style={{ fontFamily: MONO_FONT }}
            >
              every{' '}
              {schedule.every >= 3600000
                ? `${(schedule.every / 3600000).toFixed(1)}h`
                : `${Math.round(schedule.every / 60000)}m`}
            </span>
          )}
          {schedule?.at && (
            <span
              className="font-mono text-[11px] text-amber-400/80"
              style={{ fontFamily: MONO_FONT }}
            >
              {String(schedule.at).slice(0, 19)}
            </span>
          )}
          <span
            className={cn(
              'text-[9px] px-1 rounded',
              kindColors[kind] ?? 'bg-zinc-700/60 text-zinc-400'
            )}
          >
            {kindLabels[kind] ?? kind}
          </span>
          {deleteAfterRun && (
            <span className="text-[9px] px-1 rounded bg-amber-500/10 text-amber-400/80">
              auto-delete
            </span>
          )}
          {schedule?.tz && schedule.tz !== 'UTC' && (
            <span className="text-[9px] text-muted-foreground/55">{schedule.tz}</span>
          )}
        </div>
        {jobName && <p className="text-xs text-muted-foreground/60 italic pl-[18px]">{jobName}</p>}
        {prompt && (
          <div className="pl-[18px] flex items-center gap-1.5">
            <Bot className="size-2.5 text-violet-400" />
            <span className="text-[10px] text-violet-400/70 truncate max-w-[260px]">
              {prompt.slice(0, 100)}
            </span>
          </div>
        )}
        {agentId && agentId !== 'CronAgent' && (
          <div className="pl-[18px]">
            <span className="text-[9px] px-1 rounded bg-violet-500/10 text-violet-400">
              agent: {agentId}
            </span>
          </div>
        )}
      </div>
    )
  }

  // CronUpdate: jobId + patch summary
  if (name === 'CronUpdate') {
    const jobId = String(input.jobId ?? '')
    return (
      <div className="flex items-center gap-1.5 text-xs">
        <Clock className="size-3 text-blue-400/70" />
        <span className="font-mono text-[11px] text-blue-400/70" style={{ fontFamily: MONO_FONT }}>
          {jobId}
        </span>
        <span className="text-[9px] text-muted-foreground/50">patch</span>
      </div>
    )
  }

  // CronRemove / CronList: simple display
  if (name === 'CronRemove') {
    const jobId = String(input.jobId ?? '')
    return (
      <div className="flex items-center gap-1.5 text-xs">
        <Clock className="size-3 text-muted-foreground/50" />
        <span
          className="font-mono text-[11px] text-muted-foreground/70"
          style={{ fontFamily: MONO_FONT }}
        >
          {jobId}
        </span>
      </div>
    )
  }

  if (name === 'CronList') {
    return (
      <div className="flex items-center gap-1.5 text-xs">
        <Clock className="size-3 text-muted-foreground/50" />
        <span className="text-muted-foreground/60">list all scheduled cron jobs</span>
      </div>
    )
  }

  // Generic fallback: structured key-value pairs instead of raw JSON
  if (name === 'visualize_show_widget') {
    const payload = normalizeWidgetPayload(input)
    const messages = Array.isArray(input.loading_messages)
      ? input.loading_messages.filter((item): item is string => typeof item === 'string')
      : []
    return (
      <div className="space-y-0.5">
        <InputField label="title" value={payload?.title ?? String(input.title ?? '')} />
        <InputField label="kind" value={payload?.kind ?? 'html'} />
        {messages.length > 0 && <InputField label="loading" value={messages.join(' / ')} />}
      </div>
    )
  }

  const entries = Object.entries(input).filter(([, v]) => v != null && v !== '')
  if (entries.length === 0) return <></>
  return (
    <div className="space-y-0.5">
      {entries.map(([key, value]) => {
        const formatted = formatStructuredInputValue(value)
        return <InputField key={key} label={key} value={formatted.text} mono={formatted.mono} />
      })}
    </div>
  )
}

/**
 * Status dot for a tool row. Completed is the quiet default, running is the only state that
 * moves, and only failure and a pending approval carry a hue — a fluorescent success dot would
 * be the brightest thing in an otherwise neutral execution stream.
 */
