import * as React from 'react'
import { FadeIn, ScaleIn } from '@renderer/components/animate-ui'
import type { ContentBlock, ToolResultContent } from '@renderer/lib/api/types'
import type { ToolCallState } from '@renderer/lib/agent/types'
import type { AgentRunFileChange } from '@renderer/stores/agent-store'
import type { OrchestrationRun } from '@renderer/lib/orchestration/types'
import { TASK_TOOL_NAME } from '@renderer/lib/agent/sub-agents/create-tool'
import { TEAM_TOOL_NAMES } from '@renderer/lib/agent/teams/register'
import {
  DESKTOP_CLICK_TOOL_NAME,
  DESKTOP_SCREENSHOT_TOOL_NAME,
  DESKTOP_SCROLL_TOOL_NAME,
  DESKTOP_TYPE_TOOL_NAME,
  DESKTOP_WAIT_TOOL_NAME,
  IMAGE_GENERATE_TOOL_NAME
} from '@renderer/lib/app-plugin/types'
import { isBrowserToolName } from '@renderer/lib/app-plugin/browser-tool-names'
import { ToolCallCard, WidgetOutputBlock } from '../ToolCallCard'
import { FileChangeCard } from '../FileChangeCard'
import { SubAgentCard } from '../SubAgentCard'
import { TeamEventCard } from '../TeamEventCard'
import { AskUserQuestionCard } from '../AskUserQuestionCard'
import { OrchestrationBlock } from '../OrchestrationBlock'
import { PlanReviewCard } from '../PlanReviewCard'
import { ImagePluginToolCard } from '../ImagePluginToolCard'
import { DesktopActionToolCard } from '../DesktopActionToolCard'
import { BrowserToolCard } from '../BrowserToolCard'
import {
  buildToolCallRenderState,
  mergeWidgetToolInput,
  resolvePendingToolCallStatus,
  resolveToolCallStatus,
  shouldShowToolInMessageList
} from './message-helpers'

export interface RenderToolBlockContext {
  isStreaming?: boolean
  isLastAssistantMessage?: boolean
  sessionId?: string | null
  toolResults?: Map<string, { content: ToolResultContent; isError?: boolean }>
  effectiveLiveToolCallMap: Map<string, ToolCallState> | null
  hiddenToolUseIds?: Set<string>
  orchestrationRun?: OrchestrationRun | null
  orchestrationAnchorIndex: number
  trackedChangeByToolUseId: Map<string, AgentRunFileChange>
  liveScaleInClassName: string
  liveFadeInClassName: string
}

