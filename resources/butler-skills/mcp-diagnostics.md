---
id: mcp-diagnostics
title: MCP 服务状态查询与启停
description: 查看已配置的 MCP 服务器状态、排查连接失败或经确认后启用/停用指定服务
category: diagnostics
triggers: ["mcp", "插件", "工具服务", "mcp状态", "连不上", "启用mcp", "停用mcp", "关闭mcp"]
examples: ["查看当前 MCP 服务状态", "排查 MCP 连接失败原因"]
allowedTools: ["mcp_list", "mcp_toggle"]
risk: medium
---
# 操作步骤
1. 若用户询问 MCP 状态或排查异常，先调用 `mcp_list` 获取服务列表与连接状态。
2. 若用户明确要求启用或停用某个服务，调用 `mcp_toggle`（传入 `serverName` 与 `enabled`），写操作会先弹窗由用户确认。
3. 用简洁中文列出结果与下一步建议，不要输出原始 JSON 或 `<tool_call>` 标记。
