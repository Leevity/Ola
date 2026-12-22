# Ola 求职自动投递插件（`ola-job-apply`）完整工程实施方案

> 目标仓库：`/Volumes/WorkDisk/vibecoding/Ola`
> 文档定位：可直接驱动开发与 Agent 调度的完整落地规格书（非概念原型 / 非简版 MVP）。

## 1. 产品定位与核心目标

将自动投递简历能力沉淀为 Ola 的一等内置扩展插件 `ola-job-apply`，实现 **人机双驱动** 的完整求职闭环：

1. **人类可独立操作**：在插件专属工作台（Workbench View）上传多版本简历、配置求职偏好与风控红线、选择执行器（内置浏览器 / Freefall）、绑定系统凭据库账号、一键校验与刷新站点流程方案（Playbook）、监控队列与人工接管、复盘投递漏斗报表。
2. **AI 可直接调度执行**：在对话中下达自然语言指令（例如「用我的 AI 应用简历按配置跑一轮 BOSS」或「帮我找 AI 应用岗位，去小米官网、腾讯官网投递」），由 Agent 依据编排 Skill 调度同一套插件工具与本地状态库完成闭环。
3. **双模式通用覆盖**：
   - **模式 A（高频招聘平台固化模式）**：BOSS 直聘、拉勾、脉脉、猎聘等高频渠道，沉淀可版本化、可校验刷新的 Playbook，低 Token 稳定运行。
   - **模式 B（开放全网 + 公司官网通用投递模式）**：全网发现目标公司招聘官网与岗位链接 → 自动识别 ATS 指纹（Moka / 北森 / Workday / 飞书招聘 / Greenhouse）→ 命中标准 ATS 填表模板，或自动降级至通用官网表单策略（DOM 表单解析 + 简历画像映射 + 自动上传 PDF 简历）。
4. **抗改版自愈机制**：每次任务启动前执行 **Preflight 流程方案验证**，检测登录态与页面关键锚点；若目标网站页面改版导致锚点失效，自动抓取 DOM 摘要/截图生成新版 Playbook 补丁并支持版本升级与回滚，无需修改插件源码发版。
5. **安全与风控硬边界**：
   - 账号密码完全托管于 Ola 现有凭据保险库（`credentials:*`），插件 JS 与大模型全程零接触明文密码。
   - 跨渠道去重、黑名单拦截、每日投递上限、随机操作间隔、遇验证码/扫码/开放必答题立即挂起交人工（`paused_for_human`）全部在代码层强制执行，大模型不可绕过。

## 2. 与 Ola 现有代码底座的映射关系

开始实施前，执行方必须对齐以下真实模块与契约：

| 能力域 | Ola 现有源码路径 | 本方案集成方式 |
|---|---|---|
| 扩展类型与权限门控 | `src/shared/extension-types.ts`、`src/shared/extension-capabilities.ts` | 声明 `views`、`commands`、`components`、`tools`（`kind: 'js'`）及 `permissions.capabilities` |
| 扩展路径与沙箱执行 | `src/main/extensions/extension-paths.ts`、`src/main/extensions/extension-js-tool.ts`、`src/main/extensions/extension-runtime-tools.ts` | 新增插件私有数据目录与受控桥接 `ctx.files`、`ctx.host` |
| 内置插件参考范式 | `resources/extensions/my-coffee/extension.json`、`resources/extensions/ola-local-model-hub/extension.json` | 复用 `globalThis.olaExtension.handlers`、`views`、`components` 注册方式 |
| 内置浏览器执行器 | `src/main/browser/browser-service.ts`、`src/main/browser/browser-cookie-import.ts`、`src/main/ipc/browser-handlers.ts` | 作为 `executor: 'builtin-browser'` 底层执行引擎 |
| Freefall GUI 执行器 | `src/main/desktop-engine/engine.ts`、`src/main/desktop-engine/safety-gate.ts` | 作为 `executor: 'freefall'` 底层视觉与键鼠执行引擎 |
| 系统凭据保险库 | `src/main/ipc/credentials-handlers.ts`、`src/shared/ipc/contract.ts`（`CREDENTIALS_*`） | 仅读取脱敏凭据元数据；登录时经域名核验后由宿主安全代填 |

