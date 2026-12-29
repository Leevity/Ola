---

id: cron-task-manage
title: 后台定时任务查看与启停
description: 查看后台定时任务列表、调度表达式与状态，并支持多轮对话启用或暂停指定任务
category: automation
multiTurn: true
triggers: ["定时任务", "有哪些定时任务", "定时任务列表", "任务列表", "后台任务", "cron", "计划任务", "日报任务", "暂停任务", "启用任务", "定时"]
examples: ["列出所有后台定时任务", "看看有哪些计划任务在运行"]
allowedTools: ["cron_list", "cron_toggle"]
risk: medium
---

# 操作步骤

1. 若用户询问有哪些后台定时任务或查看调度安排，先调用 `cron_list`。
2. 支持多轮引导：若用户查看任务列表后要求暂停或启用某项任务，调用 `cron_toggle`（传入 `jobId` 或 `jobName` 以及 `enabled`），写操作会先生成确认卡片由用户确认。
3. 用简洁中文汇总任务状态与操作结果，不要输出原始 JSON 或 `<tool_call>` 标记。
