# Ola 桌面操控步骤回放卡片 + 桌面流程 Skill 沉淀落地方案

> **目标读者**：负责实现、联调与验收本功能的开发 Agent / 工程师  
> **适用范围**：Ola 全桌面端版本（macOS / Windows / Linux）  
> **关联模块**：`AssistantMessage`、`DesktopActionToolCard`、`SkillCatalog`、`skills-handlers`、`skills-store`、`skill-runtime-tool`、`desktop-engine-tools`

---

## 1. 背景与产品目标

目前 Ola 已跑通前台/后台桌面接管与悬浮进度条（`DesktopControlHud`），任务完成后会自动收起悬浮窗并恢复 Ola 主窗口。但在真实使用中仍有两块核心体验缺口：

1. **执行过程回溯不直观**：桌面任务结束后，聊天框里默认只呈现散落的单个工具调用卡片（或折叠在通用的“执行过程”中），用户无法一眼看清“刚刚 Ola 操控电脑到底做了哪几步、在哪一步耗时或失败、截屏看到了什么”。
2. **高频桌面流程无法沉淀复用**：每次执行同类桌面任务（例如“打开 Chrome 查看 Gmail 第一封邮件”），模型都需要从零开始多次 `desktop_observe` 截屏、推理、试错，Token 消耗高、速度慢；而换一个同类场景（例如“打开 QQ 邮箱查看最新邮件”）时，操作骨架高度一致，却没有机制把成功跑通的流程沉淀为可参数化复用的 Skill。

### 核心设计目标
- **聊天框步骤回放卡片（零数据库迁移）**：在包含桌面操控工具调用的助手消息底部，渲染一张聚合的 **桌面操控回放卡片（`DesktopExecutionReplayCard`）**。默认紧凑摘要，点击展开时间线步骤、每步状态/耗时、原始参数与截图预览；历史对话打开即可回放，无需修改 SQLite schema。
- **混合式「语义 Playbook + 结构化蓝图」Skill 沉淀**：
  - 不做脆弱的“纯绝对像素录制回放”（窗口缩放、网页改版、换一个邮箱就会失效）；
  - 将成功执行的桌面轨迹自动清洗（去除无效重试、脱敏敏感输入）、参数化（抽象 `{{target_app}}`、`{{target_url}}`、`{{goal}}`），一键保存为标准 Ola Skill（`~/.agents/skills/<name>/SKILL.md` + `workflow.json`）。
  - 下次执行相同或相似任务（如 Gmail → QQ 邮箱）时，Agent 加载该 Skill 即可复用成熟的操作骨架与避坑策略，大幅减少试错与截屏轮数。
- **安全与隐私底线**：沉淀与回放全链路严格脱敏——`type_text` / `type_element` 输入明文、密码框内容、剪贴板敏感信息、带敏感参数的 URL query 一律不进入 `SKILL.md` 和 `workflow.json`，且复用执行时仍完全受 `TsSafetyGate` 与当前权限模式约束。

---

## 2. 总体架构与数据流

```text
[历史/实时助手消息 AssistantMessage]
  ├─ normalizedContent (tool_use: desktop_open / desktop_observe / desktop_act / desktop_guide / desktop_stop)
  └─ toolResults (对应输出 JSON + 截屏 ImageBlock)
        │
        ▼
[纯函数提取器: src/renderer/src/components/chat/desktop-replay-trace.ts]
  ├─ extractDesktopExecutionTrace(blocks, toolResults, liveToolCallMap)
  ├─ 聚合：目标应用列表、总步数、成功/失败数、总耗时、是否触发急停/人工暂停
  ├─ 脱敏：复用脱敏规则，隐藏 type_text / type_element 明文
  └─ 输出：DesktopExecutionTrace（可直接用于 UI 回放 + Skill 沉淀输入）
        │
        ├──▶ [聊天框回放卡片: DesktopExecutionReplayCard.tsx]
        │      ├─ 折叠摘要态：目标应用 · N 步 · 状态 · 耗时 + 「查看步骤」 + 「沉淀为流程 Skill」
        │      └─ 展开时间线态：每步序号/图标/人类可读描述/状态/耗时 + 展开入参出参/截屏预览
        │
        └──▶ [沉淀弹窗: SaveDesktopWorkflowSkillDialog.tsx]
               ├─ 1) 本地确定性生成器（秒出草稿，离线可用）：去重失败重试 + 提取参数 + 生成 SKILL.md & workflow.json
               ├─ 2) 可选「AI 泛化提炼」：调用当前模型把具体任务泛化为跨应用可复用 Playbook
               └─ 3) 点击保存 → IPC `skills:create`
                       │
                       ▼
               [Main: SkillCatalog.create(name, content, extraFiles)]
                 ├─ 写入 ~/.agents/skills/<name>/SKILL.md（严格校验 frontmatter）
                 ├─ 写入 ~/.agents/skills/<name>/workflow.json（结构化步骤蓝图）
                 └─ Renderer: skillsStore.loadSkills() + refreshDynamicToolCatalog()
                       │
                       ▼
               [下次复用: SkillsMenu / SkillsPage / Runtime Skill Tool]
                 └─ 模型通过 Skill(SkillName) 加载 SKILL.md，并可按需读 workflow.json 复用骨架
```