## 3. Phase 1：宿主受控桥接层（必先落地）

当前 `extension-js-tool.ts` 仅向 JS 扩展注入 `ctx.fetch` 与 `ctx.storage`。为支撑真实文件上传、凭据隔离代填与双执行器调度，必须在主进程补齐两个受控桥接模块。

### 3.1 插件私有数据目录（`src/main/extensions/extension-paths.ts`）
- 新增 `getExtensionDataDir(extensionId: string): string`，指向 `~/.ola/extensions-data/<sanitizedId>/`。
- 严格校验 `extensionId`（仅允许 `[a-z0-9-_]`），目录不存在时按 `0o700` 权限创建。

### 3.2 私有文件目录桥接（`src/main/extensions/extension-files-bridge.ts`）
向声明了 `filesystem.read` / `filesystem.write` capability 的扩展注入 `ctx.files`，所有路径必须同时通过词法路径归一化（`narrowWorkspacePath`）与 `fs.realpathSync` 校验，彻底阻止 `..` 穿越与符号链接逃逸。

接口契约：
- `list(relDir?: string): Promise<Array<{ name: string; path: string; size: number; updatedAt: number; isDirectory: boolean }>>`
- `stat(relPath: string): Promise<{ exists: boolean; size: number; updatedAt: number; sha256?: string }>`
- `readText(relPath: string): Promise<string>`（单文件上限 5 MB）
- `writeText(relPath: string, content: string): Promise<{ path: string; size: number }>`（原子写入 `.tmp` + `rename`）
- `writeBase64(relPath: string, base64: string, options?: { maxBytes?: number }): Promise<{ path: string; size: number; sha256: string }>`（用于上传 PDF/DOCX 简历，默认上限 20 MB，仅允许白名单扩展名：`.pdf`, `.docx`, `.doc`, `.md`, `.txt`, `.json`, `.jsonl`, `.csv`, `.png`）
- `remove(relPath: string): Promise<{ removed: boolean }>`
- `resolveUploadPath(relPath: string): string`（仅在主进程内部给执行器上传文件时使用，不直接暴露给不可信外部网络）

### 3.3 宿主能力受控委托桥接（`src/main/extensions/extension-host-bridge.ts`）
按 `permissions.capabilities` 门控注入 `ctx.host`：

1. **凭据桥接（`ctx.host.credentials`，需 `secret.read` capability）**：
   - `list(filter?: { domain?: string }): Promise<Array<{ id: string; label: string; domain: string; usernameHint?: string }>>`
     - **硬性安全红线**：严格过滤掉 `password` / `secret` / `token` 等任何敏感字段，仅返回脱敏索引。
   - `fillPassword(params: { credentialId: string; targetDomain: string; selector?: string; tabId?: string }): Promise<{ ok: boolean; reason?: string }>`
     - 由主进程核对当前内置浏览器活动页面域名与 `targetDomain`、以及凭据记录绑定域名三者一致后，直接向页面输入框注入密码；失败时返回原因码（`domain_mismatch` / `credential_not_found` / `tab_unavailable`），绝不返回明文。

2. **双执行器桥接（`ctx.host.executor`，需 `agent.tool` capability）**：
   - 统一抽象两类执行器：`executor: 'builtin-browser' | 'freefall'`。
   - 暴露统一动作接口：
     - `openUrl({ executor, url, sessionPartition? })`
     - `probeAnchors({ executor, url, selectors, visualHints, loginCheck })`（用于 Preflight 校验）
     - `captureSnapshot({ executor, includeDomSummary?, includeScreenshot? })`（用于 Playbook 刷新与调试）
     - `fillFields({ executor, fields: Array<{ selector?, label?, value }>, resumeFileRelPath? })`（`resumeFileRelPath` 必须经 `extension-files-bridge` 校验在插件 `resumes/` 目录内）
     - `click({ executor, selector?, visualHint? })`
     - `detectInterception({ executor })`（检测滑块、验证码、微信扫码、短信验证弹窗）
   - 依赖注入设计：`createExtensionHostBridge(deps)` 支持测试时注入 mock browser / mock freefall / mock credentials，保证 100% 可单测。

