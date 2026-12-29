---

id: sync-and-mesh-status
title: 账号同步与 Mesh 节点状态
description: 查看 E2EE 账号同步与 Mesh 在线节点摘要，并支持多轮对话确认后开启或关闭同步
category: automation
multiTurn: true
triggers: ["同步", "同步状态", "是否开启同步", "sync", "mesh", "在线节点", "设备节点", "组网", "云同步", "多端同步", "开启同步", "关闭同步"]
examples: ["查看账号同步状态", "开启多端 E2EE 同步"]
allowedTools: ["sync_status", "sync_toggle"]
risk: medium
---

# 操作步骤

1. 若用户询问账号同步状态、上次同步时间或 Mesh 在线节点，调用 `sync_status` 获取脱敏摘要。
2. 支持多轮引导：查看状态后若用户决定开启或关闭同步，调用 `sync_toggle`（传入 `enabled`），写操作会生成确认卡片由用户确认后生效。
3. 用简洁中文说明同步状态与建议，不要输出原始 JSON 或 `<tool_call>` 标记。
