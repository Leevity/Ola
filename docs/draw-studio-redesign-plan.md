# Ola 工具库「绘图 / 创作工坊」重构与重新设计方案

- **文档状态**：可执行重构计划（Executable Plan）
- **适用仓库**：`Ola`（Electron + React 19 + TypeScript + Zustand + Tailwind CSS v4）
- **涉及范围**：`src/renderer/src/components/draw/**`、`src/renderer/src/stores/draw-*.ts`、`src/renderer/src/lib/draw-*.ts`、`src/shared/draw-graph*.ts`、`src/main/ipc/media-runtime-handlers.ts`、`src/renderer/src/locales/{zh,en}/layout.json`

---

## 1. 背景与现状问题诊断

当前 Ola「工具库 → 绘图」模块由 **单次生成页（`DrawPage.tsx`）** 和 **节点画布（`DrawGraphCanvas.tsx`）** 组成，经代码与交互审计，存在以下系统性问题：

### 1.1 视频组件在画布中“消失”的三层原因
1. **静默隐藏的实验门禁**：`settings-store.ts` 中 `videoGenerationEnabled` 与 `advancedDrawEnabled` 默认均为 `false`（位于「设置 → 实验性功能」）。`DrawGraphCanvas.tsx` 对视频节点按钮、提示词库、画布助手、裁切/扩图/遮罩/多角度全部采用条件隐藏（`return null`），用户看不到任何入口或引导。
2. **后端厂商硬编码**：`src/main/ipc/media-runtime-handlers.ts` 中 `capabilities()` 目前仅扫描 `type === 'seedance-video'` 的本地模型，不支持其他视频厂商，也未接入工作区托管模型；未配置时仅展示静态禁用提示。
3. **前后端协议断层**：后端 `media:task-create` 已完整支持 `firstFrameUrl`、`lastFrameUrl`、`aspectRatio`（`16:9 | 9:16 | 1:1 | adaptive`）、`durationSeconds`（`5 | 10`）、`resolution`（`720p | 1080p`），但前端画布节点**没有任何参数选择 UI**，全部硬编码为 `16:9 / 5s / 720p`，且未读取上游图片节点作为首/尾帧。

### 1.2 单次生成页（`DrawPage.tsx`）体验问题
1. **信息架构臃肿**：左侧 `500–560px` 面板堆叠了 8~9 块控件（头部操作区、图片/GIF 切换、重复显示的供应商/模型行、流式预览开关条、图片质量条、尺寸比例条、提示词输入框、提示文案、底部按钮），导致最核心的提示词输入框被严重挤压，模型选择入口与展示重复。
2. **结果区与历史区割裂**：右侧强行分为「当前结果（仅 1 条）」与「历史记录」两个 Tab，缺少作品对比流，也没有「一键设为参考图」「同参数重新生成」「图生视频」「发送到画布」的创作闭环。
3. **模式权重失衡**：主生成页只有「图片」和「GIF（3×3 网格切图）」，用户核心诉求「视频生成」反而被孤立在画布中。
4. **模型路由不统一**：`DrawPage.tsx` 使用 `useWorkspaceProviders()` 展示模型，但 `resolveGenerationTarget` 与画布的 `outpaint` / `multiAngle` 仍调用 `useProviderStore` 的本地配置方法，存在工作区托管模型与本地模型行为不一致的风险。

### 1.3 节点画布（`DrawGraphCanvas.tsx`）原型化问题
1. **非无限画布**：容器写死为 `1800px × 1200px` 的普通滚动区，不支持空格/中键平移，缩放仅支持 `Ctrl + 滚轮` 且原点锁死在左上角；小地图仅为只读缩略点。
2. **基础节点操作缺失**：连线必须 `Shift + 点击` 两节点再点顶部「连接」按钮，无法拖拽端口；**界面缺少删除节点与删除连线入口**；连线为静态直线 `<line>`。
3. **连线无真实数据流**：`text`（文本）和 `config`（配置）节点连线到下游 `image` / `video` 节点后，下游完全不会读取上游的提示词、参数或图片资产，连线仅触发完成状态检查。
4. **图片节点不能生图、高级操作参数写死**：画布中新建 `image` 节点只能上传本地文件，无法直接文生图；`crop`（固定裁中间 80%）与 `outpaint`（固定四周各扩 20%）写死参数，无法调整。
5. **双视图资产孤立**：`DrawPage` 生成的历史图片与画布的素材库（`draw-graph:assets-list`）完全不互通，无法一键送入画布继续加工。

---

## 2. 重新设计目标与产品架构

将「绘图」升级为统一的 **创作工坊（Creative Studio）**（对外菜单名可保留「绘图」或「绘图与视频」，避免破坏既有导航认知），采用 **双视图 + 共享资产库 + 统一路由** 架构：

