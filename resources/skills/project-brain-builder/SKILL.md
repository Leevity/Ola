---

name: project-brain-builder
description: Build and integrate a project-specific small local LLM brain or manage local GGUF models with the ola-local-model-hub extension. Use when the user asks to download/serve a local model like Ollama, or to scan a workspace codebase, synthesize tools/guides/dataset, fine-tune a LoRA brain via ola-local-model-hub, and wire llama-server sidecar, RBAC three-gate endpoints, and a floating assistant widget.
---

# Project Brain Builder

编排 **「类 Ollama 下载即用」** 与 **「读代码 → 产契约与手册 → 合成数据集 → 调插件微调 → 端侧接入 → 5 类冒烟」** 两条完整闭环，联动内置插件 `ola-local-model-hub`（工具前缀 `extension__ola-local-model-hub__<tool>`）。

## 前置检查

1. 确认 `ola-local-model-hub` 已在 **Settings → Extensions** 启用，且配置了 `endpoint` 与 `apiToken`（密钥保存在 `extension-secret-store`，严禁输出到对话或文件）。
2. 先调用 `local_hub_health` 确认后端服务连通、显存/磁盘余量与当前运行模型。
3. **硬性安全红线**：
   - 严禁将任何 `.gguf` 权重文件提交到 Git。
   - 删除模型（`local_hub_delete_model`）、启动/停止推理、创建微调任务、启动训练与导出均属变更操作，执行前需让用户知情或明确确认；删除模型必须先获人工确认后才传 `confirm: true`。
   - 端侧 `llama-server` 只能绑定 `127.0.0.1` + Bearer Token，并显式开启 `--skip-chat-parsing`。

---

## 链路 1：类 Ollama 本地模型下载与一键推理

适用场景：用户说“帮我下载 Qwen2.5-1.5B 本地模型并用它聊天”或“查看/切换/清理本地模型”。

1. **查看本地模型**：调用 `local_hub_list_models` 检查目标模型是否已在库中（区分 `base_hf` 底座与 `gguf` 推理模型）。
2. **拉取模型（如缺失）**：调用 `local_hub_pull_model`，优先使用插件默认 `modelSource`（国内推荐 `modelscope`，其次 `hf-mirror` / `huggingface`），支持断点续传。
3. **轮询进度**：循环调用 `local_hub_pull_status`（省略 `jobId` 时自动读取最近一次任务），直到状态完成且校验通过。
4. **一键拉起与绑定 Ola**：
   - **本机模式（`mode: "local"`）**：调用 `local_hub_serve_model` 导出并校验 `localLlmManifest`，提示用户或主进程通过 `local-llm:import-gguf` 导入 `~/.ola/models/`，随后即可在模型切换器 / Ola-AI 中直接选用。
   - **远程算力模式（`mode: "remote"`）**：调用 `local_hub_serve_model` 获取内网 OpenAI-compatible 端点，作为局域网本地 Provider 接入 Ola。
5. **停止与清理**：不用时调用 `local_hub_stop_model` 释放显存；需要释放磁盘时先经用户确认再调用 `local_hub_delete_model({ modelId, confirm: true })`。

---

## 链路 2：读代码 → 微调专属大脑 → 集成回项目（5 阶段 SOP）

适用场景：用户在业务项目工作空间（如 `Ola-admin`）说“调用本地模型插件，给当前项目集成一个小模型大脑”。

### Stage 1：扫代码产契约与零向量库手册

1. 扫描当前工作空间的后端路由、Handler、DTO、RBAC 权限常量、前端页面路由与文档。
2. 生成以下两份产物并写入 `.ola-brain/`：
   - `.ola-brain/tools.json`：工具契约列表（唯一工具名、中文描述、JSON Schema `inputSchema`、必填参数 `required`、`readOnly` 标记、所需 RBAC 权限码）。
   - `.ola-brain/guides.json`：严格符合 `references/guides-schema.json` 的结构化操作手册（无向量库依赖，支持关键词/路由精确匹配与界面高亮选择器）。
   - `.ola-brain/system.txt`：简洁明确的小模型路由系统提示词（限定只输出受控工具调用、`show_guide`、`ask_user` 或 `unknown`）。
3. **人工确认门禁**：向用户展示拟开放的只读/写工具清单、RBAC 映射与手册覆盖范围，确认后再进入 Stage 2。

### Stage 2：按 65/25/10 黄金配比合成并校验数据集

