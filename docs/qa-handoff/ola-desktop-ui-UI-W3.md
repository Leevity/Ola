# Ola 桌面端 UI 升级交接单 · UI-W3（WP-UI-D5）

## 1. 基线与提交
| 起始 HEAD | 分支 | 提交（哈希 + 说明） | 工作区状态 | 确认未推送 |
|---|---|---|---|---|
| `0243938`（`feat/ola-ui-wp-d4`） | `feat/ola-ui-wp-d5` | `212c9a0` `feat(ui-d5): 3-tier left sidebar IA, unified StatusBadge, and redacted Mesh node badge` | 仅保留未跟踪计划文件与历史验收报告，业务代码干净 | 确认未执行 `git push` |

## 2. 完成的 WP
| WP | 状态 | 说明 |
|---|---|---|
| WP-UI-D5 | 完成 | 左侧栏按「全局主助手 / 项目工作区 / 工具库」三层结构清晰分层，100% 保留既有入口与快捷键；新增跨端统一胶囊样式 `StatusBadge` 与 `status-badge-model.ts`（6 类状态色在浅色/深色模式下均保证高对比度，且内置本地路径清洗）；小欧助理顶部保留动态助手名称、「本地运行中」绿点与「本地 0.5B」标签；`TitleBar` 顶部接入脱敏 Mesh 多节点在线徽章（仅消费在线计数与脱敏能力标签，无节点时自动隐藏，绝不暴露本地路径） |

## 3. 改动文件
| 文件 | 新增 / 修改 | 改动摘要 | 是否与功能 WP 重叠 |
|---|---|---|---|
| `src/renderer/src/lib/status-badge-model.ts` | 新增 | 6 类统一状态徽章语义样式、本地路径防泄露清洗函数 `sanitizeBadgeText`、Mesh 节点脱敏摘要 `buildMeshNodesBadgeSummary` | 否 |
| `src/renderer/src/components/ui/StatusBadge.tsx` | 新增 | 统一“状态点 + 短标签”胶囊组件（支持点击与无障碍语义） | 否 |
| `src/renderer/src/components/layout/WorkspaceSidebar.tsx` | 修改 | 按「全局主助手 / 项目工作区 / 工具库」三层重组左侧栏，保留全部既有入口 | 否 |
| `src/renderer/src/components/ola-ai/OlaAIModal.tsx` | 修改 | 顶部引擎状态与本地模型标签接入统一 `StatusBadge`，保留「本地运行中」绿点与「本地 0.5B」，不写死助手名称 | 否 |
| `src/renderer/src/components/layout/TitleBar.tsx` | 修改 | 顶部接入可选 Mesh 多节点状态徽章（仅在线计数 + 脱敏能力标签，无节点时隐藏） | 否 |
| `tests/runtime/ui-d5-sidebar-badges.test.ts` | 新增 | 6 类徽章浅/深色样式、本地路径清洗与 Mesh 脱敏摘要单测（3 条） | 否 |

## 4. 定位结果与入口对照表
| 计划中标注“按实际路由定位”的项 | 实际文件路径 |
|---|---|
| 左侧栏组件 | `src/renderer/src/components/layout/WorkspaceSidebar.tsx`、`ToolLibrary.tsx` |
| 顶部状态栏组件 | `src/renderer/src/components/layout/TitleBar.tsx` |
| 小欧助理页面 / 弹窗 | `src/renderer/src/components/ola-ai/OlaAIModal.tsx`、`OlaAIChatPane.tsx` |

### 左侧栏三层入口对照表（全部原入口可达）
| 层级 | 分区标识 | 包含入口 |
|---|---|---|
| Tier 1：全局主助手 | `data-sidebar-tier="global-assistant"` | 新建对话、搜索（命令面板）、小欧助理 / Ola Core（含实时运行绿点，快捷键 `⌘⇧O`）、紫微运势 |
| Tier 2：项目工作区 | `data-sidebar-tier="project-workspace"` | 工作区切换器（Personal Space / 团队工作区）、会话历史列表（`ConversationHistory`） |
| Tier 3：工具库 | `data-sidebar-tier="tool-library"` | 工具库弹层（任务与自动化、资源、绘图、翻译、技能、人设、远程窗口）、系统设置、账号菜单与额度 |

## 5. 设计 Token 清单
| 状态语义 | 颜色规范（§0.4.1） | 实现来源 |
|---|---|---|
| 运行中 (`running`) | 绿色状态点 `bg-emerald-500` + 浅/深色自适应胶囊 | `src/renderer/src/lib/status-badge-model.ts` |
| 等待审批 (`pending-approval`) | 琥珀色 `bg-amber-500` | `src/renderer/src/lib/status-badge-model.ts` |
| 已完成 (`completed`) | 青绿色 `bg-teal-500` | `src/renderer/src/lib/status-badge-model.ts` |
| 失败 (`failed`) | 红色 `bg-rose-500` | `src/renderer/src/lib/status-badge-model.ts` |
| 离线 / 未知 (`offline`) | 灰色 `bg-muted-foreground/60` | `src/renderer/src/lib/status-badge-model.ts` |
| 本地模型 (`local-model`) | 主色 `bg-primary` | `src/renderer/src/lib/status-badge-model.ts` |

## 6. 构建与测试
| 命令 | 结果 | 摘要 |
|---|---|---|
| `npm run typecheck && npm run typecheck:runtime` | PASS | 0 错误 |
| `npx vitest run tests/runtime/media-win5-download.test.ts tests/runtime/ui-d1-chat-media.test.ts tests/runtime/ui-d2-error-sanitization.test.ts tests/runtime/ui-d3-long-task-feedback.test.ts tests/runtime/ui-d4-smart-scroll.test.ts tests/runtime/ui-d5-sidebar-badges.test.ts` | PASS | 6 个测试文件、33/33 用例全绿（含 G1 回归 14/14） |

## 7. 护栏与红线自检
| 项目 | 是否涉及 | 结果 |
|---|---|---|
| G1 / G2 / G3 | 未回退 | PASS：`media-win5-download.test.ts` 14/14 PASS，未改动 `window-ipc.ts` / `media-runtime-handlers.ts` / `index.ts` |
| G9 / G10 | 是 | PASS：全量 typecheck 与 vitest 通过；未提交计划文件与配置；未执行 `git push`；未修改 `ola-mobile` 或 `Ola-admin` |
| 脱敏与隐私边界 | 是 | PASS：`StatusBadge` 与 `buildMeshNodesBadgeSummary` 强制过滤本地路径，仅消费脱敏能力标签 |

## 8. 截图
| WP | 场景 | 浅色 / 深色 | 截图路径 |
|---|---|---|---|
| WP-UI-D5 | 左侧栏三层架构、小欧助理顶部「本地运行中」+「本地 0.5B」、TitleBar Mesh 节点徽章 | 浅色 / 深色 | 待 Windows / macOS 真机 QA 实测补图 |

## 9. 需真机补测项
- Windows / macOS 真机（浅色与深色模式）：核验左侧栏三层分隔与全部入口可达、小欧助理顶部「本地运行中」绿点与「本地 0.5B」徽章对比度、登录后多节点在线时 TitleBar Mesh 徽章展示与无节点时自动隐藏。

## 10. 已知限制与需要用户决定的事项
- 无阻塞项；`WP-UI-D1` ~ `WP-UI-D5` 已全部落地并按波次交付交接单，可直接进入 Agent 4 独立验收（UI-A1 ~ UI-A8、UI-A14）及 Windows / macOS 真机 GUI 补测。