1. **视图 A：单次创作（Studio Generate）**
   - 模式切换统一为：**图像（Image） | 视频（Video） | 动图（GIF）**。
   - 布局改为 **“作品流为主 + 紧凑创作控制栏”**，突出提示词输入、参考图/首尾帧槽位、以及紧凑型参数胶囊（模型、比例、画质/分辨率、时长、流式预览）。
   - 每张产出卡片支持一键操作：**用作参考图**、**图生视频**、**发送到画布**、**复刻参数**、**下载**、**删除**。
2. **视图 B：节点画布（Studio Canvas）**
   - 升级为真正的无限画布工作流（平移、以光标为中心的缩放、端口拖拽连线、框选、快捷键 `Delete/Backspace` 删除节点与连线、可交互小地图）。
   - 支持 **文本（Prompt） → 图像（生成/编辑） → 视频（文生/图生）** 以及 **配置（Config）** 的真实上游数据流。
   - 所有节点与编辑能力**默认可见**；未开启实验开关或未配置模型时，提供清晰的内联引导卡与一键开启/跳转配置按钮，杜绝“功能凭空消失”。
3. **共享资产层（Unified Asset Bridge）**
   - 单次创作页生成的图片可一键沉淀为画布资产（`draw-graph:asset-save`）并创建节点；画布素材库同时可浏览当前工作区的近期生成作品。

---

## 3. 分阶段执行计划

### Phase 1：能力可见性解封、统一路由与单次创作页重构

**目标**：彻底解决入口隐藏、布局臃肿和模型路由不一致问题，先让单次创作体验达到可用、顺手的状态。

#### 1.1 解除静默隐藏门禁
- 在 `DrawPage.tsx` 与 `DrawGraphCanvas.tsx` 中，**不再因 `videoGenerationEnabled === false` 或 `advancedDrawEnabled === false` 而直接隐藏按钮**。
- 引入统一的能力门禁引导组件 `src/renderer/src/components/draw/draw-page/CapabilityGateBanner.tsx`：
  - 当用户切换到「视频」模式或点击画布「视频 / 高级编辑」按钮，且对应开关未开启时：展示明确提示 + **「立即启用」**按钮（直接调用 `useSettingsStore.getState().updateSettings({ videoGenerationEnabled: true })` 或 `advancedDrawEnabled: true`）。
  - 当开关已开启但尚未配置可用视频/图像模型时：展示明确提示 + **「前往配置模型」**按钮（`openSettingsPage('provider')`）。

#### 1.2 统一图像与工作区模型路由
- 新建 `src/renderer/src/lib/draw-model-resolver.ts`：
  - 统一从 `useWorkspaceProviders`（含本地 `useProviderStore` + 工作区托管 `workspaceModelProviders`）解析 `ProviderConfig`。
  - 若目标 `providerId` 属于 `ola-managed:*`，走 `managedProviderConfig(providerId, modelId)`；否则走 `useProviderStore.getState().getProviderConfigById(providerId, modelId)`。
  - 同时为画布中的 `outpaint`、`multiAngle` 和新增的画布文生图提供统一的 `resolveActiveImageTarget()`，不再绕过工作区选择。

#### 1.3 重构 `DrawPage.tsx` 布局与组件拆分
- 遵循仓库单文件行数预算（`npm run verify:file-loc`），将 `DrawPage.tsx` 拆分为职责清晰的子组件：
  - `draw-page/DrawStudioHeader.tsx`：顶部精简栏（返回、标题、**单次创作 / 节点画布** 分段切换器、设置入口）。
  - `draw-page/DrawComposerPanel.tsx`：左侧紧凑创作面板（宽度缩减至 `380–420px`，支持折叠）：
    - 一级模式分段：`图像 | 视频 | 动图`。
    - 核心区域：**提示词输入框**置顶突出（占主要视觉高度），内置优化提示词、清空、添加参考图快捷按钮。
    - 参数胶囊区：将**模型选择**（去掉重复的 Provider/Model 展示行）、**尺寸比例**、**画质**、**流式预览开关**收拢为紧凑的 2 列网格或胶囊条，仅展示当前模型支持的参数（不支持的折叠或置灰带 Tooltip，不占整行卡片）。
    - 底部主行动按钮（生成 / 停止）。
  - `draw-page/DrawGalleryPanel.tsx`：右侧作品流与筛选区：
    - 默认直接展示按时间倒序的**作品流**（顶部筛选：`全部 | 图像 | 视频 | 动图`），正在生成的任务置顶高亮，不再把“当前 1 条”和“历史”硬拆成两个割裂 Tab。
    - 升级 `DrawRunCard.tsx`：每个产出图增加悬停/底部快捷操作条——**设为参考图**、**生成视频**（自动切到视频模式并填入首帧）、**发送到画布**（保存资产并在画布创建图像节点后切至画布）、**复刻参数**、**下载**、**删除**。

