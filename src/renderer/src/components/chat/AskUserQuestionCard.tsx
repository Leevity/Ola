import * as React from 'react'
import { useState, useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import Markdown from 'react-markdown'
import {
  Check,
  CheckCircle2,
  ChevronRight,
  ChevronLeft,
  MessageSquare,
  Sparkles,
  PanelRight,
  ListChecks
} from 'lucide-react'
import { cn } from '@renderer/lib/utils'
import {
  ChatDecisionButton,
  ChatDecisionCard,
  ChatDecisionFooter,
  ChatDecisionHeader,
  ChatDecisionOptionRow,
  ChatDecisionPill
} from '@renderer/components/chat/ChatDecisionCard'
import { Textarea } from '@renderer/components/ui/textarea'
import { useSettingsStore } from '@renderer/stores/settings-store'
import { coerceAskUserQuestions, resolveAskUserAnswers } from '@renderer/lib/tools/ask-user-tool'
import type {
  AskUserQuestionItem,
  AskUserAnswers,
  AskUserAnnotation,
  AskUserResolvedPayload,
  AskUserStructuredResult
} from '@renderer/lib/tools/ask-user-tool'
import type { ToolCallStatus } from '@renderer/lib/agent/types'
import type { ToolResultContent } from '@renderer/lib/api/types'
import {
  decodeStructuredToolResult,
  isStructuredToolErrorText
} from '@renderer/lib/tools/tool-result-format'
import {
  MARKDOWN_REHYPE_PLUGINS,
  MARKDOWN_REMARK_PLUGINS
} from '@renderer/lib/preview/viewers/markdown-components'

interface AskUserQuestionCardProps {
  toolUseId: string
  input: Record<string, unknown>
  output?: ToolResultContent
  status: ToolCallStatus | 'completed'
  isLive: boolean
}

interface AnsweredPair {
  question: string
  answer: string
  annotation?: AskUserAnnotation
}

const RECOMMENDED_OPTION_RE = /(?:\(|（)\s*(recommended|推荐)\s*(?:\)|）)/i

function getOptionLabel(label: string | undefined | null): string {
  return typeof label === 'string' ? label : ''
}

function isRecommendedOptionLabel(label: string | undefined | null): boolean {
  return RECOMMENDED_OPTION_RE.test(getOptionLabel(label))
}

function stripRecommendedMarker(label: string | undefined | null): string {
  return getOptionLabel(label).replace(RECOMMENDED_OPTION_RE, '').trim()
}

function outputAsText(output: ToolResultContent | undefined): string | null {
  if (!output) return null
  const text =
    typeof output === 'string'
      ? output
      : output
          .filter((block) => block.type === 'text')
          .map((block) => (block.type === 'text' ? block.text : ''))
          .join('\n')
  return text || null
}

function parseStructuredAnsweredResult(
  output: ToolResultContent | undefined
): AskUserStructuredResult | null {
  const text = outputAsText(output)
  if (!text) return null
  const parsed = decodeStructuredToolResult(text)
  if (!parsed || Array.isArray(parsed)) return null
  if (!parsed.answers || typeof parsed.answers !== 'object' || Array.isArray(parsed.answers))
    return null

  const answers = parsed.answers as Record<string, unknown>
  const normalizedAnswers: Record<string, string> = {}
  for (const [key, value] of Object.entries(answers)) {
    if (typeof value === 'string') {
      normalizedAnswers[key] = value
    } else if (Array.isArray(value)) {
      const joined = value
        .map((item) => String(item).trim())
        .filter(Boolean)
        .join(', ')
      if (joined) normalizedAnswers[key] = joined
    }
  }

  const annotationsSource =
    parsed.annotations &&
    typeof parsed.annotations === 'object' &&
    !Array.isArray(parsed.annotations)
      ? Object.fromEntries(
          Object.entries(parsed.annotations as Record<string, unknown>)
            .map(([key, value]) => {
              if (!value || typeof value !== 'object' || Array.isArray(value)) return null
              const record = value as Record<string, unknown>
              const preview = typeof record.preview === 'string' ? record.preview : undefined
              const notes = typeof record.notes === 'string' ? record.notes : undefined
              if (!preview && !notes) return null
              return [key, { ...(preview ? { preview } : {}), ...(notes ? { notes } : {}) }]
            })
            .filter((entry): entry is [string, AskUserAnnotation] => entry !== null)
        )
      : undefined

  return {
    questions: Array.isArray(parsed.questions) ? (parsed.questions as AskUserQuestionItem[]) : [],
    answers: normalizedAnswers,
    summary:
      typeof parsed.summary === 'string' ? parsed.summary : 'User has answered your questions.',
    ...(annotationsSource ? { annotations: annotationsSource } : {}),
    ...(typeof parsed.source === 'string' && parsed.source.trim()
      ? { source: parsed.source.trim() }
      : {}),
    ...(parsed.autoAnswered === true ? { autoAnswered: true } : {})
  }
}

function parseLegacyAnsweredPairs(output: ToolResultContent | undefined): AnsweredPair[] {
  const text = outputAsText(output)
  if (!text || !/^User answered:\s*/i.test(text)) return []

  const body = text.replace(/^User answered:\s*/i, '').trim()
  if (!body) return []

  const pairs: AnsweredPair[] = []
  const lines = body.split(/\r?\n/)
  let currentQuestion = ''
  let currentAnswerLines: string[] = []
  let collectingAnswer = false

  const flush = (): void => {
    const question = currentQuestion.trim()
    const answer = currentAnswerLines.join('\n').trim()
    if (question && answer) {
      pairs.push({ question, answer })
    }
    currentQuestion = ''
    currentAnswerLines = []
    collectingAnswer = false
  }

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) {
      if (collectingAnswer && currentAnswerLines.length > 0) {
        currentAnswerLines.push('')
      }
      continue
    }

    if (line.startsWith('Q: ')) {
      flush()
      currentQuestion = line.slice(3).trim()
      continue
    }

    if (line.startsWith('A: ')) {
      collectingAnswer = true
      currentAnswerLines = [line.slice(3).trim()]
      continue
    }

    if (collectingAnswer) {
      currentAnswerLines.push(line)
    } else if (currentQuestion) {
      currentQuestion = `${currentQuestion} ${line}`.trim()
    }
  }

  flush()
  return pairs
}