---

## 3. 核心数据结构与契约设计

### 3.1 共享桌面流程蓝图类型（新建 `src/shared/desktop-workflow-skill.ts`）

> 零 Electron / React / Node 依赖，供 Main、Renderer、Tests 共享。

```ts
import type { DesktopAutomationToolName, DesktopExecutionMode } from './desktop-automation'

export interface DesktopWorkflowParameter {
  /** 占位符键名，仅允许小写字母、数字和下划线，例如 target_app / mail_provider */
  key: string
  /** 人类可读标签，例如 "目标应用" / "邮箱服务" */
  label: string
  /** 默认示例值（已脱敏），例如 "Google Chrome" / "Gmail" */
  example: string
  /** 参数用途说明 */
  description: string
}

export interface DesktopWorkflowStepBlueprint {
  index: number
  /** 语义动作意图，例如 "切换到目标浏览器并置顶" / "点击收件箱第一封邮件" */
  intent: string
  tool: DesktopAutomationToolName
  /** 可选推荐原语，例如 "open" | "observe" | "click" | "press_key" | "scroll" | "type" */
  actionKind?: string
  /** 参数化后的目标提示，例如 "{{target_app}}" */
  targetHint?: string
  /** 执行后预期达成的视觉/状态验证点 */
  expectedOutcome?: string
  /** 该步是否需要前台接管（如 Web 像素点击） */
  requiresForeground?: boolean
}

export interface DesktopWorkflowBlueprint {
  schemaVersion: 1
  kind: 'desktop-workflow'
  name: string
  title: string
  description: string
  createdAt: number
  sourceApps: string[]
  recommendedMode: DesktopExecutionMode
  parameters: DesktopWorkflowParameter[]
  steps: DesktopWorkflowStepBlueprint[]
  /** 沉淀时自动提炼的避坑提示（例如 Web 列表行优先像素 click 而非 press_element） */
  pitfalls: string[]
}
```

### 3.2 聊天框回放轨迹模型（新建 `src/renderer/src/components/chat/desktop-replay-trace.ts`）

```ts
export interface DesktopReplayStep {
  id: string
  toolUseId: string
  index: number
  tool: DesktopAutomationToolName
  /** 人类可读步骤标题，如 "打开 Google Chrome" / "点击页面坐标 (412, 286)" / "输入内容（12 字符）" */
  label: string
  /** 子步骤摘要（当一次 desktop_act 包含多个 steps 时逐条展示） */
  subSteps: string[]
  targetApp: string | null
  status: 'running' | 'completed' | 'error' | 'paused'
  durationMs?: number
  error?: string
  /** 关联截屏（若有） */
  images: ImageBlock[]
  /** 脱敏后的原始输入，用于详情展开查看 */
  sanitizedInput: Record<string, unknown>
  /** 原始结构化输出（若可解析） */
  parsedOutput: Record<string, unknown> | null
}

export interface DesktopExecutionTrace {
  steps: DesktopReplayStep[]
  targetApps: string[]
  mode: DesktopExecutionMode | null
  totalSteps: number
  completedSteps: number
  failedSteps: number
  totalDurationMs?: number
  status: 'running' | 'completed' | 'partial_error' | 'error' | 'aborted'
  hasEmergencyStop: boolean
  hasUserPause: boolean
}
```

