import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  getWorkbenchActionsSnapshot,
  registerWorkbenchAction,
  registerWorkbenchDrawer,
  registerWorkbenchPane
} from '../src/renderer/src/lib/workbench/registry'
import {
  assertIncludes,
  assertMatch,
  assertNotIncludes,
  readCollapsedSource
} from './lib/source-text.ts'

const unregister = registerWorkbenchAction({
  id: 'test.action',
  title: 'Test action',
  run: () => {}
})
assert.equal(
  getWorkbenchActionsSnapshot().some((action) => action.id === 'test.action'),
  true
)
unregister()
assert.equal(
  getWorkbenchActionsSnapshot().some((action) => action.id === 'test.action'),
  false
)
assert.equal(
  typeof registerWorkbenchPane({ id: 'test.pane', title: 'Test', area: 'right' }),
  'function'
)
assert.equal(
  typeof registerWorkbenchDrawer({ id: 'test.drawer', title: 'Test', side: 'left' }),
  'function'
)
assert.match(
  readFileSync('src/renderer/src/components/layout/CommandPalette.tsx', 'utf8'),
  /getWorkbenchActionsSnapshot/
)

// ── P2 navigation de-noising: one overflow menu, neutral session rows, tab strip contract ──
const titleBar = await readCollapsedSource('src/renderer/src/components/layout/TitleBar.tsx')
const sessionTabStrip = await readCollapsedSource(
  'src/renderer/src/components/layout/SessionTabStrip.tsx'
)
const workspaceSidebar = await readCollapsedSource(
  'src/renderer/src/components/layout/WorkspaceSidebar.tsx'
)
const layout = await readCollapsedSource('src/renderer/src/components/layout/Layout.tsx')
const acpSessionsDialog = await readCollapsedSource(
  'src/renderer/src/components/chat/AcpSessionsDialog.tsx'
)
const messageList = await readCollapsedSource('src/renderer/src/components/chat/MessageList.tsx')
const inputAreaModeControls = await readCollapsedSource(
  'src/renderer/src/components/chat/input-area/useInputAreaModeControls.ts'
)

// Title bar keeps the sidebar toggle, the session identity, the panel switches and the
// system window controls; everything low-frequency moves into one overflow menu.
assertIncludes(titleBar, 'data-testid="workbench-titlebar-more"', 'the overflow menu is missing')
assertIncludes(titleBar, '<DropdownMenuTrigger asChild>', 'the overflow menu is not a menu')
assertIncludes(
  titleBar,
  'data-testid="workbench-sidebar-toggle"',
  'the sidebar toggle must stay a main entry'
)
assertIncludes(
  titleBar,
  'toggleRuntimeStatusPanel',
  'the runtime status panel switch must stay reachable from the title bar menu'
)
assertIncludes(titleBar, '<PendingInboxPopover />', 'the pending inbox must stay reachable')
assertIncludes(titleBar, '<WindowControls />', 'the system window controls must stay')
assertIncludes(
  titleBar,
  'workspace-titlebar-surface',
  'the title bar surface class is used by the Electron startup and page checks'
)
assertNotIncludes(
  titleBar,
  'bg-amber-500/10',
  'the amber update pill must not come back into the chrome'
)
assertNotIncludes(
  titleBar,
  'bg-emerald-500/10',
  'the emerald auto-approve pill must not come back into the chrome'
)
// Full access lives in the composer permission control after workbench v2, but enabling
// it must still go through an explicit confirmation instead of a one-click toggle.
assertIncludes(
  inputAreaModeControls,
  'if (!autoApprove) setFullAccessConfirmOpen(true)',
  'enabling full access must keep its confirmation instead of becoming a one-click toggle'
)