function parseAnsweredPairs(
  output: ToolResultContent | undefined,
  fallbackQuestions: AskUserQuestionItem[]
): {
  pairs: AnsweredPair[]
  structured: AskUserStructuredResult | null
  isSkipped: boolean
} {
  const structured = parseStructuredAnsweredResult(output)
  if (structured) {
    const sourceQuestions =
      structured.questions.length > 0 ? structured.questions : fallbackQuestions
    const pairs = Object.entries(structured.answers).map(([key, answer]) => {
      const numericIndex = /^\d+$/.test(key) ? Number(key) : -1
      const resolvedQuestion =
        numericIndex >= 0 && sourceQuestions[numericIndex]?.question
          ? sourceQuestions[numericIndex].question
          : key
      return {
        question: resolvedQuestion,
        answer,
        annotation: structured.annotations?.[key] ?? structured.annotations?.[resolvedQuestion]
      }
    })
    return { pairs, structured, isSkipped: pairs.length === 0 }
  }

  return {
    pairs: parseLegacyAnsweredPairs(output),
    structured: null,
    isSkipped: false
  }
}

function isRedundantSummary(summary: string | undefined, pairs: AnsweredPair[]): boolean {
  const normalized = summary?.trim()
  if (!normalized) return true
  if (pairs.length === 0) return false

  return /^User has answered your questions(?::|\.)/i.test(normalized)
}

function buildRecommendedPayload(
  questions: AskUserQuestionItem[]
): { payload: AskUserResolvedPayload; selections: Map<number, Set<string>> } | null {
  const answers: AskUserAnswers = {}
  const annotations: Record<string, AskUserAnnotation> = {}
  const selections = new Map<number, Set<string>>()

  for (let index = 0; index < questions.length; index += 1) {
    const item = questions[index]
    const recommended = (item.options ?? []).filter((opt) => isRecommendedOptionLabel(opt.label))

    if (recommended.length === 0) {
      return null
    }

    const chosen = item.multiSelect ? recommended : [recommended[0]]
    const labels = chosen.map((opt) => getOptionLabel(opt.label)).filter(Boolean)
    if (labels.length === 0) {
      return null
    }
    selections.set(index, new Set(labels))
    answers[String(index)] = item.multiSelect ? labels : labels[0]

    if (!item.multiSelect && chosen[0]?.preview) {
      annotations[String(index)] = { preview: chosen[0].preview }
    }
  }

  return {
    payload: {
      answers,
      ...(Object.keys(annotations).length > 0 ? { annotations } : {})
    },
    selections
  }
}

function looksLikeHtmlPreview(preview: string): boolean {
  return /<\s*[a-z!][^>]*>/i.test(preview)
}

