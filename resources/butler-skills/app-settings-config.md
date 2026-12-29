---
id: app-settings-config
title: 应用配置查询与修改
description: 查看和修改 Ola 桌面端的主题、语言、默认工作区目录、网络代理等白名单基础配置
triggers: ["主题", "深色", "浅色", "暗黑", "语言", "中英文", "代理", "默认目录", "工作区目录", "应用配置", "设置", "theme", "language", "proxy"]
allowedTools: ["settings_get", "settings_update"]
risk: medium
---
# 操作步骤
1. 当用户询问当前主题、语言、默认工作区目录或网络代理设置时，调用 `settings_get` 查询白名单配置项。
2. 当用户明确要求修改主题（`theme`: `light` / `dark` / `system`）、语言（`language`: `zh` / `en`）、默认工作区目录（`projectDefaultDirectory`）或网络代理（`systemProxy`）时，调用 `settings_update`。
3. 严禁尝试读取或修改 API Key、Token、密码等敏感凭据字段；所有写操作都会先生成确认卡片由用户确认后生效。
4. 用简洁中文回复结果与变更说明，不要输出原始 JSON 或 `<tool_call>` 标记。
