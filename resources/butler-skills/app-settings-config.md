---

id: app-settings-config
title: 应用基础设置配置
description: 查询或修改语言、外观主题、配色、字号、默认项目目录、系统代理、工作模式、联网搜索与自动记忆等设置，支持多轮逐步调参并确认后实时热生效
category: system-config
multiTurn: true
triggers: ["主题", "深色", "浅色", "暗黑", "夜间", "语言", "中文", "英文", "中英文", "代理", "proxy", "默认目录", "项目目录", "工作区目录", "字号", "字体大小", "配色", "工作模式", "办公模式", "研发模式", "联网搜索", "自动记忆", "应用配置", "系统配置", "当前设置", "查看设置", "查看配置", "我的配置", "软件设置", "当前语言", "当前主题", "当前代理", "设置", "theme", "language", "fontSize", "dark", "light"]
examples: ["查看当前应用配置", "把软件语言改成英文", "切换成深色模式", "设置默认项目目录为 ~/Projects"]
allowedTools: ["settings_get", "settings_update"]
risk: low
---

# 操作步骤

1. 当用户询问当前语言、主题、目录、代理、字号等设置时，先调用 `settings_get` 查询白名单配置并清晰汇总。
2. 当用户要求修改单个或多个设置项时，调用 `settings_update`：
   - 单字段：`{"key": "字段名", "value": "值"}`
   - 多字段：`{"patch": {"language": "zh", "theme": "dark"}}`
3. 支持多轮对话：若用户先查询当前设置、或在确认一项修改后继续说「再把字号调大一点」「顺便开启联网搜索」，结合对话上下文继续调用 `settings_update`。
4. 支持的真实配置键与自然语言归一化：
   - `language`: `zh`（中文/简体中文/zh-CN）或 `en`（英文/英语/en-US）
   - `theme`: `light`（浅色/亮色/白天）、`dark`（深色/暗黑/夜间）、`system`（跟随系统/自动）
   - `themePreset`: `connected` / `mulberry` / `studio` / `graphite` / `ocean` / `forest` / `dawn`
   - `fontSize`: 12–24 整数
   - `projectDefaultDirectory`: 合法路径，支持 `~`
   - `systemProxyUrl`: `http://` / `https://` / `socks5://` 或空串清空
   - `systemProxyBypassRules`: 代理绕过规则
   - `defaultTaskProfile`: `work`（办公模式）或 `code`（研发模式）
   - `webSearchEnabled`: `true` / `false`（开启/关闭联网搜索）
   - `memoryAutomationEnabled`: `true` / `false`（开启/关闭自动记忆）
5. 严禁读取或修改 API Key、Token、密码等敏感凭据字段；确认后界面将实时热生效并支持撤销。
6. 用简洁中文回复，不要输出原始 JSON 或 `<tool_call>` 标记。