3. **桌面通知桥接（`ctx.host.notify`，需 `window.notify` capability）**：
   - `notify({ title, body, urgency? })`：当任务进入 `paused_for_human`（需要人工过验证码/扫码/答开放题）或批量完成时，立即推送桌面通知。

### 3.4 沙箱注入更新（`src/main/extensions/extension-js-tool.ts`）
- 读取已授权的 capabilities，按需向 `ctx` 注入 `files`、`host`。
- 若扩展未声明或未被授予对应 capability，调用对应桥接方法时立即抛出 `CapabilityDeniedError`（fail-closed）。

## 4. Phase 2：插件本体与数据模型（`resources/extensions/ola-job-apply/`）

### 4.1 完整目录结构

```text
resources/extensions/ola-job-apply/
├── extension.json
├── index.js
├── handlers/
│   ├── store.js                # 原子存储、去重键计算、风控配额与熔断器
│   ├── resume.js               # 多版本简历上传/删除/默认切换/结构化画像管理
│   ├── config.js               # 偏好、黑名单、执行器、凭据映射、风控配置管理
│   ├── playbook.js             # Playbook 加载、Preflight 验证、自愈刷新、版本回滚
│   ├── discovery.js            # 岗位入池、去重、黑名单过滤、ATS 指纹识别
│   ├── runner.js               # 投递状态机、执行器调度、paused_for_human 挂起与续跑
│   └── report.js               # 漏斗统计、渠道转化、失败聚合、CSV/JSON 导出
├── playbooks/
│   ├── boss-zhipin.json        # BOSS 直聘（默认执行器建议 freefall，可切换）
│   ├── lagou.json              # 拉勾招聘
│   ├── maimai.json             # 脉脉招聘
│   ├── liepin.json             # 猎聘
│   ├── ats-moka.json           # Moka 招聘系统（大量科技/AI 公司官网共用）
│   ├── ats-beisen.json         # 北森招聘系统（大量中大型企业官网共用）
│   ├── ats-workday.json        # Workday（跨国/大型科技公司官网）
│   ├── ats-feishu.json         # 飞书招聘（字节系及众多 AI 初创官网）
│   └── generic-career-portal.json # 通用公司官网兜底策略（如小米/腾讯自研页）
├── views/
│   └── workbench.html          # 5-Tab 独立工作台面板
└── components/
    ├── job-match-table.html    # 对话内岗位匹配与确认表格
    ├── preflight-report.html   # 对话内 Preflight 校验与刷新 diff 卡片
    └── apply-funnel.html       # 对话内投递报表卡片
```

### 4.2 核心数据模型（落盘于 `~/.ola/extensions-data/ola-job-apply/`）

#### A. 简历库索引（`resumes/index.json`）与画像（`resumes/<resumeId>/profile.json`）
```json
{
  "defaultResumeId": "res_ai_app_v1",
  "items": [
    {
      "id": "res_ai_app_v1",
      "label": "AI 应用开发工程师（2026）",
      "fileName": "resume-ai-app.pdf",
      "relPath": "resumes/res_ai_app_v1/resume-ai-app.pdf",
      "mimeType": "application/pdf",
      "sizeBytes": 184320,
      "sha256": "...",
      "tags": ["AI应用", "Agent", "TypeScript", "Python"],
      "profileRelPath": "resumes/res_ai_app_v1/profile.json",
      "createdAt": 1766360000000,
      "updatedAt": 1766360000000
    }
  ]
}
```
`profile.json` 包含：`name`、`phone`、`email`、`city`、`yearsOfExperience`、`education[]`、`workExperience[]`、`projects[]`、`skills[]`、`targetRoles[]`、`expectedSalary`、`selfIntro`、`formFieldDefaults`（官网常见字段映射：到岗时间、当前薪资、期望薪资、GitHub/作品集链接等）。

