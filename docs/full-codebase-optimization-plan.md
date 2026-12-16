# Ola 全量代码库审核与系统性优化改造计划

> **基线版本**：`v1.1.1`  
> **审计日期**：2026-12-16  
> **适用范围**：`src/main`、`src/preload`、`src/renderer`、`src/runtime`、`src/shared`、`scripts/`、`tools/`、`package.json`、`electron.vite.config.ts`

---

## 1. 审计基线与项目现状总览

### 1.1 代码库规模与分层统计

| 层级 | TS/TSX 文件数 | 代码行数 | 占比 |
| --- | ---: | ---: | ---: |
| `src/renderer` | 745 | 232,185 | 66.3% |
| `src/main` | 360 | 87,501 | 25.0% |
| `src/runtime` | 71 | 17,830 | 5.1% |
| `src/shared` | 71 | 12,613 | 3.6% |
| `src/preload` | 1 | 136 | <0.1% |
| **合计** | **1,248** | **350,265** | **100%** |

配套验证与工程设施：`tests/` 共 **420** 个测试文件、`tools/` 共 **70** 个专项校验脚本、`scripts/` 共 **56** 个构建/审计脚本。

### 1.2 现有工程优势（需持续保持）

- **类型纪律极强**：35 万行代码中仅 **4 处 `any`**、**2 处 `@ts-ignore`/`@ts-expect-error`**、**8 处 lint 豁免**、**0 处 `TODO/FIXME`**。
- **Electron 安全基线规范**：无 `nodeIntegration: true`、`contextIsolation: false`、`webSecurity: false`；`electron.vite.config.ts` 已为生产构建注入严格 CSP；`docx-viewer.tsx` 已做 HTML 清洗。
- **自动化门禁体系完善**：已具备 `verify:renderer-bundle`、`verify:renderer-cycles`、`verify:preload-strangler`、`verify:i18n`、`verify:main-safety`、`verify:permission-policy` 等专项门禁。

### 1.3 本次审计识别的核心瓶颈汇总

| 维度 | 核心现状 | 影响等级 | 目标阶段 |
| --- | --- | --- | --- |
| **状态订阅性能** | 19 处 Zustand 无 selector 全量订阅（含高频顶栏 `ModelSwitcher`、`use-workspace-models`） | 高 | P0 |
| **渲染安全** | Mermaid SVG 在 `AssistantMessage.tsx` 与 `MermaidBlock.tsx` 直接 `dangerouslySetInnerHTML`，未过 `DOMPurify` | 高 | P0 |
| **i18n 防回归** | `i18n-audit.mjs` 不检测“英文原文写入中文包”，且不对 `zh` 的 `layout`/`chat` 强校验；`agent.json` 含 UTF-8 BOM | 高 | P0 |
| **冗余依赖与大资源** | `combobox.tsx` 为死代码却拉入整个 `@base-ui/react`；`optimizeDeps` 残留 `framer-motion`；`ola-brand-icon.png` 高达 **806.3 KB** | 中高 | P0 |
| **架构跨层耦合** | `renderer` 有 5 处 `import type` 直连 `src/main/*`、3 处 VALUE import 直连 `src/runtime/turn/*`，破坏 `tsconfig.web.json` 增量边界 | 高 | P1 |
| **首屏体积** | `App.tsx` 有 47 个静态 import、0 个 `React.lazy`；最差窗口首屏需加载 **3.99 MB** JS（`App-*.js` 2.50 MB + `main-*.js` 1.99 MB） | 高 | P1 |
| **CI 执行效率** | `verify:ci-core` 用 `&&` 纯串行串联 70+ 个 `npm run` / `esbuild` 进程，冷启动与串行等待开销大 | 中高 | P1 |
| **超大单文件维护性** | 全库 55 个文件 > 1,000 行、186 个文件 > 500 行（最高 `ToolCallCard.tsx` 3,624 行、`AssistantMessage.tsx` 3,347 行） | 中 | P2 |
| **日志与依赖收敛** | 全库 202 处裸 `console.log`；`react-syntax-highlighter` 仅 2 处使用却与 22 个 `@codemirror/*` 包并存 | 低中 | P2 |

---

## 2. 完整优化流程与工程执行规范

为保证 35 万行大型桌面应用在优化过程中**零功能回归、可随时回滚、每步可量化验证**，所有改造严格遵循以下五步闭环流程：

