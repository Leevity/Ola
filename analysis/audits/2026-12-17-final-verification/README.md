# Freefall 桌面自动化集成 — 最终环境验证与实机验收报告

- 日期：2026-12-17
- 仓库：`/Volumes/WorkDisk/vibecoding/Ola`（与工作区 `/Users/lqy-macmini/Desktop/vibecoding/Ola` inode 相同）
- 基线 commit：`c122f56`
- 宿主机：macOS 15.6 (Darwin 25.6.0) arm64, Apple Silicon；Rust 1.100.1 / Swift 6.4 / Node 22.23.4 / npm 10.9.9
- 修复 commit：`1251858 fix(desktop-native): restore protocol contract and refresh Cargo.lock`

> 真实性声明：本报告所有命令输出均为本机实际执行结果。凡因环境/硬件/双端条件无法执行的项目均明确标注，未编造任何实机结果。

---

## 任务 1：Rust 原生核心编译与测试验证

### 结论：通过（发现并修复 2 个真实 Bug）

初始状态 `cargo check --workspace --locked` 失败，根因是两个此前未暴露的缺陷：

1. **Cargo.lock 陈旧**：残留 6 个已删除 crate 条目（`freefall-gate` / `freefall-lines` / `freefall-pycompat` 及其依赖 `fancy-regex` / `bit-set` / `bit-vec`），任何 `--locked` 构建都会失败。已重新生成（53 行删除）。
2. **协议契约 JSON 从未入仓**：`protocol/freefall-protocol.v1.json` 是 `core/tests/spec.rs` 与 `protocol/tests/spec.rs` 的 source of truth，但 vendor 阶段只复制了 `clients/{protocol,core,windows,linux}`，遗漏了上游项目根目录的该文件，导致 6 个契约测试在 `spec()` 处 panic。已从上游 `walidboulanouar/freefall@4ddb9ab` 恢复，并做两处对齐本地代码的修正：
   - 补充 Phase 4 新增的 `remote.input` brain-to-client def（Ola WebRTC 定制，上游 v1 无此事件）。
   - 删除本地 `brain::ClientState` 不存在的 `frontmost_bundle` 字段（本地结构体为 `deny_unknown_fields`）。

### 真实命令输出

| 命令                                                                                           | 结果                                                                                                                                                            |
| ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cargo check --workspace --locked`                                                             | EXIT=0，`Finished dev profile`                                                                                                                                  |
| `cargo test --workspace --locked`                                                              | EXIT=0，12 个测试目标全部 ok，共 **146 测试 0 失败**                                                                                                            |
| `cargo check -p freefall-windows --target x86_64-pc-windows-gnu --locked`                      | EXIT=0，含 `cfg(windows)` 专属代码（windows-rs 0.62.2）                                                                                                         |
| `cargo check -p freefall-linux --target x86_64-unknown-linux-gnu --locked`                     | EXIT=0，含 x11rb / zbus，`remote.input` 与 `release_all` trait 签名对齐                                                                                         |
| `cargo check -p freefall-linux --features pipewire --target x86_64-unknown-linux-gnu --locked` | **EXIT=101 — 环境限制**：macOS 宿主无 `libpipewire-0.3`，交叉编译缺 sysroot/pkg-config wrapper（`Cargo.toml` 注释已说明该 feature 仅在 Linux CI/AppImage 开启） |

测试目标明细（test result 全 ok）：core lib 21、brain_e2e 6、session_fake 23、core spec 3、linux lib 28、linux main 0、linux xvfb_e2e 0、protocol lib 3、protocol spec 5、windows lib 56、fixture 0、windows main 0、brain_platform 1、windows e2e 0。

---

## 任务 2：宿主机无沙箱全量 CI 与 Electron 页面测试

> 重要环境说明：命令虽在宿主机执行，但进程处于 WorkBuddy broker shim 沙箱下（`BASH_ENV` / `CODEBUDDY_*` 环境变量注入，`ELECTRON_RUN_AS_NODE=1`）。`dangerouslyDisableSandbox` 无法清除这些注入。以下失败凡标注为 shim/预存的，均在基线 `c122f56` 上复现，与本次改动无关。

| 步骤 | 命令                                                                                               | 结果                                                                                                                                                                                                                      |
| ---- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2.1  | `npm run build:desktop-native`                                                                     | **PASS**。Swift release 构建成功，产出 `build/desktop-native/darwin-arm64/ola-desktop-helper`。二进制 `--help` 与 `doctor` 均 EXIT=0。                                                                                    |
| 2.2  | `npm run build`                                                                                    | **PASS**（typecheck + electron-vite build + runtime:build）。                                                                                                                                                             |
| 2.3  | `npm run test:runtime`                                                                             | **401 passed / 7 skipped，4 failed（7 个测试失败）**。关键：**0 个 `EPERM` / `listen E` 失败** → 此前因沙箱 `listen EPERM` 跳过的 socket 测试已全部转绿。7 个失败在基线完全复现（见下）。                                 |
| 2.4  | `npm run verify:local-ci`                                                                          | **86 PASS / 5 FAIL**。其中 `verify:ci-core`（77 脚本）**76 PASS / 1 FAIL**；用户点名的 `verify:mcp-oauth`、`verify:novnc-proxy`、`verify:remote-test`、`verify:media-runtime`、`verify:workspace-runtime` **全部 PASS**。 |
| 2.5  | `RUN_TOP_LEVEL_PAGES_ELECTRON_E2E=1 npx vitest run tests/runtime/top-level-pages-electron.test.ts` | **FAIL**（1 个测试超时）——环境前提不满足，见下。                                                                                                                                                                          |

### 2.3 七个失败的分类（均在基线 c122f56 复现，非本次改动引入）

- `media-workspace-isolation`（3 个）：`Broker request timed out while waiting for an IPC slot`，栈指向 WorkBuddy shim 的 `broker-ipc-client.cjs` → broker 沙箱拦截。
- `skill-runtime-tool`（1 个）：`Broker 文件操作被敏感读裁决阻止`（拦截 `resources/skills/pdf/reference.md`）→ broker 沙箱拦截。
- `desktop-runtime-revocation-stream`（2 个）：流订阅 `expect.poll` 超时（requests 保持 0 / writeChunk 未设置）→ 同一沙箱 IPC 时机问题。
- `renderer-tool-catalog-coverage`（1 个）：`expected [] to equal ['runCapability.desktop']` → 基线过期断言（本地 `RUN_CAPABILITY_LABEL_KEYS` 已无桌面隔离映射；对照 `chat-capability-notice.test.ts` 单独跑全绿）。

### 2.4 五个失败的分类

- `verify:ts-migration-exit` / `verify:ts-migration-ledger`：`AGENTS.md` 明确标注 "Strict final gate; expected to fail until full migration"，报告 `otherFailures: 24`（迁移债务，与桌面自动化无关）。
- `build`：Vite 清理 `out/renderer/assets` 时触发 shim 的 `SAFE_DELETE_BULK_CONFIRM_REQUIRED`（589 文件 > 阈值 200）。单独执行 `npm run build` 通过，此处为 CI 串行重跑时的 shim 干扰。
- `test:runtime`：同 2.3 的 7 个。
- `verify:electron-startup`：依赖 build 产物，连带失败。

### 2.5 Electron E2E 失败原因

1. `ELECTRON_RUN_AS_NODE=1` 被 shim 注入导致主进程 `I.app.on(...)` 崩溃（`Cannot read properties of undefined (reading 'on')`）；手动 `unset` 后主进程正常启动。
2. 解除后测试在第一步等待中文侧边栏按钮 `扩展功能` 超时。测试硬编码中文文案，但隔离 user-data-dir 下 Electron `navigator.language=en-US`，应用显示英文 UI。`LANG/LC_ALL=zh_CN.UTF-8` 不影响 macOS Electron。属测试 locale 前提在当前环境不满足，与 `#/settings/permission/desktopAutomation` 页面本身无关。

