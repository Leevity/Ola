import * as React from 'react'
import { useTheme } from 'next-themes'
import PrismLight from 'react-syntax-highlighter/dist/esm/prism-light'
import { oneDark, oneLight } from 'react-syntax-highlighter/dist/esm/styles/prism'
import { PlainTextCode, type SyntaxHighlighterProps } from './PlainTextCode'

type SyntaxHighlighterComponent = React.ComponentType<Record<string, unknown>> & {
  registerLanguage?: (name: string, grammar: unknown) => void
}

// Load each Prism grammar on demand so rendering a single JSON or TypeScript
// block does not download and parse all 32 language grammars up front.
const LANGUAGE_LOADERS: Record<string, () => Promise<{ default: unknown }>> = {
  typescript: () => import('react-syntax-highlighter/dist/esm/languages/prism/typescript'),
  javascript: () => import('react-syntax-highlighter/dist/esm/languages/prism/javascript'),
  python: () => import('react-syntax-highlighter/dist/esm/languages/prism/python'),
  bash: () => import('react-syntax-highlighter/dist/esm/languages/prism/bash'),
  json: () => import('react-syntax-highlighter/dist/esm/languages/prism/json'),
  css: () => import('react-syntax-highlighter/dist/esm/languages/prism/css'),
  scss: () => import('react-syntax-highlighter/dist/esm/languages/prism/scss'),
  less: () => import('react-syntax-highlighter/dist/esm/languages/prism/less'),
  jsx: () => import('react-syntax-highlighter/dist/esm/languages/prism/jsx'),
  tsx: () => import('react-syntax-highlighter/dist/esm/languages/prism/tsx'),
  markdown: () => import('react-syntax-highlighter/dist/esm/languages/prism/markdown'),
  yaml: () => import('react-syntax-highlighter/dist/esm/languages/prism/yaml'),
  rust: () => import('react-syntax-highlighter/dist/esm/languages/prism/rust'),
  go: () => import('react-syntax-highlighter/dist/esm/languages/prism/go'),
  sql: () => import('react-syntax-highlighter/dist/esm/languages/prism/sql'),
  graphql: () => import('react-syntax-highlighter/dist/esm/languages/prism/graphql'),
  c: () => import('react-syntax-highlighter/dist/esm/languages/prism/c'),
  csharp: () => import('react-syntax-highlighter/dist/esm/languages/prism/csharp'),
  cpp: () => import('react-syntax-highlighter/dist/esm/languages/prism/cpp'),
  java: () => import('react-syntax-highlighter/dist/esm/languages/prism/java'),
  kotlin: () => import('react-syntax-highlighter/dist/esm/languages/prism/kotlin'),
  ruby: () => import('react-syntax-highlighter/dist/esm/languages/prism/ruby'),
  php: () => import('react-syntax-highlighter/dist/esm/languages/prism/php'),
  swift: () => import('react-syntax-highlighter/dist/esm/languages/prism/swift'),
  docker: () => import('react-syntax-highlighter/dist/esm/languages/prism/docker'),
  makefile: () => import('react-syntax-highlighter/dist/esm/languages/prism/makefile'),
  r: () => import('react-syntax-highlighter/dist/esm/languages/prism/r'),
  lua: () => import('react-syntax-highlighter/dist/esm/languages/prism/lua'),
  dart: () => import('react-syntax-highlighter/dist/esm/languages/prism/dart'),
  toml: () => import('react-syntax-highlighter/dist/esm/languages/prism/toml'),
  ini: () => import('react-syntax-highlighter/dist/esm/languages/prism/ini'),
  markup: () => import('react-syntax-highlighter/dist/esm/languages/prism/markup')
}

const Highlighter = PrismLight as unknown as SyntaxHighlighterComponent
const loadedLanguages = new Set<string>()
const loadingLanguages = new Map<string, Promise<boolean>>()

function ensureLanguageLoaded(language: string): Promise<boolean> {
  if (loadedLanguages.has(language)) return Promise.resolve(true)
  const existing = loadingLanguages.get(language)
  if (existing) return existing

  const loader = LANGUAGE_LOADERS[language]
  if (!loader) return Promise.resolve(false)

  const pending = loader()
    .then((mod) => {
      Highlighter.registerLanguage?.(language, mod.default)
      loadedLanguages.add(language)
      return true
    })
    .catch(() => false)
    .finally(() => {
      loadingLanguages.delete(language)
    })

  loadingLanguages.set(language, pending)
  return pending
}

export default function PrismHighlighter({
  language,
  children,
  className,
  customStyle,
  codeTagProps,
  showLineNumbers,
  startingLineNumber,
  lineNumberStyle,
  lineProps,
  wrapLongLines,
  ...rest
}: SyntaxHighlighterProps): React.JSX.Element {
  const { resolvedTheme } = useTheme()
  const isSupported = Boolean(language && Object.hasOwn(LANGUAGE_LOADERS, language))
  const [grammarReady, setGrammarReady] = React.useState(() =>
    Boolean(isSupported && language && loadedLanguages.has(language))
  )

  React.useEffect(() => {
    if (!isSupported || !language) {
      setGrammarReady(false)
      return
    }
    if (loadedLanguages.has(language)) {
      setGrammarReady(true)
      return
    }
    let cancelled = false
    setGrammarReady(false)
    void ensureLanguageLoaded(language).then((ok) => {
      if (!cancelled && ok) {
        setGrammarReady(true)
      }
    })
    return () => {
      cancelled = true
    }
  }, [isSupported, language])

  if (!isSupported || !language || !grammarReady) {
    return (
      <PlainTextCode
        language={language}
        className={className}
        customStyle={customStyle}
        codeTagProps={codeTagProps}
        showLineNumbers={showLineNumbers}
        startingLineNumber={startingLineNumber}
        lineNumberStyle={lineNumberStyle}
        lineProps={lineProps}
        wrapLongLines={wrapLongLines}
      >
        {children}
      </PlainTextCode>
    )
  }

  return (
    <Highlighter
      language={language}
      style={resolvedTheme === 'light' ? oneLight : oneDark}
      className={className}
      customStyle={customStyle}
      codeTagProps={codeTagProps}
      showLineNumbers={showLineNumbers}
      startingLineNumber={startingLineNumber}
      lineNumberStyle={lineNumberStyle}
      lineProps={lineProps}
      wrapLongLines={wrapLongLines}
      {...rest}
    >
      {children}
    </Highlighter>
  )
}