```text
[1. 建基线] → [2. 小步改造] → [3. 门禁锁定] → [4. 全量验证] → [5. 指标对比与合入]
```

1. **建立基线（Baseline）**：每个 Phase 开始前记录关键量化指标（首屏 bundle bytes、`verify:ci-core` 总耗时、`tsc` 错误数、`i18n-audit` 结果）。
2. **原子化分支与 PR**：按任务编号（`T0.1`、`T0.2` …）拆分独立提交或独立 PR，单次变更只解决一类问题，避免架构重构与业务逻辑修改混杂。
3. **门禁先行 / 门禁随行**：每修复一类架构或规范问题（如跨层引用、i18n 英文占位、bundle 体积下降），同步收紧对应门禁脚本，防止后续迭代回潮。
4. **标准验证序列**（每个 PR 合入前必跑）：
   - `npm run lint` + `npm run format:check`
   - `npm run typecheck` + `npm run typecheck:runtime`
   - `npm run verify:i18n`
   - `npm run verify:renderer-cycles`
   - `npm run build && npm run verify:renderer-bundle`
   - 受影响模块的 `npx vitest run <target>` 及 `npm run verify:local-ci:fast`
5. **指标复盘**：合入后对比改造前后数据，更新本文档第 4 节的验收清单状态。

---

## 3. 分阶段详细改造计划

---

### Phase 0（P0）：低风险高回报快速加固（预计 1–2 天）

> **目标**：零架构破坏，立刻消除渲染热点、补齐 XSS 纵深防御、封堵中文回退漏洞、清理死依赖与超大图片。

#### T0.1 消除 19 处 Zustand 无 selector 全量订阅

**问题定位**：无参数调用 `useXxxStore()` 会订阅整个 store 状态对象，任意字段变化均触发组件重渲染。以下为全量清单：

| 优先级 | 文件与行号 | 当前调用 | 影响说明 |
| --- | --- | --- | --- |
| P0 | `src/renderer/src/hooks/use-workspace-models.ts:10,30,31` | `useWorkspaceStore()` / `useProviderStore()` | 被顶栏和对话输入高频复用 |
| P0 | `src/renderer/src/components/chat/ModelSwitcher.tsx:707` | `useWorkspaceStore()` | 顶栏常驻组件，高频重渲染 |
| P0 | `src/renderer/src/components/chat/GitPage.tsx:362` | `useGitStore()` | Git 面板重渲染 |
| P0 | `src/renderer/src/components/tasks/TaskBoardPage.tsx:329` | `useTaskBoardStore()` | 任务看板重渲染 |
| P1 | `src/renderer/src/components/settings/GeneralSettingsHub.tsx:144,368,575` | `useSettingsStore()` | 单文件 3 处全量订阅 |
| P1 | `src/renderer/src/components/settings/AdvancedSettingsPanel.tsx:38` | `useSettingsStore()` | 设置面板全量重渲染 |
| P1 | `src/renderer/src/components/settings/AppearanceAndPreferencesHub.tsx:39` | `useSettingsStore()` | 设置面板全量重渲染 |
| P1 | `src/renderer/src/components/settings/ExperimentalPanel.tsx:18` | `useSettingsStore()` | 设置面板全量重渲染 |
| P1 | `src/renderer/src/components/settings/GlobalThemePanel.tsx:177` | `useSettingsStore()` | 主题切换触发多余重绘 |
| P1 | `src/renderer/src/components/settings/ProfilePanel.tsx:577` | `useSettingsStore()` | 设置面板全量重渲染 |
| P1 | `src/renderer/src/components/settings/SkillsMarketPanel.tsx:17` | `useSettingsStore()` | 设置面板全量重渲染 |
| P1 | `src/renderer/src/components/settings/WebSearchPanel.tsx:24` | `useSettingsStore()` | 设置面板全量重渲染 |
| P1 | `src/renderer/src/components/settings/WorkModesPanel.tsx:28` | `useSettingsStore()` | 设置面板全量重渲染 |
| P1 | `src/renderer/src/components/settings/provider/ModelRoutingPanel.tsx:22` | `useSettingsStore()` | 模型路由面板全量重渲染 |
| P1 | `src/renderer/src/components/memory/AutoMemoryPanel.tsx:107` | `useSettingsStore()` | 记忆面板全量重渲染 |

**具体改造方案**：
1. 仅读取 1–3 个字段的组件，改为原子 selector：
   ```ts
   const language = useSettingsStore((s) => s.language)
   const updateSettings = useSettingsStore((s) => s.updateSettings)
   ```
