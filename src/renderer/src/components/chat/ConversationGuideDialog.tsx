import { ExternalLink, Settings, Sparkles } from 'lucide-react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@renderer/components/ui/button'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { IPC } from '@renderer/lib/ipc/channels'
import { useSettingsStore } from '@renderer/stores/settings-store'
import { useUIStore } from '@renderer/stores/ui-store'

interface ConversationGuideDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

interface TourStep {
  key: string
  selector: string
  title: string
  description: string
  highlights?: string[]
  ensureVisible?: () => void
  actionLabel?: string
  onAction?: () => void
}

interface RectState {
  top: number
  left: number
  width: number
  height: number
}

const OLA_DOCS_URL = 'https://lbxai.cn'
const PADDING = 10
const VIEWPORT_MARGIN = 16
const CARD_WIDTH = 380
const CARD_MIN_WIDTH = 280
const CARD_ESTIMATED_HEIGHT = 360

function openExternalDocs(): void {
  void ipcClient.invoke(IPC.SHELL_OPEN_EXTERNAL, OLA_DOCS_URL).catch(() => {
    window.open(OLA_DOCS_URL, '_blank', 'noopener,noreferrer')
  })
}

export function ConversationGuideDialog({
  open,
  onOpenChange
}: ConversationGuideDialogProps): React.JSX.Element | null {
  const { t } = useTranslation('chat')
  const [currentIndex, setCurrentIndex] = React.useState(0)
  const [targetRect, setTargetRect] = React.useState<RectState | null>(null)

  const markSeen = React.useCallback(() => {
    useSettingsStore.getState().updateSettings({ conversationGuideSeen: true })
  }, [])

  const closeGuide = React.useCallback(() => {
    markSeen()
    onOpenChange(false)
  }, [markSeen, onOpenChange])

  const steps = React.useMemo<TourStep[]>(
    () => [
      {
        key: 'welcome',
        selector: '[data-tour="left-sidebar"]',
        title: t('guide.steps.leftSidebar.title', {
          defaultValue: 'Welcome to Ola Workspace'
        }),
        description: t('guide.steps.leftSidebar.description', {
          defaultValue:
            'Your work is organized by projects and sessions on the left. Switch between Chat, Clarify, Cowork, and Code modes to match each task.'
        }),
        highlights: [
          t('guide.steps.highlights.modes', {
            defaultValue: 'Clarify to align scope, Cowork/Code to execute with tools'
          }),
          t('guide.steps.highlights.sessions', {
            defaultValue: 'Projects keep files, instructions, and session history isolated'
          })
        ]
      },
      {
        key: 'composer',
        selector: '[data-tour="composer"]',
        title: t('guide.steps.composer.title', {
          defaultValue: 'Describe Tasks in the Composer'
        }),
        description: t('guide.steps.composer.description', {
          defaultValue:
            'Write prompts, attach screenshots or files, toggle web search, switch models, or enter Plan Mode. Enter sends and Shift+Enter inserts a newline.'
        }),
        highlights: [
          t('guide.steps.highlights.attachments', {
            defaultValue: 'Drag & drop images or documents directly into the input box'
          }),
          t('guide.steps.highlights.modelSwitch', {
            defaultValue: 'Pick local AI providers or Ola Account Personal/Team models'
          })
        ]
      },
      {
        key: 'mentions',
        selector: '[data-tour="composer"]',
        title: t('guide.steps.commands.title', {
          defaultValue: 'Use @ File Mentions & / Commands'
        }),
        description: t('guide.steps.commands.description', {
          defaultValue:
            'Type @ to reference workspace files reliably, or type / to trigger Skills, workflows, and connected MCP tools.'
        }),
        highlights: [
          t('guide.steps.highlights.atMention', {
            defaultValue: '@ searches files in your active project folder'
          }),
          t('guide.steps.highlights.slashCommand', {
            defaultValue: '/ runs installed Skills, custom commands, and agent workflows'
          })
        ]
      },
      {
        key: 'rightPanel',
        selector: '[data-tour="right-panel"]',
        title: t('guide.steps.rightPanel.title', {
          defaultValue: 'Inspect Progress in the Right Panel'
        }),
        description: t('guide.steps.rightPanelDescCurrent', {
          defaultValue:
            'Review live code diffs, file tree, previews, sub-agents, built-in terminal, and browser views side by side.'
        }),
        highlights: [
          t('guide.steps.highlights.diffReview', {
            defaultValue: 'Inspect file edits and diffs before or after execution'
          }),
          t('guide.steps.highlights.liveTools', {
            defaultValue: 'Monitor background terminals, sub-agents, and artifacts'
          })
        ],
        ensureVisible: () => useUIStore.getState().setRightPanelOpen(true)
      },
      {
        key: 'models',
        selector: '[data-tour="composer"]',
        title: t('guide.steps.models.title', {
          defaultValue: 'Configure Models & Ola Account'
        }),
        description: t('guide.steps.models.description', {
          defaultValue:
            'Connect your own API keys under Settings -> AI Providers, or sign in to your Ola Account to use Personal and Team managed models across Desktop and CLI.'
        }),
        actionLabel: t('guide.steps.models.action', {
          defaultValue: 'Open Model Settings'
        }),
        onAction: () => {
          closeGuide()
          useUIStore.getState().openSettingsPage('provider')
        }
      },
      {
        key: 'docs',
        selector: '[data-tour="composer"]',
        title: t('guide.steps.docs.title', {
          defaultValue: 'Shortcuts & Official Documentation'
        }),
        description: t('guide.steps.docs.description', {
          defaultValue:
            'Visit lbxai.cn anytime for tutorials, CLI & Mesh setup, MCP guides, and release updates.'
        }),
        highlights: [
          t('guide.steps.highlights.shortcuts', {
            defaultValue: 'Cmd/Ctrl+K quick search · Cmd/Ctrl+, open Settings'
          }),
          t('guide.steps.highlights.cliSupport', {
            defaultValue: 'Use `ola login` in terminal to share account models on servers'
          })
        ]
      }
    ],
    [closeGuide, t]
  )

  const currentStep = steps[currentIndex]
  const isFirstStep = currentIndex === 0
  const isLastStep = currentIndex === steps.length - 1

  const syncTarget = React.useCallback(() => {
    if (!open || !currentStep) return
    currentStep.ensureVisible?.()
    const element = document.querySelector(currentStep.selector) as HTMLElement | null
    if (!element) {
      setTargetRect(null)
      return
    }
    const rect = element.getBoundingClientRect()
    setTargetRect({
      top: Math.max(8, rect.top - PADDING),
      left: Math.max(8, rect.left - PADDING),
      width: rect.width + PADDING * 2,
      height: rect.height + PADDING * 2
    })
    element.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [currentStep, open])

  React.useEffect(() => {
    if (!open) return
    setCurrentIndex(0)
  }, [open])

  React.useEffect(() => {
    if (!open) return
    const timer = window.setTimeout(syncTarget, 120)
    const onResize = (): void => syncTarget()
    window.addEventListener('resize', onResize)
    window.addEventListener('scroll', onResize, true)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('scroll', onResize, true)
    }
  }, [open, syncTarget])

  if (!open || !currentStep) return null

  const viewportWidth = window.innerWidth
  const viewportHeight = window.innerHeight
  const safeCardWidth = Math.max(
    CARD_MIN_WIDTH,
    Math.min(CARD_WIDTH, viewportWidth - VIEWPORT_MARGIN * 2)
  )

  const clampLeft = (left: number): number => {
    return Math.min(
      Math.max(VIEWPORT_MARGIN, left),
      Math.max(VIEWPORT_MARGIN, viewportWidth - safeCardWidth - VIEWPORT_MARGIN)
    )
  }

  const clampTop = (top: number): number => {
    return Math.min(
      Math.max(VIEWPORT_MARGIN, top),
      Math.max(VIEWPORT_MARGIN, viewportHeight - CARD_ESTIMATED_HEIGHT - VIEWPORT_MARGIN)
    )
  }

  const cardStyle = (() => {
    if (!targetRect) {
      return {
        top: clampTop(viewportHeight / 2 - 160),
        left: clampLeft(viewportWidth / 2 - safeCardWidth / 2),
        width: safeCardWidth
      }
    }

    const preferRight = targetRect.left + targetRect.width + safeCardWidth + 24 <= viewportWidth
    const preferLeft = targetRect.left - safeCardWidth - 16 >= VIEWPORT_MARGIN
    const top = clampTop(targetRect.top)

    if (preferRight) {
      return {
        top,
        left: clampLeft(targetRect.left + targetRect.width + 16),
        width: safeCardWidth
      }
    }
    if (preferLeft) {
      return {
        top,
        left: clampLeft(targetRect.left - safeCardWidth - 16),
        width: safeCardWidth
      }
    }

    const belowTop = targetRect.top + targetRect.height + 16
    const aboveTop = targetRect.top - CARD_ESTIMATED_HEIGHT - 16
    const canPlaceBelow = belowTop + CARD_ESTIMATED_HEIGHT + VIEWPORT_MARGIN <= viewportHeight
    const canPlaceAbove = aboveTop >= VIEWPORT_MARGIN

    return {
      top: canPlaceBelow
        ? clampTop(belowTop)
        : canPlaceAbove
          ? clampTop(aboveTop)
          : clampTop(viewportHeight / 2 - CARD_ESTIMATED_HEIGHT / 2),
      left: clampLeft(targetRect.left),
      width: safeCardWidth
    }
  })()

  return (
    <div className="fixed inset-0 z-[200]">
      {targetRect ? (
        <>
          <div
            className="absolute bg-black/55"
            style={{ top: 0, left: 0, right: 0, height: targetRect.top }}
          />
          <div
            className="absolute bg-black/55"
            style={{
              top: targetRect.top,
              left: 0,
              width: targetRect.left,
              height: targetRect.height
            }}
          />
          <div
            className="absolute bg-black/55"
            style={{
              top: targetRect.top,
              left: targetRect.left + targetRect.width,
              right: 0,
              height: targetRect.height
            }}
          />
          <div
            className="absolute bg-black/55"
            style={{ top: targetRect.top + targetRect.height, left: 0, right: 0, bottom: 0 }}
          />
          <div
            className="pointer-events-none absolute rounded-2xl border-2 border-primary shadow-[0_0_0_9999px_rgba(0,0,0,0.15)] transition-all duration-200"
            style={{
              top: targetRect.top,
              left: targetRect.left,
              width: targetRect.width,
              height: targetRect.height
            }}
          />
        </>
      ) : (
        <div className="absolute inset-0 bg-black/55" />
      )}

      <div
        className="absolute rounded-2xl border border-border/60 bg-background p-4 shadow-2xl sm:p-5"
        style={{
          ...cardStyle,
          maxHeight: `calc(100vh - ${VIEWPORT_MARGIN * 2}px)`,
          overflowY: 'auto'
        }}
      >
        <div className="mb-3 flex items-center gap-2 text-xs font-medium text-muted-foreground">
          <span className="inline-flex items-center gap-1 rounded-full bg-violet-500/10 px-2 py-0.5 text-violet-600 dark:text-violet-400">
            <Sparkles className="size-3" />
            {t('guide.badge', { defaultValue: 'Quick Guide' })}
          </span>
          <span>
            {t('guide.progress', {
              current: currentIndex + 1,
              total: steps.length,
              defaultValue: 'Step {{current}} of {{total}}'
            })}
          </span>
        </div>

        <h3 className="text-base font-semibold text-foreground">{currentStep.title}</h3>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">{currentStep.description}</p>

        {currentStep.highlights && currentStep.highlights.length > 0 && (
          <ul className="mt-3 space-y-1.5 rounded-xl border border-border/60 bg-muted/30 p-3 text-xs leading-5 text-muted-foreground">
            {currentStep.highlights.map((item) => (
              <li key={item} className="flex items-start gap-2">
                <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-primary" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        )}

        {currentStep.actionLabel && currentStep.onAction && (
          <div className="mt-3">
            <Button
              variant="secondary"
              size="sm"
              className="gap-1.5"
              onClick={currentStep.onAction}
            >
              <Settings className="size-3.5" />
              {currentStep.actionLabel}
            </Button>
          </div>
        )}

        <div className="mt-4 flex items-center gap-1">
          {steps.map((step, index) => (
            <button
              key={step.key}
              type="button"
              aria-label={step.title}
              onClick={() => setCurrentIndex(index)}
              className={`h-1.5 flex-1 rounded-full transition-colors ${index <= currentIndex ? 'bg-primary' : 'bg-muted hover:bg-muted-foreground/30'}`}
            />
          ))}
        </div>

        <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" className="gap-1.5" onClick={openExternalDocs}>
              <ExternalLink className="size-3.5" />
              {t('guide.openDocs', { defaultValue: 'Open Help Site' })}
            </Button>
            <Button variant="outline" size="sm" onClick={closeGuide}>
              {t('guide.skip', { defaultValue: 'Skip' })}
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-2 sm:justify-end">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setCurrentIndex((prev) => Math.max(prev - 1, 0))}
              disabled={isFirstStep}
            >
              {t('guide.previous', { defaultValue: 'Previous' })}
            </Button>
            <Button
              size="sm"
              onClick={() => (isLastStep ? closeGuide() : setCurrentIndex((prev) => prev + 1))}
            >
              {isLastStep
                ? t('guide.finish', { defaultValue: 'Finish' })
                : t('guide.next', { defaultValue: 'Next' })}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
