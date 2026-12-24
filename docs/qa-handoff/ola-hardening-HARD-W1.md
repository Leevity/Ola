# Ola 桌面端安全与架构加固交接单 — HARD-W1

- **波次**：HARD-W1
- **负责 Agent**：Agent 1（桌面端 Ola + 无头 ola-node）
- **仓库**：`/Volumes/WorkDisk/vibecoding/Ola`
- **分支**：`feat/hardening-ola-w1`
- **基线提交**：`803a757`（`feat/ola-ui-wp-d5`）
- **本波次提交**：
  - `ef65c8d` — `feat(hardening-sec3): harden CSP, external navigation guard, and shared IPC security middleware`（WP-SEC-3）
  - `13426a5` — `feat(hardening-arch3): snapshot frozen protocol v1.0.0 and add drift verifier`（WP-ARCH-3）
- **协议真源锚定**：`Ola-admin/docs/protocol/` @ `959304e08ee5758919b27d5740ab2b45d9a54d8d`（`protocolVersion: 1.0.0`）

## 1. WP 完成清单

### WP-SEC-3（Electron 渲染与 IPC 安全加固）
- **BrowserWindow 审计**：核验全部 5 处 `BrowserWindow` 创建点（`src/main/index.ts` × 3、`src/main/ipc/pet-handlers.ts` × 1、`src/main/desktop-engine/hud-window.ts` × 1），均强制 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`。
- **CSP 策略**：新增 `src/shared/security/renderer-csp.ts`（区分 `PRODUCTION_RENDERER_CSP` 与 `DEVELOPMENT_RENDERER_CSP`，声明 `object-src 'none'`、`base-uri 'self'`、`form-action 'self'`、`script-src 'self'`，保留 `ola-media:` 与 `ola-draw-asset:`），并接入 `electron.vite.config.ts`。
- **外链导航与新窗口拦截**：增强 `src/main/renderer-security.ts` 的 `isAllowedExternalNavigationUrl()`，拒绝非 `http(s)` 协议与含凭据 URL。
- **共享 IPC 安全中间件**：新增 `src/main/ipc/ipc-security-middleware.ts`（`assertMainFrameIpcSender`、`assertTrustedIpcSender`、`validateIpcPayload`、`assertSafeContainedPath`、`withWindowWorkspaceGuard`、`registerSecureMessagePackHandler`），接入 `src/main/ipc/media-runtime-handlers.ts`、`src/main/ipc/fs-handlers.ts` 与 `src/main/ipc/ts-runtime-handlers.ts`。

### WP-ARCH-3（共享契约快照与漂移校验）
- 只读复制 `Ola-admin/docs/protocol/` 全部 10 份冻结文件至 `contracts/protocol/`，附带 `contracts/protocol/snapshot-meta.json` 记录来源提交 `959304e`。
- 新增 `src/shared/protocol/frozen-protocol.ts`，集中维护与冻结 Schema 对应的 TS 常量。
- 新增 `scripts/check-protocol-drift.mjs`，校验 `manifest.json` SHA-256 与字节大小、JSON Schema / OpenAPI 3.1 结构、`test-vectors.json`（AAD v1/v2、AES-256-GCM 密文、子任务签名摘要）、上游 `Ola-admin/docs/protocol/` 一致性、TS 常量一致性，并联动执行 `scripts/check-shared-contracts.mjs`（`router-contract.v5.json`）。

## 2. 防回退护栏核对
- **G1**：`media:task-download` 与 `fs:save-image` 返回结构与行为未改动；`tests/runtime/media-win5-download.test.ts` 14/14 PASS。
- **G2**：未修改 `src/main/window-ipc.ts`。
- **G3**：保留 `src/main/index.ts` 中 `ola-media` 特权流媒体协议注册。
- **G10**：测试全部使用 `os.tmpdir()` 隔离目录，未触碰 `~/.ola/config.json`。

## 3. 自测证据
- `node scripts/check-protocol-drift.mjs`：PASS（protocol v1.0.0，8 个规格文件 + 测试向量 + TS 常量 + router-contract v5 全部通过）
- `npm run typecheck` & `npm run typecheck:runtime`：0 错误
- `npx vitest run tests/runtime/arch-3-protocol-drift.test.ts tests/runtime/sec-3-electron-ipc-security.test.ts tests/runtime/media-win5-download.test.ts`：**3 files / 25 tests PASS**（含契约篡改负向漂移测试与 `Ola-admin/scripts/check-protocol-contracts.mjs --check-snapshot` 联动校验）
- UI 回归（于 `ef65c8d` 验证）：`ui-d1` ~ `ui-d5` **19/19 PASS**
