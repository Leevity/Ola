import * as React from 'react'
import { useState, useCallback, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import Markdown, { type Components } from 'react-markdown'
import { Copy, Check } from 'lucide-react'
import { MermaidCodeBlock } from './MermaidRenderer'
import { LazySyntaxHighlighter } from '../LazySyntaxHighlighter'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { MONO_FONT } from '@renderer/lib/constants'
import { useSettingsStore } from '@renderer/stores/settings-store'
import { useStreamingRenderPool } from '@renderer/hooks/use-typewriter'
import { useStreamingMarkdownBlocks } from '@renderer/hooks/use-streaming-markdown-blocks'
import {
  MARKDOWN_REHYPE_PLUGINS,
  MARKDOWN_REMARK_PLUGINS,
  openMarkdownHref,
  resolveLocalFilePath,
  openLocalFilePath
} from '@renderer/lib/preview/viewers/markdown-components'
import { writeTextToClipboard } from '@renderer/lib/utils/clipboard'
import {
  extractLocalImagePathsFromText,
  getImageBaseName,
  isLocalImageFilePath
} from '@renderer/lib/chat-media-helpers'
import { sanitizeLegacyToolCallText } from '@renderer/lib/ui-error-dictionary'
import { ImagePreview } from '../ImagePreview'

export interface ModelThinkingIndicatorProps {
  modelName: string
  label: string
}

export function CopyButton({ text }: { text: string }): React.JSX.Element {
  const { t } = useTranslation('chat')
  const [copied, setCopied] = useState(false)
  const handleCopy = useCallback(() => {
    void writeTextToClipboard(text).then((ok) => {
      if (!ok) return
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    })
  }, [text])

  return (
    <button
      type="button"
      onClick={handleCopy}
      className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
    >
      {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
      {copied ? t('userMessage.copied') : t('action.copy', { ns: 'common' })}
    </button>
  )
}

export function ActionIconButton({
  label,
  icon,
  onClick,
  danger = false,
  disabled = false
}: {
  label: string
  icon: ReactNode
  onClick: () => void
  danger?: boolean
  disabled?: boolean
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          onClick={onClick}
          disabled={disabled}
          className={`flex size-6 items-center justify-center rounded-md text-muted-foreground/70 transition-colors hover:bg-muted/70 disabled:pointer-events-none disabled:opacity-50 ${danger ? 'hover:text-destructive' : 'hover:text-foreground'}`}
        >
          {icon}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  )
}

export function ModelThinkingIndicator({
  modelName,
  label
}: ModelThinkingIndicatorProps): React.JSX.Element {
  const statusLabel = modelName ? `${modelName} ${label}` : label

  return (
    <div className="pending-assistant-status" role="status" aria-label={statusLabel}>
      <span className="pending-assistant-wave" aria-hidden="true">
        {[0, 1, 2, 3].map((index) => (
          <span
            key={index}
            className="pending-assistant-bar"
            style={{ animationDelay: `${index * 130}ms` }}
          />
        ))}
      </span>
      <span className="pending-assistant-label">{label}</span>
    </div>
  )
}

function PlainCodeBlock({
  language,
  code
}: {
  language?: string
  code: string
}): React.JSX.Element {
  return (
    <div className="group relative rounded-lg border border-border/60 overflow-hidden my-3 shadow-sm">
      <div className="flex items-center justify-between bg-muted/40 px-3 py-1.5 border-b border-border/60">
        <span className="text-[10px] font-mono text-muted-foreground/70 uppercase tracking-wider">
          {language || 'text'}
        </span>
        <CopyButton text={code} />
      </div>
      <pre
        className="overflow-x-auto bg-[hsl(var(--muted))] px-[14px] py-[14px] text-xs leading-6"
        style={{
          fontFamily: MONO_FONT,
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-all'
        }}
      >
        {code}
      </pre>
    </div>
  )
}

function CodeBlock({
  language,
  children,
  isStreaming = false
}: {
  language?: string
  children: string
  isStreaming?: boolean
}): React.JSX.Element {
  const code = String(children).replace(/\n$/, '')
  if (isStreaming) {
    return <PlainCodeBlock language={language} code={code} />
  }
  if (language?.toLowerCase() === 'mermaid') {
    return <MermaidCodeBlock code={code} />
  }
  return (
    <div className="group relative rounded-lg border border-border/60 overflow-hidden my-3 shadow-sm">
      <div className="flex items-center justify-between bg-muted/40 px-3 py-1.5 border-b border-border/60">
        <span className="text-[10px] font-mono text-muted-foreground/70 uppercase tracking-wider">
          {language || 'text'}
        </span>
        <CopyButton text={code} />
      </div>
      <LazySyntaxHighlighter
        language={language || 'text'}
        customStyle={{
          margin: 0,
          padding: '14px',
          fontSize: '12px',
          lineHeight: '1.5',
          background: 'transparent',
          fontFamily: MONO_FONT,
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-all'
        }}
        codeTagProps={{
          style: {
            fontFamily: 'inherit',
            fontSize: 'inherit'
          }
        }}
        className="!bg-[hsl(var(--muted))] text-xs"
      >
        {code}
      </LazySyntaxHighlighter>
    </div>
  )
}

// Hoisted once so react-markdown sees a stable `components` reference on every render;
// without this the Markdown AST was being fully rebuilt every time even when `text` was
// unchanged, because React was diffing on the components prop identity.

// isStreaming used to be captured via closure inside the inline `components` object,
// which forced us to recreate the whole object every render. We now pass it through a
// context so the components themselves can be module-level constants.
const IsStreamingContext = React.createContext(false)

type MarkdownCodeElementProps = {
  position?: {
    start?: { line?: number }
    end?: { line?: number }
  }
}

function isMarkdownCodeBlock(rawCode: string, node?: MarkdownCodeElementProps): boolean {
  const startLine = node?.position?.start?.line
  const endLine = node?.position?.end?.line
  return (
    (typeof startLine === 'number' && typeof endLine === 'number' && startLine !== endLine) ||
    rawCode.includes('\n')
  )
}

// Extracted as a proper capitalized component so eslint-plugin-react-hooks lets us call
// useContext inside. The markdown renderer will pass it the standard `code` props.
const MarkdownCode: NonNullable<Components['code']> = ({ children, className, node, ...props }) => {
  const isStreaming = React.useContext(IsStreamingContext)
  const match = /language-([\w-]+)/.exec(className || '')
  const rawCode = String(children ?? '')
  const isInline = !match && !className && !isMarkdownCodeBlock(rawCode, node)
  if (isInline) {
    const code = rawCode.replace(/\n$/, '')
    const resolvedPath = resolveLocalFilePath(code)
    if (resolvedPath) {
      if (isLocalImageFilePath(resolvedPath)) {
        return (
          <span className="my-2 block">
            <ImagePreview src="" filePath={resolvedPath} alt={getImageBaseName(resolvedPath)} />
          </span>
        )
      }
      return (
        <button
          type="button"
          className="cursor-pointer rounded bg-muted px-1.5 py-0.5 text-xs font-mono text-primary underline-offset-2 hover:underline"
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
        className="rounded bg-muted px-1.5 py-0.5 text-xs font-mono"
        style={{ fontFamily: MONO_FONT }}
        {...props}
      >
        {children}
      </code>
    )
  }
  return (
    <CodeBlock language={match?.[1]} isStreaming={isStreaming}>
      {rawCode}
    </CodeBlock>
  )
}

const MARKDOWN_COMPONENTS: Components = {
  h1: ({ children, ...props }) => (
    <h1
      className="mt-4 mb-2 first:mt-0 text-lg font-bold text-foreground border-b border-border/40 pb-1"
      {...props}
    >
      {children}
    </h1>
  ),
  h2: ({ children, ...props }) => (
    <h2 className="mt-3 mb-1.5 first:mt-0 text-base font-semibold text-foreground" {...props}>
      {children}
    </h2>
  ),
  h3: ({ children, ...props }) => (
    <h3 className="mt-2 mb-1 first:mt-0 text-sm font-semibold text-foreground" {...props}>
      {children}
    </h3>
  ),
  h4: ({ children, ...props }) => (
    <h4 className="mt-2 mb-1 first:mt-0 text-sm font-medium text-foreground/90" {...props}>
      {children}
    </h4>
  ),
  h5: ({ children, ...props }) => (
    <h5
      className="mt-1.5 mb-0.5 first:mt-0 text-xs font-medium text-foreground/80 uppercase tracking-wide"
      {...props}
    >
      {children}
    </h5>
  ),
  h6: ({ children, ...props }) => (
    <h6
      className="mt-1.5 mb-0.5 first:mt-0 text-xs font-medium text-muted-foreground uppercase tracking-wide"
      {...props}
    >
      {children}
    </h6>
  ),
  blockquote: ({ children, ...props }) => (
    <blockquote
      className="my-2 border-l-2 border-primary/40 pl-3 text-muted-foreground italic"
      {...props}
    >
      {children}
    </blockquote>
  ),
  hr: ({ ...props }) => <hr className="my-3 border-border/50" {...props} />,
  a: ({ href, children }) => (
    <a
      href={href}
      onClick={(e) => {
        if (!href) return
        const handled = openMarkdownHref(href)
        if (handled) e.preventDefault()
      }}
      className="text-primary underline underline-offset-2 hover:text-primary/80 cursor-pointer break-all"
      title={href}
    >
      {children}
    </a>
  ),
  p: ({ children, ...props }) => {
    const inlineImagePaths: string[] = []
    React.Children.forEach(children, (child) => {
      if (typeof child !== 'string') return
      for (const candidate of extractLocalImagePathsFromText(child)) {
        const resolved = resolveLocalFilePath(candidate)
        if (resolved && isLocalImageFilePath(resolved) && !inlineImagePaths.includes(resolved)) {
          inlineImagePaths.push(resolved)
        }
      }
    })
    return (
      <div className="my-1.5 first:mt-0 last:mb-0">
        <p className="leading-relaxed whitespace-pre-wrap break-words" {...props}>
          {children}
        </p>
        {inlineImagePaths.length > 0 ? (
          <div className="mt-2 space-y-2">
            {inlineImagePaths.map((imgPath) => (
              <ImagePreview
                key={imgPath}
                src=""
                filePath={imgPath}
                alt={getImageBaseName(imgPath)}
              />
            ))}
          </div>
        ) : null}
      </div>
    )
  },
  img: ({ src, alt }) => {
    const rawSrc = (src || '').trim()
    const resolvedLocalPath = rawSrc ? resolveLocalFilePath(rawSrc) : null
    if (resolvedLocalPath) {
      return (
        <ImagePreview
          src=""
          filePath={resolvedLocalPath}
          alt={alt || getImageBaseName(resolvedLocalPath)}
        />
      )
    }
    return <ImagePreview src={rawSrc} alt={alt || 'Generated image'} />
  },
  ul: ({ children, ...props }) => (
    <ul className="my-1.5 last:mb-0 list-disc pl-4 space-y-1" {...props}>
      {children}
    </ul>
  ),
  ol: ({ children, ...props }) => (
    <ol className="my-1.5 last:mb-0 list-decimal pl-4 space-y-1" {...props}>
      {children}
    </ol>
  ),
  li: ({ children, ...props }) => (
    <li className="leading-relaxed break-words [&>p]:m-0 [&>p]:whitespace-pre-wrap" {...props}>
      {children}
    </li>
  ),
  table: ({ children, ...props }) => (
    <div className="my-3 overflow-x-auto max-w-full rounded-lg border border-border/60">
      <table className="min-w-0 w-full border-collapse text-sm" {...props}>
        {children}
      </table>
    </div>
  ),
  thead: ({ children, ...props }) => (
    <thead className="bg-muted/60" {...props}>
      {children}
    </thead>
  ),
  tbody: ({ children, ...props }) => (
    <tbody className="divide-y divide-border/40" {...props}>
      {children}
    </tbody>
  ),
  tr: ({ children, ...props }) => (
    <tr className="hover:bg-muted/30 transition-colors" {...props}>
      {children}
    </tr>
  ),
  th: ({ children, ...props }) => (
    <th
      className="whitespace-pre-wrap break-words px-3 py-2 text-left font-semibold text-foreground/90 border-b border-border/60"
      {...props}
    >
      {children}
    </th>
  ),
  td: ({ children, ...props }) => (
    <td
      className="whitespace-pre-wrap break-words px-3 py-2 text-foreground/80 border-r border-border/30 last:border-r-0"
      {...props}
    >
      {children}
    </td>
  ),
  pre: ({ children }) => <>{children}</>,
  code: MarkdownCode
}

export const MarkdownContent = React.memo(function MarkdownContent({
  text,
  isStreaming = false
}: {
  text: string
  isStreaming?: boolean
}): React.JSX.Element {
  const sanitizedText = React.useMemo(() => sanitizeLegacyToolCallText(text), [text])
  return (
    <IsStreamingContext.Provider value={isStreaming}>
      <Markdown
        remarkPlugins={MARKDOWN_REMARK_PLUGINS}
        rehypePlugins={MARKDOWN_REHYPE_PLUGINS}
        components={MARKDOWN_COMPONENTS}
      >
        {sanitizedText}
      </Markdown>
    </IsStreamingContext.Provider>
  )
})

export function StreamingMarkdownContent({
  text,
  isStreaming
}: {
  text: string
  isStreaming: boolean
}): React.JSX.Element {
  const liveOutputAnimationStyle = useSettingsStore((s) => s.liveOutputAnimationStyle)
  const renderPool = useStreamingRenderPool(text, isStreaming, liveOutputAnimationStyle)
  // Settled blocks keep stable strings so the memoized MarkdownContent skips
  // re-parsing them; each render-pool tick only re-parses the small tail.
  const blocks = useStreamingMarkdownBlocks(renderPool.text, isStreaming)

  if (!text.trim()) {
    return <div className="whitespace-pre-wrap break-words leading-relaxed">{text}</div>
  }

  if (isStreaming) {
    return (
      <div
        className="contents"
        data-render-pool-size={renderPool.poolSize}
        data-rendered-length={renderPool.renderedLength}
        data-target-length={renderPool.targetLength}
      >
        {blocks.settled.map((block, index) => (
          <MarkdownContent key={index} text={block} isStreaming={false} />
        ))}
        {blocks.tail.trim() ? <MarkdownContent text={blocks.tail} isStreaming={false} /> : null}
      </div>
    )
  }

  return <MarkdownContent text={text} isStreaming={false} />
}
