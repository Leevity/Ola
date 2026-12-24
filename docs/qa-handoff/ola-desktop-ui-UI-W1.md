# Ola 桌面端 UI 升级交接单 · UI-W1（WP-UI-D1 + WP-UI-D2）

## 1. 基线与提交
| 起始 HEAD | 分支 | 提交（哈希 + 说明） | 工作区状态 | 确认未推送 |
|---|---|---|---|---|
| `3e6b11f`（基于 `main` @ `a767b8e` + Phase 1–4 统一修复） | `feat/ola-ui-wp-d1` → `feat/ola-ui-wp-d2` | `8d1ef32` `feat(ui-d1): inline chat media thumbnails, lightbox, and main-process video/image save-as`<br>`f39a299` `feat(ui-d2): unified Chinese error dictionary, recoverable error panel, and render-only tool_call sanitization` | 仅保留未跟踪计划文件与历史验收报告，业务代码干净 | 确认未执行 `git push` |

## 2. 完成的 WP
| WP | 状态 | 说明 |
|---|---|---|
| WP-UI-D1 | 完成 | 对话内生图（新生成与历史消息本地路径）全部改为内联缩略图 + 灯箱预览（Esc/点击遮罩关闭、复制、主进程另存为 `FS_SAVE_IMAGE`，零 `<a download>`）；修复 `ts-runtime-projection.ts` 对 JSON 字符串 `__olaImageResult` 的解析；补齐对话内视频卡片播放与原生 `media:task-download` 另存为及画布视频播放控制 |
| WP-UI-D2 | 完成 | 新增 9 类统一中文错误词典（`ui-error-dictionary.ts`）与三段式可恢复错误面板（`LocalizedErrorPanel.tsx`：中文一句话原因 + 重试/前往设置操作 + 默认折叠可复制技术详情）；在渲染层净化旧历史英文报错与旧 `<tool_call>` 原始标签，零历史数据库修改 |

## 3. 改动文件
| 文件 | 新增 / 修改 | 改动摘要 | 是否与功能 WP 重叠 |
|---|---|---|---|
| `src/shared/ipc/contract.ts` | 修改 | 注册 `FS_SAVE_IMAGE` 主进程图片另存为 IPC 常量 | 否 |
| `src/renderer/src/lib/chat-media-helpers.ts` | 新增 | 本地图片路径识别、Markdown 图片/独立路径提取与安全转换 | 否 |
| `src/renderer/src/lib/ipc/ts-runtime-projection.ts` | 修改 | 修复 JSON 字符串格式 `__olaImageResult` 解析 | 否 |
| `src/renderer/src/components/chat/use-image-display-src.ts` | 修改 | 新增 `useImageDisplayState` 提供加载中/错误状态 | 否 |
| `src/renderer/src/components/chat/ImagePreview.tsx` | 修改 | 内联缩略图加载占位、中文错误回退（打开目录/复制路径）、灯箱 Esc 关闭、复制与主进程另存为 | 否 |
| `src/renderer/src/components/chat/ImagePluginToolCard.tsx` | 修改 | 接入统一图片预览与三段式中文错误面板 | 否 |
| `src/renderer/src/components/chat/assistant-message/MarkdownBody.tsx` | 修改 | 正文图片/路径内联缩略图渲染 + 渲染层 `<tool_call>` 净化 | 否 |
| `src/renderer/src/components/chat/VideoGenerationTaskCard.tsx` | 修改 | 对话内视频卡片接入 `media:task-download` 原生另存为与三段式错误面板 | 否 |
| `src/renderer/src/components/draw/draw-page/VideoTaskCard.tsx` | 修改 | 失败视频卡片接入三段式中文错误面板，保留 G1 `media:task-download` | 是（与历史媒体下载修复重叠，已完整保留 G1） |
| `src/renderer/src/components/draw/graph/GraphNodeCard.tsx` | 修改 | 画布视频节点支持原生播放与 seek | 否 |
| `src/renderer/src/lib/ui-error-dictionary.ts` | 新增 | 9 类 §0.4.2 错误分类映射与 `sanitizeLegacyToolCallText` | 否 |
| `src/renderer/src/components/ui/LocalizedErrorPanel.tsx` | 新增 | 统一三段式中文错误展示与一键复制技术详情组件 | 否 |
| `src/renderer/src/components/chat/assistant-message/message-helpers.ts` | 修改 | 在历史消息文本提取阶段净化旧 `<tool_call>` 标签 | 否 |
| `tests/runtime/ui-d1-chat-media.test.ts` | 新增 | WP-UI-D1 媒体路径解析与内联渲染单测（6 条） | 否 |
| `tests/runtime/ui-d2-error-sanitization.test.ts` | 新增 | WP-UI-D2 错误词典分类与历史 `<tool_call>` 净化单测（4 条） | 否 |

