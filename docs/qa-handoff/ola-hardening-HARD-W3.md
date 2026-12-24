# Ola 桌面端安全与架构加固交接单 — HARD-W3

- **波次**：HARD-W3
- **负责 Agent**：Agent 1（桌面端 Ola + 无头 ola-node）
- **仓库**：`/Volumes/WorkDisk/vibecoding/Ola`
- **分支**：`feat/hardening-ola-w3`
- **基线提交**：`762b987`（`feat/hardening-ola-w2`）
- **本波次提交**：
  - `26740d6` — `feat(hardening-sec2): add Ed25519 subtask signing, anti-replay, execution policy engine, and systemd sandbox`（WP-SEC-2）
  - `a19714b` — `feat(hardening-arch1): wire atomic fencing_term and persistent max_seen_term anti-split-brain guard`（WP-ARCH-1）

## 1. WP 完成清单

### WP-SEC-2（Mesh 子任务签名验签、防重放、策略引擎与 systemd 沙箱）
- **Ed25519 签名与验签**（`src/main/orchestrator/subtask-command-security.ts`）：严格对齐 `contracts/protocol/leases-and-subtask.schema.json` 的 `ola-subtask-sig-v1` 长度前缀 SHA-256 摘要，与 `test-vectors.json` 字节级一致；校验 ±5 分钟时间窗、已吊销设备拒收、LRU+TTL 持久化防重放缓存（仅在验签与 term 校验通过后写入 nonce），完整输出冻结错误码（`UNSIGNED_COMMAND`、`INVALID_SIGNATURE`、`ISSUER_DEVICE_REVOKED`、`COMMAND_EXPIRED`、`COMMAND_REPLAYED`、`STALE_COORDINATOR_TERM`）。
- **执行策略引擎与超时保护**（`src/main/orchestrator/execution-policy-engine.ts`）：默认 `standard` 模式，通过 `fs.realpathSync` 规范化路径阻止 `..` 穿越与符号链接逃逸工作区（`WORKSPACE_ESCAPE_DENIED`）；对破坏性命令（`rm -rf`、`git reset --hard` 等）、凭据文件访问及外部网络写操作强制审批门禁（`APPROVAL_REQUIRED`）；提供 `runWithCommandTimeout` 超时中断保护。
- **Linux `ola-node` systemd 最小权限加固**（`packaging/ola-node/ola-node.service`、`packaging/ola-node/install.sh`）：专用非 root 系统用户 `ola-node`、`UMask=0077`、`NoNewPrivileges=yes`、`ProtectSystem=strict`、`PrivateTmp=yes`、`ProtectHome=yes`、`RestrictSUIDSGID=yes`、`ProtectKernelTunables=yes`、`ProtectControlGroups=yes`、`ReadWritePaths=/var/lib/ola-node`、`CPUQuota=200%`、`MemoryMax=1G`、`TasksMax=128` 及 `LoadCredential` 凭据注入。

### WP-ARCH-1（原子 `fencing_term` 与执行节点防脑裂）
- **持久化 `max_seen_term` 存储**（`src/main/orchestrator/fencing-term-store.ts`）：按 `jobId` 持久化单调递增 `maxSeenTerm`（`0600` 原子落盘），拒绝任何 `fencingTerm < maxSeenTerm` 的旧任期指令并返回 `STALE_COORDINATOR_TERM`。
- **全链路接线**：`CronLeaseClient`（`src/main/cron/cron-lease-client.ts`）解析服务端返回的 `fencingTerm`；`EdgeOrchestrator`（`src/main/orchestrator/orchestrator.ts`）与 `HeadlessNodeCoordinator`（`src/node/node-coordinator.ts`）接入 `FencingTermStore` 与 `verifyIncomingSubtask`，重启后仍能拦截旧主控指令。

## 2. 防回退护栏核对
- **G1–G3**：未改动任何媒体下载、窗口清理或协议注册逻辑。
- **G10**：全部单测使用 `os.tmpdir()` 隔离目录，未触碰 `~/.ola/config.json`。

## 3. 自测证据
- `npm run typecheck` & `npm run typecheck:runtime`：0 错误
- `npx vitest run tests/runtime/sec-2-command-signing-sandbox.test.ts tests/runtime/arch-1-fencing-term.test.ts tests/runtime/cron-lease-client.test.ts tests/runtime/phase4-unification.test.ts`：**4 files / 14 tests PASS**
- 待真机验证（Linux）：在 Linux 宿主机执行 `packaging/ola-node/install.sh` 后核验 `systemd-analyze security ola-node.service` 与非 root 用户运行。
