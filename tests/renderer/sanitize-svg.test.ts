import DOMPurify from 'dompurify'
import { describe, expect, it, vi } from 'vitest'
import {
  MERMAID_SVG_PURIFY_CONFIG,
  sanitizeMermaidSvg,
  stripUnsafeSvgFallback
} from '@renderer/lib/security/sanitize-svg'

describe('sanitizeMermaidSvg', () => {
  it('returns empty string for empty input', () => {
    expect(sanitizeMermaidSvg('')).toBe('')
  })

  it('strips script tags, inline event handlers, and javascript: URIs in fallback mode', () => {
    const dirty =
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)">' +
      '<script>alert("xss")</script>' +
      '<a xlink:href="javascript:alert(2)"><rect width="10" height="10" onclick="evil()"/></a>' +
      '<foreignObject width="100" height="20"><div><span>Safe Label</span></div></foreignObject>' +
      '<iframe src="https://evil.example"></iframe>' +
      '</svg>'

    const cleaned = stripUnsafeSvgFallback(dirty)

    expect(cleaned).not.toContain('<script')
    expect(cleaned).not.toContain('<iframe')
    expect(cleaned).not.toContain('onload=')
    expect(cleaned).not.toContain('onclick=')
    expect(cleaned).not.toContain('javascript:')
    expect(cleaned).toContain('<svg')
    expect(cleaned).toContain('<foreignObject')
    expect(cleaned).toContain('Safe Label')
  })

  it('delegates to DOMPurify with strict SVG + foreignObject config when supported', () => {
    const supportedDescriptor = Object.getOwnPropertyDescriptor(DOMPurify, 'isSupported')
    const sanitizeDescriptor = Object.getOwnPropertyDescriptor(DOMPurify, 'sanitize')
    const sanitizeMock = vi.fn().mockReturnValue('<svg><g /></svg>')
    Object.defineProperty(DOMPurify, 'isSupported', {
      value: true,
      configurable: true
    })
    Object.defineProperty(DOMPurify, 'sanitize', {
      value: sanitizeMock,
      configurable: true,
      writable: true
    })

    try {
      const result = sanitizeMermaidSvg('<svg><script>alert(1)</script><g /></svg>')
      expect(result).toBe('<svg><g /></svg>')
      expect(sanitizeMock).toHaveBeenCalledWith(
        '<svg><script>alert(1)</script><g /></svg>',
        MERMAID_SVG_PURIFY_CONFIG
      )
      expect(MERMAID_SVG_PURIFY_CONFIG.ADD_TAGS).toContain('foreignObject')
      expect(MERMAID_SVG_PURIFY_CONFIG.FORBID_TAGS).toEqual(
        expect.arrayContaining(['script', 'iframe', 'object', 'embed'])
      )
    } finally {
      if (supportedDescriptor) {
        Object.defineProperty(DOMPurify, 'isSupported', supportedDescriptor)
      }
      if (sanitizeDescriptor) {
        Object.defineProperty(DOMPurify, 'sanitize', sanitizeDescriptor)
      } else {
        delete (DOMPurify as unknown as Record<string, unknown>).sanitize
      }
    }
  })
})