## 4. 定位结果
| 计划中标注“按实际路由定位”的项 | 实际文件路径 |
|---|---|
| 对话消息渲染中显示生成图片路径的组件 | `src/renderer/src/components/chat/assistant-message/MarkdownBody.tsx`、`src/renderer/src/components/chat/ImagePluginToolCard.tsx` |
| 对话内视频卡片 | `src/renderer/src/components/chat/VideoGenerationTaskCard.tsx` |
| 画布中的视频播放组件 | `src/renderer/src/components/draw/graph/GraphNodeCard.tsx` |
| 历史 `<tool_call>` 与英文错误文本渲染位置 | `src/renderer/src/components/chat/assistant-message/MarkdownBody.tsx`、`message-helpers.ts`、`VideoTaskCard.tsx`、`VideoGenerationTaskCard.tsx`、`ImagePluginToolCard.tsx` |

## 5. 设计 Token 清单
| Token | 取值 | 来源文件 |
|---|---|---|
| 主色 `--ola-primary` | 浅色 `#5b5fc7` / 深色 `#a3a7ff` | `src/renderer/src/assets/ola-design-tokens.css` |
| 成功 `--ola-success` | 浅色 `#187451` / 深色 `#73d5ab` | `src/renderer/src/assets/ola-design-tokens.css` |
| 警告 `--ola-warning` | 浅色 `#8a5a12` / 深色 `#f3c178` | `src/renderer/src/assets/ola-design-tokens.css` |
| 错误 `--ola-danger` | 浅色 `#b73546` / 深色 `#ff9b9b` | `src/renderer/src/assets/ola-design-tokens.css` |
| 表面层级 `--ola-canvas` / `--ola-surface-raised` | 浅色 `#ffffff` / `#f7f7f8`；深色 `#111113` / `#18181b` | `src/renderer/src/assets/ola-design-tokens.css` |
| 圆角刻度 | control `8px` / panel `12px` / dialog `16px` | `src/renderer/src/assets/ola-design-tokens.css` |

## 6. 构建与测试
| 命令 | 结果 | 摘要 |
|---|---|---|
| `npm run typecheck && npm run typecheck:runtime` | PASS | 0 错误 |
| `npx vitest run tests/runtime/media-win5-download.test.ts tests/runtime/ui-d1-chat-media.test.ts tests/runtime/ui-d2-error-sanitization.test.ts` | PASS | 3 个测试文件、24/24 用例全绿（含 G1 回归 14/14） |

## 7. 护栏与红线自检
| 项目 | 是否涉及 | 结果 |
|---|---|---|
| G1（原生主进程保存，零 `<a download>`） | 是 | PASS：`media:task-download` 与 `FS_SAVE_IMAGE` 全程走主进程对话框，渲染层无跨源 `<a download>` |
| G2（`window-ipc.ts` 导航清理时机） | 否（未改动） | PASS：未触碰 `src/main/window-ipc.ts` |
| G3（`ola-media` 特权流式协议） | 是 | PASS：未改动 `src/main/index.ts` 协议注册 |
| G9（typecheck + vitest） | 是 | PASS |
| G10（不提交计划文件与配置、不推送） | 是 | PASS：仅逐文件 `git add` |
| 只读历史兼容（WP-UI-D2） | 是 | PASS：仅在渲染层净化旧报错与 `<tool_call>`，零数据库迁移或删除 |

## 8. 截图
| WP | 场景 | 浅色 / 深色 | 截图路径 |
|---|---|---|---|
| WP-UI-D1 / D2 | 真机 GUI 渲染（对话内内联缩略图、灯箱、旧失败卡片三段式错误） | 浅色 / 深色 | 待 Windows / macOS 真机 QA 实测补图（本环境为 CLI 无头构建） |

## 9. 需真机补测项
- Windows / macOS 真机：对话内生图缩略图点击打开灯箱、复制与另存为（校验文件与源文件一致、取消静默、`Ctrl+R` 后下载仍可用、日志无工作区错误）。
- Windows / macOS 真机：对话内视频卡片与画布视频播放/seek；历史失败视频卡片与旧 `<tool_call>` 气泡展示效果。

## 10. 已知限制与需要用户决定的事项
- `media:task-download` 默认文件名保持 `ola-video-...` 以严格遵守 `media-win5-download.test.ts` 回归契约；如需默认打开系统“下载”目录，可在后续确认同步更新该测试预期。
