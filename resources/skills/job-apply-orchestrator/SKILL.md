---

name: job-apply-orchestrator
description: Orchestrate end-to-end automated job discovery, ATS/platform playbook preflight verification, risk-controlled resume submission, human-in-the-loop takeover, and funnel reporting using the ola-job-apply extension tools.
---

# Job Apply Orchestrator Skill

当用户要求在招聘平台（BOSS 直聘、拉勾、脉脉、猎聘）或目标公司官网（如小米官网 `hr.xiaomi.com`、腾讯官网 `careers.tencent.com` 及 Moka/北森/Workday/飞书招聘等 ATS）自动查找并投递简历时，必须严格按以下 6 步确定性闭环调度 `ola-job-apply` 插件工具：

## 1. 读取配置与默认简历画像

- 并行调用 `job_config_get` 和 `job_resume_manage({ action: "get_profile" })`。
- 确认目标关键词、排除词、城市、最低匹配分、全局与按站点执行器（`builtin-browser` / `freefall`）、已绑定凭据 ID、今日配额上限以及默认简历是否存在。
- 若尚未上传默认简历，先提示用户在工作台上传或提供简历文件。

## 2. 全网发现岗位与 JD 摘要

- 根据用户指定的招聘平台或公司官网，检索目标岗位 URL、公司名、岗位名、城市、薪资与 JD 摘要。

## 3. 匹配打分与入池去重

- 结合 `profile.json` 对候选 JD 计算 0–100 匹配分与定制化投递话术（`pitch`）。
- 调用 `job_queue_enqueue({ jobs: [...] })` 完成跨渠道去重、黑名单过滤、排除词过滤、ATS 指纹识别（自动匹配 Moka / 北森 / Workday / 飞书招聘或降级 `generic-career-portal`），并在对话中展示 `job_match_table` 卡片。

## 4. 启动前 Preflight 校验与自愈

- 对目标站点或官网 URL 调用 `job_playbook_preflight`。
- 若返回 `needs_refresh`（页面改版导致锚点失效），先调用 `job_playbook_refresh({ action: "propose", playbookId })` 生成补丁并展示 diff，经确认或策略允许后调用 `job_playbook_refresh({ action: "apply", playbookId, patch })` 升级版本。

## 5. 执行投递与人工接管（`paused_for_human`）

- 调用 `job_run_start` 启动单条或批量投递。
- 严禁向用户索要明文密码或尝试绕过凭据保险库；登录密码必须由宿主 `ctx.host.credentials.fillPassword` 核验域名后安全代填。
- 若遇到验证码、短信 OTP、微信扫码、开放必答题或 `confirm_before_submit` 确认点，任务会自动挂起为 `paused_for_human` 并推送桌面通知；此时停止自动操作，向用户清晰说明挂起原因与当前 URL。
- 用户处理完成后，调用 `job_run_resume({ jobId, customAnswer? })` 完成提交。

## 6. 台账更新与报表复盘

- 投递批次结束后，调用 `job_report_summary` 展示本次投递漏斗、今日配额使用情况与各渠道转化统计。