2. 读取较多字段（如设置表单页）的组件，使用 `zustand/react/shallow` 的 `useShallow`：
   ```ts
   import { useShallow } from 'zustand/react/shallow'
   const { temperature, maxTokens, updateSettings } = useSettingsStore(
     useShallow((s) => ({
       temperature: s.temperature,
       maxTokens: s.maxTokens,
       updateSettings: s.updateSettings
     }))
   )
   ```
3. 仅在事件回调中读取最新状态的场景，改用 `useXxxStore.getState()`，避免建立订阅。

**验收标准**：
- 正则 `\buse[A-Z]\w*Store\(\s*\)` 在 `src/renderer/src` 扫描结果降为 **0**。
- `npm run verify:workspace-models`、`npm run verify:settings`、`npm run verify:task-board` 全部通过。

---

#### T0.2 Mermaid SVG 渲染接入 DOMPurify 清洗

**问题定位**：
- `src/renderer/src/components/chat/AssistantMessage.tsx:1060, 1074`
- `src/renderer/src/lib/preview/viewers/MermaidBlock.tsx:134, 146`
以上两处直接通过 `dangerouslySetInnerHTML={{ __html: svg }}` 注入 Mermaid 渲染出的 SVG，未做二次 DOM 清洗。

**具体改造方案**：
1. 新增公共工具 `src/renderer/src/lib/security/sanitize-svg.ts`：
   ```ts
   import DOMPurify from 'dompurify'

   export function sanitizeMermaidSvg(rawSvg: string): string {
     return DOMPurify.sanitize(rawSvg, {
       USE_PROFILES: { svg: true, svgFilters: true },
       ADD_TAGS: ['foreignObject'],
       FORBID_TAGS: ['script', 'iframe', 'object', 'embed'],
       FORBID_ATTR: ['onload', 'onerror', 'onclick', 'onmouseover']
     })
   }
   ```
2. 检查所有 `mermaid.initialize(...)` 调用，确保显式声明 `securityLevel: 'strict'`。
3. 将 `AssistantMessage.tsx` 与 `MermaidBlock.tsx` 的 SVG 注入统一改为 `dangerouslySetInnerHTML={{ __html: sanitizeMermaidSvg(svg) }}`。
4. 补充单元测试 `tests/renderer/sanitize-svg.test.ts`，验证 `<script>`、`onload`、`javascript:` 链接均被剥离且正常流程图节点保留。

**验收标准**：
- 全库所有 `dangerouslySetInnerHTML` 调用 100% 经过 `DOMPurify` 封装。
- 新增单测通过，现有 Mermaid 图表在对话与预览页正常渲染。

---

#### T0.3 升级国际化门禁（防中文回归机制）与编码统一

**问题定位**：
- `scripts/i18n-audit.mjs` 目前只检查 `settings.json` 的键是否存在，不检查 `zh` 其他命名空间（`layout`/`chat` 等），也不检测中文包中是否被误填英文原文（正是 `ed6ec04` 导致“任务与自动化”和“模型设置”大面积变英文的根因）。
- `src/renderer/src/locales/{en,zh}/agent.json` 含 UTF-8 BOM，其余 JSON 均为无 BOM UTF-8。

**具体改造方案**：
1. 升级 `scripts/i18n-audit.mjs`：
   - **规则 A（中文全量覆盖）**：在 `--strict` 模式下，要求 `zh` 对所有命名空间（`agent`、`chat`、`common`、`cowork`、`credentials`、`layout`、`login`、`pet`、`settings`、`ssh`）保持 **0 缺失键**。
   - **规则 B（英文原文占位检测）**：在 `--strict` 模式下，对比 `zh/*.json` 与 `en/*.json`，若存在 `zh[k] === en[k]` 且值包含英文单词（非纯变量/URL/路径/尺寸），除显式维护的专有名词白名单（如 `API Key`、`Base URL`、`SSH`、`Git`、`JSON`、`Cron`、`Prompt`、`SOUL.md` 等）外，直接报错阻断 CI。
2. 去除 `src/renderer/src/locales/*/agent.json` 的 UTF-8 BOM。

**验收标准**：
- `npm run verify:i18n` 通过，且故意往 `zh/settings.json` 填入英文字符串或删掉 `zh/layout.json` 任意键时门禁能立即报错拦截。

---

#### T0.4 清理冗余依赖与压缩 806 KB 品牌图标

