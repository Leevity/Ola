# 本地 CI 镜像与提交前验证指南

本文说明为什么过去每次版本更新后 CI 才集中暴露问题，以及现在如何通过 `npm run verify:local-ci` 在推送前一次跑完与 GitHub Actions 等价的检查。

## 为什么以前总是推送后才暴露 CI 问题

1. **大量源码契约检查只在 CI 中执行**
   `verify:ci-core` 串联了 75 个 `verify:*` 脚本，它们通过正则或字符串匹配源码中的 `data-testid`、路由名、CSS class、i18n key、文件顺序等契约。`npm run build` / `npm run dev` 不会运行这些脚本，因此 UI 重构后页面能正常启动、`typecheck` 也能通过，但旧断言已经过期，只有在 CI 中才会失败。

2. **`quality` 任务串行执行，失败一次就停**
   `quality` 依次执行 `npm audit → typecheck → typecheck:runtime → verify:ts-migration-ledger → test:runtime → runtime:build → lint:ci → format:check → verify:ci-core`。前一步失败后，后面的问题不会暴露，于是表现为“每次修完一个再推一次，又冒出下一个”。

3. **Windows 换行符干扰本地 lint / format 判断**
   仓库原先在 Windows 上被 `core.autocrlf` 转成 CRLF，而 Biome 使用 LF，导致干净的代码在本地也报大量格式错误，真实 lint 错误（例如未使用变量）容易被噪声掩盖。

4. **本地 `test:runtime` 在 Windows 上有环境噪声**
   部分用例依赖 POSIX 权限位（`0o600`）、符号链接、`/tmp` 路径语义；在 Windows 上会有若干用例因环境差异失败，与代码无关。CI 运行在 Linux 上不受影响，但本地结果容易让人直接忽略测试信号。

5. **Electron 冒烟在特定 shell 环境下会误报**
   当环境继承了 `ELECTRON_RUN_AS_NODE=1` 时，Electron 会以普通 Node 模式启动，`require('electron').app` 为 `undefined`，导致冒烟脚本直接失败。WorkBuddy / 部分终端环境会带上这个变量。

6. **i18n 严格审计只在 CI 执行**
   运行时缺失语言会回退到英文，看起来完全正常；但 `verify:i18n` 要求 `en` 中的每个 key 在全部 16 种语言里都存在，且渲染层所有字面量 `t('...')` 都能解析。大版本新增几百个文案时，本地不跑严格审计就不会发现。

7. **多平台打包与发布只在手动触发时执行**
   推送到 `main` 或创建 PR 只运行 `quality`、`desktop-smoke`、`migration-exit` 三个任务；安装包构建、安装冒烟、GitHub Release 发布只由 `workflow_dispatch` 触发。因此平时 CI 只跑到冒烟并不是失败，而是触发条件不同。

## 已落地的两项改进

### 1. 统一 LF 行尾：`.gitattributes`

- 所有文本文件设置 `* text=auto eol=lf`，图片、字体、压缩包、安装包、原生模块等标记为 `binary`。
- Windows 上重新检出或刷新工作区后，本地 `format:check`、`lint:ci` 的结果与 Linux CI 一致。
- 如果本机工作区仍有 CRLF，先检查 `git config core.autocrlf`（应为 `false` 或未设置），再重新检出文件：
  ```bash
  git config core.autocrlf false
  git rm --cached -r . >/dev/null   # 仅在确认无未提交改动时使用
  # 更安全的方式：直接删除工作区文件后重新 checkout，或重新 clone
  git checkout -- .
  ```

### 2. 本地聚合门禁：`npm run verify:local-ci`

实现文件为 `scripts/verify-local-ci.mjs`，模拟 GitHub Actions 的 `quality` + `migration-exit` + `desktop-smoke` 全链路。

