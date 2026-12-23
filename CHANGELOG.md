# Changelog

All notable changes to this project will be documented in this file.

## [1.1.3] - 2026-12-23

### Five conversation modes, `@agent` mentions and ACP orchestration

- Aligns the runtime and composer around five explicit conversation modes (`chat`, `execute`,
  `code`, `plan`, `acp`) with strict capability gating (`plan` writes confined to `.plan/*.md`,
  `acp` coordinator restricted to read-only investigation plus Main-owned delegation).
- Refactors the ACP delegation runner and adds inline `@agent` mentions in the chat input to
  dispatch work directly to internal sub-agents and external ACP CLI agents.

### Ola Core (小欧助理) modal redesign and managed cloud fallback

- Redesigns the system assistant as a centered blurred-backdrop modal (`⌘⇧O`) with a single-row
  header, segmented `Diagnostics / Models` switcher, `18:00` daily briefing menu, 2×2 empty-state
  cards, and `/` command popover.
- Replaces raw text diagnostics with localized structured status cards (hardware, local 0.5B engine,
  MCP health, cloud setup guidance) with one-click jumps to Models, MCP, and Provider settings.
- Fixes false `"No cloud AI provider is configured"` errors by cascading fast-model resolution to
  active/enabled providers and logged-in Ola managed workspace models (`resolveManagedAccountFallback`);
  hardens local model hub `apiKey` staging and aligns router prompts.

### Extension host bridges and built-in workbench plugins

- Wires live extension host bridges and workbench tool invocation (`extension-ipc`), shipping
  built-in plugins including `ola-job-apply` and `ola-ziwei` (standalone Ziwei Fortune chart &
  anti-flattery advisor page isolated to the personal space with daily push notifications).
- Updates `README.md` and `README.zh.md` with full v1.1.3 feature coverage and compressed
  product screenshots under `docs/screenshots/`.

### Packaging and release reliability

- Fixes macOS bundled desktop helper placement under `Contents/Helpers`, syncs `sherpa-onnx-node`
  lockfile metadata, installs Electron runtime prior to desktop-engine CI tests, and resolves
  cross-platform packaging and SBOM verification gaps.

## [1.1.2] - 2026-12-18

### Freefall desktop engine and unified desktop tools

- Vendors the Freefall native core (`packages/desktop-native/{macos,rust}`) as the built-in
  `ola-desktop-helper`, managed on demand by `DesktopEngineService` over authenticated loopback
  with a four-tier `TsSafetyGate`.
- Adds the five unified desktop tools (`desktop_observe`, `desktop_act`, `desktop_open`,
  `desktop_guide`, `desktop_stop`) with five-mode gating, plus a floating Desktop Control HUD,
  execution replay cards, run traces and workflow skill crystallization.
- Adds the 300Hz native `remote.input` channel with a global mutex against Agent input; removes
  `agent-desktop`, `desktop-flow`, `desktop-control`, `@jitsi/robotjs` and `@base-ui/react`.
- Restores the Rust protocol contract JSON and `Cargo.lock` so `cargo check/test --workspace
  --locked` passes (146 tests).

### Local and cloud voice pipeline

- Adds local Sherpa-ONNX STT/TTS services, an isolated local voice worker, model registry and
  download manager, WAV encoder, voice shortcut and command router, with cloud fallback.
- Adds `VoiceSettingsPanel`, `VoiceInputButton`, a global TTS listener and localized desktop
  takeover announcements across all 16 locales.

### Codebase optimization and quality gates

- Completes the P0-P2 optimization plan: scoped Zustand subscriptions, DOMPurify sanitization for
  Mermaid SVGs, `verify:layer-boundaries`, lazy routes/locales cutting worst-window first-paint JS
  from 3.99 MB to 1.75 MB, `verify:file-loc` budgets, larger module splits, and `createLogger`
  replacing `console.log` with Biome `noConsole`.
- Adds the parallel `verify:ci-core` scheduler, `verify:local-ci` mirror, pre-push hook and
  `tests/contracts` suite; extends desktop engine, remote input and voice HUD test coverage.

## [1.1.1] - 2026-12-15

### Workbench v2 UI

- Reworks navigation around a compact sidebar (new chat / search) plus a Tool Library popover for
  tasks, resources, capabilities and remote control; conversation history is scoped to the active
  project with pinned partitions and running/attention states.
- Adds project and session tab strips with split-session support, detached session windows and a
  shared workbench semantic token system (`--workbench-*`) across light, dark and custom themes.
- Introduces shared execution surfaces for thinking, tool calls, sub-agents, tool groups and run
  summaries; splits the composer into `input-area/` components; enables the five conversation modes
  (`chat`, `clarify`, `cowork`, `code`, `acp`) with a unified mode picker.