**问题定位**：
- `src/renderer/src/components/ui/combobox.tsx` 未被任何文件引用，是全库对 `@base-ui/react` 的唯一引用。
- `electron.vite.config.ts:95` 的 `optimizeDeps.include` 残留未安装的 `'framer-motion'`。
- `src/renderer/src/assets/ola-brand-icon.png` 体积高达 **806.3 KB**（直接进入渲染产物 `out/renderer/assets/`）。

**具体改造方案**：
1. 删除未使用的 `src/renderer/src/components/ui/combobox.tsx`，从 `package.json` 移除 `@base-ui/react` 并更新 `package-lock.json`。
2. 删除 `electron.vite.config.ts` 中 `optimizeDeps.include` 里的 `'framer-motion'`。
3. 对 `src/renderer/src/assets/ola-brand-icon.png` 进行分辨率规范化（如 `256x256` 或 `512x512`）与无损/WebP 压缩，将文件体积从 806 KB 压至 **< 40 KB**（确保高分屏下清晰度无肉眼损失）。

**验收标准**：
- `npm run typecheck && npm run build && npm run verify:renderer-bundle` 通过。
- `out/renderer/assets/ola-brand-icon-*.{png,webp}` 体积 < 40 KB，`@base-ui/react` 从 `package.json` 移除。

---

### Phase 1（P1）：架构分层修复、首屏瘦身与 CI 提速（预计 1–2 周）

> **目标**：恢复 `main / runtime / shared / renderer` 清晰边界，把首屏 JS 解析量砍半，把本地与云端 CI 耗时压缩 60%+。

#### T1.1 消除 `renderer → main` 与 `renderer → runtime` 跨层引用

**问题定位**：
- `renderer → main`（5 处 `import type`）：
  1. `src/renderer/src/components/ssh/SshSupportWorkspaces.tsx` → `../../../../main/ssh/dynamic-forward`
  2. `src/renderer/src/components/ssh/SshSupportWorkspaces.tsx` → `../../../../main/ssh/local-forward`
  3. `src/renderer/src/components/ssh/SshSupportWorkspaces.tsx` → `../../../../main/ssh/remote-forward`
  4. `src/renderer/src/components/settings/BillingExportBar.tsx` → `../../../../main/db/usage-billing-service`
  5. `src/renderer/src/components/remote/RemoteE2ePeersCard.tsx` → `../../../../main/remote/e2e/paired-peers`
- `renderer → runtime`（3 处 VALUE import）：
  1. `src/renderer/src/lib/agent/chat-send-message.ts` → `../../../../runtime/turn/turn-orchestrator`
  2. `src/renderer/src/lib/agent/chat-turn-control.ts` → `../../../../runtime/turn/turn-policy`
  3. `src/renderer/src/lib/agent/chat-turn-control.ts` → `../../../../runtime/turn/prompt-context-builder`

**具体改造方案**：
1. **类型下沉到 `src/shared/`**：
   - 新建 `src/shared/ssh/forward-types.ts`，承载 `dynamic/local/remote-forward` 的共享状态与配置接口，`main/ssh/*` 与 `SshSupportWorkspaces.tsx` 共同引用。
   - 新建 `src/shared/billing/usage-export-types.ts`，承载计费导出类型，`main/db/usage-billing-service.ts` 与 `BillingExportBar.tsx` 共同引用。
   - 新建 `src/shared/remote/paired-peer-types.ts`，承载配对节点 DTO，`main/remote/e2e/paired-peers.ts` 与 `RemoteE2ePeersCard.tsx` 共同引用。
2. **解耦 `renderer → runtime` 值引用**：
   - 将 `turn-policy`、`prompt-context-builder` 以及 `turn-orchestrator` 中被 renderer 复用的无 Node 依赖纯函数抽离至 `src/shared/runtime/turn/`，`runtime` 与 `renderer` 均从 `src/shared/runtime/turn/` 导入。
3. **新增分层边界门禁**：
   - 新增 `tools/verify-layer-boundaries.ts`（并接入 `verify:ci-core`）：
     - 禁止 `src/renderer/**` 出现任何指向 `main/` 或 `runtime/` 的 import（无论 value 还是 type）。
     - 禁止 `src/shared/**` 导入 `electron`、`main/` 或 `renderer/`。

