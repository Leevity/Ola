import * as React from 'react'
import type { FileAwareEditorHandle } from '../FileAwareEditor'
import type { EditorDocumentNode, SelectedFileItem } from '@renderer/lib/select-file-editor'
import {
  DEFAULT_SESSION_INPUT_HEIGHT,
  EDITOR_MIN_HEIGHT,
  FALLBACK_MAX_VIEWPORT_RATIO,
  MAX_INPUT_HEIGHT,
  MIN_INPUT_HEIGHT,
  MIN_MESSAGE_LIST_HEIGHT
} from './input-area-helpers'

export function useInputAreaResize({
  isSessionComposer,
  rootRef,
  containerRef,
  editorRef,
  imagePreviewRef,
  bottomToolbarRef,
  documentNodes,
  selectedFiles,
  attachedImagesCount,
  selectedSkill
}: {
  isSessionComposer: boolean
  rootRef: React.RefObject<HTMLDivElement | null>
  containerRef: React.RefObject<HTMLDivElement | null>
  editorRef: React.RefObject<FileAwareEditorHandle | null>
  imagePreviewRef: React.RefObject<HTMLDivElement | null>
  bottomToolbarRef: React.RefObject<HTMLDivElement | null>
  documentNodes: EditorDocumentNode[]
  selectedFiles: SelectedFileItem[]
  attachedImagesCount: number
  selectedSkill: string | null
}) {
  const minComposerHeight = MIN_INPUT_HEIGHT
  const defaultSessionInputHeight = Math.max(DEFAULT_SESSION_INPUT_HEIGHT, minComposerHeight)
  const [inputHeight, setInputHeight] = React.useState<number | null>(() =>
    isSessionComposer ? defaultSessionInputHeight : null
  )
  const [autoInputHeight, setAutoInputHeight] = React.useState<number>(() => minComposerHeight)
  const dragRef = React.useRef<{
    startY: number
    startH: number
    minH: number
    maxH: number
  } | null>(null)

  const getMaxInputHeight = React.useCallback(() => {
    const container = containerRef.current
    if (!container) {
      return Math.max(
        minComposerHeight,
        Math.min(MAX_INPUT_HEIGHT, Math.floor(window.innerHeight * FALLBACK_MAX_VIEWPORT_RATIO))
      )
    }
    const root = rootRef.current
    const messageListEl = root?.parentElement?.querySelector(
      '[data-message-list]'
    ) as HTMLElement | null
    if (messageListEl) {
      const messageListHeight = messageListEl.getBoundingClientRect().height
      const available = Math.max(0, messageListHeight - MIN_MESSAGE_LIST_HEIGHT)
      const dynamicMax = container.offsetHeight + available
      return Math.max(minComposerHeight, Math.min(MAX_INPUT_HEIGHT, Math.floor(dynamicMax)))
    }
    return Math.max(
      minComposerHeight,
      Math.min(MAX_INPUT_HEIGHT, Math.floor(window.innerHeight * FALLBACK_MAX_VIEWPORT_RATIO))
    )
  }, [containerRef, minComposerHeight, rootRef])

  const [autoMaxInputHeight, setAutoMaxInputHeight] = React.useState(() =>
    Math.max(
      MIN_INPUT_HEIGHT,
      Math.min(MAX_INPUT_HEIGHT, Math.floor(window.innerHeight * FALLBACK_MAX_VIEWPORT_RATIO))
    )
  )

  React.useEffect(() => {
    setInputHeight((current) => {
      if (!isSessionComposer) {
        return current === null ? current : null
      }
      return current ?? defaultSessionInputHeight
    })
  }, [defaultSessionInputHeight, isSessionComposer])

  const getMinInputHeight = React.useCallback(() => {
    const container = containerRef.current
    const editorMetrics = editorRef.current?.getScrollMetrics()
    const imagePreviewHeight = imagePreviewRef.current?.offsetHeight ?? 0
    const bottomToolbarHeight = bottomToolbarRef.current?.offsetHeight ?? 0
    const explicitChromeHeight = imagePreviewHeight + bottomToolbarHeight + 28

    if (!container || !editorMetrics) {
      return Math.max(minComposerHeight, explicitChromeHeight + EDITOR_MIN_HEIGHT)
    }

    const chromeHeight = Math.max(0, container.offsetHeight - editorMetrics.clientHeight)
    return Math.max(
      minComposerHeight,
      Math.ceil(Math.max(chromeHeight, explicitChromeHeight) + EDITOR_MIN_HEIGHT)
    )
  }, [bottomToolbarRef, containerRef, editorRef, imagePreviewRef, minComposerHeight])

  React.useEffect(() => {
    const updateAutoMaxInputHeight = (): void => {
      setAutoMaxInputHeight(getMaxInputHeight())
    }

    updateAutoMaxInputHeight()

    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            updateAutoMaxInputHeight()
          })
    const container = containerRef.current
    const root = rootRef.current
    const messageListEl = root?.parentElement?.querySelector(
      '[data-message-list]'
    ) as HTMLElement | null

    if (observer && container) observer.observe(container)
    if (observer && messageListEl) observer.observe(messageListEl)

    window.addEventListener('resize', updateAutoMaxInputHeight)
    return () => {
      window.removeEventListener('resize', updateAutoMaxInputHeight)
      observer?.disconnect()
    }
  }, [containerRef, getMaxInputHeight, rootRef])

  React.useEffect(() => {
    const onMouseMove = (e: MouseEvent): void => {
      if (!dragRef.current) return
      const delta = dragRef.current.startY - e.clientY
      const newH = Math.min(
        dragRef.current.maxH,
        Math.max(dragRef.current.minH, dragRef.current.startH + delta)
      )
      setInputHeight(newH)
    }
    const onMouseUp = (): void => {
      if (dragRef.current) {
        dragRef.current = null
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
      }
    }
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)
    return () => {
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
    }
  }, [])

  React.useEffect(() => {
    if (inputHeight === null) return
    const clampInputHeight = (): void => {
      const minH = getMinInputHeight()
      const maxH = Math.max(minH, getMaxInputHeight())
      setInputHeight((prev) => {
        if (prev === null) return prev
        return Math.min(Math.max(prev, minH), maxH)
      })
    }
    clampInputHeight()
    window.addEventListener('resize', clampInputHeight)
    return () => window.removeEventListener('resize', clampInputHeight)
  }, [getMaxInputHeight, getMinInputHeight, inputHeight])

  const handleDragStart = React.useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault()
      const el = containerRef.current
      if (!el) return
      const minH = getMinInputHeight()
      dragRef.current = {
        startY: e.clientY,
        startH: el.offsetHeight,
        minH,
        maxH: Math.max(minH, getMaxInputHeight())
      }
      document.body.style.cursor = 'row-resize'
      document.body.style.userSelect = 'none'
    },
    [containerRef, getMaxInputHeight, getMinInputHeight]
  )

  React.useLayoutEffect(() => {
    if (inputHeight === null) return
    const minH = getMinInputHeight()
    const maxH = Math.max(minH, getMaxInputHeight())
    setInputHeight((prev) => {
      if (prev === null) return prev
      if (prev >= minH && prev <= maxH) return prev
      return Math.min(Math.max(prev, minH), maxH)
    })
  }, [attachedImagesCount, selectedSkill, getMaxInputHeight, getMinInputHeight, inputHeight])

  const syncAutoInputHeight = React.useCallback(() => {
    if (inputHeight !== null) return
    const container = containerRef.current
    const editorMetrics = editorRef.current?.getScrollMetrics()
    if (!container || !editorMetrics) return

    const chromeHeight = Math.max(0, container.offsetHeight - editorMetrics.clientHeight)
    const minHeight = Math.max(minComposerHeight, Math.ceil(chromeHeight + EDITOR_MIN_HEIGHT))
    const nextHeight = Math.max(
      minHeight,
      Math.min(
        autoMaxInputHeight,
        Math.ceil(chromeHeight + Math.max(EDITOR_MIN_HEIGHT, editorMetrics.scrollHeight))
      )
    )

    setAutoInputHeight((prev) => (prev === nextHeight ? prev : nextHeight))
  }, [autoMaxInputHeight, containerRef, editorRef, inputHeight, minComposerHeight])

  React.useLayoutEffect(() => {
    syncAutoInputHeight()
  }, [syncAutoInputHeight, documentNodes, selectedFiles, attachedImagesCount, selectedSkill])

  React.useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return

    const observer = new ResizeObserver(() => {
      if (inputHeight === null) {
        syncAutoInputHeight()
        return
      }

      const minH = getMinInputHeight()
      const maxH = Math.max(minH, getMaxInputHeight())
      setInputHeight((prev) => {
        if (prev === null) return prev
        return Math.min(Math.max(prev, minH), maxH)
      })
    })

    const container = containerRef.current
    const imagePreview = imagePreviewRef.current
    const bottomToolbar = bottomToolbarRef.current

    if (container) observer.observe(container)
    if (imagePreview) observer.observe(imagePreview)
    if (bottomToolbar) observer.observe(bottomToolbar)

    return () => {
      observer.disconnect()
    }
  }, [
    bottomToolbarRef,
    containerRef,
    getMaxInputHeight,
    getMinInputHeight,
    imagePreviewRef,
    inputHeight,
    syncAutoInputHeight
  ])

  return {
    inputHeight,
    autoInputHeight,
    autoMaxInputHeight,
    handleDragStart
  }
}
