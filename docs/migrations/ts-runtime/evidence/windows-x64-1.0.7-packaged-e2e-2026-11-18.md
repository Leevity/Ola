# Windows x64 1.0.7 打包依赖闭环、全量 Electron E2E、打包态崩溃恢复与原位升级复验（2026-11-18）

## 1. 背景与定位的问题

核查 GitHub Actions `43386509352`（2026-11-13 发布的 `v1.0.7`）构建日志与本机打包产物，定位并修复了三类问题：

1. **压缩后主进程运行时依赖漏打（导致已发布的 `v1.0.7` 安装包启动报错）**
   - `electron.vite.config.ts` 开启 `minify: 'esbuild'` 后，`out/main/index.js` 顶层 `const require = createRequire(...)` 被压缩为短别名（如 `const h5=bE.createRequire(...),{GifWriter:m5}=h5("omggif")` 与 `,QC=LO.createRequire(...);QC.resolve("web-tree-sitter")`）。
   - 旧版 `scripts/runtime-main-dependencies.mjs` 仅匹配含 `require` 字样的标识符，漏掉了 `omggif`，导致安装版主进程模块初始化即抛出 `Cannot find module 'omggif'`（Windows CI 中 `Packaged app starts and renders after install` 因 `continue-on-error: true` 未阻断发布；macOS 本地打包态表现为 `-[NSAlert runModal]` 阻塞）。
   - **修复**：`scripts/runtime-main-dependencies.mjs` 现完整识别独立与逗号/分号链式 `createRequire` 别名、`.resolve(...)` 调用、直接 `createRequire(...)` 调用、`out/{main,runtime,storage}` 下的 ESM 静态 `import` 并过滤非标准包名；`scripts/verify-runtime-staging.mjs` 新增对 `app.asar` 内打包产物的反向校验，任何扫描出的运行时依赖若未出现在 `app.asar` 或 `app.asar.unpacked` 的 `node_modules/<pkg>/package.json` 中立即报错阻断构建；`.github/workflows/build.yml` 移除 `Packaged app starts and renders after install` 的 `continue-on-error: true`。
2. **Windows 平台 `npm run test:agent-desktop` 三处兼容缺陷**
   - `tests/runtime/desktop-ax-runtime-tools.test.ts` 末尾两例误用 `it` 而非 `againstFakeCli`，在 Windows 上直接 `spawn` POSIX shebang 脚本触发 `EFTYPE`；
   - `tests/runtime/agent-desktop-mac-sign.test.ts` 使用 `'MacOS/Ola'` 判断路径后缀，未归一化 Windows 反斜杠；
   - `scripts/agent-desktop-acceptance.mjs` 首行 `#!/usr/bin/env node` 在 Windows CRLF 检出下触发 Vitest 模块转换 `SyntaxError`。
   - **修复**：三处全部修正后，Windows 本机 `npm run test:agent-desktop` **9/9 测试文件（114 项断言通过，13 项平台条件跳过）** 全绿；`.github/workflows/build.yml` 同步移除 `test:agent-desktop` 与 `verify:desktop-ax-gate` 的 `continue-on-error: true`。
3. **Windows 平台 Electron E2E 两处时序竞态**
   - `tests/runtime/pending-session-queue-electron.test.ts` 动态 Skill/SubAgent 轮次改为按包含对应用户提示词且携带 `"tools"` 的主请求匹配，避免被并发辅助文本请求抢占；
   - `tests/runtime/top-level-pages-electron.test.ts` 补充 `Page.bringToFront`、滚动后双帧 `requestAnimationFrame` 合成树同步，并对下拉菜单中的「压缩到此处」直接触发目标菜单项点击，消除菜单展开动画期间坐标偏移误触「复制」的问题。

## 2. Windows x64 1.0.7 安装版全链路实测证据

- **安装包产物**：`dist-fixed-win-x64/ola-1.0.7-setup.exe`
  - SHA-256：`484CB61D33AF847291CA42057EFA1EB2C6DF1112E59E7DE812EDAA8E6DF62B9D`
  - 文件版本：`1.0.7.0`（未签名，沿用 [signing-waiver-2026-09-20.md](signing-waiver-2026-09-20.md)）
- **全新静默安装与产物完整性校验**：
  - 命令：`Start-Process ola-1.0.7-setup.exe -ArgumentList "/S", "/CURRENTUSER", "/D=%TEMP%\ola-win-x64-1.0.7-e2e" -Wait` → 退出码 `0`。
  - `node scripts/verify-runtime-staging.mjs <installRoot> --platform=win32 --arch=x64` → **通过**（含 18 个主进程/运行时外部依赖在 `app.asar` / `app.asar.unpacked` 内逐一核验通过）。
  - `node scripts/verify-legacy-artifacts.mjs <installRoot>` → 检查 `730` 个解包文件与 `5014` 个 `app.asar` 条目，**未发现任何旧 Worker 或 `.NET` 运行时资产**。