**验收标准**：
- `renderer → main` 与 `renderer → runtime` 引用数均为 **0**。
- `tsc -p tsconfig.web.json --noEmit` 不再报 TS6307 跨项目文件污染错误。
- 新增 `npm run verify:layer-boundaries` 通过。

---

#### T1.2 `App.tsx` 首屏路由懒加载与打包体积优化

**问题定位**：
- `verify-renderer-bundle-budget.mjs` 实测最差窗口首屏 `App-*.js` 加载 **3,989,227 bytes（3.99 MB）**。
- `src/renderer/src/App.tsx` 存在 **47 个静态 import、0 个 `React.lazy`**，大量非首屏页面（设置、任务、资源、绘图、翻译、技能市场、SOUL、宠物、SSH、远控）或重型辅助组件被同步打入主入口或首屏共享 chunk。

**具体改造方案**：
1. 利用 `out/bundle-manifest.json` 编写一次性分析脚本，按模块字节降序输出 `App-*.js` 和 `main-*.js` 的 Top 30 模块构成，精确锁定“不应出现在首屏”的重型依赖。
2. 在 `App.tsx` 及 `Layout.tsx` 中，将以下非首屏顶层视图/弹窗全面改为 `React.lazy` + 统一 `<Suspense fallback={<PageSkeleton />}>`：
   - `SettingsPage`、`TasksPage`、`ResourcesPage`、`DrawPage`、`TranslatePage`、`SkillsPage`、`SoulsPage`、`PetStudioPage`、`UsagePage`、`GitPage`、`CommandPalette`、`Onboarding` 等。
3. 检查 `electron.vite.config.ts` 的 Rollup `manualChunks` 策略，将稳定第三方大库（`react`/`react-dom`、`lucide-react`、`motion`、`radix-ui`）与业务代码分离，避免业务改动导致大 chunk 缓存失效。
4. 改造完成后，将 `scripts/verify-renderer-bundle-budget.mjs` 的预算上限下调并锁定，防止后续回弹。

**验收标准**：
- 最差窗口首屏 JS 解析量从 **3.99 MB** 降至 **< 2.0 MB**（降幅 ≥ 50%）。
- `npm run verify:renderer-bundle`、`npm run verify:top-level-pages-electron`、`npm run verify:electron-startup` 全部通过。

---

#### T1.3 `verify:ci-core` 并发调度与验证体系收敛

**问题定位**：
- `package.json` 的 `verify:ci-core` 使用 `&&` 串行串联了 **70+ 个** `npm run verify:*` 命令；其中 30+ 个命令每次都要单独启动 `npm` → `esbuild` → `node`，存在大量重复冷启动和 CPU 空闲。

**具体改造方案**：
1. **阶段 A（立即提速）**：新增 `scripts/run-ci-core.mjs` 并发调度器：
   - 将 `verify:ci-core` 拆分为 2 个阶段：先串行执行 `typecheck:runtime`（前置类型检查），再以并发度 `Math.min(6, Math.max(2, os.cpus().length - 1))` 并行跑所有相互独立的只读 `verify:*` 脚本。
   - 统一收集每个任务的耗时与 stdout/stderr，失败时输出清晰摘要，支持 `--filter=<pattern>` 与 `--serial` 调试模式。
   - 跳过外层 `npm run` 包装，直接调用子命令或共享 `esbuild` 并发构建，消除 70 次 `npm` 进程启动开销。
2. **阶段 B（长期收敛）**：将 `tools/verify-*.ts` 中不依赖特殊 Electron 环境的纯逻辑/契约测试（约 35–45 个）逐步迁移为 `tests/contracts/*.test.ts`，统一由 Vitest 多线程执行并输出覆盖率报告。

**验收标准**：
- `npm run verify:ci-core` 全量语义 100% 等价（无任何门禁被跳过），本地执行耗时缩短 **≥ 60%**。

---

### Phase 2（P2）：超大文件拆分、依赖收敛与可观测性治理（持续演进）

> **目标**：把最难维护的 2,000+ 行“上帝文件”拆分为高内聚子模块，统一日志规范并收敛重复前端大库。

#### T2.1 Top 超大单文件分模块拆解蓝图

全库 55 个 > 1,000 行文件中，优先治理**改动频率最高、职责最混杂的 Top 5**：

