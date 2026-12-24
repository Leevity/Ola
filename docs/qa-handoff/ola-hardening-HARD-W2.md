# Ola 桌面端安全与架构加固交接单 — HARD-W2

- **波次**：HARD-W2
- **负责 Agent**：Agent 1（桌面端 Ola + 无头 ola-node）
- **仓库**：`/Volumes/WorkDisk/vibecoding/Ola`
- **分支**：`feat/hardening-ola-w2`
- **基线提交**：`82801c3`（`feat/hardening-ola-w1`）
- **本波次提交**：
  - `fe9215b` — `feat(hardening-sec1): implement E2EE envelope v2 canonical AAD, hierarchical keys, and revocation DEK rotation`（WP-SEC-1）
  - `807d16a` — `feat(hardening-sec5): add safeStorage vault migration and ola-node 0600/LoadCredential enforcement`（WP-SEC-5）

## 1. WP 完成清单

### WP-SEC-1（E2EE 密钥体系与信封 v2）
- **信封 v2 与规范化 AAD**（`src/main/sync/account-sync-crypto.ts`）：实现严格对齐 `contracts/protocol/sync-envelope.schema.json` 的长度前缀编码 `buildAccountSyncAadV2`（`ola-sync-aad-v2` + `accountId`, `collection`, `recordId`, `baseVersion`, `keyVersion`, `nonce`）与 `encryptAccountSyncEnvelopeV2`；`decryptAccountSyncEnvelope` / `decodeEnvelopeFromBase64` 同时兼容 v1 历史记录与 v2 新记录。
- **分层密钥与吊销轮换**（`src/main/sync/hierarchical-key-manager.ts`）：新增零 Electron 依赖的密钥体系模块，包含设备 Ed25519 + X25519 密钥对、ARK 与一次性高熵恢复码加解密封装（PBKDF2-SHA256 210k + AES-256-GCM）、按 collection 派生 DEK（HKDF-SHA256）、历史 ASK → epoch 1 平滑迁移、设备吊销触发 `keyVersion + 1` 新 DEK 生成并仅向活跃设备以 `X25519-HKDF-A256GCM` 封装分发。
- **同步适配器接入**（`src/main/sync/account-sync-adapter.ts`）：默认写入 v2 信封（可配 `envelopeVersion`），新增 `getSyncKeyByVersion` 支持多代 DEK 历史记录解密与冲突合并。

### WP-SEC-5（桌面端与无头节点本地密钥存储加固）
- **统一安全密钥库与非破坏性迁移**（`src/main/credentials/hardened-secret-vault.ts`）：优先使用 Electron `safeStorage`，当系统不可用时显式告警并降级至 `0600` AES-256-GCM 保护文件（绝不静默明文）；`migratePlaintextSecretsToVault` 严格执行“读取 → 写入加密库 → 回读校验一致 → 原子清理明文”四步流程，校验失败时原明文完整保留。
- **ola-node 0600 启动门禁与 systemd LoadCredential**（`src/node/node-secret-loader.ts`、`src/node/ola-node.ts`）：启动读取 `node-identity.json` 或密钥文件前校验 POSIX 权限 `(mode & 0o077) === 0`，若为 `0644`/`0640` 等过宽权限直接抛出 `INSECURE_KEY_FILE_PERMISSIONS` 拒绝启动；支持 `$CREDENTIALS_DIRECTORY/ola-access-token` 与 `ola-device-token` 凭据注入，避免命令行参数暴露 token。

## 2. 防回退护栏核对
- **G1–G3**：未改动任何媒体下载、窗口清理或协议注册逻辑。
- **G10**：全部单测使用 `os.tmpdir()` 隔离目录，未触碰 `~/.ola/config.json`。
- **日志脱敏**：密钥、恢复码与 token 均不输出到日志。

## 3. 自测证据
- `npm run typecheck` & `npm run typecheck:runtime`：0 错误
- `npx vitest run tests/runtime/sec-1-e2e-envelope-v2.test.ts tests/runtime/sec-5-secret-storage.test.ts tests/runtime/phase4-unification.test.ts`：**3 files / 18 tests PASS**
  - 含 `contracts/protocol/test-vectors.json` 字节级一致验证、AAD 6 字段逐项篡改拒收、分隔符注入防御、v1/v2 共存、吊销后 DEK 轮换、safeStorage / `0600` 降级、非破坏性迁移及回滚、`ola-node` `0644` 拒启与 `LoadCredential` 注入。