---

### Phase 2：视频生成完整接入（创作页 + 画布视频节点）

**目标**：让用户在创作页和画布里都能顺畅使用视频生成，并完整对齐主进程 `media-runtime-handlers.ts` 已支持的全部能力。

#### 2.1 单次创作页「视频」模式
- 新建 `src/renderer/src/components/draw/draw-page/VideoComposerFields.tsx` 与 `src/renderer/src/hooks/use-video-runtime.ts`：
  - 复用主进程 IPC：`media:status`、`media:tasks-list`、`media:task-create`、`media:task-cancel`、`media:task-delete`。
  - 支持选择视频模型（来自 `capabilities`）、画面比例（`16:9 / 9:16 / 1:1 / adaptive`）、时长（`5s / 10s`）、分辨率（`720p / 1080p`）。
  - 支持可选 **首帧图（First Frame）** 与 **尾帧图（Last Frame）** 上传/粘贴，或直接由已有图像卡片点击「图生视频」自动带入首帧。
  - 在 `DrawGalleryPanel` 中展示视频任务卡片（排队/生成中进度条、取消按钮、完成后内置 `<video controls>` 播放、下载、删除、发送到画布）。

#### 2.2 补齐画布视频节点参数与上游输入
- 在画布视频节点中补齐参数选择器：模型、比例、时长、分辨率，不再写死 `16:9 / 5s / 720p`。
- 当视频节点存在上游连接时：
  - 自动读取上游 `text` 节点内容（若自身提示词为空则直接采用，或支持拼装预览）。
  - 自动读取上游已完成 `image` 节点的图片资产（转为 data URL 或已校验的帧输入）作为 `firstFrameUrl`（若连接 2 个上游图片节点，可按顺序分别映射为 `firstFrameUrl` 与 `lastFrameUrl`，并在节点内明确显示已绑定的首/尾帧缩略图）。
- 保留对 `media-runtime-handlers.ts` 的全部安全校验（工作区授权、`https:/data:` 帧校验、`ola-media://` 预览授权），不降低安全水位。

---

### Phase 3：节点画布（`DrawGraphCanvas`）引擎重构与真实数据流

**目标**：把画布从原型升级为真正好用的可视化工作流编辑器，并保持 `DrawGraphProject` 数据结构向后兼容。

#### 3.1 画布引擎选型与体积预算约束
- **优先方案**：安装 `@xyflow/react`（兼容 React 19），直接获得无限画布平移缩放、贝塞尔连线、端口拖拽连接、多选框选、Delete 删除、`Background` 网格、`Controls`、`MiniMap`。
  - **闸门校验**：安装后必须运行 `npm run verify:renderer-bundle`；如果引入 `@xyflow/react` 导致渲染进程 bundle 超出仓库预算，则改用 **备选轻量自研引擎**（基于单一世界坐标系 `transform: translate(x, y) scale(z)`，支持空格/中键拖拽、以鼠标为中心的滚轮缩放、SVG 三次贝塞尔连线、节点左右端口 `onPointerDown` 拖拽连线、点击边/节点按 `Delete/Backspace` 删除、交互式小地图视口框）。
- 无论采用哪种底层，**严格拆分子组件**（遵守 `verify:file-loc`）：
  - `graph/CanvasToolbar.tsx`：项目管理、添加节点（图像/视频/文本/配置）、提示词库、画布助手、撤销/重做、视图居中（Fit View）。
  - `graph/CanvasInspector.tsx`：选中节点时的右侧/悬浮属性与操作栏（参数配置、删除节点、触发器配置、图像裁切/扩图参数调节）。
  - `graph/nodes/ImageGraphNode.tsx`：支持 **直接文生图 / 图生图**（新增「生成图片」按钮，读取自身提示词 + 上游 `text`/`image`/`config` 节点）、上传本地图、打开遮罩编辑、裁切/扩图/放大/多角度。
  - `graph/nodes/VideoGraphNode.tsx`：完整视频参数、首/尾帧预览槽、生成/取消/播放/删除。
  - `graph/nodes/TextGraphNode.tsx`：提示词编辑、从提示词库插入、输出端口。
  - `graph/nodes/ConfigGraphNode.tsx`：模型/比例/画质预设节点，连到下游图像或视频节点时自动覆盖对应生成参数。