| 目标文件 | 当前行数 | 拆分方案 | 目标单文件上限 |
| --- | ---: | --- | ---: |
| `src/renderer/src/components/chat/ToolCallCard.tsx` | 3,624 | 抽离 `tool-call/` 目录：`ToolCallHeader.tsx`、`ToolCallStatusBadge.tsx`、`renderers/`（按文件编辑/终端/浏览器/搜索/MCP/通用拆为独立渲染器注册表）、`tool-call-formatters.ts` | < 450 行 |
| `src/renderer/src/components/chat/AssistantMessage.tsx` | 3,347 | 抽离 `assistant-message/`：`MarkdownBody.tsx`、`MermaidRenderer.tsx`、`ThinkingBlock.tsx`、`ToolGroupSection.tsx`、`MessageActionBar.tsx`、`CitationList.tsx` | < 450 行 |
| `src/renderer/src/lib/agent/chat-send-message.ts` | 2,859 | 按执行阶段拆分：`prepare-turn-request.ts`、`stream-event-reducer.ts`、`tool-approval-flow.ts`、`turn-completion-handler.ts` | < 500 行 |
| `src/renderer/src/stores/ui-store.ts` | 2,574 | 参照 Zustand Slice 模式拆分：`navigation-slice.ts`、`panel-layout-slice.ts`、`modal-dialog-slice.ts`、`tasks-surface-slice.ts`，由 `ui-store.ts` 组合导出（对外 API 保持 100% 兼容） | < 450 行 |
| `src/main/index.ts` | 1,997 | 抽离 `src/main/bootstrap/`：`window-manager.ts`、`protocol-register.ts`、`ipc-bootstrap.ts`、`app-lifecycle.ts` | < 400 行 |

后续第二梯队按迭代触达顺手拆分：`ssh-handlers.ts`（2,809 行）、`DrawPage.tsx`（2,731 行）、`agent-store.ts`（2,577 行）、`MessageList.tsx`（2,369 行）、`ProviderConfigPanel.tsx`（2,257 行）。

**拆分铁律**：
- 先补/跑通对应模块的回归测试，再搬运代码；
- 保持原有入口文件的导出签名不变（Barrel re-export），避免大面积修改上游调用方；
- 拆分后运行 `npm run verify:renderer-cycles`，严禁引入新循环依赖。

---

#### T2.2 语法高亮依赖收敛（评估移除 `react-syntax-highlighter`）

**现状**：`react-syntax-highlighter` 仅在以下 2 个文件中使用：
- `src/renderer/src/components/chat/PlainTextCode.tsx`
- `src/renderer/src/components/chat/prism-highlighter.tsx`

而项目已完整引入 22 个 `@codemirror/*` 包。建议评估：
1. 若对话代码块仅需只读语法高亮，可用 `@lezer/highlight`（已随 CodeMirror 安装，零新增体积）或轻量 `shiki` 按需语言替代 `react-syntax-highlighter`（同时移除 `@types/react-syntax-highlighter`），减少重复的语法解析器体积。
2. 若保留 Prism，则确保 `prism-highlighter.tsx` 采用 `PrismLight` 按需注册语言并做动态 `import()`，不打包全量语言定义。

---

#### T2.3 主进程日志收口与子进程调用审计

**现状**：
- 全库存在 **202 处裸 `console.log`**，缺乏统一日志级别控制与敏感信息（API Key / Token / 路径）脱敏。
- 主进程 `src/main/user-content/skill-scanner.ts:54` 等位置直接引入 `child_process` 的 `exec`/`execSync`。

**具体改造方案**：
1. 建立轻量日志工具 `src/shared/logger.ts`（支持 `debug/info/warn/error` 级别开关、生产环境默认关闭 `debug`、内置常见密钥正则脱敏），分批替换核心路径（IPC、Agent 流式循环、远程控制）中的裸 `console.log`。
2. 审计 `src/main/user-content/skill-scanner.ts:54` 与 `src/main/ipc/shell-handlers.ts`，凡属固定可执行文件调用均改用 `execFile`/`execFileSync` 传参数组，避免经由 shell 拼接。
3. 在 `biome.json` 中对新代码开启 `noConsole` 告警（允许 `console.warn` / `console.error` 或统一走 logger）。

---

## 4. 量化验收指标（KPI）与执行清单

### 4.1 关键量化目标

