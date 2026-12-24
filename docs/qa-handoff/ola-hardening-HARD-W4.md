# Ola 桌面端安全与架构加固交接单 — HARD-W4（最终收口）

- **波次**：HARD-W4（含 HARD-W1 ~ HARD-W4 全量回归与跨端契约最终漂移核验）
- **负责 Agent**：Agent 1（桌面端 Ola + 无头 ola-node）
- **仓库**：`/Volumes/WorkDisk/vibecoding/Ola`
- **分支**：`feat/hardening-ola-w4`
- **基线提交**：`2094a41`（`feat/hardening-ola-w3`）
- **本波次提交**：
  - `fadae79` — `feat(hardening-arch2): implement chunked encrypted blob store and checkpoint snapshot compaction`（WP-ARCH-2）
  - `0726ef3` — `feat(hardening-arch4): extract @ola/core-runtime host adapters and zero-electron boundary check`（WP-ARCH-4）

## 1. WP 完成清单

### WP-ARCH-2（分片加密对象与检查点快照压缩）
- **分片加密对象存储**（`src/main/sync/encrypted-blob-store.ts`）：严格对齐 `contracts/protocol/blobs-and-snapshots.schema.json`，每对象独立生成 32B `objectKey`，按 ≤ 4 MiB 分片并以 AES-256-GCM 加密（AAD 绑定分片序号与明文长度），以密文 SHA-256 寻址上传；客户端将 `EncryptedBlobManifest` 写入 E2EE 同步记录信封；懒加载下载时先校验密文 SHA-256（篡改即抛 `BlobHashMismatchError`）再解密重组。
- **检查点快照与压缩恢复**（`src/main/sync/snapshot-compaction-client.ts`）：生成 v2 加密快照信封并调用 `registerSnapshot` / `requestCompact`；提供 `recoverCollectionFromResetRequired` 在服务端返回 `resetRequired: true` 时拉取并解密最新加密快照，恢复状态并从 `coveredUpToSeq` 续拉增量。

### WP-ARCH-4（`@ola/core-runtime` 抽离与零 `electron` 边界校验）
- **核心运行时包**（`packages/core-runtime/package.json`、`src/host-adapters.ts`、`src/index.ts`）：定义 `SecretStoreAdapter`、`FsAdapter`、`NotificationAdapter`、`MediaDownloadAdapter` 与 `CoreRuntimeHostAdapters` 平台无关宿主接口，统一导出协议常量、E2EE v2、分层密钥、分片/快照、子任务签名/策略、fencing term、编排器与无头密钥加载模块。
- **零 `electron` 导入门禁**（`scripts/check-core-runtime-boundary.mjs`）：扫描全部 21 个核心运行时与 `ola-node` 文件，禁止静态/动态 `electron` 导入，并附带负向单测验证。

## 2. 防回退护栏最终核对
- **G1**：`media:task-download` 与 `fs:save-image` 行为未改动；`tests/runtime/media-win5-download.test.ts` **14/14 PASS**。
- **G2**：`src/main/window-ipc.ts` 全程未改动。
- **G3**：`src/main/index.ts` 中 `ola-media` 特权流媒体协议注册完整保留。
- **G9 / UI 回归**：`ui-d1` ~ `ui-d5` **5 files / 19/19 PASS**；`npm run typecheck` + `npm run typecheck:runtime` 0 错误。
- **G10**：全部单测使用 `os.tmpdir()` 隔离目录，未触碰 `~/.ola/config.json`。
- **只读仓库**：`Ola-admin` 与 `ola-mobile` 全程未做任何写入或 git 变更。

## 3. 全量自测证据
- `node scripts/check-protocol-drift.mjs`：**PASS**（protocol v1.0.0，8 份规格文件 + `test-vectors.json` + TS 常量 + `router-contract.v5.json` + 与 `Ola-admin/docs/protocol/` 字节级 SHA-256 一致）
- `node scripts/check-core-runtime-boundary.mjs`：**PASS**（21 个核心运行时与 `ola-node` 文件，0 `electron` 导入）
- `npm run typecheck && npm run typecheck:runtime`：**PASS**（0 错误）
- Vitest 全量加固与回归套件：**16 files / 75/75 tests PASS**
  - 加固专项（8 files / 34 tests）：`sec-3` (7)、`arch-3` (4)、`sec-1` (6)、`sec-5` (6)、`sec-2` (4)、`arch-1` (2)、`arch-2` (2)、`arch-4` (3)
  - 护栏与既有回归（8 files / 41 tests）：`media-win5-download` (14)、`cron-lease-client` (2)、`phase4-unification` (6)、`ui-d1` ~ `ui-d5` (19)

## 4. 四波次分支与提交汇总
| 波次 | 分支 | 包含 WP | 交接单 |
| --- | --- | --- | --- |
| HARD-W1 | `feat/hardening-ola-w1` | WP-SEC-3 (`ef65c8d`), WP-ARCH-3 (`13426a5`) | `docs/qa-handoff/ola-hardening-HARD-W1.md` |
| HARD-W2 | `feat/hardening-ola-w2` | WP-SEC-1 (`fe9215b`), WP-SEC-5 (`807d16a`) | `docs/qa-handoff/ola-hardening-HARD-W2.md` |
| HARD-W3 | `feat/hardening-ola-w3` | WP-SEC-2 (`26740d6`), WP-ARCH-1 (`a19714b`) | `docs/qa-handoff/ola-hardening-HARD-W3.md` |
| HARD-W4 | `feat/hardening-ola-w4` | WP-ARCH-2 (`fadae79`), WP-ARCH-4 (`0726ef3`) | `docs/qa-handoff/ola-hardening-HARD-W4.md` |

## 5. 待真机验证项
- **Linux**：在 Linux 宿主机运行 `packaging/ola-node/install.sh`，核验 `ola-node` 非 root 运行、`LoadCredential` 凭据注入及 `systemd-analyze security ola-node.service`。
- **Windows / macOS 打包态**：在 Electron 打包后验证生产 CSP 下 `ola-media:` 视频流播放与 `media:task-download` 原生另存为对话框。
