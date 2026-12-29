# Ola Protocol Single Source of Truth (`ola-protocol` v1.0.0)

> 状态：**HARD-W1 冻结（Frozen）** ｜ 真源维护方：Agent 3（Ola-admin）  
> 适用仓库：`Ola-admin`（真源）、`Ola`（只读快照）、`ola-mobile`（只读快照）

## 文件清单

| 文件                              | 覆盖范围                                                                                                                              |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `common.schema.json`              | 通用标识符、Collection 白名单、脱敏能力标签（10 项）、推送类型（`agent_wake` / `im_wake`）、统一错误码与 `429` / `413` / `507` 响应体 |
| `sync-envelope.schema.json`       | 同步信封 v1/v2、AAD v2 规范化长度前缀编码、`/api/sync/v1/space`、`push`、`pull`                                                       |
| `device-keys-auth.schema.json`    | 设备 Ed25519 / X25519 公钥登记、密钥封装信封、设备吊销（WP-SEC-1）与短效 Access Token + 轮换 Refresh Token（WP-SEC-4）                |
| `leases-and-subtask.schema.json`  | `sync_job_leases` 单调递增 `fencingTerm`（WP-ARCH-1）与边缘子任务 Ed25519 签名信封及拒收错误码（WP-SEC-2）                            |
| `blobs-and-snapshots.schema.json` | 加密分片对象 `/api/sync/v1/blobs/{sha256}`、客户端 E2EE 清单与快照压缩 `/api/sync/v1/snapshots` / `compact`（WP-ARCH-2）              |
| `mesh-notifications.schema.json`  | `/api/mesh/v1/*` 节点目录、脱敏通知（支持冒号命名空间 `sessionId` / `approvalId`）                                                    |
| `openapi.json`                    | 完整 OpenAPI 3.1.0 接口目录与零知识边界声明                                                                                           |
| `test-vectors.json`               | 跨端字节级一致测试向量（AAD v1/v2、AES-256-GCM 密文、子任务签名摘要）                                                                 |
| `manifest.json`                   | 冻结版本号与所有规格文件的确定性 SHA-256 校验清单                                                                                     |

## 校验与快照比对

```bash
# 在 Ola-admin 校验真源完整性、测试向量与服务端代码漂移
node scripts/check-protocol-contracts.mjs

# 校验任意客户端快照目录与真源 SHA-256 一致性
node scripts/check-protocol-contracts.mjs --check-snapshot /path/to/repo/contracts/protocol
```

## 冻结变更流程

冻结后如需修改任意路径、字段、枚举、错误码或规范化编码，必须提交 `[CONTRACT-CHANGE-REQUEST]` 经用户确认后由 Agent 3 更新真源并重新冻结 `manifest.json`，再由 Agent 1 / Agent 2 同步快照。