### 3.3 新增 IPC 通道（创建 Skill）

当前 `SkillCatalog` 只有 `save(name, content)`（要求目录已存在）和 `addFromFolder(sourcePath)`，缺少直接从内存创建新 Skill（含附属文件 `workflow.json`）的能力。

新增 1 个通道，遵循现有 `IPC.*` 与 MessagePack 路由白名单：

| 常量名 (`src/shared/ipc/contract.ts`) | 通道名 | 入参 | 出参 |
| :--- | :--- | :--- | :--- |
| `SKILLS_CREATE` | `skills:create` | `{ name: string; content: string; extraFiles?: Record<string, string>; overwrite?: boolean }` | `{ success: boolean; name?: string; path?: string; error?: string }` |

> **安全校验**：
> - `name` 必须匹配 `/^[a-z0-9-]+$/`；
> - `content` 必须通过现有 `validateSkillManifest(content, name)`（frontmatter 仅允许 `name` 和 `description`，正文不超过 500 行）；
> - `extraFiles` 的每个文件名仅允许相对路径且扩展名为 `.json` / `.md` / `.txt`，禁止 `..`、绝对路径、符号链接，单文件大小上限 128 KB；
> - 采用临时目录/临时文件原子写入；若 `overwrite !== true` 且目录已存在，返回 `{ success: false, error: 'Skill already exists' }`。

---

## 4. 分阶段实施清单（精确到文件）

### Phase 1：共享类型与 SkillCatalog 创建能力
- [ ] **新建 `src/shared/desktop-workflow-skill.ts`**：定义 `DesktopWorkflowParameter`、`DesktopWorkflowStepBlueprint`、`DesktopWorkflowBlueprint` 及基础校验函数 `isValidDesktopSkillName(name)`。
- [ ] **`src/main/user-content/skill-catalog.ts`**：
  - 新增 `create(name: string, content: string, options?: { extraFiles?: Record<string, string>; overwrite?: boolean })` 方法：
    - 校验 `SKILL_NAME.test(name)` 与 `validateSkillManifest(content, name)`；
    - 校验 `extraFiles` 键名（仅允许安全相对路径 + `.json/.md/.txt` 扩展名，防止路径穿越）；
    - 先写入临时目录再原子 `rename` 到目标目录（覆盖模式走 `staging` + `previous` 回滚保护，复用现有 `replaceDirectory` 风格）。
- [ ] **`src/shared/ipc/contract.ts`**：注册 `SKILLS_CREATE: 'skills:create'`。
- [ ] **`src/renderer/src/lib/ipc/messagepack-channel-routing.ts`**：将 `'skills:create'` 加入 MessagePack 通道白名单。
- [ ] **`src/main/ipc/skills-handlers.ts`**：注册 `skills:create` handler，转发给 `catalog.create(...)`。
- [ ] **`src/renderer/src/stores/skills-store.ts`**：
  - 新增 `createSkill(params: { name: string; content: string; extraFiles?: Record<string, string>; overwrite?: boolean })` action；
  - 创建成功后调用 `await get().loadSkills()` 与 `await refreshDynamicToolCatalog()`，确保新 Skill 立即对当前会话与 `/` 菜单生效。

### Phase 2：桌面执行轨迹提取与聊天框步骤回放卡片
- [ ] **新建 `src/renderer/src/components/chat/desktop-replay-trace.ts`**：
  - 实现 `sanitizeDesktopToolInput(name, input)`：
    - 对 `desktop_act` 中的 `type_text` / `type_element` 将 `text` 替换为 `[已脱敏，共 N 字符]`；
    - 对 `desktop_open` 中的 URL 去除敏感 query 参数（`token`、`key`、`code`、`password`、`auth`、`session` 等）；
  - 实现 `formatDesktopReplayStepLabel(name, input, parsedOutput)`：生成直观的中文/英文步骤短句（例如“切换到 Google Chrome”、“观察 Google Chrome 界面”、“点击页面坐标 (420, 310)”、“按下 Cmd+L”、“向下滚动页面”、“输入内容（18 字符）”）。
  - 实现 `extractDesktopExecutionTrace(blocks, toolResults, liveToolCallMap)`：从 `ContentBlock[]` 中提取所有 `isDesktopEngineToolName` 工具调用，聚合成 `DesktopExecutionTrace`。