// Session rows: exactly 32px, one neutral active treatment, one status at a time.
assertIncludes(
  workspaceSidebar,
  "statusTone: attention ? 'attention' : running ? 'running' : null",
  'the session row status priority must keep attention ahead of running'
)
const conversationHistory = await readCollapsedSource(
  'src/renderer/src/components/layout/ConversationHistory.tsx'
)
assertIncludes(
  conversationHistory,
  'group flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] leading-[18px]',
  'session rows must be exactly 32px and share one row class'
)
assertIncludes(
  conversationHistory,
  'bg-background font-medium text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.06)] dark:bg-background/90',
  'the selected session row must use the neutral active background and main text colour'
)
assertIncludes(
  conversationHistory,
  'if (item.pinned) { pinned.push(item) }',
  'pinned sessions must stay grouped visibly above recent conversations'
)

// Tab strip: reveal only when the selection is out of view, never fight a manual scroll,
// and consume Alt+Arrow even at the first/last tab.
assertIncludes(sessionTabStrip, 'role="tablist"', 'the tab strip must expose a tablist')
assertIncludes(
  sessionTabStrip,
  'if (tabRect.left >= stripRect.left && tabRect.right <= stripRect.right) return',
  'a visible selected tab must not be scrolled again'
)
assertIncludes(sessionTabStrip, "inline: 'nearest'", 'the reveal must use the nearest edge')
assertIncludes(
  sessionTabStrip,
  "motionLevel === 'reduced' || motionLevel === 'off' ? 'auto' : 'smooth'",
  'reduced and off motion levels must not animate the reveal'
)
assertMatch(
  sessionTabStrip,
  /\},\s*\[selectedTabId\]\s*\)/,
  'the reveal must depend on the selection only, so a manual scroll is never pulled back'
)
assertMatch(
  sessionTabStrip,
  /if\s*\(\s*!event\.altKey[\s\S]*?event\.preventDefault\(\)\s*event\.stopPropagation\(\)[\s\S]*?const targetId/,
  'Alt+Arrow must consume the chord before it can fall through to plain navigation'
)
assertIncludes(
  sessionTabStrip,
  'reorderTab(workspaceId, targetId, sessionId)',
  'a reorder inserts before its target, so Alt+ArrowRight must move the right neighbour instead of being a no-op'
)
assertIncludes(
  sessionTabStrip,
  "event.dataTransfer.setData('text/session-tab', id)",
  'drag-to-reorder and drag-into-split must keep their payload'
)
assertIncludes(
  sessionTabStrip,
  'title={displayTitle}',
  'a truncated tab name must keep its full accessible text'
)
assertIncludes(
  sessionTabStrip,
  'focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-(--workbench-focus)',
  'tabs need a visible focus ring'
)
assertIncludes(
  sessionTabStrip,
  'bg-(--workbench-selected)',
  'the selected tab must use the neutral selected background'
)

// Split view keeps one light title per pane, and its close control must not cover the
// pane's own "…" menu.
assertMatch(
  layout,
  /windowHeaderOwnsTitle=\{\s*!splitSession\s*\|\|\s*splitSession\.id\s*===\s*activeSessionId\s*\}/,
  'a split window must give each pane its own light title'
)
assertIncludes(
  layout,
  'absolute right-12 top-3 z-10',
  'the split close control must sit beside the pane menu instead of on top of it'
)

// No permanent green floating ball in the chat corner, and a light icon-only
// scroll-to-bottom control that only appears away from the bottom.
assertNotIncludes(
  acpSessionsDialog,
  'fixed bottom-5 right-5 z-40 size-11 rounded-full shadow-lg',
  'the corner floating ball must stay removed'
)
assertIncludes(
  messageList,
  '!isAtBottom && messages.length > 0 &&',
  'the scroll-to-bottom control must only appear when the user scrolled away'
)
assertIncludes(
  messageList,
  '<ArrowDown className="size-3.5 shrink-0" aria-hidden="true" />',
  'the scroll-to-bottom control must stay icon-only'
)

console.log('Workbench registry verification passed')
