---
id: provider-diagnostics
title: 模型服务商列表与健康诊断
description: 查看已配置的 AI 模型服务商、默认模型和配置完整性，排查服务商不可用原因并可一键衔接向导修复
category: diagnostics
triggers: ["服务商", "模型商", "provider", "api", "默认模型", "模型配置", "连不上模型", "诊断服务商", "检查服务商"]
examples: ["检查已配置服务商状态", "查看当前默认模型", "为什么云端模型连不上"]
allowedTools: ["provider_list", "provider_diagnose", "provider_prepare_config"]
risk: low
---
# 操作步骤
1. 若用户询问已配置了哪些模型服务商或默认模型，调用 `provider_list`。
2. 若用户反馈模型调用失败或要求排查服务商配置异常，调用 `provider_diagnose`。
3. 所有返回结果均已严格脱敏，绝不输出任何 API Key、Bearer Token 或密钥原文。
4. 若诊断发现尚未配置服务商或端点缺失，主动建议用户调用 `provider_prepare_config` 快速补全配置。
5. 用简洁中文总结服务商状态与修复建议。