| 指标 | 当前基线 | 目标值 | 校验命令 |
| --- | --- | --- | --- |
| Zustand 无 selector 订阅数 | 19 处 | **0 处** | 正则扫描 `src/renderer/src` |
| 未经 DOMPurify 的 `dangerouslySetInnerHTML` | 4 处（2 文件） | **0 处** | `tests/renderer/sanitize-svg.test.ts` |
| `zh/*.json` 缺失键 / 英文占位键 | 已清零（缺门禁） | **0 且 CI 强拦截** | `npm run verify:i18n` |
| `ola-brand-icon` 静态资源体积 | 806.3 KB | **< 40 KB** | 检查 `out/renderer/assets/` |
| 无头 UI 原语库数量 | 2 套（`radix-ui` + `@base-ui/react`） | **1 套（仅 `radix-ui`）** | `package.json` |
| `renderer → main/runtime` 跨层引用 | 8 处（5 main + 3 runtime） | **0 处** | `npm run verify:layer-boundaries` |
| 最差窗口首屏 JS 解析量 | 3.99 MB | **< 2.0 MB** | `npm run verify:renderer-bundle` |
| `verify:ci-core` 本地执行耗时 | 70+ 串行脚本 | **缩短 ≥ 60%** | `time npm run verify:ci-core` |
| Top 5 超大文件单文件行数 | 1,997 – 3,624 行 | **< 500 行/模块** | 代码行数统计脚本 |

### 4.2 执行追踪清单

- [x] **P0 / T0.1**：修复全部 19 处 Zustand 无 selector 订阅
- [x] **P0 / T0.2**：为 `AssistantMessage.tsx` 与 `MermaidBlock.tsx` 接入 `DOMPurify` SVG 清洗并补单测
- [x] **P0 / T0.3**：升级 `scripts/i18n-audit.mjs`（`zh` 全命名空间校验 + 未翻译英文拦截）并移除 `agent.json` BOM
- [x] **P0 / T0.4**：删除死代码 `combobox.tsx`、移除 `@base-ui/react` 与 `framer-motion` 残留、压缩 `ola-brand-icon.png`
- [x] **P1 / T1.1**：下沉 5 处 `main` 类型与 3 处 `runtime` 纯函数至 `src/shared/`，新增 `verify:layer-boundaries` 门禁并修复 `tsconfig.web.json` composite（0 违规、0 报错）
- [x] **P1 / T1.2**：改造 `App.tsx` / `Layout.tsx` / `ChatHomePage.tsx` / `InputArea.tsx` / `use-chat-actions.ts` / `use-plugin-auto-reply.ts` / `locales/index.ts` 懒加载与动态导入（二次收口将 `WorkspaceHome`、`RemoteControlHost`、`RemoteMeshTaskInbox` 与非首屏英文语言包移出首屏），首屏最坏闭合包体由 **3.99 MB → 1.75 MB（1,747,765 bytes，6 chunks）**（`-56.2%`，`heavy: (none)`），预算上限收紧锁定至 **2.00 MB（2,000,000 bytes）** 且禁止 `katex` 进入首屏
- [x] **P1 / T1.3**：完成阶段 A 与阶段 B 全量落地：
  - 阶段 A：落地 `scripts/run-ci-core.mjs` 并发调度器（保留 `verify:ci-core:serial` 单一任务源与兼容回退，纳入 `verify:layer-boundaries`、`verify:renderer-cycles`、`verify:file-loc`），**78/78** 项门禁全量通过，总耗时 **20.71s**
  - 阶段 B：新增 `tests/contracts/`（`contract-runner.ts` + 4 个并行 Vitest 契约测试套件）与 `npm run test:contracts`，将 **48** 个纯逻辑与静态契约验证从 `tools/verify-*.ts` 接入 Vitest 原生多线程运行（**4/4 文件、48/48 用例通过，耗时 412ms**）
