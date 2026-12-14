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
  'id="runtime-status-trigger"',
  'the runtime status panel switch must stay a main entry'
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
assertIncludes(
  titleBar,
  "confirm({ title: t('layout.autoApproveConfirm') })",
  'auto-approve must keep its confirmation instead of becoming a one-click toggle'
)

// Session rows: exactly 32px, transparent at rest, neutral selection, one status at a time.
assertIncludes(
  workspaceSidebar,
  "const SESSION_ROW_CLASS = 'workspace-sidebar-row h-8 rounded-lg border border-transparent'",
  'session rows must be exactly 32px and borderless'
)
assertIncludes(
  workspaceSidebar,
  "const SESSION_ROW_ACTIVE_CLASS = 'workspace-sidebar-row--active text-(--workbench-fg)'",
  'the selected session row must use the neutral background and the main text colour'
)
assertMatch(
  workspaceSidebar,
  /hasWaitingApproval\s*\?\s*'approval'\s*:\s*hasWaitingReply\s*\?\s*'reply'\s*:\s*isRunning\s*\?\s*'running'\s*:\s*'idle'/,
  'the session row status priority must stay waiting > running > count/time'
)
assertMatch(
  workspaceSidebar,
  /session\.pinned\s*\?\s*\(\s*<Pin/,
  'pinned sessions must stay visibly pinned whatever else the row shows'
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
  'focus-visible:outline-(--workbench-focus)',
  'tabs need a visible focus ring'
)
assertIncludes(
  sessionTabStrip,
  'bg-(--workbench-selected)',
  'the selected tab must use the neutral selected background'
)

// Split view keeps one light title per pane, and its close control must not cover the
// pane's own "…" menu.
assertIncludes(
  layout,
  'windowHeaderOwnsTitle={!splitSession || splitSession.id === activeSessionId}',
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
  '<ArrowDown className="size-4" aria-hidden="true" />',
  'the scroll-to-bottom control must stay icon-only'
)

console.log('Workbench registry verification passed')
