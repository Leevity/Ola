import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'

/**
 * Static & architectural gate for Ola's built-in Freefall-based DesktopEngine.
 * Enforces:
 * - Loopback 127.0.0.1 + HMAC-SHA256 + ownerToken security boundary
 * - 4-tier TsSafetyGate where Level 1 Hard Deny & Level 2 Quit/Close shortcuts penetrate autoApprove
 * - 5-mode ConversationMode gating & unattended Fail-Closed
 * - 5 unified tools (desktop_observe, desktop_act, desktop_open, desktop_guide, desktop_stop)
 * - Complete removal of legacy agent-desktop, desktop-flow handlers, and desktop-control plugin
 * - Built-in ola-desktop-helper macOS signing & verification wiring
 */

const read = (path: string): string => readFileSync(path, 'utf8')

const protocol = read('src/shared/freefall-protocol.ts')
const shared = read('src/shared/desktop-automation.ts')
const launcher = read('src/main/desktop-engine/helper-launcher.ts')
const bridge = read('src/main/desktop-engine/ws-bridge.ts')
const safetyGate = read('src/main/desktop-engine/safety-gate.ts')
const engine = read('src/main/desktop-engine/engine.ts')
const tools = read('src/main/runtime/desktop-engine-tools.ts')
const authorization = read('src/main/runtime/runtime-tool-authorization.ts')
const registration = read('src/main/runtime/desktop-runtime.ts')
const eligibility = read('src/renderer/src/lib/ipc/ts-runtime-text-eligibility.ts')
const afterPack = read('build/after-sign-mac.cjs')
const releaseVerify = read('scripts/verify-release-artifacts.mjs')
const macSign = read('scripts/desktop-native-mac-sign.mjs')

// 1. Security: loopback + ownerToken + HMAC-SHA256
assert.match(bridge, /127\.0\.0\.1/, 'ws-bridge must bind loopback 127.0.0.1 only')
assert.match(launcher, /OWNER_TOKEN_ENV/, 'helper-launcher must pass ephemeral ownerToken via env')
assert.match(protocol, /OWNER_APP_ROLE/, 'freefall-protocol must declare OWNER_APP_ROLE')
assert.match(bridge, /createHmac\(['"]sha256['"]/, 'ws-bridge must authenticate via HMAC-SHA256')

// 2. SafetyGate: Level 1 Hard Deny & Level 2 Close/Quit penetrate autoApprove
assert.match(
  safetyGate,
  /UNIX_DENY_PATTERNS/,
  'safety-gate must enforce Level 1 Unix Hard Deny patterns'
)
assert.match(
  safetyGate,
  /WINDOWS_DENY_PATTERNS/,
  'safety-gate must enforce Level 1 Windows Hard Deny patterns'
)
assert.match(safetyGate, /MAC_CLOSE_COMBOS/, 'safety-gate must protect Quit/Close shortcuts')
assert.match(
  safetyGate,
  /penetratesAutoApprove/,
  'safety-gate must mark verdicts that penetrate autoApprove'
)
assert.match(safetyGate, /evaluateLocal/, 'safety-gate must expose synchronous evaluateLocal')

// 3. 5-mode ConversationMode gating & unattended Fail-Closed
assert.match(
  authorization,
  /DESKTOP_AUTOMATION_MUTATING_TOOLS/,
  'authorization must gate DESKTOP_AUTOMATION_MUTATING_TOOLS'
)
assert.match(
  authorization,
  /conversationMode === 'chat' \|\| run\.conversationMode === 'plan'/,
  'authorization must gate chat/plan modes'
)
assert.match(authorization, /conversationMode === 'acp'/, 'authorization must gate acp mode')
assert.match(authorization, /run\.unattended/, 'authorization must enforce unattended Fail-Closed')

// 4. Unified 5 tools registered & whitelisted
const UNIFIED_TOOLS = [
  'desktop_observe',
  'desktop_act',
  'desktop_open',
  'desktop_guide',
  'desktop_stop'
]
for (const name of UNIFIED_TOOLS) {
  assert.ok(shared.includes(`'${name}'`), `desktop-automation.ts must declare ${name}`)
  assert.ok(tools.includes(`'${name}'`), `desktop-engine-tools.ts must implement ${name}`)
  assert.ok(eligibility.includes(`'${name}'`), `ts-runtime-text-eligibility.ts must allow ${name}`)
}
assert.match(
  registration,
  /createDesktopEngineTools/,
  'desktop-runtime.ts must register createDesktopEngineTools'
)
assert.match(engine, /framesHeld/, 'engine.ts must track frames_held privacy barrier')

// 5. Legacy 3 systems removed
assert.equal(existsSync('src/main/agent-desktop'), false, 'src/main/agent-desktop must be removed')
assert.equal(
  existsSync('resources/agent-desktop'),
  false,
  'resources/agent-desktop must be removed'
)
assert.equal(
  existsSync('src/main/runtime/desktop-ax-runtime-tools.ts'),
  false,
  'desktop-ax-runtime-tools.ts must be removed'
)
assert.equal(
  existsSync('src/main/ipc/desktop-flow-handlers.ts'),
  false,
  'desktop-flow-handlers.ts must be removed'
)
assert.equal(
  existsSync('src/renderer/src/lib/app-plugin/desktop-screenshot-tool.ts'),
  false,
  'legacy desktop-screenshot-tool.ts must be removed'
)
assert.equal(
  existsSync('src/main/ipc/desktop-control.ts'),
  false,
  'legacy src/main/ipc/desktop-control.ts must be removed'
)

// 5b. Zero @jitsi/robotjs references in build/package configs and lockfile
for (const cfgPath of [
  'package.json',
  'package-lock.json',
  'electron-builder.yml',
  'electron.vite.config.ts'
]) {
  assert.equal(
    read(cfgPath).includes('@jitsi/robotjs'),
    false,
    `${cfgPath} must not reference @jitsi/robotjs`
  )
}

// 6. Bundled ola-desktop-helper signing & verification wiring
assert.match(
  afterPack,
  /signDesktopNativeBinaries/,
  'after-sign-mac.cjs must sign ola-desktop-helper'
)
assert.match(
  afterPack,
  /verifyDesktopNativeSignatures/,
  'after-sign-mac.cjs must verify ola-desktop-helper'
)
assert.match(
  releaseVerify,
  /verifyDesktopNativeSignatures/,
  'verify-release-artifacts.mjs must verify ola-desktop-helper'
)
assert.match(
  macSign,
  /Contents['"],\s*['"]Helpers['"],\s*['"]ola-desktop-helper['"]/,
  'desktop-native-mac-sign.mjs must target Contents/Helpers/ola-desktop-helper'
)

console.log('desktop-engine gate passed')