- 与 CI 一样逐项执行检查，但**某个步骤失败后仍会继续执行后续步骤**，结束时汇总全部失败项，一次运行就能看到所有过期契约。
- `verify:ci-core` 的 74 个独立契约脚本（去重已跑过的 `typecheck:runtime`）默认使用受控并发池并行执行，大幅缩短总耗时。
- 内置 `migration-exit` 反向门禁校验（与 `.github/workflows/build.yml` 一致，验证 `verify:ts-migration-exit` 按预期失败且 `otherFailures === 0`）。
- 自动移除子进程环境中的 `ELECTRON_RUN_AS_NODE`，避免 Electron 冒烟误报。
- 冒烟截图 / 日志改写到系统临时目录（通过 `OLA_E2E_EVIDENCE_DIR`），**通过时自动清理，失败时保留并输出路径**，绝不改脏工作区。
- Linux 无 `DISPLAY` 且存在 `xvfb-run` 时，自动用 `xvfb-run` 启动 Electron 冒烟。
- 失败步骤会打印末尾 160 行输出，并保存完整日志到系统临时目录 `ola-local-ci-logs/`。
- 当前 `verify:ci-core` 脚本列表会从 `package.json` 动态读取，新增 `verify:*` 后无需修改脚本。

### 3. 推送前自动拦截：`.githooks/pre-push`

仓库提供托管的 `pre-push` 钩子，防止忘记运行门禁直接推送到远端：

```bash
npm run hooks:install   # 一次性启用 git config core.hooksPath .githooks
```

- 默认在 `git push` 前自动运行 `npm run verify:local-ci -- --fast`（不弹 Electron 窗口）。
- 如需在 push 前强制跑含桌面冒烟的全量检查，可执行 `OLA_PRE_PUSH_FULL=1 git push`。
- 紧急情况如需跳过，可执行 `OLA_SKIP_PRE_PUSH=1 git push`（或 `git push --no-verify`）。

#### 用法

```bash
npm run verify:local-ci        # 全量：quality + verify:ci-core + migration-exit + desktop-smoke
npm run verify:local-ci:fast   # 快速：跳过 npm audit 和 Electron 冒烟，适合日常迭代
```

可用参数：

| 参数 | 说明 |
| --- | --- |
| `--fast` | 快速模式：跳过 `npm audit` 与 `desktop-smoke` |
| `--skip-smoke` | 仅跳过 `desktop-smoke`（保留 `npm audit`） |
| `--skip-audit` | 跳过 `npm audit`（离线或 npm registry 不可用时） |
| `--skip-runtime-tests` | 跳过 `test:runtime` |
| `--with-runtime-tests` | 强制在 Windows 上运行 `test:runtime` |
| `--with-agent-desktop` | 额外运行发布阶段的 `verify:agent-desktop` / `test:agent-desktop` / `verify:desktop-ax-gate` |
| `--concurrency <N>` | 指定 `verify:ci-core` 并行度（默认按 CPU 核数自动计算；`--verbose` / `--bail` 时自动降为 1） |
| `--verbose` | 实时输出所有子步骤日志（默认只打印失败步骤尾部） |
| `--bail` | 遇到第一个失败步骤立即停止 |
| `--help` / `-h` | 查看帮助 |

默认行为说明：

- 在 **Windows** 上默认跳过 `test:runtime`（该测试集在 Linux CI 上会完整执行），其余步骤照常运行。
- 在 **macOS / Linux** 上默认运行 `test:runtime`。
- 全部通过时退出码为 `0`，任一失败退出码非 `0`。

#### 覆盖范围

**`quality` 任务：**

1. `npm audit --omit=dev --audit-level=high`（`--fast` / `--skip-audit` 时跳过）
2. `npm run typecheck`
3. `npm run typecheck:runtime`
4. `npm run verify:ts-migration-ledger`
5. `npm run test:runtime`（Windows 默认跳过）
6. `npm run runtime:build`
7. `npm run lint:ci`
8. `npm run format:check`
9. `package.json` 中 `verify:ci-core` 的全部独立 `verify:*` 契约脚本（并发执行，自动去重已跑过的 `typecheck:runtime`）

**`migration-exit` 任务：**

1. `npm run verify:ts-migration-exit` 反向门禁校验（校验非零退出、`openEntries > 0` 且 `otherFailures === 0`）