#### 3.2 打通真实 DAG 数据流
- 新建纯函数模块 `src/shared/draw-graph-dataflow.ts`（便于单测覆盖）：
  - `resolveNodeInputs(project, nodeId)`：根据 `project.edges` 聚合所有直接上游节点：
    - 上游 `text` 节点 → 合并为上游提示词片段。
    - 上游 `image` 节点（含有效 `asset`） → 提取为参考图列表 / 视频首尾帧。
    - 上游 `config` 节点（解析结构化配置字段） → 提供模型、比例、画质、时长等覆盖参数。
  - 节点卡片内清晰展示「来自上游的输入徽标」（如 `← 文本提示词`、`← 参考图 (1)`、`← 配置覆盖`），让用户直观感知连线已经生效。
- 同步升级 `src/shared/draw-graph-triggers.ts`：
  - 触发器 `action` 在兼容现有 `'outpaint' | 'upscale' | 'generate_video'` 的基础上，可选扩展 `'generate_image'`（同步更新 `src/shared/draw-graph.ts` 校验函数 `isValidDrawGraphProject`，保持 `DRAW_GRAPH_SCHEMA_VERSION = 1` 完全向后兼容）。

#### 3.3 补齐可调参数与基础编辑体验
- **删除节点与删除连线**：节点选中态悬浮工具栏提供删除按钮，支持 `Backspace` / `Delete` 快捷键删除选中节点或连线（输入框聚焦时不触发），并纳入 Undo/Redo 历史栈。
- **裁剪与扩图不再写死**：选中图像节点点击「裁剪」或「扩图」时，在悬浮参数面板提供比例/边距预设（如 1:1、16:9、9:16、4:3 或四边扩展百分比），再执行操作。
- **资产互通**：在 `DrawPage` 生成的图像卡片点击「发送到画布」时，自动调用 `draw-graph:asset-save` 并在当前画布项目追加 `image` 节点、自动聚焦该节点。

---

### Phase 4：国际化、契约测试与验收收口

#### 4.1 国际化补齐
- 所有新增文案必须同步写入 `src/renderer/src/locales/zh/layout.json` 与 `src/renderer/src/locales/en/layout.json`（严格满足 `npm run verify:i18n`）。

#### 4.2 自动化校验清单（必须全部通过）
在仓库根目录 `/Volumes/WorkDisk/vibecoding/Ola` 依次执行：
```bash
npm run typecheck
npm run lint
npm run verify:i18n
npm run verify:file-loc
npm run verify:renderer-cycles
npm run verify:layer-boundaries
npm run verify:workspace-models
npm run verify:draw-graph-core
npm run verify:draw-image-ops
npm run verify:draw-projects
npm run verify:draw-canvas-assistant
npm run verify:media-runtime
npm run verify:renderer-bundle
```
并为新增的 `draw-graph-dataflow.ts` 与 `draw-model-resolver.ts` 补充单元测试（`vitest`）。

#### 4.3 功能验收 Checklist
- [ ] 默认新配置下进入「工具库 → 绘图」，直接能看到「图像 | 视频 | 动图」和「节点画布」入口，不再出现按钮凭空消失的情况。
- [ ] 未开启 `videoGenerationEnabled` 或 `advancedDrawEnabled` 时，点击对应能力有清晰引导，支持一键开启并即时生效。
- [ ] 单次创作页左侧提示词输入空间充足，模型选择无重复显示；右侧作品流支持直接预览、垫图、图生视频、发送到画布、下载、删除。
- [ ] 单次创作页「视频」模式可完整配置比例、时长、分辨率及首/尾帧并提交/轮询/取消/播放。
- [ ] 画布支持无限平移缩放、端口拖拽连线、删除节点与连线、撤销/重做。
- [ ] 画布中 `文本节点 → 图像节点` 可直接生图；`图像节点 → 视频节点` 可自动带入首帧生成视频；`配置节点` 连线后参数生效。
- [ ] 切换工作区（本地个人空间 / Ola Cloud / Ola Team）时，图像与视频模型路由正确隔离且无 React 无限重渲染报错。

---

## 4. 工程约束与防踩坑指南

1. **Zustand + React 19 选择器稳定性**：严禁在 `useStore(selector)` 中直接返回新建的对象/数组字面量，必须使用 `useShallow` 或在组件内用 `useMemo` 派生，防止触发 `Maximum update depth exceeded`。
2. **文件行数预算（`verify:file-loc`）**：不要把新逻辑继续堆进 `DrawPage.tsx` 或 `DrawGraphCanvas.tsx`，按本方案目录拆分成小而清晰的子组件与 Hook。
3. **Schema 向后兼容**：`src/shared/draw-graph.ts` 中新增的任何节点/配置字段都必须为可选字段，确保用户已保存的旧画布 JSON 仍可通过 `isValidDrawGraphProject` 校验并正常打开。
4. **安全与权限边界**：不得放宽 `media-runtime-handlers.ts` 的工作区授权与 `ola-media://` 校验，也不得绕过 `ensureProviderAuthReady` 检查。