#### B. 预处理配置（`config.json`）
```json
{
  "schemaVersion": 1,
  "preferences": {
    "targetKeywords": ["AI应用工程师", "Agent开发", "大模型应用"],
    "excludeKeywords": ["外包", "驻场", "纯销售"],
    "cities": ["上海", "北京", "杭州", "远程"],
    "minSalaryK": 25,
    "minMatchScore": 70,
    "companyBlacklist": ["某外包公司"]
  },
  "execution": {
    "defaultExecutor": "builtin-browser",
    "siteExecutors": {
      "boss-zhipin": "freefall",
      "generic-career-portal": "builtin-browser"
    },
    "submitMode": "confirm_before_submit",
    "requirePreflight": true,
    "autoApplyLowRiskPatch": false
  },
  "credentials": {
    "boss-zhipin": "cred_boss_main",
    "xiaomi-careers": "cred_xiaomi_portal",
    "tencent-careers": "cred_tencent_portal"
  },
  "riskControl": {
    "dailyTotalCap": 40,
    "perSiteDailyCap": 20,
    "minIntervalSec": 18,
    "maxIntervalSec": 45,
    "maxConsecutiveFailures": 3
  }
}
```

#### C. 版本化 Playbook（`playbooks/<id>.json` 与本地覆盖 `playbooks-local/<id>.json`）
```json
{
  "id": "ats-moka",
  "name": "Moka 官网招聘系统",
  "category": "ats",
  "version": "1.0.0",
  "defaultExecutor": "builtin-browser",
  "urlPatterns": ["app.mokahr.com", "mokahr.com"],
  "domFingerprints": ["moka-apply", "data-moka"],
  "loginCheck": {
    "loggedInSelectors": ["[data-testid='user-avatar']", ".user-center"],
    "loginRequiredSelectors": ["button.login-btn", "input[type='password']"]
  },
  "anchors": {
    "applyButton": ["button:has-text('投递简历')", "button:has-text('立即申请')"],
    "resumeUploadInput": ["input[type='file']"],
    "submitButton": ["button:has-text('提交')", "button[type='submit']"]
  },
  "interceptionPatterns": ["验证码", "滑块", "微信扫码", "短信验证"],
  "preflight": {
    "status": "unverified",
    "lastVerifiedAt": null,
    "lastError": null
  },
  "history": []
}
```
- **版本回滚**：每次 `job_playbook_refresh` 应用新补丁前，将旧版 `anchors` / `loginCheck` 压入 `history[]`（最多保留 10 个版本），支持随时一键回滚。

#### D. 投递去重台账（`ledger.json`）与状态机
- **唯一去重键**：`dedupKey = sha256(normalize(company) + '|' + normalize(title) + '|' + canonicalUrl)`。
- **标准状态枚举**：
  - `discovered`（已发现待筛选）
  - `queued`（通过匹配分与黑名单，等待投递）
  - `preflight_ok`（站点方案校验通过）
  - `in_progress`（执行中）
  - `paused_for_human`（命中验证码/扫码/开放题，等待人工处理）
  - `submitted`（已投递成功）
  - `viewed`（已读/已查看）
  - `interview`（进入面试）
  - `rejected`（不合适/已拒绝）
  - `failed`（执行失败，可重试）
  - `skipped`（去重/黑名单/低分跳过）
- **`paused_for_human` 断点上下文**：记录 `pauseReason`（`captcha` | `sms_otp` | `qr_login` | `custom_question` | `submit_confirm`）、`currentUrl`、`executor`、`questionPrompt?`、`pausedAt`。

## 5. 插件暴露的 13 个工具契约