### Remote Agent workbench (P0-P2)

- Adds the desktop agent gateway with per-operation authorization, request idempotency ledger,
  session registry, stream broker, subscriptions, provider adapters (Ola Runtime, external ACP,
  local PTY) and snapshot/replay reconnection under `ola-remote-agent/v1`.
- Adds remote task queue/repository/scheduler/routing, SSH PTY provider, history provider, summary
  publisher and terminal input leases.
- Adds agent audit, end-to-end run trace with a Run Trace panel, and a feature module registry for
  pluginized module lifecycle management.

### External ACP and delegation

- Adds the External Agents settings panel, ACP config store and delegation runner; fuses external
  ACP into sub-agent delegation under a strict delegation policy and runtime evidence gate.

### Runtime, packaging and quality

- Hardens TypeScript runtime transport, storage and main IPC contracts; splits `chat-store` into
  slices, adds cycle gates and first-paint lazy loading; restores the five data-maintenance
  MessagePack channels (`data:storage-stats`, `data:open-directory`, `data:vacuum`,
  `data:cleanup-preview`, `data:cleanup-execute`).
- Completes locale coverage for all 16 languages and aligns verification scripts with workbench v2;
  quality gates and Electron desktop smoke checks pass.

## [1.1.0] - 2026-12-09

### Ola CLI and ACP self-hosting

- Ships an `ola` executable backed by the staged TypeScript runtime, with device-code login,
  local key-pair identity, `whoami`, `workspace`, `model`, `node`, `doctor`, `chat`/`interactive`,
  `print` and isolation-bound `serve` commands. Secrets stay in the data directory and are never
  passed as CLI arguments.
- Adds `ola --acp`, a stdio ACP JSON-RPC 2.0 server with pure NDJSON output, and registers Ola CLI
  in the ACP agent catalog with permission-mode mapping so the desktop can discover and drive it.
- Adds a CLI daemon that reuses the remote RPC dispatcher and a smart-device bridge with Home
  Assistant and demo-device support.

### Unified remote RPC

- Introduces the `ola-remote-rpc/v1` contract for terminal, ACP, workspace and device messages,
  shared by Desktop, CLI, Web and mobile.
- Adds `RemoteRpcDispatcher` with owner-bound desktop sessions, cleanup on sender destruction and
  capability-ticket gated `terminal.attach`, `acp.attach` and `workspace.read` Mesh capabilities.

### Settings and model catalog

- Reworks Settings into a centered dialog with searchable pages and individual setting rows,
  deep-linkable sub-tabs, and Esc/backdrop dismissal.
- Adds a model hub with quick setup (API key, OAuth, Ola Cloud), dynamic provider/model catalog
  sync with ETag and announcements, and a request-feedback flow; settings strings are localized
  across all 16 locales. GPT-6 and GPT-6 Mini presets are added while legacy GPT-5 entries default
  to off; GPT-Image 2 stays enabled so a fresh install has a working Draw surface.

### Conversation experience

- Adds an activity capsule, a focused approval/interaction panel with reusable permission rules,
  a pending-message queue with edit/resend/delete, and an extracted turn-navigation rail.
- Expands the first-run guide with model setup, shortcuts and official documentation links.

### Packaging and quality

- Customizes the Windows NSIS installer/uninstaller visuals and preserves `~/.ola` workspace data
  on uninstall; avoids redefining electron-builder's header macros so Windows packaging succeeds.
- Rejects empty model bindings that could crash a surface when the model catalog has no enabled
  entry; adds a regression assertion to the workspace model gate.
- Adds runtime tests for ACP self-hosting, catalog sync, CLI auth and doctor, and remote RPC
  dispatch; updates the Mesh capability contract test.

## [Unreleased]

### MCP tool exposure, identity, and preflight

- MCP tools are now named by a pure function of an immutable per-server alias and the advertised
  tool name (`src/shared/mcp-tool-policy.ts`), and Main ships that name to the renderer instead of
  both layers re-deriving it. Tools could previously disappear from the model's view when the two
  derivations disagreed; nothing is dropped silently any more — filtered, unnameable, and truncated
  capabilities are reported through `ExposedMcpTool` and `McpServerInfo.diagnostic`.
- Adds per-server exposure control (`enabledTools`, `toolPresets`, `activePreset`) capped at 32
  tools per server, so a large catalog such as REA's 229 tools cannot invalidate an entire run
  against the 128-name `run.toolNames` limit.
