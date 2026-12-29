---

id: provider-diagnostics
title: 模型服务商列表与健康诊断
description: 查看已配置的 AI 模型服务商、可用模型清单、默认模型与配置完整性，排查服务商不可用原因并可多轮衔接向导修复
category: diagnostics
multiTurn: true
triggers: ["服务商", "模型商", "provider", "api", "默认模型", "模型配置", "有哪些模型", "什么模型", "可以用哪些模型", "可用模型", "模型列表", "查看模型", "已有模型", "当前模型", "模型状态", "连不上模型", "诊断服务商", "检查服务商", "list models", "list providers"]
examples: ["我现在有哪些模型配置", "我现在可以用哪些模型", "检查已配置服务商状态", "查看当前默认模型"]
allowedTools: ["provider_list", "provider_diagnose", "provider_prepare_config"]
risk: low
---

# 操作步骤

1. 若用户询问已配置了哪些模型服务商、当前可用模型或默认模型，调用 `provider_list`。
2. 若用户反馈模型调用失败或要求排查服务商配置异常，调用 `provider_diagnose`。
3. 所有返回结果均已严格脱敏，绝不输出任何 API Key、Bearer Token 或密钥原文。
4. 支持多轮引导：若查出尚未配置服务商、某个服务商缺少凭据，或用户追问「帮我换一个 / 补配某个服务商」，主动调用 `provider_prepare_config` 衔接配置向导。
5. 用简洁中文总结服务商与可用模型状态，不要输出原始工具名或 `<tool_call>` 标记。