function buildPreviewDocument(preview: string): string {
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <style>
      :root { color-scheme: light dark; }
      html, body { margin: 0; padding: 0; }
      body {
        font-family: Inter, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
        font-size: 14px;
        line-height: 1.45;
        padding: 12px;
        background: transparent;
      }
      * { box-sizing: border-box; }
    </style>
  </head>
  <body>${preview}</body>
</html>`
}

function PreviewPane({ preview }: { preview: string }): React.JSX.Element {
  const { t } = useTranslation('chat')
  const isHtml = looksLikeHtmlPreview(preview)

  return (
    <div className="rounded-xl border border-[var(--desk-line)] bg-[var(--desk-shell)] p-3">
      <div className="mb-2 flex items-center gap-2">
        <PanelRight className="size-3.5 text-[var(--desk-action)]" />
        <div className="text-xs font-medium text-[var(--desk-ink)]">
          {t('askUser.previewTitle')}
        </div>
        <ChatDecisionPill className="ml-auto h-5 px-2 text-[10px]">
          {isHtml ? 'HTML' : 'Markdown'}
        </ChatDecisionPill>
      </div>
      {isHtml ? (
        <iframe
          title="Ask user question preview"
          sandbox=""
          srcDoc={buildPreviewDocument(preview)}
          className="h-56 w-full rounded-lg border border-[var(--desk-line)] bg-[var(--desk-raised)]"
        />
      ) : (
        <div className="max-h-56 overflow-auto rounded-lg border border-[var(--desk-line)] bg-[var(--desk-raised)] px-3 py-2 font-mono text-[12px] leading-relaxed text-[var(--desk-ink)]">
          <div className="prose prose-sm dark:prose-invert max-w-none prose-p:my-1 prose-pre:my-2 prose-pre:bg-muted prose-pre:px-3 prose-pre:py-2 prose-code:before:content-none prose-code:after:content-none prose-code:bg-muted prose-code:px-1 prose-code:py-0.5 prose-code:rounded-sm prose-code:font-mono prose-pre:font-mono">
            <Markdown
              remarkPlugins={MARKDOWN_REMARK_PLUGINS}
              rehypePlugins={MARKDOWN_REHYPE_PLUGINS}
            >
              {preview}
            </Markdown>
          </div>
        </div>
      )}
    </div>
  )
}

function QuestionBlock({
  index,
  item,
  selected,
  customText,
  notes,
  hoveredOption,
  onToggle,
  onCustomTextChange,
  onNotesChange,
  onHoverOption,
  disabled
}: {
  index: number
  item: AskUserQuestionItem
  selected: Set<string>
  customText: string
  notes: string
  hoveredOption?: string | null
  onToggle: (index: number, value: string) => void
  onCustomTextChange: (index: number, text: string) => void
  onNotesChange: (index: number, text: string) => void
  onHoverOption: (index: number, value: string | null) => void
  disabled: boolean
}): React.JSX.Element {
  const { t } = useTranslation('chat')
  const isOtherSelected = selected.has('__other__')
  const selectedLabels = [...selected].filter((value) => value !== '__other__')
  const validOptions = (item.options ?? []).filter((opt) => Boolean(getOptionLabel(opt.label)))
  const selectedOption =
    !item.multiSelect && selectedLabels.length === 1
      ? validOptions.find((option) => option.label === selectedLabels[0])
      : undefined
  const hoveredPreviewOption =
    !item.multiSelect && hoveredOption
      ? validOptions.find((option) => option.label === hoveredOption)
      : undefined
  const selectedPreview = hoveredPreviewOption?.preview ?? selectedOption?.preview
  const showNotes = validOptions.length > 0 && selectedLabels.length > 0 && !isOtherSelected

  return (
    <div
      className={cn(
        'grid gap-3',
        selectedPreview && 'lg:grid-cols-[minmax(0,1.1fr)_minmax(260px,0.9fr)]'
      )}
    >
      <div className="space-y-3">
        <div className="space-y-1.5">
          {item.header ? (
            <ChatDecisionPill className="h-5 px-2 text-[10.5px]">{item.header}</ChatDecisionPill>
          ) : null}
          <p className="text-[14px] font-medium leading-snug text-[var(--desk-ink)]">
            {item.question}
          </p>
        </div>

        {validOptions.length > 0 && (
          <div
            className="space-y-1.5"
            role={item.multiSelect ? 'group' : 'radiogroup'}
            aria-label={item.question}
          >
            {validOptions.map((opt, oi) => {
              const value = getOptionLabel(opt.label)
              const isSelected = selected.has(value)
              const isRecommended = isRecommendedOptionLabel(value)
              return (
                <ChatDecisionOptionRow
                  key={`${value}-${oi}`}
                  indexLabel={oi + 1}
                  multiSelect={item.multiSelect}
                  disabled={disabled}
                  selected={isSelected}
                  title={stripRecommendedMarker(opt.label)}
                  description={opt.description}
                  badges={
                    <>
                      {isRecommended ? (
                        <ChatDecisionPill tone="accent" className="h-5 px-2 text-[10px]">
                          <Sparkles className="size-2.5" />
                          {t('askUser.recommended')}
                        </ChatDecisionPill>
                      ) : null}
                      {opt.preview && !item.multiSelect ? (
                        <ChatDecisionPill className="h-5 px-2 text-[10px]">
                          <PanelRight className="size-2.5" />
                          {t('askUser.previewBadge')}
                        </ChatDecisionPill>
                      ) : null}
                    </>
                  }
                  onClick={() => onToggle(index, value)}
                  onMouseEnter={() => onHoverOption(index, value)}
                  onFocus={() => onHoverOption(index, value)}
                  onMouseLeave={() => onHoverOption(index, null)}
                  onBlur={() => onHoverOption(index, null)}
                />
              )
            })}

            <ChatDecisionOptionRow
              indexLabel={validOptions.length + 1}
              multiSelect={item.multiSelect}
              disabled={disabled}
              selected={isOtherSelected}
              title={t('askUser.otherOption', { defaultValue: '其他（自行填写）' })}
              onClick={() => onToggle(index, '__other__')}
            />
          </div>
        )}

        {(validOptions.length === 0 || isOtherSelected) && (
          <Textarea
            disabled={disabled}
            value={customText}
            onChange={(e) => onCustomTextChange(index, e.target.value)}
            placeholder={t('askUser.answerPlaceholder')}
            rows={3}
            className={cn(
              'min-h-[84px] rounded-xl border-[var(--desk-line)] bg-[var(--desk-shell)] text-[13px] text-[var(--desk-ink)] shadow-none',
              'placeholder:text-[var(--desk-muted)]',
              'focus-visible:border-[var(--desk-action)] focus-visible:ring-1 focus-visible:ring-[var(--desk-action)]',
              disabled && 'cursor-not-allowed opacity-50'
            )}
          />
        )}

        {showNotes && (
          <div className="space-y-1.5 rounded-xl border border-dashed border-[var(--desk-line)] bg-[var(--desk-shell)] p-3">
            <div className="flex items-center gap-2 text-[11.5px] font-medium text-[var(--desk-muted)]">
              <ListChecks className="size-3.5" />
              {t('askUser.notesTitle')}
            </div>
            <Textarea
              disabled={disabled}
              value={notes}
              onChange={(e) => onNotesChange(index, e.target.value)}
              placeholder={t('askUser.notesPlaceholder')}
              rows={2}
              className={cn(
                'min-h-[68px] rounded-lg border-[var(--desk-line)] bg-[var(--desk-raised)] text-[13px] text-[var(--desk-ink)] shadow-none',
                'placeholder:text-[var(--desk-muted)]',
                'focus-visible:border-[var(--desk-action)] focus-visible:ring-1 focus-visible:ring-[var(--desk-action)]',
                disabled && 'cursor-not-allowed opacity-50'
              )}
            />
          </div>
        )}
      </div>

      {selectedPreview && <PreviewPane preview={selectedPreview} />}
    </div>
  )
}

function buildSubmissionPayload(
  questions: AskUserQuestionItem[],
  selections: Map<number, Set<string>>,
  customTexts: Map<number, string>,
  notesByQuestion: Map<number, string>
): AskUserResolvedPayload {
  const answers: AskUserAnswers = {}
  const annotations: Record<string, AskUserAnnotation> = {}

  for (let i = 0; i < questions.length; i += 1) {
    const sel = selections.get(i) ?? new Set()
    const custom = customTexts.get(i) ?? ''
    const notes = notesByQuestion.get(i)?.trim() ?? ''
    const q = questions[i]
    const picked = [...sel].filter((value) => value !== '__other__')

    if (sel.has('__other__') || !q.options || q.options.length === 0) {
      if (custom.trim()) {
        answers[String(i)] = q.multiSelect ? [...picked, custom.trim()] : custom.trim()
      } else if (picked.length > 0) {
        answers[String(i)] = q.multiSelect ? picked : picked[0]
      }
    } else if (picked.length > 0) {
      answers[String(i)] = q.multiSelect ? picked : picked[0]
    }

    if (!q.multiSelect && picked.length === 1) {
      const option = q.options?.find((candidate) => candidate.label === picked[0])
      if (option?.preview || notes) {
        annotations[String(i)] = {
          ...(option?.preview ? { preview: option.preview } : {}),
          ...(notes ? { notes } : {})
        }
      }
    } else if (notes) {
      annotations[String(i)] = { notes }
    }
  }

  return {
    answers,
    ...(Object.keys(annotations).length > 0 ? { annotations } : {})
  }
}

function questionHasAnswer(
  question: AskUserQuestionItem | undefined,
  selected: Set<string>,
  customText: string
): boolean {
  if (!question) return false

  const pickedCount = [...selected].filter((value) => value !== '__other__').length
  if (pickedCount > 0) return true
  if (selected.has('__other__') && customText.trim()) return true
  return (!question.options || question.options.length === 0) && !!customText.trim()
}

export function AskUserQuestionCard({
  toolUseId,
  input,
  output,
  status,
  isLive
}: AskUserQuestionCardProps): React.JSX.Element {
  const { t } = useTranslation('chat')
  const questions = React.useMemo(() => coerceAskUserQuestions(input.questions), [input.questions])
  const clarifyAutoAcceptRecommended = useSettingsStore((s) => s.clarifyAutoAcceptRecommended)
  const parsedAnswers = React.useMemo(
    () => parseAnsweredPairs(output, questions),
    [output, questions]
  )
  const answeredPairs = parsedAnswers.pairs
  const answeredStructured = parsedAnswers.structured
  const isSkipped = status === 'completed' && parsedAnswers.isSkipped
  const answeredText = React.useMemo(() => outputAsText(output), [output])
  const outputErrorMessage = React.useMemo(() => {
    const text = outputAsText(output)
    if (!text || !isStructuredToolErrorText(text)) return null
    const parsed = decodeStructuredToolResult(text)
    if (!parsed || Array.isArray(parsed) || typeof parsed.error !== 'string') return null
    return parsed.error
  }, [output])
  const isError = status === 'error' || !!outputErrorMessage
  const isCanceled = status === 'canceled'
  const isAnswered = status === 'completed' && answeredPairs.length > 0
  const isPending =
    !isAnswered && !isSkipped && !isError && !isCanceled && (status === 'running' || isLive)
  const isCompletedWithoutAnswers =
    status === 'completed' && !isAnswered && !isSkipped && !isError && !isCanceled && !!answeredText

  const [selections, setSelections] = useState<Map<number, Set<string>>>(() => new Map())
  const [customTexts, setCustomTexts] = useState<Map<number, string>>(() => new Map())
  const [notesByQuestion, setNotesByQuestion] = useState<Map<number, string>>(() => new Map())
  const [hoveredOptions, setHoveredOptions] = useState<Map<number, string | null>>(() => new Map())
  const [currentQuestionIndex, setCurrentQuestionIndex] = useState(0)
  const autoSubmittedRef = React.useRef(false)

  const recommendedPayload = React.useMemo(() => buildRecommendedPayload(questions), [questions])

  React.useEffect(() => {
    autoSubmittedRef.current = false
    setSelections(new Map())
    setCustomTexts(new Map())
    setNotesByQuestion(new Map())
    setHoveredOptions(new Map())
    setCurrentQuestionIndex(0)
  }, [toolUseId])

  React.useEffect(() => {
    if (autoSubmittedRef.current) return
    if (!isPending || isAnswered) return
    if (!clarifyAutoAcceptRecommended) return
    if (!recommendedPayload) return

    autoSubmittedRef.current = true
    setSelections(recommendedPayload.selections)
    setCurrentQuestionIndex(Math.max(questions.length - 1, 0))
    resolveAskUserAnswers(toolUseId, recommendedPayload.payload)
  }, [
    clarifyAutoAcceptRecommended,
    isAnswered,
    isPending,
    questions.length,
    recommendedPayload,
    toolUseId
  ])

  const handleToggle = useCallback(
    (qIdx: number, value: string) => {
      if (value === '__other__') {
        setHoveredOptions((prev) => {
          const next = new Map(prev)
          next.delete(qIdx)
          return next
        })
      }

      setSelections((prev) => {
        const next = new Map(prev)
        const current = new Set(next.get(qIdx) ?? [])
        const q = questions[qIdx]
        if (value === '__other__') {
          if (current.has('__other__')) {
            current.delete('__other__')
          } else {
            if (!q?.multiSelect) current.clear()
            current.add('__other__')
          }
        } else if (current.has(value)) {
          current.delete(value)
        } else {
          if (!q?.multiSelect) {
            current.clear()
          }
          current.add(value)
          if (!q?.multiSelect) current.delete('__other__')
        }
        next.set(qIdx, current)
        return next
      })
    },
    [questions]
  )

  const handleCustomTextChange = useCallback((qIdx: number, text: string) => {
    setCustomTexts((prev) => {
      const next = new Map(prev)
      next.set(qIdx, text)
      return next
    })
  }, [])

  const handleNotesChange = useCallback((qIdx: number, text: string) => {
    setNotesByQuestion((prev) => {
      const next = new Map(prev)
      next.set(qIdx, text)
      return next
    })
  }, [])

  const handleHoverOption = useCallback((qIdx: number, value: string | null) => {
    setHoveredOptions((prev) => {
      const next = new Map(prev)
      if (value === null) {
        next.delete(qIdx)
      } else {
        next.set(qIdx, value)
      }
      return next
    })
  }, [])

  const handleSubmit = useCallback(() => {
    resolveAskUserAnswers(
      toolUseId,
      buildSubmissionPayload(questions, selections, customTexts, notesByQuestion)
    )
  }, [toolUseId, questions, selections, customTexts, notesByQuestion])

  const handleSkip = useCallback(() => {
    resolveAskUserAnswers(toolUseId, { answers: {} })
  }, [toolUseId])

  const hasCurrentAnswer = React.useMemo(() => {
    const sel = selections.get(currentQuestionIndex) ?? new Set()
    const custom = customTexts.get(currentQuestionIndex) ?? ''
    return questionHasAnswer(questions[currentQuestionIndex], sel, custom)
  }, [currentQuestionIndex, questions, selections, customTexts])

  const hasAllAnswers = React.useMemo(() => {
    for (let i = 0; i < questions.length; i += 1) {
      const sel = selections.get(i) ?? new Set()
      const custom = customTexts.get(i) ?? ''
      if (!questionHasAnswer(questions[i], sel, custom)) return false
    }
    return true
  }, [questions, selections, customTexts])

  const isLastQuestion = currentQuestionIndex === questions.length - 1
  const isFirstQuestion = currentQuestionIndex === 0

  React.useEffect(() => {
    if (!isPending) return

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return
      const target = event.target
      if (target instanceof HTMLElement) {
        const tagName = target.tagName.toLowerCase()
        if (tagName === 'textarea' || tagName === 'input' || target.isContentEditable) return
      }

      const activeQuestion = questions[currentQuestionIndex]
      const validOptions = (activeQuestion?.options ?? []).filter((opt) =>
        Boolean(getOptionLabel(opt.label))
      )

      if (event.key >= '1' && event.key <= '9' && validOptions.length > 0) {
        const optionIndex = Number(event.key) - 1
        if (optionIndex >= 0 && optionIndex < validOptions.length) {
          event.preventDefault()
          handleToggle(currentQuestionIndex, getOptionLabel(validOptions[optionIndex].label))
          return
        }
        if (optionIndex === validOptions.length) {
          event.preventDefault()
          handleToggle(currentQuestionIndex, '__other__')
          return
        }
      }

      if (event.key === 'ArrowLeft' && questions.length > 1 && !isFirstQuestion) {
        event.preventDefault()
        setCurrentQuestionIndex((value) => Math.max(0, value - 1))
        return
      }

      if (
        event.key === 'ArrowRight' &&
        questions.length > 1 &&
        !isLastQuestion &&
        hasCurrentAnswer
      ) {
        event.preventDefault()
        setCurrentQuestionIndex((value) => Math.min(questions.length - 1, value + 1))
        return
      }

      if (event.key === 'Enter' && !event.shiftKey) {
        if (!isLastQuestion && hasCurrentAnswer) {
          event.preventDefault()
          setCurrentQuestionIndex((value) => Math.min(questions.length - 1, value + 1))
          return
        }
        if (isLastQuestion && hasAllAnswers) {
          event.preventDefault()
          handleSubmit()
          return
        }
      }

      if (event.key === 'Escape') {
        event.preventDefault()
        handleSkip()
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    currentQuestionIndex,
    handleSkip,
    handleSubmit,
    handleToggle,
    hasAllAnswers,
    hasCurrentAnswer,
    isFirstQuestion,
    isLastQuestion,
    isPending,
    questions
  ])

  const handleNext = useCallback(() => {
    if (currentQuestionIndex < questions.length - 1) {
      setCurrentQuestionIndex(currentQuestionIndex + 1)
    }
  }, [currentQuestionIndex, questions.length])

  const handlePrevious = useCallback(() => {
    if (currentQuestionIndex > 0) {
      setCurrentQuestionIndex(currentQuestionIndex - 1)
    }
  }, [currentQuestionIndex])

  if (isError || isCanceled) {
    const title = isCanceled ? t('askUser.canceledTitle') : t('askUser.errorTitle')
    const subtitle = isCanceled ? t('askUser.canceledSubtitle') : t('askUser.errorSubtitle')

    return (
      <ChatDecisionCard tone={isCanceled ? 'default' : 'danger'} className="my-2.5">
        <ChatDecisionHeader
          leading={
            <MessageSquare
              className={cn(
                'size-4',
                isCanceled ? 'text-[var(--desk-muted)]' : 'text-[var(--desk-danger)]'
              )}
            />
          }
          title={title}
          subtitle={subtitle}
        />
        {(outputErrorMessage ?? answeredText) ? (
          <div className="px-4 py-3">
            <div className="rounded-xl border border-[var(--desk-line)] bg-[var(--desk-shell)] px-3.5 py-2.5 text-[12.5px] leading-relaxed whitespace-pre-wrap text-[var(--desk-muted)]">
              {outputErrorMessage ?? answeredText}
            </div>
          </div>
        ) : null}
      </ChatDecisionCard>
    )
  }

  if (isSkipped) {
    return (
      <ChatDecisionCard className="my-2.5">
        <ChatDecisionHeader
          leading={<MessageSquare className="size-4 text-[var(--desk-muted)]" />}
          title={t('askUser.skippedTitle', { defaultValue: '已暂不回答' })}
          subtitle={t('askUser.skippedSubtitle', {
            defaultValue: '已跳过本次补充提问，助手将基于现有信息继续'
          })}
        />
      </ChatDecisionCard>
    )
  }

  if (isAnswered) {
    return (
      <ChatDecisionCard className="my-2.5">
        <ChatDecisionHeader
          leading={<CheckCircle2 className="size-4 text-[var(--desk-action)]" />}
          title={t('askUser.answeredTitle')}
          subtitle={t('askUser.answeredSubtitle')}
          badge={
            <>
              {answeredStructured?.autoAnswered ? (
                <ChatDecisionPill tone="accent" className="h-5 px-2 text-[10px]">
                  <Sparkles className="size-2.5" />
                  {t('askUser.autoAnswered')}
                </ChatDecisionPill>
              ) : null}
              {answeredStructured?.source ? (
                <ChatDecisionPill className="h-5 px-2 text-[10px]">
                  {t('askUser.sourceLabel')}: {answeredStructured.source}
                </ChatDecisionPill>
              ) : null}
            </>
          }
        />

        <div className="space-y-2.5 px-4 py-3.5">
          {answeredStructured?.summary &&
            !isRedundantSummary(answeredStructured.summary, answeredPairs) && (
              <div className="rounded-xl border border-[var(--desk-line)] bg-[var(--desk-shell)] px-3.5 py-2.5 text-[12px] leading-relaxed text-[var(--desk-muted)]">
                {answeredStructured.summary}
              </div>
            )}

          {answeredPairs.map((pair, index) => (
            <div
              key={`${pair.question}-${index}`}
              className="rounded-xl border border-[var(--desk-line)] bg-[var(--desk-shell)] px-3.5 py-3"
            >
              <div className="flex items-start gap-2 text-[12.5px] leading-5">
                <span className="mt-0.5 rounded-md border border-[var(--desk-line)] bg-[var(--desk-raised)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--desk-muted)]">
                  Q
                </span>
                <div className="min-w-0 flex-1 text-[var(--desk-ink)]">{pair.question}</div>
              </div>
              <div className="mt-1.5 flex items-start gap-2 text-[12.5px] leading-5">
                <span className="mt-0.5 rounded-md bg-[var(--desk-selected)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--desk-on-selected)]">
                  A
                </span>
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="whitespace-pre-wrap break-words text-[var(--desk-muted)]">
                    {pair.answer}
                  </div>
                  {pair.annotation?.notes ? (
                    <div className="rounded-lg border border-[var(--desk-line)] bg-[var(--desk-raised)] px-2.5 py-2 text-[11.5px] text-[var(--desk-muted)]">
                      <div className="mb-1 font-medium text-[var(--desk-ink)]">
                        {t('askUser.notesTitle')}
                      </div>
                      <div className="whitespace-pre-wrap break-words">{pair.annotation.notes}</div>
                    </div>
                  ) : null}
                  {pair.annotation?.preview ? (
                    <div className="rounded-lg border border-[var(--desk-line)] bg-[var(--desk-raised)] p-2.5">
                      <PreviewPane preview={pair.annotation.preview} />
                    </div>
                  ) : null}
                </div>
              </div>
            </div>
          ))}
        </div>
      </ChatDecisionCard>
    )
  }

  if (isCompletedWithoutAnswers) {
    return (
      <ChatDecisionCard className="my-2.5">
        <ChatDecisionHeader
          leading={<MessageSquare className="size-4 text-[var(--desk-action)]" />}
          title={t('askUser.completedTitle')}
          subtitle={t('askUser.completedSubtitle')}
        />
        <div className="px-4 py-3">
          <div className="rounded-xl border border-[var(--desk-line)] bg-[var(--desk-shell)] px-3.5 py-2.5 text-[12.5px] leading-relaxed whitespace-pre-wrap text-[var(--desk-muted)]">
            {answeredText}
          </div>
        </div>
      </ChatDecisionCard>
    )
  }

  const currentQuestion = questions[currentQuestionIndex]
  if (!currentQuestion) return <></>

  return (
    <ChatDecisionCard className="my-2.5">
      <ChatDecisionHeader
        title={t('askUser.title')}
        subtitle={questions.length === 1 ? t('askUser.subtitle') : undefined}
        right={
          <>
            {questions.length > 1 ? (
              <ChatDecisionPill className="font-mono">
                {currentQuestionIndex + 1}/{questions.length}
              </ChatDecisionPill>
            ) : null}
            {isPending ? (
              <ChatDecisionPill tone="accent">
                <span className="size-1.5 rounded-full bg-[var(--desk-action)] animate-pulse" />
                {t('askUser.waiting')}
              </ChatDecisionPill>
            ) : null}
          </>
        }
      />

      {questions.length > 1 && (
        <div className="border-b border-[var(--desk-line)] bg-[var(--desk-shell)] px-4 pb-2.5 pt-2">
          <div className="inline-flex flex-wrap items-center gap-1 rounded-full border border-[var(--desk-line)] bg-[var(--desk-raised)] p-1">
            {questions.map((question, index) => {
              const isActive = index === currentQuestionIndex
              const isDone = (() => {
                const sel = selections.get(index) ?? new Set()
                const custom = customTexts.get(index) ?? ''
                return questionHasAnswer(question, sel, custom)
              })()

              return (
                <button
                  key={`${question.header ?? question.question}-${index}`}
                  type="button"
                  onClick={() => setCurrentQuestionIndex(index)}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px] font-medium transition-colors',
                    isActive
                      ? 'bg-[var(--desk-selected)] text-[var(--desk-on-selected)]'
                      : isDone
                        ? 'text-[var(--desk-ink)] hover:bg-[var(--desk-hover)]'
                        : 'text-[var(--desk-muted)] hover:bg-[var(--desk-hover)] hover:text-[var(--desk-ink)]'
                  )}
                >
                  {isDone ? <Check className="size-3 text-[var(--desk-action)]" /> : null}
                  <span>{question.header || `${index + 1}`}</span>
                </button>
              )
            })}
          </div>
        </div>
      )}

      <div className="px-4 py-3.5">
        <QuestionBlock
          index={currentQuestionIndex}
          item={currentQuestion}
          selected={selections.get(currentQuestionIndex) ?? new Set()}
          customText={customTexts.get(currentQuestionIndex) ?? ''}
          notes={notesByQuestion.get(currentQuestionIndex) ?? ''}
          hoveredOption={hoveredOptions.get(currentQuestionIndex) ?? null}
          onToggle={handleToggle}
          onCustomTextChange={handleCustomTextChange}
          onNotesChange={handleNotesChange}
          onHoverOption={handleHoverOption}
          disabled={!isPending}
        />
      </div>

      {isPending && (
        <ChatDecisionFooter
          hint={t('askUser.shortcutHint', { defaultValue: '数字键选择 · ↵ 继续 · Esc 暂不回答' })}
          actions={
            <>
              {questions.length > 1 && !isFirstQuestion ? (
                <ChatDecisionButton variant="ghost" onClick={handlePrevious} className="px-3">
                  <ChevronLeft className="size-3.5" />
                  {t('askUser.previous')}
                </ChatDecisionButton>
              ) : null}

              <ChatDecisionButton variant="secondary" onClick={handleSkip}>
                {t('askUser.skip', { defaultValue: '暂不回答' })}
              </ChatDecisionButton>

              {questions.length > 1 && !isLastQuestion ? (
                <ChatDecisionButton
                  variant="primary"
                  onClick={handleNext}
                  disabled={!hasCurrentAnswer}
                >
                  {t('askUser.next')}
                  <ChevronRight className="size-3.5" />
                </ChatDecisionButton>
              ) : (
                <ChatDecisionButton
                  variant="primary"
                  onClick={handleSubmit}
                  disabled={!hasAllAnswers}
                >
                  {t('askUser.submit')}
                  <ChevronRight className="size-3.5" />
                </ChatDecisionButton>
              )}
            </>
          }
        />
      )}
    </ChatDecisionCard>
  )
}