- Adds a host preflight that probes the interpreter the stdio child will actually use, plus declared
  external commands, before any connection is attempted, with an actionable diagnostic and an
  "ignore preflight" escape. Non-retryable failures now spend one attempt instead of the full
  backoff schedule.
- Oversized MCP text results are spilled to a file in the managed results directory and replaced
  inline with its path, instead of failing the call and discarding the answer. Per-server
  `outputLimits` and `timeoutMs` control the inline budget, the hard ceiling, and the call deadline.
- Sub-agent tool selection now honours the `*` wildcard the renderer already supported, so an agent
  written with a wildcard no longer receives zero tools on the Main runtime path.
- Adds the REA (Reverse Engineer Anything) recipe — spine plus `javascript`, `native`, `android` and
  `web` presets — and the trimmed `reverse-engineer-anything` built-in skill. See
  `docs/rea-mcp-integration.md`.
- Adds `npm run verify:mcp-tool-naming` to `verify:ci-core`.
- Fixes the name-length budget, which was derived for a shorter alias than the maximum the alias
  field allows. A legal 12-character alias with a long advertised name produced an over-length
  tool name and the tool was reported as unnameable; the budget is now computed from the alias in
  each call (`src/shared/mcp-tool-policy.ts`).
- The MCP settings panel no longer reports a refused write as saved. Main validates the exposure
  policy and the atomic file write before it persists, and the store now honours that `{success,
error}` answer on add, update and remove instead of editing its own list first
  (`src/renderer/src/stores/mcp-store.ts`).
- MCP resources are registered as tools on the Main side as well, under the same
  `mcp__<alias>__resource__<name>` name the renderer uses, with the server and URI bound at
  registration. A run that named a resource previously reached no tool at all
  (`src/main/mcp/mcp-runtime-tools.ts`).
- A catalog truncated by the discovery page limit is stated in the panel instead of presenting the
  partial list as the whole server, and a server that Main no longer has a live client for has its
  cached tools, resources and prompts cleared rather than shown as still connected.
- Translates the MCP exposure, preflight and diagnostic strings that were falling back to English in
  Simplified Chinese, and adds the two new notices to all 16 locales.

### Desktop accessibility control (agent-desktop), hidden by default