- [ ] **新建 `src/renderer/src/components/chat/DesktopExecutionReplayCard.tsx`**：
  - **挂载位置**：在 `src/renderer/src/components/chat/AssistantMessage.tsx` 中，紧邻 `SessionChangeSummaryCard` 渲染（条件：`!isStreaming && desktopTrace.totalSteps > 0`）。
  - **视觉与交互（墨纸克制风格，对齐 Ola 现有卡片体系）**：
    - **默认折叠态（摘要条）**：
      - 左侧：桌面图标 + 标题「桌面操控回放」+ 状态圆点（成功绿 / 部分失败琥珀 / 失败红 / 已停止灰）+ 摘要元信息（如 `Google Chrome · 5 步 · 12.4s`）；
      - 右侧两个轻量按钮：
        1. `沉淀为 Skill`（主次按钮，仅当 `completedSteps > 0` 时可用，点击打开沉淀弹窗）；
        2. `查看步骤` / `收起`（带旋转箭头）。
    - **展开态（步骤时间线）**：
      - 垂直时间线展示每一步：`#1` 序号徽章 + 工具图标 + 人类可读动作文案 + 目标应用标签 + 耗时 + 状态图标；
      - 若该步是批量 `desktop_act`，在其下方缩进展示子步骤清单（已脱敏）；
      - 若该步失败，直接展示紧凑的红色错误原因条；
      - 每步右侧提供「详情」切换按钮，展开后展示该步截屏缩略图（复用 `ImagePreview`）与脱敏后的入参/出参 JSON；
      - 卡片底部提供轻量操作栏：`沉淀为可复用流程 Skill`（点击弹出对话框）。
  - **与单个 `DesktopActionToolCard` 的关系**：
    - 保留 `ExecutionRunSummary` 内原有的单步 `DesktopActionToolCard`（默认折叠在“执行过程”内，不影响调试与流式过程查看）；
    - 任务完成后，用户无需点开层层折叠的“执行过程”，直接在消息底部的 `DesktopExecutionReplayCard` 即可完整回放本次桌面操控全链路。