export function renderAssistantToolBlock(
  block: Extract<ContentBlock, { type: 'tool_use' }>,
  key: string,
  blockIndex: number,
  ctx: RenderToolBlockContext,
  displayMode: 'full' | 'summary' | 'hidden-detail' = 'full'
): React.JSX.Element | null {
  const {
    isStreaming,
    isLastAssistantMessage,
    sessionId,
    toolResults,
    effectiveLiveToolCallMap,
    hiddenToolUseIds,
    orchestrationRun,
    orchestrationAnchorIndex,
    trackedChangeByToolUseId,
    liveScaleInClassName,
    liveFadeInClassName
  } = ctx

  if (!shouldShowToolInMessageList(block.name)) return null
  if (hiddenToolUseIds?.has(block.id)) {
    const isOrchestrationAnchor =
      orchestrationRun &&
      block.name === TASK_TOOL_NAME &&
      !block.input.run_in_background &&
      blockIndex === orchestrationAnchorIndex
    if (!isOrchestrationAnchor) return null
  }
  if (block.name === 'AskUserQuestion') {
    const result = toolResults?.get(block.id)
    const liveTc = effectiveLiveToolCallMap?.get(block.id)
    return (
      <ScaleIn key={key} className={liveScaleInClassName}>
        <AskUserQuestionCard
          toolUseId={block.id}
          input={block.input}
          output={result?.content ?? liveTc?.output}
          status={resolvePendingToolCallStatus(
            isStreaming || isLastAssistantMessage,
            liveTc,
            result
          )}
          isLive={!!isStreaming}
        />
      </ScaleIn>
    )
  }
  if (block.name === 'ExitPlanMode') {
    const result = toolResults?.get(block.id)
    const liveTc = effectiveLiveToolCallMap?.get(block.id)
    return (
      <ScaleIn key={key} className={liveScaleInClassName}>
        <PlanReviewCard
          output={result?.content ?? liveTc?.output}
          status={resolvePendingToolCallStatus(
            isStreaming || isLastAssistantMessage,
            liveTc,
            result
          )}
          isLive={!!isStreaming}
          sessionId={sessionId}
        />
      </ScaleIn>
    )
  }
  if (block.name === 'visualize_show_widget') {
    const result = toolResults?.get(block.id)
    const liveTc = effectiveLiveToolCallMap?.get(block.id)
    const widgetInput = mergeWidgetToolInput(block.input, liveTc?.input)
    return (
      <ScaleIn key={key} className={liveScaleInClassName}>
        <WidgetOutputBlock
          input={widgetInput}
          status={resolvePendingToolCallStatus(
            isStreaming || isLastAssistantMessage,
            liveTc,
            result
          )}
        />
      </ScaleIn>
    )
  }
  if (TEAM_TOOL_NAMES.has(block.name)) {
    const result = toolResults?.get(block.id)
    return (
      <FadeIn key={key} className={liveFadeInClassName}>
        <TeamEventCard name={block.name} input={block.input} output={result?.content} />
      </FadeIn>
    )
  }
  if (block.name === TASK_TOOL_NAME) {
    if (block.input.run_in_background) {
      const result = toolResults?.get(block.id)
      return (
        <FadeIn key={key} className={liveFadeInClassName}>
          <TeamEventCard name={block.name} input={block.input} output={result?.content} />
        </FadeIn>
      )
    }
    const result = toolResults?.get(block.id)
    if (orchestrationRun) {
      return blockIndex === orchestrationAnchorIndex ? (
        <FadeIn key={key} className={liveFadeInClassName}>
          <OrchestrationBlock run={orchestrationRun} />
        </FadeIn>
      ) : null
    }
    return (
      <ScaleIn key={key} className={liveScaleInClassName}>
        <SubAgentCard
          name={block.name}
          toolUseId={block.id}
          input={block.input}
          output={result?.content}
          error={effectiveLiveToolCallMap?.get(block.id)?.error}
          isLive={!!isStreaming}
          sessionId={sessionId}
        />
      </ScaleIn>
    )
  }
  if (['Write', 'Edit', 'Delete'].includes(block.name)) {
    const result = toolResults?.get(block.id)
    const liveTc = effectiveLiveToolCallMap?.get(block.id)
    const statusValue = resolveToolCallStatus(isStreaming, liveTc, result)
    return (
      <ScaleIn key={key} className={liveScaleInClassName}>
        <FileChangeCard
          name={block.name}
          input={block.input}
          output={result?.content ?? liveTc?.output}
          status={statusValue}
          error={liveTc?.error}
          startedAt={liveTc?.startedAt}
          completedAt={liveTc?.completedAt}
          trackedChange={trackedChangeByToolUseId.get(block.id)}
        />
      </ScaleIn>
    )
  }
  if (block.name === IMAGE_GENERATE_TOOL_NAME) {
    const result = toolResults?.get(block.id)
    const liveTc = effectiveLiveToolCallMap?.get(block.id)
    const statusValue = resolveToolCallStatus(isStreaming, liveTc, result)
    return (
      <ScaleIn key={key} className={liveScaleInClassName}>
        <ImagePluginToolCard
          toolUseId={block.id}
          input={liveTc?.input ?? block.input}
          output={result?.content ?? liveTc?.output}
          status={statusValue}
          error={liveTc?.error}
        />
      </ScaleIn>
    )
  }
  if (isBrowserToolName(block.name)) {
    const toolCallState = buildToolCallRenderState(block, {
      isStreaming,
      toolResults,
      liveToolCallMap: effectiveLiveToolCallMap
    })
    return (
      <ScaleIn key={key} className={liveScaleInClassName}>
        <BrowserToolCard
          name={toolCallState.name}
          input={toolCallState.input}
          output={toolCallState.output}
          status={toolCallState.status}
          error={toolCallState.error}
        />
      </ScaleIn>
    )
  }
  if (
    block.name === DESKTOP_SCREENSHOT_TOOL_NAME ||
    block.name === DESKTOP_CLICK_TOOL_NAME ||
    block.name === DESKTOP_TYPE_TOOL_NAME ||
    block.name === DESKTOP_SCROLL_TOOL_NAME ||
    block.name === DESKTOP_WAIT_TOOL_NAME
  ) {
    const result = toolResults?.get(block.id)
    const liveTc = effectiveLiveToolCallMap?.get(block.id)
    const statusValue = resolveToolCallStatus(isStreaming, liveTc, result)
    return (
      <ScaleIn key={key} className={liveScaleInClassName}>
        <DesktopActionToolCard
          name={block.name}
          input={block.input}
          output={liveTc?.output ?? result?.content}
          status={statusValue}
          error={liveTc?.error}
        />
      </ScaleIn>
    )
  }
  if (block.name === 'Skill') {
    const toolCallState = buildToolCallRenderState(block, {
      isStreaming,
      toolResults,
      liveToolCallMap: effectiveLiveToolCallMap
    })
    return (
      <ScaleIn key={key} className={liveScaleInClassName}>
        <ToolCallCard
          toolUseId={toolCallState.toolUseId}
          name={toolCallState.name}
          input={toolCallState.input}
          output={toolCallState.output}
          status={toolCallState.status}
          error={toolCallState.error}
          startedAt={toolCallState.startedAt}
          completedAt={toolCallState.completedAt}
        />
      </ScaleIn>
    )
  }
  const toolCallState = buildToolCallRenderState(block, {
    isStreaming,
    toolResults,
    liveToolCallMap: effectiveLiveToolCallMap
  })
  return (
    <ScaleIn key={key} className={liveScaleInClassName}>
      <ToolCallCard
        toolUseId={toolCallState.toolUseId}
        name={toolCallState.name}
        input={toolCallState.input}
        output={toolCallState.output}
        status={toolCallState.status}
        error={toolCallState.error}
        startedAt={toolCallState.startedAt}
        completedAt={toolCallState.completedAt}
        displayMode={displayMode}
      />
    </ScaleIn>
  )
}
