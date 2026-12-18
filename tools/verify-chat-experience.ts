import { readdir } from 'node:fs/promises'
import {
  preserveViewportOffsetAfterPrepend,
  resolveChatAutoScrollState,
  shouldCompensateTranscriptRowResize
} from '../src/renderer/src/components/chat/chat-scroll-policy'
import { buildChatRunPresentation } from '../src/renderer/src/components/chat/chat-run-view-model'
import type { ToolExecutionRun } from '../src/renderer/src/components/chat/execution-outline'
import {
  assertIncludes,
  assertMatch,
  assertNotIncludes,
  assertOrder,
  readCollapsedSource
} from './lib/source-text.ts'

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

const successfulToolRun: ToolExecutionRun = {
  id: 'tool-run',
  startBlockIndex: 0,
  endBlockIndex: 0,
  items: [],
  visibleItems: [],
  forcedItems: [],
  status: 'completed',
  defaultExpanded: false,
  categoryCounts: {}
}
assert(
  buildChatRunPresentation({ runs: [successfulToolRun], hasRunError: true })?.status === 'failed',
  'an upstream failure must override successfully completed tool groups'
)
assert(
  buildChatRunPresentation({ runs: [successfulToolRun] })?.status === 'completed',
  'successful tool groups must keep their normal status without a terminal error'
)

const anchored = preserveViewportOffsetAfterPrepend({
  previousScrollTop: 320,
  previousScrollHeight: 4000,
  nextScrollHeight: 12_000
})
assert(anchored === 8320, `prepend anchor moved: ${anchored}`)
assert(
  shouldCompensateTranscriptRowResize({
    itemEnd: 200,
    scrollOffset: 500,
    followingOutput: false
  }),
  'a resized row fully above the viewport should preserve the anchor'
)
assert(
  resolveChatAutoScrollState({
    mode: 'stream',
    distanceToBottom: 40,
    bottomThreshold: 80,
    previousOffset: 500,
    currentOffset: 490,
    correctionEpsilon: 2,
    isProgrammatic: false,
    isOutputting: true
  }).mode === 'off',
  'a deliberate upward scroll must pause streaming follow immediately'
)
assert(
  resolveChatAutoScrollState({
    mode: 'off',
    distanceToBottom: 0,
    bottomThreshold: 80,
    previousOffset: 490,
    currentOffset: 520,
    correctionEpsilon: 2,
    isProgrammatic: false,
    isOutputting: true
  }).mode === 'stream',
  'manual scrolling to the true bottom must resume streaming follow'
)
assert(
  resolveChatAutoScrollState({
    mode: 'off',
    distanceToBottom: 20,
    bottomThreshold: 80,
    previousOffset: 490,
    currentOffset: 520,
    correctionEpsilon: 2,
    isProgrammatic: false,
    isOutputting: true
  }).mode === 'off',
  'entering only the tolerance zone must not unexpectedly resume follow'
)
assert(
  !shouldCompensateTranscriptRowResize({
    itemEnd: 700,
    scrollOffset: 500,
    followingOutput: false
  }),
  'an intersecting expanded row must not push the viewport'
)
assert(
  !shouldCompensateTranscriptRowResize({
    itemEnd: 200,
    scrollOffset: 500,
    followingOutput: true
  }),
  'the virtualizer must not compete with streaming bottom-follow'
)