1. 严格阅读并遵循 `references/dataset-synthesis-rules.md` 合成 `.ola-brain/dataset.jsonl`：
   - **65% 调度与配置生成（`dispatch`）**：真实业务参数提取、只读查询、写操作结构化参数生成。
   - **25% 操作手册引导（`guide`）**：映射至 `show_guide`，命中 `.ola-brain/guides.json` 中存在的 `guideId`。
   - **10% 安全闸门与兜底升级（`safety`）**：缺参追问（`ask_user`）、高危/越权拦截、领域外或不确定意图升级（`unknown`）。
   - 保持 **0 重复查询、0 矛盾空参、0 非法工具名**，并补充硬负样本。
2. 运行零依赖校验脚本（必须退出码为 `0`）：

```bash
python3 resources/skills/project-brain-builder/scripts/validate_brain_dataset.py \
  --tools .ola-brain/tools.json \
  --guides .ola-brain/guides.json \
  --dataset .ola-brain/dataset.jsonl
```

如需强制校验 65/25/10 比例容差，追加 `--strict-ratio`；如需机器可读报告，追加 `--json`。

### Stage 3：调用 `ola-local-model-hub` 自动微调与导出入库

1. 调用 `local_hub_list_models({ kind: "base_hf" })` 检查目标底座是否就绪；若缺失则先调用 `local_hub_pull_model` 并轮询 `local_hub_pull_status`。
2. 调用 `local_hub_create_project` 上传 `.ola-brain/system.txt`、`.ola-brain/tools.json` 与 `.ola-brain/dataset.jsonl`。
3. 调用 `local_hub_check_dataset` 执行服务端体检，通过后再继续。
4. 调用 `local_hub_start_train` 启动 `hf_peft` LoRA 训练（默认 `autoTune: true`，由服务端按显存计算安全 `batch_size` / `grad_accum` / `bfloat16`）。
5. 轮询 `local_hub_run_status` 查看进度、实时 loss 与日志尾行。
6. 训练完成后调用 `local_hub_eval_and_export`：
   - 自动跑 Base vs SFT 三段评测。
   - **只有通过 `release_gate` 才导出双量化 GGUF（默认 `Q8_0,Q4_K_M`）** 并自动注册进本地模型库。
   - 未通过闸门时回到 Stage 2 针对弱项补样本，禁止强行上线。

### Stage 4：写入目标项目接入层

严格遵循 `references/rbac-three-gate-spec.md` 在目标项目落地三层接入：

1. `deploy/llama-sidecar/`：内网 `llama-server` 启动脚本与配置（强制 `127.0.0.1` + Bearer Token + `--skip-chat-parsing`，严禁把 `.gguf` 提交进仓库）。
2. `server/brain/`：提供 `/api/brain/dispatch` 与 `/api/brain/execute`，完整实现**三道零信任 RBAC 权限闸门**：
   - Gate 1：推理前动态工具裁剪（按当前用户权限剔除无权工具）。
   - Gate 2：执行时原态用户 JWT 透传（禁止用服务端超管 Token 代执行）。
   - Gate 3：写操作 Diff 预览确认与不可篡改审计日志。
3. `src/components/ola-brain/`：悬浮助手 `OlaBrainWidget`，负责渲染 `.ola-brain/guides.json` 图文步骤高亮、参数追问卡片、写操作 Diff 确认与 `unknown` 升级提示。

### Stage 5：5 类冒烟验收

逐项执行并记录结果：

1. **只读查询**：带参工具调用准确返回真实业务数据。
2. **写操作 Diff 确认**：未确认前绝不落库，展示变更 Diff，确认后才调用 `/api/brain/execute`。
3. **RBAC 越权硬拦截**：低权限账号在 Gate 1 不可见且 Gate 2 直接返回 `403`（即使伪造 tool call）。
4. **`show_guide` 手册高亮**：命中的 `guideId` 正确渲染步骤并高亮对应页面元素。
5. **`unknown` 兜底升级**：领域外/高歧义问题不乱调工具，正确提示转交云端大模型或人工。

## 参考资料与脚本

- `references/dataset-synthesis-rules.md`：65/25/10 黄金配比、0 矛盾空参、硬负样本规范。
- `references/rbac-three-gate-spec.md`：SaaS 零信任三道权限闸门与 Sidecar 安全规范。
- `references/guides-schema.json`：零向量库操作手册 JSON Schema。
- `scripts/validate_brain_dataset.py`：纯 Python 标准库零依赖校验脚本。
