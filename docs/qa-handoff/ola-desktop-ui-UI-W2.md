# Ola 桌面端 UI 升级交接单 · UI-W2（WP-UI-D3 + WP-UI-D4）

## 1. 基线与提交
| 起始 HEAD | 分支 | 提交（哈希 + 说明） | 工作区状态 | 确认未推送 |
|---|---|---|---|---|
| `f39a299`（`feat/ola-ui-wp-d2`） | `feat/ola-ui-wp-d3` → `feat/ola-ui-wp-d4` | `592ee54` `feat(ui-d3): staged long-task feedback, elapsed timer, long-wait hint, and completion toasts`<br>`0243938` `feat(ui-d4): streaming smart-scroll unseen badge, session scroll cache, and keyboard-accessible action bar` | 仅保留未跟踪计划文件与历史验收报告，业务代码干净 | 确认未执行 `git push` |

## 2. 完成的 WP
| WP | 状态 | 说明 |
|---|---|---|
| WP-UI-D3 | 完成 | 新增 `long-task-feedback.ts`（统一阶段映射、运行中进度上限 95% 防止提前 100%、中文已用时格式化、`>= 45s` 显示“仍在处理中，可能需要几分钟”）；在绘图页与对话内视频卡片及生图加载器接入 1 秒耗时计时、取消按钮处理中态与长耗时提示；`use-video-runtime.ts` 增加终态（完成/失败/已取消）轻提示 toast 并在瞬时轮询报错时保留任务列表 |
| WP-UI-D4 | 完成 | 新增 `smart-scroll-controller.ts`（pinned 判定、未贴底期间新内容检测、50 会话 LRU 滚动位置缓存）；在 `MessageList.tsx` 接入会话切换滚动位置恢复/贴底保持、发送新消息自动回底重贴、未贴底新内容悬浮胶囊「有新内容」按钮；`AssistantActionBar.tsx` 补齐 `focus-within` 键盘聚焦可见性与 `role="toolbar"` 无障碍语义 |

## 3. 改动文件
| 文件 | 新增 / 修改 | 改动摘要 | 是否与功能 WP 重叠 |
|---|---|---|---|
| `src/renderer/src/lib/long-task-feedback.ts` | 新增 | 阶段文案、可信进度计算、已用时格式化、长耗时阈值提示 | 否 |
| `src/renderer/src/components/draw/draw-page/VideoTaskCard.tsx` | 修改 | 阶段化状态、1s 耗时计时、取消处理中态、长耗时提示，保留 G1 下载 | 是（保留 G1） |
| `src/renderer/src/components/chat/VideoGenerationTaskCard.tsx` | 修改 | 同步阶段化状态、1s 耗时计时、取消处理中态与长耗时提示 | 否 |
| `src/renderer/src/components/chat/ImageGeneratingLoader.tsx` | 修改 | 生图耗时 >= 45s 时显示长耗时友好提示 | 否 |
| `src/renderer/src/hooks/use-video-runtime.ts` | 修改 | 追踪任务状态跃迁，在完成/失败/取消时弹出中文轻提示 toast | 否 |
| `src/renderer/src/lib/smart-scroll-controller.ts` | 新增 | 流式防抢滚判定、未读新内容检测与会话滚动位置 LRU 缓存 | 否 |
| `src/renderer/src/components/chat/MessageList.tsx` | 修改 | 接入会话滚动位置恢复、发消息自动回底、悬浮「有新内容」按钮 | 否（未改动 `auto-reply.ts` 或 `window-ipc.ts`） |
| `src/renderer/src/components/chat/assistant-message/AssistantActionBar.tsx` | 修改 | 补齐 `group-focus-within/msg:opacity-100`、`focus-within:opacity-100` 与 `role="toolbar"` | 否 |
| `tests/runtime/ui-d3-long-task-feedback.test.ts` | 新增 | WP-UI-D3 阶段、进度封顶、耗时与长等待提示单测（3 条） | 否 |
| `tests/runtime/ui-d4-smart-scroll.test.ts` | 新增 | WP-UI-D4 贴底判定、未读新内容检测与 LRU 会话缓存单测（3 条） | 否 |

## 4. 定位结果
| 计划中标注“按实际路由定位”的项 | 实际文件路径 |
|---|---|
| 生图任务卡片与加载器 | `src/renderer/src/components/chat/ImageGeneratingLoader.tsx`、`ImagePluginToolCard.tsx` |
| 对话内视频任务卡片与轮询 Hook | `src/renderer/src/components/chat/VideoGenerationTaskCard.tsx`、`src/renderer/src/hooks/use-video-runtime.ts` |
| 对话消息列表滚动容器 | `src/renderer/src/components/chat/MessageList.tsx`、`src/renderer/src/components/chat/chat-scroll-policy.ts` |
| 消息操作栏 | `src/renderer/src/components/chat/assistant-message/AssistantActionBar.tsx` |

## 5. 设计 Token 清单
同 UI-W1（来源：`src/renderer/src/assets/ola-design-tokens.css`）；WP-UI-D4 悬浮胶囊复用 `--ola-primary` / `bg-background/95` / `emerald-500` 状态点。

## 6. 构建与测试
| 命令 | 结果 | 摘要 |
|---|---|---|
| `npm run typecheck && npm run typecheck:runtime` | PASS | 0 错误 |
| `npx vitest run tests/runtime/media-win5-download.test.ts tests/runtime/ui-d1-chat-media.test.ts tests/runtime/ui-d2-error-sanitization.test.ts tests/runtime/ui-d3-long-task-feedback.test.ts tests/runtime/ui-d4-smart-scroll.test.ts` | PASS | 5 个测试文件、30/30 用例全绿 |

## 7. 护栏与红线自检
| 项目 | 是否涉及 | 结果 |
|---|---|---|
| G1 / G2 / G3 | 是 | PASS：未改动 `window-ipc.ts`、`media-runtime-handlers.ts`、`index.ts`；`media-win5-download.test.ts` 14/14 PASS |
| G9 / G10 / G11 | 是 | PASS：支持上游长渲染等待提示，不提前显示 100%，不推送，不提交计划文件 |
| 避让 WP-3.2 | 是 | PASS：未改动 `src/main/channels/auto-reply.ts` |

## 8. 截图
| WP | 场景 | 浅色 / 深色 | 截图路径 |
|---|---|---|---|
| WP-UI-D3 / D4 | 长任务计时与取消、流式向上滚动悬浮「有新内容」按钮、Tab 聚焦消息操作栏 | 浅色 / 深色 | 待 Windows / macOS 真机 QA 实测补图 |

## 9. 需真机补测项
- Windows / macOS 真机：视频生成中点击「取消」确认状态变为「已取消」并可重新发起；切换会话/页面后后台任务继续且完成后弹出轻提示。
- Windows / macOS 真机：流式输出时向上滚动不被抢滚，悬浮「有新内容」按钮出现且不被输入栏遮挡；切换工作区与会话后滚动位置保持且媒体列表不清零、下载仍可用。

## 10. 已知限制与需要用户决定的事项
- 桌面端键盘快捷键清单保持既有无冲突映射：`Esc` 关闭图片灯箱与小欧助理弹窗、`⌘/Ctrl+Shift+O` 切换小欧助理、`⌘/Ctrl+J` 跳转待审批会话、`Tab` 可聚焦每条消息操作栏执行复制/重试/更多操作。