### Phase 3：桌面流程 Skill 沉淀引擎与弹窗 UI
- [ ] **新建 `src/renderer/src/lib/desktop-workflow/crystallize-desktop-workflow.ts`**：
  - **确定性本地生成器** `buildDesktopWorkflowDraft(trace, context: { userPrompt?: string; assistantSummary?: string })`：
    1. **步骤清洗**：
       - 过滤纯失败且紧接着被同类成功步骤替代的试错噪声（保留关键转折与所有成功步骤）；
       - 合并连续冗余的 `desktop_observe`；
       - 识别典型避坑模式（例如：如果轨迹中出现 `press_element` 失败后改用像素 `click` 成功，自动在 `pitfalls` 中记录“Web 应用列表项/动态 DOM 优先使用像素 `click` 而非 `press_element`”）。
    2. **参数自动提取**：
       - 从 `desktop_open` 目标中提取 `target_app`（如 `Google Chrome`）或 `target_url`（如 `https://mail.google.com`）；
       - 生成默认 slug `name`（如 `desktop-chrome-workflow` 或按时间/应用命名，确保符合 `/^[a-z0-9-]+$/`）；
       - 生成结构化 `DesktopWorkflowBlueprint`（即 `workflow.json` 内容）与标准 `SKILL.md` Markdown 内容。
  - **标准 `SKILL.md` 模板规范（严格 <= 500 行，frontmatter 仅 `name` + `description`）**：
    ```markdown
    ---
    name: check-webmail-first-message
    description: 通过桌面接管在浏览器中打开指定邮箱并读取最新邮件正文，支持切换不同浏览器或邮箱服务复用。
    ---

    # 适用场景
    当用户需要操控桌面浏览器打开邮箱（如 Gmail、QQ 邮箱、Outlook 等）查看最新邮件内容时使用本流程。

    # 可替换参数
    - `target_app`（默认：`Google Chrome`）：目标浏览器或桌面应用名称
    - `target_service`（默认：`Gmail`）：目标邮箱或网页服务名称

    # 标准执行骨架
    1. **激活目标应用**：调用 `desktop_open(target="{{target_app}}")` 将应用置顶。
    2. **观察当前界面**：调用 `desktop_observe(include_frame=true, app="{{target_app}}")` 确认目标页面已打开；若未在 `{{target_service}}`，先导航至对应标签页或地址。
    3. **定位并打开目标项**：根据截屏坐标使用 `desktop_act(steps=[{ kind: "click", x, y }])` 点击列表第一项（Web 应用优先使用像素点击）。
    4. **读取并总结正文**：再次 `desktop_observe(include_frame=true)` 确认已进入正文页并提取关键信息返回用户。

    # 关键避坑与回退策略
    - Web 应用（Chrome/Electron）中 `press_element` 常无法触发列表行点击，优先计算元素中心像素坐标执行 `click`。
    - 切勿硬编码历史录制时的绝对像素坐标，始终以当前 `desktop_observe` 截屏为准。
    - 涉及发送、删除、登录密码输入等高风险操作必须暂停并交由用户确认。

    # 结构化参考蓝图
    同目录 `workflow.json` 记录了本次沉淀的结构化步骤模板与目标断言，需要核对步骤结构时可通过 `Skill(SkillName="...", FileName="workflow.json")` 按需加载。
    ```
  - **可选 AI 泛化提炼** `refineDesktopWorkflowWithModel(draft, trace, userPrompt, providerConfig)`：
    - 复用现有轻量模型调用链路（参考 `src/renderer/src/lib/agent/skill-reviewer.ts` 的 provider 获取方式），让模型只返回精炼的 JSON（`name`、`description`、`parameters`、`steps`、`pitfalls`），再由本地确定性渲染器拼装成合规的 `SKILL.md` 与 `workflow.json`（**不让模型直接自由发挥 frontmatter，从根源杜绝格式校验失败**）。
    - 无 API Key 或请求失败时静默降级为本地确定性草稿，并给出轻提示。
- [ ] **新建 `src/renderer/src/components/chat/SaveDesktopWorkflowSkillDialog.tsx`**：
  - 交互表单：
    - Skill 标识（`name`，实时校验 `/^[a-z0-9-]+$/`，检测重名时提示覆盖或改名）；
    - 触发描述（`description`，决定 AI 以后何时自动匹配该 Skill）；
    - 「AI 泛化提炼」按钮（将“查看 Gmail”一键泛化为“查看任意网页邮箱”）；
    - 参数列表预览/编辑（可增删 `{{param}}`）；
    - 步骤骨架预览 + 可切换查看/微调完整 `SKILL.md`；
    - 底部「保存为 Skill」按钮 → 调用 `useSkillsStore.getState().createSkill(...)` → 成功后 toast 提示，并提供「去 Skills 管理查看」快捷入口。

### Phase 4：桌面流程 Skill 识别与一键复用入口
- [ ] **`src/renderer/src/components/skills/SkillsPage.tsx` & `src/renderer/src/components/chat/SkillsMenu.tsx`**：
  - 当 Skill 列表或详情检测到目录下包含 `workflow.json`（或通过轻量标记识别）时，展示「桌面流程」标签徽章，便于用户区分普通文本 Skill 与桌面操控流程 Skill。
  - 在 `SkillsPage` 详情页中，若存在 `workflow.json`，可直观展示其参数列表与步骤骨架预览，并提供「在当前对话中使用」按钮（将 `/skill-name ` 填入聊天输入框，用户只需补一句“把邮箱换成 QQ 邮箱”即可直接复用）。
- [ ] **多语言文案（`src/renderer/src/locales/{zh,en}/chat.json`）**：
  - 补充回放卡片、步骤状态、脱敏文案、沉淀弹窗与错误提示的中英文词条。

### Phase 5（后续演进预留，不在本期阻塞主交付）
- **确定性快速回放引擎（Fast-Path Replay）**：在 `workflow.json` 中为稳定步骤补充可选的 AX 角色/标题锚点（`anchorSelector`），对同一应用内连续确定性步骤允许先走无模型调用的批量 `desktop_act` 尝试，若前置断言失败再无缝回退到 AI 视觉接管。本期先把 `schemaVersion: 1` 的 `workflow.json` 数据结构留好扩展位，确保未来零破坏性升级。

