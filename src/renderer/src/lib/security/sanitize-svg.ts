import DOMPurify, { type Config } from 'dompurify'

/**
 * DOMPurify configuration for Mermaid-generated SVGs.
 * Allows SVG + SVG filters + HTML labels inside <foreignObject>, while blocking
 * script execution, embedded active content, form elements, and event handlers.
 */
export const MERMAID_SVG_PURIFY_CONFIG: Config = {
  USE_PROFILES: { svg: true, svgFilters: true, html: true },
  ADD_TAGS: ['foreignObject'],
  FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form', 'input', 'textarea', 'select'],
  FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover', 'onfocus', 'onblur', 'onsubmit']
}

const UNSAFE_TAG_BLOCK_RE = /<\s*(script|iframe|object|embed|form)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi
const UNSAFE_SELF_CLOSING_TAG_RE =
  /<\s*(script|iframe|object|embed|form|input|textarea|select)\b[^>]*\/?\s*>/gi
const INLINE_EVENT_ATTR_RE = /\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi
const JAVASCRIPT_URI_ATTR_RE =
  /\s+((?:xlink:)?href|src|action)\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*'|javascript:[^\s>]+)/gi

/**
 * Fallback sanitizer used only when DOMPurify cannot run (e.g. non-DOM Node test
 * environments). In the Electron renderer DOMPurify.isSupported is always true.
 */
export function stripUnsafeSvgFallback(rawSvg: string): string {
  return rawSvg
    .replace(UNSAFE_TAG_BLOCK_RE, '')
    .replace(UNSAFE_SELF_CLOSING_TAG_RE, '')
    .replace(INLINE_EVENT_ATTR_RE, '')
    .replace(JAVASCRIPT_URI_ATTR_RE, '')
}

/**
 * Sanitizes an SVG string produced by Mermaid before inserting it via
 * `dangerouslySetInnerHTML`.
 */
export function sanitizeMermaidSvg(rawSvg: string): string {
  if (!rawSvg) return ''
  if (DOMPurify.isSupported && typeof DOMPurify.sanitize === 'function') {
    return String(DOMPurify.sanitize(rawSvg, MERMAID_SVG_PURIFY_CONFIG))
  }
  return stripUnsafeSvgFallback(rawSvg)
}
