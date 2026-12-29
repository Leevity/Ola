---

id: provider-setup-wizard
title: 模型服务商配置向导
description: 多轮引导配置 DeepSeek、OpenAI、Anthropic、Qwen、Moonshot、SiliconFlow、Ollama 或自定义服务商，自动预填参数并通过安全微表单卡加密存储 API Key
category: provider-setup
multiTurn: true
triggers: ["配置模型", "配置服务商", "添加服务商", "添加模型", "修改服务商", "换个模型", "切换模型", "改一下模型", "配置api", "接入", "deepseek", "深度求索", "openai", "chatgpt", "anthropic", "claude", "qwen", "通义千问", "千问", "moonshot", "kimi", "月之暗面", "siliconflow", "硅基流动", "智谱", "glm", "火山", "豆包", "gemini", "openrouter", "minimax", "ollama", "自定义服务商", "setup provider", "add provider"]
examples: ["帮我配置 DeepSeek 模型服务商", "帮我配置本地 Ollama", "我要接入通义千问 Qwen", "添加自定义 OpenAI 兼容服务商"]
allowedTools: ["provider_prepare_config", "provider_list", "provider_diagnose"]
risk: low
---

# 操作步骤

1. 当用户表达要配置、添加、接入某个模型服务商（或在多轮对话中修改进行中草稿的模型/地址/名称/默认开关）时，立即调用 `provider_prepare_config`：
   - 传入 `providerQuery`（如 `"deepseek"`、`"openai"`、`"qwen"`、`"ollama"`、`"custom"`）
   - 若用户提到了模型名、地址、显示名称或是否设为默认，一并传入 `modelId`、`baseUrl`、`displayName`、`setAsDefault`
   - 若上下文中已有 `draftId`，务必传入 `draftId` 进行增量更新，保留之前已填字段
2. **严禁**在聊天输入框中向用户索要明文 API Key / Bearer Token；只需引导用户在弹窗内自动出现的「安全配置微表单卡」掩码框中填写。
3. 若用户想先查看当前已有哪些服务商或可用模型，调用 `provider_list`（已脱敏）。
4. 用简洁中文引导用户完成测试连接与保存启用，不要输出原始 JSON 或 `<tool_call>` 标记。
