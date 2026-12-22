# SaaS 零信任三道权限闸门规范（RBAC Three-Gate Spec）

将小模型大脑（`llama-server` Sidecar）接入任意多租户/RBAC SaaS 业务系统时，**严禁信任小模型的任何输出**。模型仅承担“意图路由与参数草案生成”职责，所有安全边界必须在后端 `server/brain/` 以确定性代码强制执行。

## 0. Sidecar 进程安全基线（`deploy/llama-sidecar/`）

- 仅监听回环地址：`--host 127.0.0.1 --port <internal-port>`，严禁暴露 `0.0.0.0` 到公网或办公网。
- 强制开启随机启动 Token（环境变量注入，严禁硬编码），后端调用 Sidecar 时携带 `Authorization: Bearer <SIDECAR_TOKEN>`。
- 强制传入 `--skip-chat-parsing`，避免 `llama-server` 的内置模板解析器截断或改写小模型的结构化路由 JSON。
- 权重 `.gguf` 文件存放于独立数据目录或对象存储，严禁提交到业务代码仓库 Git。

---

## 1. 第一道闸门：推理前动态工具裁剪（Pre-Inference Tool Pruning）

在调用 Sidecar 进行 `/api/brain/dispatch` 推理之前：

1. 从当前请求已验证的会话上下文解析用户权限集 `userPermissions`（严禁读取前端请求体自报的角色或权限字段）。
2. 从工具注册表 `.ola-brain/tools.json` 中过滤：仅保留用户同时拥有全部 `requiredPermissions` 的工具，以及安全元目标（`show_guide`、`ask_user`、`unknown`）。
3. 将裁剪后的工具列表注入推理 prompt；同时在推理返回后**再次校验** `predictedTool ∈ allowedTools`：
   - 若模型幻觉或被提示词注入诱导输出无权工具，后端必须立即拦截并返回 `403`（`code: "BRAIN_TOOL_FORBIDDEN"`），不得透传执行。

```text
userJWT -> verify & extract userPermissions
allowedTools = tools.filter(t => t.requiredPermissions ⊆ userPermissions)
result = callSidecar(query, allowedTools)
if result.tool not in (allowedTools ∪ {show_guide, ask_user, unknown}):
    audit("deny_post_pruning", user, result.tool)
    return 403
```

---

## 2. 第二道闸门：执行时原态用户 JWT 透传（Original User JWT Passthrough）

在 `/api/brain/execute` 调用真实业务 API/Handler 时：

1. **原态透传**：必须把发起请求的用户原始 `Authorization: Bearer <USER_JWT>` 原样透传给下游业务服务，由业务层原有的 RBAC、租户隔离（`tenant_id`）和数据范围（部门/本人）拦截器独立二次校验。
2. **禁止提权代执行**：严禁使用服务级 Admin Token、内部免鉴权端口或超级账号绕过用户权限执行工具调用。
3. **参数与身份字段隔离**：严禁允许模型输出或覆盖 `userId`、`tenantId`、`orgId`、`role`、`isAdmin` 等身份锚点字段——这些字段必须强制从服务端验签后的 JWT 中提取并覆盖。

```text
// 伪代码：安全参数绑定
safeArgs = stripKeys(args, ["userId", "tenantId", "orgId", "role", "isAdmin", "permissions"])
execResult = downstreamClient.invoke(tool, safeArgs, {
  headers: { Authorization: incomingUserAuthHeader } // 原态透传
})
```

---

## 3. 第三道闸门：写操作 Diff 确认与审计日志（Write Diff Confirmation & Audit）

对于任何 `readOnly !== true` 的变更工具（创建、修改、删除、审批、授权、导出敏感数据等）：

1. **两阶段提交（Dispatch → Confirm → Execute）**：
   - `/api/brain/dispatch` 只生成**待确认动作草案**与一次性 `confirmationId`（绑定 `userId`、`tenantId`、`tool`、`argsHash`、`expiresAt` ≤ 5 分钟），**严禁直接落库**。
   - 必须计算并向前端 `OlaBrainWidget` 返回结构化 **Diff 预览**（`before` / `after` / `summary` / `impactScope` / `riskLevel`）。
   - 用户点击确认后，前端携带 `confirmationId` 调用 `/api/brain/execute`；服务端校验：
     - `confirmationId` 存在、未过期、未使用（单次消费防重放）。
     - `confirmation.userId === currentUser.id` 且 `confirmation.tenantId === currentUser.tenantId`。
     - 实际执行参数哈希与签发时 `argsHash` 完全一致。
2. **不可篡改审计日志**：无论是只读查询、写操作执行成功/失败，还是闸门拦截，均必须写入结构化审计记录：
   - 必备字段：`auditId`、`timestamp`、`tenantId`、`userId`、`traceId`、`phase`（`dispatch` | `confirm` | `execute` | `deny`）、`tool`、`readOnly`、`argsSummary`（**脱敏后**，严禁记录 Token/密码/身份证/银行卡原文）、`decision`（`allow` | `deny`）、`statusCode`、`reason`。

## 4. 接口最小契约

| 接口                  | 方法   | 鉴权     | 职责                                                                                                                           |
| :-------------------- | :----- | :------- | :----------------------------------------------------------------------------------------------------------------------------- |
| `/api/brain/dispatch` | `POST` | 用户 JWT | Gate 1 工具裁剪 → 调 Sidecar → 校验结果 → 只读返回直执行建议 / 写操作返回 Diff 与 `confirmationId` / `show_guide` 返回手册卡片 |
| `/api/brain/execute`  | `POST` | 用户 JWT | 校验 `confirmationId`（写操作）→ Gate 2 原态 JWT 透传执行 → Gate 3 写审计日志                                                  |

## 5. 冒烟验收必测项

- 低权限用户请求高权限工具：Gate 1 裁剪后不可见；即使伪造请求直打 `/api/brain/execute` 也必须返回 `403` 且产生 `deny` 审计日志。
- 篡改写操作参数重放 `confirmationId`：必须返回 `409` / `403` 拒绝执行。
- 跨租户 `confirmationId` 重放：必须返回 `403` 拒绝执行。
- 审计日志检索：不得包含明文 JWT、Sidecar Token 或敏感密钥字段。