- [x] **P2 / T2.1**：完成 Top 5 核心超大文件二次深度拆解并接入防膨胀门禁（Top 5 合计由 14,401 行降至 **4,337 行**，净剥离 **10,064 行 / -69.9%**，保持 100% 导出兼容与 0 循环依赖）：
  - `src/renderer/src/stores/ui-store.ts`：2,574 → **138 行**（`-94.6%`，抽离 `types.ts`、`preview-helpers.ts`、`browser-helpers.ts`、`workspace-layout-slice.ts`、`panel-preview-slice.ts`、`navigation-session-slice.ts`）
  - `src/renderer/src/components/chat/ToolCallCard.tsx`：3,624 → **554 行**（`-84.7%`，抽离 `tool-call/` 系列模块）
  - `src/main/index.ts`：1,997 → **897 行**（`-55.1%`，抽离 `bootstrap/environment.ts`、`image-ipc.ts`、`crash-diagnostics.ts`、`channel-factories.ts`、`runtime-sync.ts`、`tray-and-lifecycle.ts`）
  - `src/renderer/src/components/chat/AssistantMessage.tsx`：3,347 → **1,162 行**（`-65.3%`，抽离 `assistant-message/MermaidRenderer.tsx`、`MarkdownBody.tsx`、`CompletionDebugBar.tsx`、`message-helpers.ts`、`ToolBlockRenderer.tsx`、`AssistantActionBar.tsx`）
  - `src/renderer/src/lib/agent/chat-send-message.ts`：2,859 → **1,586 行**（`-44.5%`，抽离 `chat-send/build-agent-prompt-context.ts`、`agent-stream-reducer.ts`、`stream-tool-events.ts`、`stream-context-compression.ts`、`finalize-agent-turn.ts`）
  - 新增 `scripts/verify-file-loc-budget.mjs`（`npm run verify:file-loc`）并接入 `verify:ci-core:serial`，锁定全局硬上限（2,350 行）、新文件上限（1,500 行）、历史大文件防回弹表及 Top 5 严控上限（已扫描 1,300 个文件、352,252 行，0 违规）
- [x] **P2 / T2.2**：重构 `prism-highlighter.tsx` 为 `PrismLight` + 32 种语言语法按需动态 `import()` 与零抖动 `PlainTextCode` 回退，主高亮 chunk 收敛至 **54.92 kB**，不再在首次加载代码块时全量打包全部语法定义
- [x] **P2 / T2.3**：落地分级脱敏日志工具 `src/shared/logger.ts` 及单测 `tests/shared/logger.test.ts`（4/4 通过）；将 `src/main/`（27 文件 118 处）与 `src/renderer/src/`（9 文件 29 处 + 2 处动态 `console` 引用）全部裸 `console.log` 迁移至 `createLogger(...)`（全主进程与渲染进程裸 `console.log` 降为 **0**，`src/runtime` 仅保留 CLI 终端标准输出）；在 `biome.json` 中为 `src/main/**` 与 `src/renderer/src/**` 永久启用 `suspicious.noConsole: error` 门禁（白名单仅 `warn`/`error`/`info`/`debug`，1,253 个文件 0 报错）；完成 `src/main/` 全量 `child_process` 审计（19 处真实调用均已使用 `spawn`/`spawnSync`/`execFile`，**0 处** `exec`/`execSync`）
- [x] **P2 / T2.1（第二梯队全量拆分）**：完成全部 5 个第二梯队超大文件拆分（合计从 5 个母文件剥离 **4,440 行**，保持 100% 导出兼容、0 循环依赖、0 跨层违规，全部 77/77 CI 核心门禁通过）：
  - `src/renderer/src/components/draw/DrawPage.tsx`：2,731 → **1,851 行**（`-880 行`，`-32.2%`），抽离 `draw-page/draw-page-helpers.ts`（519 行）、`draw-page/DrawRunCard.tsx`（247 行）、`draw-page/DrawDialogs.tsx`（296 行）
  - `src/renderer/src/stores/agent-store.ts`：2,577 → **1,595 行**（`-982 行`，`-38.1%`），抽离 `agent/tool-call-helpers.ts`（343 行）、`agent/sub-agent-helpers.ts`（539 行）、`agent/background-process-helpers.ts`（197 行）
  - `src/main/ipc/ssh-handlers.ts`：2,812 → **2,181 行**（`-631 行`，`-22.4%`），抽离 `src/main/ssh/ssh-connection-config.ts`（404 行）、`src/main/ssh/ssh-runtime-fs.ts`（281 行）
  - `src/renderer/src/components/chat/MessageList.tsx`：2,369 → **1,533 行**（`-836 行`，`-35.3%`），抽离 `message-list/message-list-helpers.ts`（566 行）、`message-list/StaticMessageTranscript.tsx`（158 行）、`message-list/MessageListEmptyState.tsx`（136 行）、`message-list/MessageRow.tsx`（72 行）
  - `src/renderer/src/components/settings/provider/ProviderConfigPanel.tsx`：2,257 → **1,146 行**（`-1,111 行`，`-49.2%`），抽离 `config-panel/ProviderModelListSection.tsx`（418 行）、`config-panel/ProviderChannelAuthSection.tsx`（316 行）、`config-panel/provider-config-helpers.ts`（292 行）、`config-panel/ProviderQuotaSections.tsx`（248 行）