在 `extension.json` 中注册以下 `kind: 'js'` 工具（所有工具均返回 `{ __olaExtensionResult: true, extensionId: 'ola-job-apply', text, data, ui? }`）：

| 工具名 | 只读 | 核心职责 |
|---|---|---|
| `job_resume_manage` | 否 | `action: 'list' \| 'upload' \| 'delete' \| 'set_default' \| 'save_profile' \| 'get_profile'` |
| `job_config_get` | 是 | 读取完整预处理配置（偏好、执行器、凭据映射、风控红线） |
| `job_config_update` | 否 | 局部或全量更新配置，强校验范围（上限/间隔/合法执行器枚举） |
| `job_credentials_list` | 是 | 通过 `ctx.host.credentials.list()` 返回脱敏凭据列表供选择绑定 |
| `job_playbook_list` | 是 | 列出所有内置与本地覆盖的站点/ATS Playbook、版本号与健康状态 |
| `job_playbook_preflight` | 是 | 对指定站点或目标 URL 执行登录态与关键锚点探针验证，输出 `preflight_report` 卡片 |
| `job_playbook_refresh` | 否 | `action: 'propose' \| 'apply' \| 'rollback'`：抓取快照生成锚点补丁、应用升级或回滚历史版本 |
| `job_queue_enqueue` | 否 | 批量入池候选岗位（平台岗位或官网 URL），自动去重、黑名单过滤、ATS 指纹识别与匹配分筛查 |
| `job_queue_list` | 是 | 按状态/渠道/公司筛选待投递、挂起待接管及历史台账，输出 `job_match_table` 卡片 |
| `job_run_start` | 否 | 启动单条或批量投递：强制检查 Preflight、每日配额、随机间隔、按配置路由 `builtin-browser`/`freefall`、凭据安全代填与断点挂起 |
| `job_run_resume` | 否 | 人工处理完 `paused_for_human` 后续跑指定任务，支持附带人工回答的自定义问题答案 |
| `job_ledger_update` | 否 | 手动或自动更新投递后续状态（`viewed`/`interview`/`rejected`）与备注 |
| `job_report_summary` | 是 | 生成投递漏斗、每日趋势、渠道转化率、失败原因聚合与 CSV 导出，输出 `apply_funnel` 卡片 |

## 6. 官网发现与投递闭环流程（示例：小米官网 / 腾讯官网）

当用户说「帮我找 AI 应用岗位，去小米官网、腾讯官网投递」时，编排 Skill（`resources/skills/job-apply-orchestrator/SKILL.md`）按以下确定性闭环驱动：

1. **读取配置与默认简历画像**：调 `job_config_get` + `job_resume_manage(get_profile)`，确认目标关键词、城市、默认执行器、凭据绑定和今日剩余配额。
2. **全网发现官网岗位**：通过搜索/官网入口检索 `hr.xiaomi.com`、`careers.tencent.com` 等目标官网的 AI 应用相关岗位 URL 与 JD 摘要。
3. **匹配打分与入池去重**：大模型仅对候选 JD 结合 `profile.json` 计算 0–100 匹配分与投递话术；调 `job_queue_enqueue` 完成去重、黑名单过滤与 ATS 指纹识别（命中 Moka/北森/Workday/飞书或降级 `generic-career-portal`），并在对话渲染 `job_match_table` 卡片。
4. **启动前 Preflight 验证**：调 `job_playbook_preflight` 检查目标官网登录态与关键表单锚点；若锚点失效则先走 `job_playbook_refresh` 刷新方案。
5. **按配置执行器投递**：调 `job_run_start`：
   - 需登录且已绑定凭据 ID → 宿主校验域名后通过 `ctx.host.credentials.fillPassword` 安全代填；
   - 自动按 `profile.json` 填写标准表单并上传 `resumes/` 中的 PDF 简历；
   - 遇短信验证码、微信扫码、开放必答题或 `submitMode === 'confirm_before_submit'` → 自动挂起 `paused_for_human` 并桌面通知用户；
   - 用户处理完毕后点击工作台「继续」或告知 AI 调 `job_run_resume` 完成提交。