// Every text assertion below is about tokens, not layout, so the sources are read collapsed.
// Collapsing turns a wrapped call into `fn( arg )` and a wrapped array into `[ 'a', 'b' ]`,
// so each pattern tolerates a space wherever the formatter may break a line.
const messageList = await readCollapsedSource('src/renderer/src/components/chat/MessageList.tsx')
const collapsiblePanel = await readCollapsedSource(
  'src/renderer/src/components/chat/CollapsibleHeightPanel.tsx'
)
const viewportController = await readCollapsedSource(
  'src/renderer/src/components/chat/use-message-list-viewport.ts'
)
const viewportPrimitives = await readCollapsedSource(
  'src/renderer/src/components/chat/message-list-viewport.ts'
)
const planReviewCard = await readCollapsedSource(
  'src/renderer/src/components/chat/PlanReviewCard.tsx'
)
// Workbench v2 split the composer into InputArea.tsx plus the input-area/ directory.
// Gates below target behaviour that now lives across those files, so assert against
// the combined source rather than a single file.
const inputAreaSourcePaths = [
  'src/renderer/src/components/chat/InputArea.tsx',
  ...(await readdir('src/renderer/src/components/chat/input-area', { withFileTypes: true }))
    .filter((entry) => entry.isFile() && /\.(ts|tsx)$/.test(entry.name))
    .map((entry) => `src/renderer/src/components/chat/input-area/${entry.name}`)
]
const inputArea = (await Promise.all(inputAreaSourcePaths.map(readCollapsedSource))).join(' ')
const inputAreaPopovers = inputArea
const executionRunSummary = await readCollapsedSource(
  'src/renderer/src/components/chat/ExecutionRunSummary.tsx'
)
const executionSummary = await readCollapsedSource(
  'src/renderer/src/components/chat/execution-summary.ts'
)
const subAgentCard = await readCollapsedSource('src/renderer/src/components/chat/SubAgentCard.tsx')
const assistantMessage = await readCollapsedSource(
  'src/renderer/src/components/chat/AssistantMessage.tsx'
)
const executionTraceCard = await readCollapsedSource(
  'src/renderer/src/components/chat/ExecutionTraceCard.tsx'
)
const finalOutcomeCard = await readCollapsedSource(
  'src/renderer/src/components/chat/FinalOutcomeCard.tsx'
)
const chatSendMessage = await readCollapsedSource('src/renderer/src/lib/agent/chat-send-message.ts')
const providerStore = await readCollapsedSource('src/renderer/src/stores/provider-store.ts')
const imageAttachments = await readCollapsedSource('src/renderer/src/lib/image-attachments.ts')
const presentationRegistry = await readCollapsedSource(
  'src/renderer/src/components/chat/tool-presentation-registry.ts'
)
const activityCapsule = await readCollapsedSource(
  'src/renderer/src/components/chat/ActivityCapsule.tsx'
)
const runStatusLine = await readCollapsedSource(
  'src/renderer/src/components/chat/RunStatusLine.tsx'
)
const sessionConversationPane = await readCollapsedSource(
  'src/renderer/src/components/layout/SessionConversationPane.tsx'
)
const layout = await readCollapsedSource('src/renderer/src/components/layout/Layout.tsx')
const thinkingBlock = await readCollapsedSource(
  'src/renderer/src/components/chat/ThinkingBlock.tsx'
)
const compactToolHeader = await readCollapsedSource(
  'src/renderer/src/components/chat/CompactToolCallHeader.tsx'
)
assertIncludes(messageList, 'defaultRangeExtractor', 'initial tail range optimization is missing')
assertIncludes(
  messageList,
  'DB_MESSAGES_LIST_LOCATOR_MSGPACK_CHANNEL',
  'assistant reply rail index is missing'
)
assertMatch(messageList, /kind\s*===\s*'streaming'/, 'streaming rail marker is missing')
assertMatch(
  messageList,
  /activeTurn\s*\.\s*kind\s*=\s*'streaming'/,
  'streaming rail marker is missing'
)
assertIncludes(messageList, 'countToolUseBlocks', 'tool-use locator summary is missing')
assertMatch(
  messageList,
  /t\(\s*'messageList\.assistantRail\.toolOnlyPreview'/,
  'tool-use locator summary is missing'
)
assertIncludes(collapsiblePanel, 'useMotionProfile', 'reduced-motion handling is missing')
assertMatch(
  collapsiblePanel,
  /enabled\s*&&\s*profile\s*\.\s*transform/,
  'reduced-motion handling is missing'
)
assertMatch(
  collapsiblePanel,
  /new\s+ResizeObserver\(\s*measure\s*\)/,
  'dynamic height observer is missing'
)
assertMatch(
  collapsiblePanel,
  /height:\s*canAnimate\s*\?\s*contentHeight\s*:\s*'auto'/,
  'dynamic content height is not connected to the transition'
)
assertMatch(
  collapsiblePanel,
  /EXECUTION_RESIZE_EVENT\s*=\s*'ola:execution-resize'/,
  'execution collapse must notify the virtual transcript and support scroll-up motion'
)
assertIncludes(
  collapsiblePanel,
  'notifyExecutionResize',
  'execution collapse must notify the virtual transcript and support scroll-up motion'
)
assertMatch(
  collapsiblePanel,
  /collapseMotion\?:\s*'clip'\s*\|\s*'scroll-up'/,
  'execution collapse must notify the virtual transcript and support scroll-up motion'
)
assertIncludes(
  viewportController,
  'MessageWindowPhase',
  'message viewport controller is missing lifecycle and history-load policy'
)
assertIncludes(
  viewportController,
  "'positioning'",
  'message viewport controller is missing lifecycle and history-load policy'
)
assertIncludes(
  viewportController,
  'requestOlderLoad',
  'message viewport controller is missing lifecycle and history-load policy'
)
assertIncludes(
  viewportPrimitives,
  'getMessageAnchorCorrection',
  'message viewport anchor and fill safeguards are missing'
)
assertIncludes(
  viewportPrimitives,
  'historyCorrectFrames',
  'message viewport anchor and fill safeguards are missing'
)
assertIncludes(
  viewportPrimitives,
  'maxFillPages',
  'message viewport anchor and fill safeguards are missing'
)
assertMatch(
  messageList,
  /getMessageAnchorCorrection\(\s*nextRef,\s*anchor\s*\)/,
  'message list must correct anchors and remeasure after execution collapse'
)
assertIncludes(
  messageList,
  'EXECUTION_RESIZE_EVENT',
  'message list must correct anchors and remeasure after execution collapse'
)
assertMatch(
  messageList,
  /rowVirtualizer\s*\.\s*measure\(\s*\)/,
  'message list must correct anchors and remeasure after execution collapse'
)
assertMatch(
  planReviewCard,
  /writeTextToClipboard|navigator\s*\.\s*clipboard\s*\.\s*writeText/,
  'plan markdown copy action is missing'
)
assertMatch(
  planReviewCard,
  /URL\s*\.\s*createObjectURL/,
  'plan markdown download action is missing'
)
assertIncludes(planReviewCard, 'openFilePreview', 'plan source preview action is missing')
assertMatch(
  planReviewCard,
  /<ModelSwitcher\s+sessionId=\{\s*planExecutionSessionId\s*\}\s*\/>/,
  'plan execution must expose a session-scoped model choice and use the plan run state'
)
assertIncludes(
  planReviewCard,
  'hasStreamingExecutionMessage',
  'plan execution must expose a session-scoped model choice and use the plan run state'
)
assertIncludes(
  inputAreaPopovers,
  'data-file-suggestion-index',
  'file suggestion selection marker is missing'
)
assertIncludes(
  inputAreaPopovers,
  'data-slash-suggestion-index',
  'slash suggestion selection marker is missing'
)
assertMatch(
  inputArea,
  /scrollIntoView\(\s*\{\s*block:\s*'nearest',\s*inline:\s*'nearest'\s*\}\s*\)/,
  'suggestion auto-scroll is missing'
)
assertMatch(
  inputArea,
  /openSettingsPage\(\s*'permission'\s*\)/,
  'permission whitelist settings shortcut is missing'
)
assertMatch(
  inputArea,
  /value:\s*'default'[\s\S]*value:\s*'whitelist'[\s\S]*value:\s*'full-access'[\s\S]*as\s+const/,
  'full-access permission mode option is missing'
)
assertMatch(
  inputArea,
  /t\(\s*'permission\.mode\.fullAccessConfirmDescription'\s*\)/,
  'full-access worker deny-rule explanation is missing'
)
assertMatch(
  executionRunSummary,
  /buildExecutionSummaryView\s*\(\s*toExecutionSummaryItems\s*\(\s*run\s*\.\s*visibleItems\s*\)/,
  'execution summary must read the shared display model'
)
assertMatch(
  executionRunSummary,
  /formatExecutionSummary\s*\(\s*summaryView\s*,\s*t\s*\)/,
  'execution summary wording must come from the shared formatter'
)
assertMatch(
  executionRunSummary,
  /summaryView\s*\.\s*failedCount\s*>\s*0/,
  'execution failure indicator is missing'
)
assertMatch(
  executionRunSummary,
  /summaryView\s*\.\s*pendingApprovalCount\s*>\s*0/,
  'execution approval indicator is missing'
)
assertMatch(
  executionSummary,
  /EXECUTION_KIND_ORDER[\s\S]*'command'[\s\S]*'search'[\s\S]*'read'[\s\S]*'change'[\s\S]*'orchestration'[\s\S]*'other'/,
  'execution summary order must stay command → search → read → change → orchestration → other'
)
assertMatch(
  executionSummary,
  /seen\s*\.\s*has\s*\(\s*item\s*\.\s*toolUseId\s*\)/,
  'execution summary must deduplicate by tool use id'
)
assertMatch(subAgentCard, /\{\s*statusText\s*\}/, 'sub-agent persistent status is missing')
assertMatch(
  subAgentCard,
  /\{\s*formatElapsed\(\s*elapsed\s*\)\s*\}/,
  'sub-agent elapsed duration is missing'
)
assertIncludes(
  subAgentCard,
  'data-testid="sub-agent-cancel-button"',
  'sub-agent cancellation control is missing'
)
// Workbench v2 renders the outcome as a single FinalOutcomeCard (the old
// ExecutionTraceCard + FinalOutcomeCard two-layer path was removed in 7626406).
// Keep the gate on result-first rendering: the card must be present and driven by runOutcome.
assertMatch(
  assistantMessage,
  /<FinalOutcomeCard\s+outcome=\{\s*runOutcome\s*\.\s*outcome\s*\}/,
  'result-first outcome rendering is missing'
)
assertMatch(
  assistantMessage,
  /const\s+runOutcome\s*=\s*hasRunError\s*\?\s*undefined\s*:\s*meta\s*\?\.\s*runOutcome/,
  'run outcome must be suppressed when the run errored'
)
assertIncludes(
  executionTraceCard,
  'type="button"',
  'completed execution trace must provide a keyboard-accessible process navigation action'
)
assertMatch(
  executionTraceCard,
  /onClick=\{\s*onViewProcess\s*\}/,
  'completed execution trace must provide a keyboard-accessible process navigation action'
)
// The two-layer trace/expandExecutionRuns path was removed in 7626406; the
// ExecutionTraceCard component still exposes a keyboard-accessible view-process action
// (asserted above), and the run outcome card is gated by hasRunError (asserted above).
assertMatch(
  finalOutcomeCard,
  /React\s*\.\s*useId\(\s*\)/,
  'final outcome heading ids must be unique'
)
assertMatch(
  presentationRegistry,
  /class\s+ToolPresentationRegistry/,
  'tool presentation registry adapters are incomplete'
)
assertMatch(
  presentationRegistry,
  /adapter\(\s*'project-intelligence'/,
  'tool presentation registry adapters are incomplete'
)
assertMatch(
  presentationRegistry,
  /adapter\(\s*'mcp-extension'/,
  'tool presentation registry adapters are incomplete'
)
assertMatch(
  chatSendMessage,
  /modelExplicitlyRejectsVision\(\s*healthyProvider\s*\.\s*modelConfig/,
  'image input must be rejected before a text-only model receives it and preserved for vision models'
)
assertMatch(
  chatSendMessage,
  /throw\s+new\s+VisionInputUnsupportedError\(\s*\)/,
  'image input must be rejected before a text-only model receives it and preserved for vision models'
)
assertMatch(
  chatSendMessage,
  /content:\s*buildUserMessageContent\(\s*textForUserBlock,\s*images,\s*textBlocks\s*\)/,
  'image input must be rejected before a text-only model receives it and preserved for vision models'
)
assertMatch(
  providerStore,
  /export\s+function\s+modelExplicitlyRejectsVision/,
  'only explicitly text-only models may block image input'
)
assertMatch(
  providerStore,
  /return\s+model\s*\.\s*supportsVision\s*===\s*false/,
  'only explicitly text-only models may block image input'
)
assertIncludes(
  inputArea,
  'shouldRejectSelectedModelVisionInput',
  'rejected image sends must stay in the home composer or restore the attachment without a duplicate generic error'
)
assertMatch(
  inputArea,
  /isVisionInputUnsupportedError\(\s*error\s*\)/,
  'rejected image sends must stay in the home composer or restore the attachment without a duplicate generic error'
)
assertMatch(
  inputArea,
  /setAttachedImages\(\s*cloneImageAttachments\(\s*submittedDraft\s*\.\s*images\s*\)\s*\)/,
  'rejected image sends must stay in the home composer or restore the attachment without a duplicate generic error'
)
assertMatch(
  imageAttachments,
  /export\s+class\s+VisionInputUnsupportedError/,
  'vision input rejection needs a typed send error'
)

// ── P1.3 activity capsule: three tabs, session scope, on-demand output ──
assertIncludes(
  activityCapsule,
  'w-[min(400px,calc(100vw-48px))]',
  'the activity panel must use the planned width'
)
assertMatch(
  activityCapsule,
  /const\s+pickTab\s*=/,
  'opening the capsule must land on the tab that is actually moving'
)
assertMatch(
  activityCapsule,
  /activeTeam\?\.sessionId\s*===\s*sessionId/,
  'team tasks may only be used when the team belongs to this session'
)
assertIncludes(
  activityCapsule,
  'sessionBackgroundProcessSummaries[sessionId]',
  'the Bash tab must list this session background commands'
)
assertNotIncludes(
  activityCapsule,
  'useTerminalStore',
  'project-level terminals must never pose as session run counts'
)
assertMatch(activityCapsule, /role="tablist"/, 'the three-tab segmented control is missing')
assertMatch(
  activityCapsule,
  /progressPercent/,
  'the task pane must show the percentage next to its progress header'
)
assertMatch(
  activityCapsule,
  /isOpen\s*\?\s*<ShellOutputTail/,
  'background output must only be read for the row the user expanded'
)

// ── P1.3 tail run status: priority, 20s stall, no 1s timer ──
assertOrder(
  runStatusLine,
  [
    /pendingApprovalCount\s*>\s*0/,
    /if\s*\(\s*retryState\s*\)/,
    /projection\?\.status\s*===\s*'executing'/,
    /projection\?\.status\s*===\s*'thinking'/,
    /projection\?\.status\s*===\s*'preparing'/
  ],
  'tail run status must keep the waiting > retry > executing > generating > preparing order'
)
assertMatch(
  runStatusLine,
  /RUN_STATUS_STALL_MS\s*=\s*20_000/,
  'the stall line must wait for 20s without progress'
)
assertMatch(
  runStatusLine,
  /STALL_WATCHDOG_MS\s*=\s*5_000/,
  'the stall watchdog must stay coarse instead of ticking every second'
)
assertNotIncludes(
  runStatusLine,
  '1000',
  'the tail status must not run a one-second timer for elapsed time'
)
assertMatch(runStatusLine, /role="status"/, 'the tail status needs a live region')
assertIncludes(
  runStatusLine,
  'useMotionProfile',
  'reduced motion must be able to switch the spinner off'
)
assertIncludes(messageList, '<RunStatusLine', 'the tail run status is not mounted')
assertNotIncludes(
  messageList,
  'runOutcome.phase.${runtimeProjection.status}',
  'the top-right phase pill must be gone; that corner belongs to the activity capsule'
)

// ── P1.3 approval guardrails ──
assertIncludes(
  sessionConversationPane,
  '<InteractionPanel',
  'the interaction panel must stay inside the visible pane'
)
assertIncludes(
  layout,
  'modalFallbackApproval',
  'the global fallback approval must stay reachable when no pane shows it'
)

// ── P1.2 borderless primitives: thinking and the compact tool row ──
assertIncludes(
  thinkingBlock,
  'border-l border-(--workbench-stroke)',
  'the expanded thinking block must keep exactly one thin vertical rule'
)
assertIncludes(thinkingBlock, 'pl-[21px]', 'the thinking row must share the execution indent')
assertIncludes(thinkingBlock, '<RowChevron', 'the thinking row must use the shared chevron')
assertIncludes(
  compactToolHeader,
  'min-h-[26px]',
  'the compact tool row must keep the shared minimum height'
)
assertIncludes(
  compactToolHeader,
  'pl-[21px]',
  'the compact tool row must share the execution indent'
)
assertIncludes(compactToolHeader, '<RowChevron', 'the compact tool row must use the shared chevron')
assertNotIncludes(
  compactToolHeader,
  'rounded-full border',
  'the compact tool row must not draw a coloured icon shell or status pill'
)

console.log('chat-experience verification passed')