---

## 任务 3：端到端操作流程验收（流程 1–9）

> 真实性声明：当前会话**未安装 computer-use skill，不具备操作真实 macOS GUI 的能力**；`ps` 命令被沙箱拒绝。任务 3 要求的"启动真实 Ola 应用、用户未手动启动外部服务、逐项实测并记录截图/日志/观察结果"无法完整执行。以下严格区分「已真实执行的 CLI 层等价验证」与「无法执行」。

### 已真实执行（CLI 层等价验证，对应流程 1 的部分预期）

| 验证项             | 真实输出                                                                                                                                              |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| 权限自检           | `ola-desktop-helper doctor --json` → `screenRecording:true, accessibility:true, postEvents:true, inputMonitoring:true`；display 1 = 1920x1080pt @2x。 |
| Dry-run 无输入注入 | `ola-desktop-helper act --mode dry-run "list"` → `frontmost=WorkBuddy`, `events_posted=0`。确认返回前台应用且未注入输入。                             |
| 无障碍元素观察     | `ola-desktop-helper ax --app WorkBuddy` → 返回完整 AX 树（AXWindow/AXGroup/AXButton）；`elements --app WorkBuddy` → `1 elements, read 4 ms`。         |

### 无法执行（如实标注原因）

| 流程                    | 原因                                                                                               |
| ----------------------- | -------------------------------------------------------------------------------------------------- |
| 流程 1 完整版           | 需在系统设置 UI 授予/确认权限、点击设置页「Dry-run 自检」按钮、确认旧 UI 已移除——无 GUI 交互能力。 |
| 流程 2 chat 模式        | 需真实 Ola 会话 + 屏幕上画标注框——无 GUI 交互能力。                                                |
| 流程 3 execute 模式     | 需在备忘录/文本框/终端真实输入并观察审批卡片——无 GUI 交互能力。                                    |
| 流程 4 code 模式        | 需绑定项目、启动预览、观察并点击 UI——无 GUI 交互能力。                                             |
| 流程 5 plan 模式        | 需会话模式切换与「实施此计划」交互——无 GUI 交互能力。                                              |
| 流程 6 acp 委派         | 需多子代理并发桌面操作与审批冒泡观察——无 GUI 交互能力。                                            |
| 流程 7 隐私保护/急停    | 需聚焦密码框、Private Mode 切换、1 秒内双击 Esc——无 GUI 交互能力。                                 |
| 流程 8 IM/Cron 无人值守 | 需飞书/微信通道或 Cron 定时任务真实触发——无外部通道/双端条件。                                     |
| 流程 9 WebRTC 远控      | 需建立 WebRTC 双端连接、高频输入、强制断连、检查孤儿进程（`ps` 被沙箱拒绝）——无双端条件。          |

---

## 交付物与后续建议

- 修复 commit：`1251858`（已独立提交，工作区干净）。
- 建议：在具备真实 GUI 交互（安装 computer-use）与双端条件的终端上，按第 9 节清单完成流程 1–9 实机演练；届时流程 1 可直接复用本报告的 doctor/dry-run/ax CLI 证据作为补充。
- 任务 2 中标注为 shim/预存的失败，建议在无 broker shim 的纯净 CI runner 上复跑以确认转绿。