**`desktop-smoke` 任务（`--fast` / `--skip-smoke` 时跳过）：**

1. `npm run build`
2. `npm run verify:legacy-artifacts`
3. `npm run verify:renderer-bundle`
4. `npm run verify:electron-startup`（真实 Electron 启动冒烟）
5. `npm run verify:session-delete-electron`（真实 Electron 会话删除冒烟）

**可选 `agent-desktop` 任务（传 `--with-agent-desktop` 时运行）：**

1. `npm run verify:agent-desktop`
2. `npm run test:agent-desktop`
3. `npm run verify:desktop-ax-gate`

#### 不包含的内容

- 多平台安装包构建与发布（`.github/workflows/build.yml` 的 `prepare` / `compile` / `build` / `build-macos` / `publish-release` 等任务）。它们只在 `workflow_dispatch` 时运行，需要 GitHub 上的签名 / 发布凭据环境。
- 需要桌面图形环境的完整手动回归（`npm run dev`）。

## 推荐的提交流程

### 日常功能 / 修复

```bash
# 1. 修改代码与对应检查脚本
npm run verify:local-ci
# 2. 全部通过（或只跳过已确认无关的测试）后再提交
git add -A
git commit -m "feat(scope): ..."
git push origin main
```

### 版本发布

1. 更新 `package.json`、`package-lock.json` 版本号；
2. 编写 `docs/releases/<version>.md` 并更新 `CHANGELOG.md`；
3. 提交并推送到 `main`，等待该次推送的常规检查通过：
   ```bash
   gh run watch <run-id> --exit-status
   ```
4. 手动触发打包发布（示例）：
   ```bash
   gh workflow run build.yml --ref main \
     -f version=1.1.1 -f publish=true -f prerelease=false -f unsigned_build=true
   ```
   - `unsigned_build=true`：无签名构建（macOS 不公证，Windows 不签名），适用于仓库未配置 Windows 签名凭据时；
   - 仓库配置好全部签名凭据后可设为 `false`；
   - 触发后可用 `gh run list --workflow build.yml --event workflow_dispatch --limit 1` 与 `gh run watch` 查看进度。

### 涉及 UI / 路由 / 文案重构时

除了运行 `verify:local-ci`，建议在改动时同步检查：

- `data-testid`、按钮文案、菜单名称是否被 `tools/verify-*.ts`、`scripts/verify-*.mjs` 引用；
- 新增或删除路由、导航入口是否影响 `verify:workbench-registry` / `verify:product-experience`；
- 新增 i18n key 是否补齐全部 16 种语言（至少保证 `verify:i18n` 通过）；
- 渲染层调用新增 IPC 通道时，是否同时加入 `src/renderer/src/lib/ipc/messagepack-channel-routing.ts`（如果主进程用 `registerMessagePackHandler` 注册）。

## 常见失败排查

| 现象 | 处理方式 |
| --- | --- |
| 某个 `verify:*` 失败 | 查看输出尾部或完整日志路径，单独执行 `npm run verify:<name>` 复现；更新脚本断言或修复实现 |
| `lint:ci` / `format:check` 报大量行尾或格式差异 | 检查 `git config core.autocrlf` 应为 `false`，确认工作区文件是 LF |
| Electron 冒烟报 `Cannot read properties of undefined` / `app` 相关错误 | 确认通过 `verify:local-ci` 运行（会自动移除 `ELECTRON_RUN_AS_NODE`），或手动 `env -u ELECTRON_RUN_AS_NODE ...` |
| `verify:i18n` 报 `unresolvedKeys` / missing locales | 补全 `src/renderer/src/locales/<lang>/<namespace>.json`，所有语言保持一致的 key |
| Windows 上 `test:runtime` 失败 | 默认会被跳过；如强制运行（`--with-runtime-tests`）出现权限位 / symlink 相关失败，以 Linux CI 结果为准 |
| `npm audit` 无网络失败 | 使用 `npm run verify:local-ci -- --skip-audit` |