- Adds the seven Main-side `desktop_ax_*` runtime tools (launch, list, snapshot, inspect, click,
  input_text, adjust) over the hash-pinned [agent-desktop](https://github.com/vercel-labs/agent-desktop)
  v1.1.0 CLI: argv red lines, headless-only invocation, approval before any mutation, refusal when
  unattended, and a bounded snapshot that is shrunk before it reaches the model
  (`src/main/agent-desktop/`, `src/main/runtime/desktop-ax-runtime-tools.ts`).
- Pins every published binary by SHA-256 in `resources/agent-desktop.lock.json`.
  `scripts/stage-agent-desktop.mjs` fetches each archive over HTTPS, verifies the hash before
  extraction, and writes only the files the lock names; `tests/runtime/agent-desktop-staging.test.ts`
  holds the lock, platform-key and pin-drift checks.
- `npm run verify:desktop-ax-gate` re-proves from source that the feature stays unreachable while
  any acceptance row is open, and `:strict` is the release form that refuses a single non-`pass`
  row. Status and the unhide checklist live in `docs/agent-desktop-acceptance.md`.
- The plugin ships hidden and force-disabled: no product flow names these tools, so nothing can run
  them until the platform and release rows above are closed on real machines.

### Run-stream delivery after workspace revocation

- Reading the offline workspace directory no longer revokes the local personal workspace.
  `revokeUnavailableWorkspaces` takes the complete set that is still permitted, and the directory
  never names `local-personal`, so the first read stopped every personal run's push mid-response
  (`src/main/runtime/desktop-runtime.ts`).
- Revocation ends a subscription with a `run.resync` frame instead of removing it silently, so a
  waiting consumer reconciles from its cursor rather than stalling on a workspace that can never
  push again (`src/runtime/host/runtime-server.ts`).
- The offline workspace expiry monitor ignores an expiry timestamp it already fired for; an
  expired directory no longer drove a zero-delay loop of directory reads, each with a network
  fetch and a revocation pass (`src/main/runtime/offline-workspace-expiry-monitor.ts`).
- The runtime status panel docks in flow when its pane is short, not only when it is narrow, so
  the floating overlay no longer covers the composer and the pending-queue strip in a minimum-size
  window.
- Provider settings become `inert` while the credential vault is unreadable, because every edit in
  that state would rewrite the store without the secrets it could not read.
- Electron scenarios wait for the real process exit before reusing a user-data directory, and the
  packaged Cron recovery scenario resolves the app payload per platform, so it runs on macOS as
  well as Windows. See
  `docs/migrations/ts-runtime/evidence/run-stream-workspace-revocation-2026-11-05.md`.

### Failure diagnosability

- A failed tool call now leaves its cause in the run journal (`tool.result.error`) while the model
  still receives the fixed `TOOL_FAILED` token. Only a `RuntimeError` code, an error class name, or
  the neutral `ERROR` is recorded, because error messages routinely carry paths, URLs and
  credentials (`src/runtime/tools/tool-executor.ts`).
- A cron job with no model binding records a failed run and reports it through `cron:run-finished`
  instead of rejecting in the background. Previously the fire was silent, the job looked like it
  never ran, and the main process logged an unhandled rejection. Failure reporting resolves the
  workspace from the job row, so it no longer depends on the binding that is missing
  (`src/main/cron/ts-cron-agent-background.ts`).
- Adds `npm run verify:ci-electron`, a local aggregate that sequences the Electron-backed
  acceptance scenarios and states which of them were skipped for want of a packaged app. It is not
  part of any CI gate. See
  `docs/migrations/ts-runtime/evidence/failure-diagnosability-and-electron-aggregate-2026-11-06.md`.
- An expired cloud session no longer disables local chat. The runtime host's workspace authority
  serves `local-personal` when the offline workspace directory cannot be read, because a directory
  that 401s says nothing about the local workspace — the same rule the Cron scope query already
  applies (`src/main/runtime/workspace-authority.ts`).
- A failed runtime request keeps its own code and leaves its cause behind. A `ModelBindingError`
  such as `ACCOUNT_UNAVAILABLE` now reaches the client as that code instead of the flattened
  `REQUEST_FAILED`, and a non-contract error is logged with the method it broke before the frame is
  answered (`src/runtime/host/runtime-server.ts`).

### Transcript replay and auxiliary requests

- The TS runtime history projection no longer fails an entire conversation on a thinking reply. The
  run contract carries role, text and images only, so reasoning cards, error cards and completed
  tool traffic are dropped from the replay rather than raising `MESSAGE_CONTENT_NOT_MIGRATED`;
  previously the first thinking reply or the first tool call disabled every later turn in that
  session, which surfaced as `Agent failed TS_RUNTIME_AGENT_UNAVAILABLE` on the next send
  (`src/renderer/src/lib/ipc/ts-runtime-text-eligibility.ts`).
- An auxiliary text request — composer recommendation, session rename, memory automation, draw
  prompt optimiser — no longer reasons. It inherited the chat provider's reasoning effort into a
  256-token budget, so the completion could be all thinking and no text, which the caller could not
  tell apart from a failure (`src/renderer/src/lib/api/responses-session-policy.ts`).
- `runTsTextRequest` records the cause it used to discard. A stream error and an empty completion
  both surfaced only as `TS_RUNTIME_TEXT_REQUIRED`
  (`src/renderer/src/lib/ipc/agent-bridge.ts`).

### Tool catalog coverage

- Switching on 高级绘图, 视频生成, the CodeGraph plugin or the desktop-control plugin no longer
  disables chat. Those capabilities register renderer tool names the TS runtime has no Main-owned
  tool for, and one such name was enough for the eligibility gate to answer `TOOLS_NOT_MIGRATED` and
  refuse the whole run. The name now leaves the run's catalog — system prompt, submitted tool list
  and eligibility check alike — and the assistant message states in the transcript which
  capabilities this run did not include, in all 16 locales
  (`src/renderer/src/lib/ipc/ts-runtime-text-eligibility.ts`,
  `src/renderer/src/lib/agent/chat-send-message.ts`,
  `src/renderer/src/components/chat/AssistantMessage.tsx`).
- Any other name outside the allowlist still fails closed, and a quarantine entry is only allowed
  while the catalog still publishes that tool.
  `tests/runtime/renderer-tool-catalog-coverage.test.ts`, run by `npm run test:runtime`, re-reads the
  production wiring in `src/renderer/src/lib/tools/index.ts` and the app-plugin descriptors, so a new
  registrar or an unlabeled capability turns the build red instead of the conversation.
- A failed sub-agent history migration left a retry nobody awaited, which rejected as an unhandled
  promise whenever a test imported the tool catalog (`src/renderer/src/stores/agent-store.ts`).

## [1.0.6] - 2026-10-17

### Highlights

- Introduces the Ola Connected Workspace visual system, shared light/dark design tokens, and a consistent ola identity across desktop, mobile, and the web console.
- Adds a first-run choice between account sign-in and device-local use, with browser authorization as the primary account path.
- Makes the current workspace and authorized team models visible in desktop settings and chat. Team model requests use the main-process TypeScript runtime and account-scoped service authorization.
- Updates settings navigation, keeps desktop companion configuration discoverable, and replaces the About page with current capability descriptions.
- Fixes built-in plugin navigation so switching from a scrolled plugin opens the next plugin at its heading. Improves Chinese account and plugin labels.
- Distinguishes syncing, unavailable resources, empty assignments, and local model configuration in the account settings page.

### Distribution and verification notes

- This delivery is intended for builds without a publisher signing certificate. macOS packaging may apply an ad-hoc signature required for executable integrity; it is not Developer ID signing or Apple notarization. Windows packages are not Authenticode signed.
- iOS runtime testing is deferred. Compilation or source parity must not be interpreted as iPhone acceptance.
- Personal cloud model management and private-network model access still have separate implementation/verification requirements; this release does not claim those flows are complete.
- Full release build, upload, and final acceptance results are pending and will be recorded in the release report before publication.

## [1.0.4] - 2026-07-24

Feature release that hardens the Ola agent runtime and ships several major product surfaces: CodeGraph analysis, Draw canvas, Hooks, sub-agent history, remote workbench, SSH reliability, AI coding terminal, and a verified multi-platform release pipeline.

### Highlights

**Agent runtime & native worker**

- **Agent runtime contract.** Shared `agent-runtime-contract` between TypeScript and the .NET native worker, with generation + verification scripts so protocol drift is caught in CI.
- **AgentStream over MessagePack.** Stream protocol, session-scoped cache keys, stable usage accounting, and a clearer main ↔ sidecar bridge for active runs and reverse requests.
- **Sidecar lifecycle hardening.** Stronger supervisor behavior for spawn / heartbeat / restart, plus IPC routing and permission checks in `sidecar-manager` and `native-agent-runtime`.
- **Native-enforced permission policy.** Tool and command policy is enforced in the native worker, not only in the renderer dialog.
- **Provider resilience.** Improved retry / compression controls and a main-process provider configuration mirror so settings stay consistent across restarts.
- **Sub-agent history.** SQLite schema, worker routes, IPC/DAO, renderer migration off ad-hoc stores, live history upserts, precise single-sub-agent cancel, and complete lifecycle cleanup.

**CodeGraph**

- Isolated analysis worker with verified asset manifests.
- Opt-in project analysis plugin and a project analysis dashboard.
- Indexing-path fixes so the dashboard stays responsive, stalled worker requests recover, and stalled dashboard reads retry cleanly.
- Viewer credential lease so remote/viewer access does not pin long-lived secrets.

**Draw & media**

- Versioned node canvas core with image node operations, project + asset library, and canvas assistant operations.
- Secure local video runtime for media playback inside Ola without leaking local paths.

**Chat & execution UX**

- Tool execution outline model; final answers are prioritized while execution runs collapse by default.
- Typed message content blocks and a database-backed assistant reply rail for reliable navigation across long and partially loaded conversations.
- Result cards summarize run state, elapsed time, token usage, changed files, and actions for reviewing, exporting, copying, bookmarking, or forking a result.
- Manual context compression now has a preview-and-confirm flow, with compression boundaries exposed in the Cowork context timeline.
- Scoped chat input drafts with empty-state discard.
- Localized execution process summaries (i18n).

**Models & providers**

- Refreshed built-in model catalogs across OpenAI-compatible, Anthropic, Google, Azure OpenAI, OpenRouter, Copilot OAuth, Codex OAuth, Baidu, Qwen, Moonshot, SiliconFlow, Gitee AI, and xAI providers.
- Redesigned the model switcher to expose provider and model details more clearly while preserving custom provider configuration.

**Hooks**

- Trusted hook loading and persistence with hash-bound artifact checks.
- Runtime lifecycle event integration, management + run-history UI, and periodic pruning of expired run history.

**Remote, SSH, terminal, browser**

- Integrated remote workbench.
- SSH store modularization, reconnect diagnostics, and resume for failed file transfers.
- AI coding: CLI configuration profiles and launching configured coding sessions from the terminal surface.
- Browser cookie import into isolated sessions (feeds the local-first credential vault path).

**Release, CI, and updates**

- Expanded CI quality gates and verification suite (`verify:ci-core`, worker asset verify, release-gates).
- Verified release workflow and update path so multi-platform packages are built, checksummed, and attached under a controlled draft → publish flow.
- Application version, release tag, artifact names, and the four-part Windows file version are aligned to **1.0.4** (`1.0.4.0` for Windows resources).

### Notes

- This release notes set describes **Ola-only** product changes. No external product names are used in the public changelog or GitHub Release body.
- macOS packages may still require right-click → Open on first launch if notarization is not yet applied for a given artifact channel.
- Data remains local-first under `~/.ola/`; secrets stay in the main-process vault / OS secure storage paths established in 1.0.3.

### Platform support

- macOS: arm64, x64 (`.dmg` / `.zip`)
- Windows: x64, arm64 (NSIS installer)
- Linux: x64, arm64 (`.AppImage` / `.deb`)

## [1.0.3] - 2026-07-08

Patch release focused on **credentials & browser login agent** — the agent can now sign into 22 first-party sites (GitHub, Google, Notion, Vercel, 1Password, Reddit, X, Discord, Slack, Linear, etc.) under user control, with all secrets handled locally via Electron safeStorage.

### Highlights

**Credentials & login agent — new**

- **Local-first secret vault.** Passwords are encrypted with Electron `safeStorage` (macOS Keychain / Windows DPAPI / Linux libsecret) and split into `index.json` + `vault.bin` so the vault is never synced through WebDAV. Plaintext never crosses the main/renderer IPC boundary — credentials are injected straight into the webview via `webContents.executeJavaScript`.
- **22 built-in site templates.** Declarative profiles for GitHub, Google, Notion, Vercel, 1Password, Reddit, X, Discord, Slack, Linear and more, each encoding URL match, form selectors, and post-login redirect behavior.
- **6-step login state machine.** `IDLE → NAVIGATE → DETECT_CHALLENGE → FILL_PASSWORD → VERIFY → DONE/FAILED`, with explicit handoff for non-auto-resolvable challenges (captcha, TOTP, phone-OTP, email-link) via a mapped type compile-time guard.
- **Challenge detector is shared across main and renderer** (pure string matching, no DOM dependency) so captcha / TOTP / phone-OTP / email-link detection cannot drift between processes.
- **Verification loop.** After credential injection the state machine re-navigates and confirms the logged-in state; results surface as a toolbar badge (verified green shield vs stored amber key).
- **Agent-callable tool.** A new `login-to-site` tool is exposed to the LLM runtime, so any agent (chat / cowork / code / clarify) can request "log in to X" through the state machine instead of touching credentials directly.
- **Settings entry.** New `Credentials` tab in Settings with credential list, add/edit/delete form, and a visual catalog of the 22 built-in site templates. Bilingual (zh / en).

**IPC & runtime**

- 9 new typed IPC channels under `credentials:*`, all routed through MessagePack with no plaintext payloads.
- `webContentsId` is now propagated through `ToolContext` so the main process can reach a specific webview for credential injection.
- New `verify:main-safety` static check forbids main-process modules from touching `electron.session.*` / `app.getPath` at module top level (must be inside `app.whenReady`).
- Browser panel shows a per-site credential badge in the toolbar, mirrors current URL against stored domains.
- Repo-wide prettier pass across docs, components, IPC handlers, and pet subsystem.

### Changes by area

- **New modules (28 files)**
  - shared: `credentials`, `site-profiles-shared`, `challenge-detector-shared`, `credentials.test-snippets`
  - main: `credentials/secret-vault`, `ipc/credentials-handlers`
  - renderer `lib/credentials/`: `credential-agent`, `login-state-machine`, `step-driver`, `site-profiles`, `challenge-detector`, `login-orchestrator`
  - renderer `components/credentials/`: `CredentialsPanel`, `CredentialList`, `CredentialForm`, `LoginStepPanel`, `LoginProgressOverlay`, `ChallengePausedDialog`, `VerificationResultCard`, `BuiltinSiteTemplates`
  - renderer `stores/`: `credentials-store`, `login-run-store`
  - renderer `lib/tools/login-to-site-tool`
  - locales: `en/credentials.json`, `en/login.json`, `zh/credentials.json`, `zh/login.json`
  - `tools/check-main-module-safety`
- **Modified**
  - main: `index.ts` (registers credentials handlers + `OLA_OPEN_DEVTOOLS` env hook), all 12 IPC handler files (typed-IPC migration),
  - renderer: `BrowserPanel` (toolbar badge, login overlay, webContentsId registration), `SettingsPage` (Credentials tab), `ui-store` (`browserWebContentsIdsBySession`), `tools/tool-types` (ToolContext.projectId + webContentsId), `settings-route`
  - docs site: full prettier pass over MDX, AGENTS.md, README, the docs site home page
  - pet subsystem + SSH components + various small UI files: prettier-only reflow

### Security notes

- Plaintext credentials never leave the main process except via `webContents.fromId + executeJavaScript` direct injection.
- Captcha / TOTP / phone-OTP / email-link challenges are intentionally non-automatable — the state machine hands off to the user via `ChallengePausedDialog` and the LLM runtime cannot bypass this guard (`NON_AUTO_RESOLVABLE_CHALLENGES` is a `Record` mapped type).
- Vault is split so encrypted blobs are not synced via WebDAV; only the index (metadata, no secrets) is portable.

## [1.0.1] - 2026-07-07

Patch release focused on **Desktop Companions (桌宠)** — a major new feature area that turns Ola into a living workspace buddy, plus several companion UX refinements and platform integrations.

### Highlights

**Desktop Companions (桌宠) — new**

- **First-class companion system.** Companions are now first-class citizens in Ola. Each companion has its own profile, mood, growth, and chat personality, and lives on the desktop as a transparent, draggable sprite that walks, sleeps, begs, bathes, and reacts to what you do.
- **Multi-companion desktop.** Multiple companions can co-exist on the desktop at the same time. Switch the active companion from the system tray, right-click for actions, drag to reposition. Enabled count is capped so the desktop stays calm.
- **Companion editor with four sections.** A redesigned editor dialog with `Overview`, `Skin`, `Agent`, and `Exp` tabs covers name & persona, skin/pose variants, agent brain (model + system prompt), and growth rules — all in one place.
- **AI-powered companion studio.** Generate a new companion from a rough idea: Ola drafts the name, persona, and image prompt, then renders a transparent sprite. You can upload a reference image for character-consistent image-to-image generation; if that fails, Ola falls back to text-to-image and tells you.
- **Standards & poses.** A single growth/pose standard (`PET_MAX_LEVEL = 10`, `PET_POSE_STANDARDS`) defines required/recommended poses per level — `idle`, `walk`, `eat`, `bathe`, `sleep`, `play`, `held` are required; `beg`, `munch`, `soak`, `zen`, `swim` unlock as the companion levels up. Every pose has a fallback so missing art never breaks the experience.
- **Token-aware XP & coin economy.** Normal chat and agent usage silently accrues XP into a **shared resource pool** (`usePetResourcePoolStore`); assign pooled XP to any companion, or convert it into shared coins (`usePetWalletStore`). This decouples "earning" from "spending" and makes companion growth feel fair across models.
- **Companion import/export.** Download the default Aniya config as a starter template, edit poses and metadata, then re-import via the studio. Copy an existing companion as a starting point for a new one.
- **Ambient usage integration.** `recordUsageEvent` now feeds `chat` and `agent` source kinds into `accruePetResourcePoolFromAmbientUsage`, so companions grow alongside real work without any extra action.
- **Legacy-to-default sync layer.** A new `default-pet-sync` module keeps the legacy single-pet store and the new multi-pet store in lockstep, so existing users keep their companion's mood, growth, and XP after upgrading.

**Companion UX refinements**

- Cute `CapybaraSprite` polish for the default companion view.
- `MultiPetDesktopView` and `PetView` rewrites for stable z-order, smoother dragging, and better hit-testing when many companions overlap.
- `PetWindow` simplified — fewer moving parts, easier to maintain.
- `PetListTab` rebuilt with archive/restore, copy-as-template, on/off toggle, and a `setOnDesktop` toast.
- Settings panel: companion pool card shows available XP and one-click "Feed current companion" / "Convert to coins".
- New locale strings (zh / en) for studio errors, pool, copy, growth standards, and reference-image fallback.

**IPC & runtime**

- `pet-handlers` extended to cover import, export, copy, ambient accrual, and pool ↔ wallet conversion, all behind the existing typed IPC boundary.
- MessagePack channel routing adds the new `pet:*` sync events.
- `usage-analytics` records token usage and converts it into companion XP without blocking the analytics write path.

### Changes by area

- **New files**
  - `src/renderer/src/lib/pet/default-pet-sync.ts` — legacy↔default store sync.
  - `src/renderer/src/lib/pet/pet-claim-optimizer.ts` — AI studio's name/persona/prompt optimizer.
  - `src/renderer/src/lib/pet/pet-standards.ts` — growth levels, pose requirements, fallback map.
  - `src/renderer/src/stores/pet-resource-pool-store.ts` — shared XP pool with persist.
  - `src/renderer/src/stores/pet-wallet-store.ts` — shared coin wallet with persist.
- **Rewritten**
  - `src/renderer/src/components/pet/PetView.tsx`, `PetWindow.tsx`, `MultiPetDesktopView.tsx`
  - `src/renderer/src/components/settings/pet/PetListTab.tsx`
  - `src/renderer/src/components/settings/pet/pet-editor/{Overview,Skin,Agent,Exp}Section.tsx`
  - `src/main/ipc/pet-handlers.ts`, `src/main/index.ts` (companion window wiring)
- **Updated**
  - `src/renderer/src/lib/pet/pet-exp.ts`, `pet-migrate.ts`, `usage-analytics.ts`
  - `src/renderer/src/stores/{pet-store,pets-store}.ts`
  - `src/renderer/src/locales/{en,zh}/pet.json`
  - `resources/pets/aniya/pet.json` (rename → `Aniya` for parity with the studio's standard).

### Notes

- The companion system is fully local — all sprites, XP, and coins live in `~/.ola/` and persist across sessions. No companion data leaves your machine.
- Companions are off by default for users upgrading from 1.0.0. Enable one from **Settings → Companions** to bring it onto the desktop.
- macOS `.dmg` remains unsigned in 1.0.1; right-click → Open on first launch. Notarization is planned for a follow-up.

### Platform support

Same matrix as 1.0.0:

- macOS: arm64, x64 (`.dmg` / `.zip`).
- Windows: x64, arm64 (NSIS installer).
- Linux: x64, arm64 (`.AppImage` / `.deb`).

## [1.0.0] - 2026-07-03

First public release of **Ola**, an independent codebase maintained by the Leevity team.

### What is Ola

Ola is a local-first AI desktop workspace. It combines a React 19 renderer, an Electron main process, a secure preload bridge, and a .NET native worker sidecar into one cross-platform agent runtime. The app's purpose is to turn multi-step, multi-application work — file editing, Git, shell, SSH, browser, drawing, scheduling — into natural-language conversations, so the user can say what they want and let the agent execute it.

### Highlights in 1.0.0

**Core runtime**

- Electron 36 + React 19 + TypeScript strict; Vite/electron-vite build pipeline.
- .NET 8 native worker sidecar with Anthropic Messages, OpenAI Chat, OpenAI Responses (incl. WebSocket mode), and Gemini providers.
- MessagePack IPC between the main process and the sidecar, plus a typed `AgentStreamEnvelope` v1 protocol between main and renderer.
- Session-scoped agent state, prompt cache keys scoped by install id + workspace, and stable cache-shape serialization (FNV-1a).
- Concurrency limiter, context compression by `contextLength`, and request-debug store with body redaction.

**UI**

- Per-session model selection (inherit / auto / manual), with `model_selection_mode` column on sessions.
- Streaming tool-call rendering, foreground/background session sync, session change summaries.
- Live SSH process monitor, drawing canvas, source control panel, file-aware editor, transcript export.
- Streaming markdown blocks (fence/math aware), AskUserQuestion flow, Clarify mode with strict "clarify first, then plan".
- Compact right-edge message locator with hover previews for long conversations.
- Localized in zh / en / ja / ko and 9 more languages.

**Integrations**

- Built-in providers: OpenAI, Anthropic, Google Gemini, DeepSeek, Moonshot Kimi, MiniMax, Zhipu, Qwen, Ollama, Whalecloud (opt-in preset), and any OpenAI-compatible endpoint.
- Channel plugins: Feishu (Lark), DingTalk, Discord, QQ, and the custom extension system.
- MCP client with auto-connect, SSH/terminal via `ssh2` + `node-pty`, Git integration, WebDAV sync for cross-device state.
- Luckin Coffee extension resources bundled.

**Reliability**

- Native worker restart on `sidecarUnavailable`, request stop, run-id-aware cancellation, circuit-breaker on repeated upstream failures.
- Shell/SSH output forwarded through `shell:output` so terminal and tool cards stay live.
- Crash log and native crash dump directories auto-managed.

### Platform support

- macOS: arm64, x64 (`.dmg` / `.zip`).
- Windows: x64, arm64 (NSIS installer).
- Linux: x64, arm64 (`.AppImage` / `.deb`).

### Notes

- macOS `.dmg` is unsigned in this release (Gatekeeper will prompt on first open — right-click → Open). Apple notarization is planned for a follow-up.
- The release is built end-to-end by GitHub Actions from this `v1.0.0` tag; native worker binaries are bundled per platform at build time.
- The full documentation site lives at **[lbxai.cn](https://lbxai.cn/)**.

### Security

- All renderer → main calls go through `contextBridge` with a narrow, typed API surface.
- IPC channels are explicit allowlists; binary payloads are MessagePack-encoded.
- File-read and image-read byte limits are configurable via `OLA_MAX_FILE_READ_MB` / `OLA_MAX_IMAGE_READ_MB`.
- Provider API keys are stored via the secure key store; nothing in this repository contains real credentials.
