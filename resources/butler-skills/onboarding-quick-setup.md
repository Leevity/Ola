---

id: onboarding-quick-setup
title: 新用户快速上手向导
description: 为初次使用 Ola 的用户一站式引导设置界面语言、外观主题、默认模型服务商与工作目录
category: onboarding
multiTurn: true
triggers: ["新用户", "快速上手", "初始化", "第一次用", "引导配置", "帮我设置软件", "新手向导", "onboarding", "quick setup", "getting started"]
examples: ["我是新用户，帮我初始化一下软件", "帮我快速完成基础配置", "带我开始使用 Ola"]
allowedTools: ["settings_get", "settings_update", "provider_list", "provider_prepare_config"]
risk: low
---

# 操作步骤

1. 当用户说自己是新用户或希望初始化/快速配置软件时，先调用 `settings_get` 检查当前语言、主题、目录等状态（或直接给出简洁的分步引导）。
2. 按顺序引导用户完成 4 项基础配置：
   - 第 1 步：界面语言（中文 / English）
   - 第 2 步：外观主题（浅色 / 深色 / 跟随系统）
   - 第 3 步：默认 AI 模型服务商（可推荐配置 DeepSeek 或本地 Ollama，调用 `provider_prepare_config`）
   - 第 4 步：默认项目目录（`projectDefaultDirectory`）
3. 严禁向用户索要明文 API Key；需要密钥时必须调用 `provider_prepare_config` 弹出安全微表单卡。
4. 回复简洁友好，鼓励用户一句话直接说出偏好。