- **安装版 9/9 Electron 端到端套件（`OLA_PACKAGED_EXE=<installRoot>\ola.exe`）全部通过**：
  1. `startup`（源码对照基线）：通过，`isolatedRuntimePid: 47504`，23 路由 / 6 功能面 / 账户鉴权 / 翻译流通过，证据见 [electron-startup-2026-11-18.png](electron-startup-2026-11-18.png) 与 [electron-startup-2026-11-18.txt](electron-startup-2026-11-18.txt)。
  2. `session-create`（安装版）：2/2 通过（4.07s）。
  3. `session-delete`（安装版）：1/1 通过（4.27s）。
  4. `settings-save`（安装版）：1/1 通过（38.43s）。
  5. `resources-command`（安装版）：3/3 通过（10.79s）。
  6. `top-level-pages`（安装版）：1/1 通过（48.06s），覆盖工作台一级页面、窄窗任务日历、命令面板、上下文压缩预览与 22 个设置子页。
  7. `pending-queue`（安装版）：1/1 通过（38.98s），覆盖中断队列恢复、运行中心、任务看板及动态 Skill / SubAgent / 项目作用域 Extension。
  8. `packaged-startup`（安装版直接冷启动）：通过，`[TsRuntime] isolated runtime ready` 与主窗口渲染正常，证据见 [electron-packaged-startup-2026-11-18T07-09-31-139Z.png](electron-packaged-startup-2026-11-18T07-09-31-139Z.png) 与 [electron-packaged-startup-2026-11-18T07-09-31-139Z.txt](electron-packaged-startup-2026-11-18T07-09-31-139Z.txt)。
  9. `cron-session-recovery`（安装版跨重启投递）：1/1 通过（3.00s）。
- **安装版打包态 `utilityProcess` 崩溃注入恢复实测通过**：
  - 以 `OLA_PACKAGED_EXE=<installRoot>\ola.exe` 运行 `scripts/verify-electron-runtime-crash.mjs`：子进程 `PID 56308` 在活跃流中途被强杀后，Main 发出 `RUNTIME_DISCONNECTED` 流重同步通知，监管器通过 `app.asar.unpacked/out/runtime/isolated.mjs` 与 Windows Named Pipe ACL 重启子进程 `PID 34660` 完成 `hello` v2 握手，`journal.recover()` 将运行标为 `interrupted`（`RUNTIME_RESTARTED_REVIEW_SIDE_EFFECTS`），主窗口与渲染进程存活。结果记录于 [utilityprocess-crash-win32-x64-packaged-2026-11-18.json](../../../qa/assets/utilityprocess-crash-win32-x64-packaged-2026-11-18.json)。
- **官方 `v1.0.4` → `1.0.7` 原位覆盖升级实测通过**：
  - 使用官方 `v1.0.4` 安装器（`C:\tmp\Ola-win-amd64-1.0.4-setup.exe`，文件版本 `1.0.4.0`，含旧 `Ola.Native.Worker.exe`）静默安装至独立临时目录（未启动旧版以保护当前 Windows 用户目录），随后在同一路径运行修复后的 `ola-1.0.7-setup.exe`：退出码 `0`，文件版本升至 `1.0.7.0`，旧 `resources/native-worker` 目录被彻底清除，`verify-runtime-staging.mjs`、`verify-legacy-artifacts.mjs`（`730` 解包文件 / `5014` ASAR 条目无遗留资产）及升级后冷启动（[electron-packaged-startup-2026-11-18T07-38-43-058Z.png](electron-packaged-startup-2026-11-18T07-38-43-058Z.png)、[electron-packaged-startup-2026-11-18T07-38-43-058Z.txt](electron-packaged-startup-2026-11-18T07-38-43-058Z.txt)）全部通过。测试结束后所有临时安装目录均已清理。

## 3. 验收边界（保持诚实台账状态）

- 已发布的 GitHub Release `v1.0.7`（`2026-11-13`）早于本次 `omggif` 依赖收集与 Windows CI 门禁修复，需在提交本次修复后重新发版（如 `v1.0.8`）以替换线上安装包。
- `P1` / `P10` 中四个可选能力（`CanvasOperation`、`GenerateVideo`、`codegraph_explore`、`Desktop*`）当前仍处于显式隔离提示名单（`TS_RUNTIME_UNMIGRATED_CAPABILITY_TOOLS`），历史回放仍不重放历史工具轮次；`P3` 与 `realSite` 仍待真实 `Ola-admin` 主站完成桌面浏览器 OAuth、个人云模型与吊销全链路取证；`windows-x64` 仍缺独立 Windows 系统账户下运行旧版生成真实业务数据后的连续性验证，其余五个目标平台仍需对应硬件实机安装/升级/启动取证，故上述台账状态继续保持如实记录。
