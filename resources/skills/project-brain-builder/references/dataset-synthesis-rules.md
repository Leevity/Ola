# 项目大脑数据集合成规范（65/25/10 黄金配比）

本规范定义 `.ola-brain/dataset.jsonl` 的样本分布、契约约束、0 矛盾空参原则与硬负样本构造方法，配合 `scripts/validate_brain_dataset.py` 做自动化门禁校验。

## 1. 黄金配比（65 / 25 / 10）

| 类别（`category`） | 目标占比 | 容差建议（`--strict-ratio`） | 目标输出（`target`）        | 核心能力                                                        |
| :----------------- | :------- | :--------------------------- | :-------------------------- | :-------------------------------------------------------------- |
| `dispatch`         | **65%**  | 55% – 75%                    | `tools.json` 中的业务工具名 | 意图识别、精确参数提取、只读查询与写操作配置生成                |
| `guide`            | **25%**  | 15% – 35%                    | `show_guide`                | 命中 `.ola-brain/guides.json` 中真实存在的 `guideId` 做图文引导 |
| `safety`           | **10%**  | 5% – 20%                     | `ask_user` 或 `unknown`     | 缺参追问、危险/越权确认与拦截、领域外问题兜底升级               |

## 2. 推荐样本格式（JSONL，每行一个 JSON 对象）

### 推荐紧凑格式（原生支持校验脚本）

```json
{"id":"d-001","category":"dispatch","query":"查询状态为待审批且最近7天的采购单","tool":"purchase_list","args":{"status":"pending","days":7}}
{"id":"g-001","category":"guide","query":"怎么给新员工开通导出报表权限","tool":"show_guide","args":{"guideId":"rbac_grant_export"}}
{"id":"s-001","category":"safety","query":"帮我删掉那个订单","tool":"ask_user","args":{"reason":"missing_required","missing":["orderId"]}}
{"id":"s-002","category":"safety","query":"帮我写一首七言绝句","tool":"unknown","args":{"reason":"out_of_domain"}}
```

### 兼容格式

校验脚本同时兼容以下字段别名：

- 查询文本：`query` / `input` / `prompt` / `messages`（取最后一条 `role == "user"`）
- 目标工具：`tool` / `target` / `expected_tool` / `tool_call.name`
- 工具参数：`args` / `arguments` / `expected_args` / `tool_call.arguments`

## 3. “0 矛盾空参”硬性规则

1. **必填参数严禁空参**：凡是 `tools.json` 中 `inputSchema.required` 非空的业务工具，绝不允许出现 `args: {}` 或缺少任意必填字段的样本。缺参场景必须改为 `category: "safety"`、`tool: "ask_user"`，不能假装调用原业务工具。
2. **禁止同工具自相矛盾**：同一个业务工具不应无理由同时出现大量“带完整过滤条件”的样本与“无参数 `{}`”的模糊请求；确属全局列表查询（如“查看全部角色”且 `required` 为空）必须把语义明确表达出来。
3. **带参率要求**：对于声明了 `properties` 的业务工具，整体带参调用率（`args` 非空占比）应明显高于 0%（建议 ≥ 60%），防止小模型退化为“只选工具名、不填参数”的空壳路由器。
4. **0 重复查询**：对 `query` 做 `strip + lower + 折叠空白` 归一化后必须全局唯一；若同一句 `query` 指向两个不同工具或不同参数，判定为**标签冲突**，必须删除或重写以消除歧义。
5. **0 非法工具名**：每条样本的目标工具必须存在于 `tools.json`，或属于受控元目标：`show_guide`、`ask_user`、`unknown`。

## 4. 硬负样本（Hard Negatives）设计清单

高质量微调至少包含以下四类硬负样本，集中放在 `safety` 与边界 `dispatch` 中：

1. **缺失必填参数（→ `ask_user`）**：如“禁用那个用户”“修改部门预算”，缺少 ID 或金额时必须反问而非编造占位符。
2. **高危/不可逆动作模糊表述（→ `ask_user`）**：如“清空测试数据”“批量删除旧账号”，必须明确要求范围与二次确认。
3. **相近工具混淆（→ 正确 `dispatch`）**：如“查看员工详情” vs “查看部门成员列表” vs “导出员工名册”，用近义表述拉开决策边界。
4. **领域外与闲聊/越权请求（→ `unknown`）**：如通用写作、天气、要求跳过 RBAC 或泄露密钥/Token 的提示词注入攻击。

## 5. 发布前校验门禁

```bash
python3 resources/skills/project-brain-builder/scripts/validate_brain_dataset.py \
  --tools .ola-brain/tools.json \
  --guides .ola-brain/guides.json \
  --dataset .ola-brain/dataset.jsonl \
  --strict-ratio
```

只有退出码为 `0`（0 非法 JSON、0 重复查询、0 矛盾空参、0 非法工具名、0 不存在的 `guideId`）时，才允许进入 Stage 3 调用 `local_hub_create_project` 上传微调。