---

## 5. 边缘场景与安全约束

1. **严禁明文泄露**：
   - `desktop_replay_trace.ts` 与 `crystallize-desktop-workflow.ts` 必须在最上游完成脱敏：`type_text` / `type_element` 的文本内容一律不落盘到 `SKILL.md` / `workflow.json`；URL 自动剥离敏感 query 参数；截图 base64 绝不写入 Skill 文件。
2. **禁止硬编码脆弱像素坐标进 Skill**：
   - 聊天框回放卡片中可以展示当时点击的 `(x, y)` 方便排障，但沉淀为 `SKILL.md` / `workflow.json` 时，必须把绝对像素坐标抽象为语义意图（如“点击收件箱列表第一行”），避免窗口位置变化后误点。
3. **Manifest 合规强保证**：
   - `SkillCatalog.create()` 强制复用 `validateSkillManifest()`，保证生成的 `SKILL.md` 100% 通过校验、能被 `Skill` 运行时工具加载、且 `workflow.json` 能通过 `Skill(SkillName, FileName="workflow.json")` 白名单读取。
4. **长流程与性能保护**：
   - 超过 20 步的桌面操控，回放卡片展开后内部列表采用限高滚动（如 `max-h-[420px] overflow-y-auto`），避免撑爆聊天消息虚拟列表测量高度。
   - 提取函数 `extractDesktopExecutionTrace` 放在 `useMemo` 中，仅在 `normalizedContent` / `toolResults` 变化且 `!isStreaming` 时计算，不拖慢流式输出帧率。

---

## 6. 验证与验收标准

### 6.1 自动化测试与门禁
- [ ] 新增单元测试 `tests/main/skill-catalog-create.test.ts`：
  - 验证 `SkillCatalog.create()` 创建 `SKILL.md` + `workflow.json` 成功并可被 `list()` / `load()` / `listFiles()` 读取；
  - 验证非法 Skill 名称、非法 frontmatter、路径穿越（`../evil.json`）、非白名单扩展名（`.sh`/`.js`）、重名未传 `overwrite` 均被拒绝。
- [ ] 新增单元测试 `tests/renderer/desktop-replay-and-crystallize.test.ts`：
  - 验证 `extractDesktopExecutionTrace()` 正确聚合多步 `desktop_open` / `desktop_observe` / `desktop_act`、统计成功/失败/耗时、脱敏 `type_text` 与敏感 URL query；
  - 验证 `buildDesktopWorkflowDraft()` 正确过滤被后续成功步骤替代的失败试错、自动提取参数与避坑提示，且生成的 `SKILL.md` 通过 `validateSkillManifest()` 校验。
- [ ] 全量门禁通过：
  - `npm run typecheck`
  - `npm run lint:ci`
  - `npx vitest run tests/main/skill-catalog-create.test.ts tests/renderer/desktop-replay-and-crystallize.test.ts`
  - `npm run build`

### 6.2 真机手工验收清单
1. **步骤回放卡片呈现**：执行一次完整的桌面接管任务（如“接管 Chrome，帮我打开 Gmail 第一封邮件并总结内容”），任务结束恢复 Ola 主窗口后，消息底部自动出现「桌面操控回放」卡片，显示目标应用、总步数、状态与耗时。
2. **展开与详情检查**：点击「查看步骤」展开时间线，确认每步中文描述准确、失败步骤有清晰报错、点击单步详情可查看脱敏后的入参/出参和截图预览；切换历史会话后再切回来，回放卡片依然完整显示。
3. **一键沉淀为 Skill**：点击「沉淀为 Skill」，确认自动生成合规草稿（无明文密码/无绝对坐标硬编码）；测试「AI 泛化提炼」与手动编辑后保存，确认在 Skills 页面已安装列表立即出现且目录包含 `SKILL.md` 与 `workflow.json`。
4. **跨场景复用验证**：新建对话，通过 `/` 选择刚沉淀的 Skill 并输入“按这个流程帮我打开 QQ 邮箱看第一封邮件”，确认 Agent 成功加载该 Skill（可观察到 `Skill` 工具调用）并复用操作骨架完成任务。