6. **台账入库与报表复盘**：投递完成自动落盘台账，调 `job_report_summary` 展示本次结果与累计漏斗。

## 7. Phase 3：插件工作台 UI 与对话内组件

### 7.1 独立工作台（`views/workbench.html`）
提供 5 个真实可交互 Tab（全部通过扩展桥接调用上述 JS 工具，禁止写死假数据）：
1. **简历库**：上传 PDF/DOCX/MD 简历、切换默认简历、编辑结构化简历画像（`profile.json`）、删除旧版简历。
2. **策略与执行器**：配置岗位偏好/城市/薪资/最低匹配分/黑名单、全局与按站点执行器切换（`Built-in Browser` / `Freefall`）、绑定 Ola 凭据库账号（下拉来自 `job_credentials_list`）、配置每日上限与随机间隔。
3. **站点方案（Playbooks）**：展示所有高频平台与 ATS 方案的健康状态、版本号与最近验证时间；提供「一键校验（Preflight）」「页面改版刷新」「查看变更并回滚」按钮。
4. **任务队列与人工接管**：实时查看 `queued` / `in_progress` / `paused_for_human` 任务；对挂起任务高亮显示原因（验证码/扫码/开放题），支持填写自定义题答案并一键「继续执行」或「跳过」。
5. **投递报表**：展示总投递数、今日配额进度条、状态转化漏斗（已投递 → 已读 → 约面 → 拒绝/失败）、各渠道表现对比、失败原因分布，支持手动更新面试状态、一键重试失败项与导出 CSV。

### 7.2 对话内组件（`components/`）
- `job-match-table.html`：展示发现的岗位列表、公司、ATS 类型、匹配分与跳过/入队状态。
- `preflight-report.html`：展示启动前站点校验结果与 Playbook 刷新前后 diff。
- `apply-funnel.html`：展示投递漏斗指标与渠道统计。

## 8. Phase 4：自动化测试矩阵与验收标准

新增 `tests/runtime/extensions/ola-job-apply.test.ts`，必须覆盖以下 8 类核心场景且全部通过：

1. **文件沙箱安全**：`extension-files-bridge` 正常上传/读取/删除简历，并拦截 `../` 路径穿越、非法扩展名与超限文件。
2. **凭据隔离安全**：未授权 capability 拒绝访问；`job_credentials_list` 返回脱敏元数据且序列化输出绝不包含明文密码；域名不匹配时 `fillPassword` 拒绝填充。
3. **双执行器路由**：验证全局默认执行器与 `siteExecutors` 按站点覆盖（如 BOSS 走 `freefall`，Moka/官网走 `builtin-browser`）生效。
4. **去重、黑名单与风控熔断**：重复岗位跨渠道拦截；黑名单公司自动跳过；达到 `dailyTotalCap` / `perSiteDailyCap` 时强制阻断投递；连续失败达到阈值触发熔断。
5. **Playbook Preflight 与自愈刷新**：锚点失效时 Preflight 标记 `needs_refresh` → `job_playbook_refresh(propose)` 生成补丁 → `apply` 升级版本并写入历史 → `rollback` 精确恢复旧版。
6. **ATS 指纹识别与官网投递**：准确识别 Moka / 北森 / Workday / 飞书及自研官网兜底策略（`generic-career-portal`），并验证简历上传路径来自插件私有目录。
7. **人工接管状态机**：执行中命中验证码/开放题进入 `paused_for_human` 并触发通知；调用 `job_run_resume` 后状态推进至 `submitted`。
8. **报表统计与导出**：漏斗计数、渠道聚合、失败原因分组及 CSV 导出内容精确无误。

**最终强制验收命令（全部退出码为 `0`）**：
- `npx vitest run tests/runtime/extensions/ola-job-apply.test.ts`
- `npm run typecheck:node && npm run typecheck:runtime && npm run typecheck:web`
