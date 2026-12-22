# Ola 紫微运势跨端集成与每日系统推送实施计划

> **目标**：基于开源排盘引擎 `Renhuai123/ziwei-doushu`（仅引入 MIT 协议的确定性排盘代码，不引入 38 GB 静态解读库及非商用笔记），在 **PC 端 `Ola`** 与 **移动端 `ola-mobile`（Android + iOS）** 完成「个人生辰档案配置 → 每日流日排盘 → AI 结合日程解读 → 系统级定时推送 → 常驻侧边栏/内置紫微运势助手对话」全链路闭环。

---

## 0. 前置准备与合规红线（Phase 0）

### 0.1 本地拉取上游参考仓库（轻量浅克隆，不下大数据集）
建议将上游仓库浅克隆到 `/Volumes/WorkDisk/vibecoding/ziwei-doushu` 供双端 Agent 直接查阅源码、类型定义与 `LICENSE`（切勿下载 GitHub Releases 里的 38.58 GB 压缩解读包）：

```zsh
cd /Volumes/WorkDisk/vibecoding && git clone --depth 1 https://github.com/Renhuai123/ziwei-doushu.git
```

### 0.2 开源协议与上架合规红线
1. **仅引入 MIT 代码**：只提取 `ziwei-doushu` 的 MIT 排盘核心（历法、真太阳时校正、`generateChart`、四化、大限/流年/流月/流日移宫），并在 `Ola/THIRD_PARTY_NOTICES` 与 `ola-mobile` 对应声明文件中保留原仓库 MIT 版权与出处链接。
2. **严禁打包非商用内容**：不引入 `docs/tianji-ziwei/` 下的 CC BY-NC-SA 4.0 笔记，不下载 CC BY 4.0 大体积静态解读数据集。
3. **隐私边界**：出生日期、时间、出生地经纬度、性别均属于个人隐私，**默认仅存设备本地**，不强制上传云端；用户可随时修改或一键清空。
4. **应用商店合规文案**：在档案配置页、今日简报运势卡和推送详情底部统一保留轻量提示：*“传统文化趣味参考，不构成医疗、投资或重大决策建议。”*

---

## 1. 跨端共享数据契约与排盘产物（Phase 1）

为保证 PC、Android、iOS 排盘结果与字段结构 100% 一致，先定义共享契约与单文件排盘包。

### 1.1 共享生辰档案契约（`UserBirthProfile`）
```json
{
  "schemaVersion": 1,
  "nickname": "",
  "calendarType": "solar",
  "birthDate": "1995-08-15",
  "birthTime": "14:30",
  "isLeapMonth": false,
  "gender": "male",
  "birthCity": "上海",
  "longitude": 121.4737,
  "latitude": 31.2304,
  "timezoneOffsetMinutes": 480,
  "useTrueSolarTime": true,
  "updatedAtMs": 0
}
```
- **校验规则**：`birthDate` 格式 `YYYY-MM-DD`；`birthTime` 格式 `HH:mm`（支持「未知时辰」降级，明确提示流时/命宫精度受限）；`longitude` 范围 `[-180, 180]`；内置中国及全球主要城市常用经纬度速查表，用户选城市自动填经纬度，也支持手动微调。

### 1.2 每日流日结构化输出契约（`ZiweiDailyChart`）
```json
{
  "targetDate": "2026-12-22",
  "lunarDateLabel": "农历冬月十四",
  "natal": {
    "mingPalace": "丑",
    "mainStars": ["天机"],
    "bodyPalace": "酉",
    "fiveElementClass": "水二局",
    "patterns": ["机月同梁格"]
  },
  "decade": { "range": "26-35岁", "palace": "卯", "stemBranch": "己卯" },
  "yearly": { "year": 2026, "palace": "午", "siHua": ["禄:天同", "权:天机", "科:文昌", "忌:廉贞"] },
  "monthly": { "month": 11, "palace": "申", "mainStars": ["太阳", "巨门"] },
  "daily": {
    "palace": "戌",
    "stemBranch": "甲戌",
    "mainStars": ["紫微", "天相"],
    "siHua": ["禄:廉贞", "权:破军", "科:武曲", "忌:太阳"],
    "focusTags": ["事业推进", "沟通留余地"],
    "luckyHours": ["巳时(09-11)", "申时(15-17)"]
  }
}
```

### 1.3 单文件无依赖核心包（`ziwei-core.bundle.js`）
- 在 `Ola` 中提供构建脚本 `scripts/build-ziwei-core.mjs`（基于 esbuild），将 `/Volumes/WorkDisk/vibecoding/ziwei-doushu` 的纯 MIT 排盘核心打包为单文件 IIFE/CJS 产物：
  - PC 端输出：`Ola/resources/extensions/ola-ziwei/vendor/ziwei-core.cjs`
  - 移动端输出：`ola-mobile/src/shared/ziwei/ziwei-core.bundle.js`（全局暴露 `globalThis.OlaZiweiCore = { computeNatalChart, computeDailyFortune, resolveCityCoord }`）
- 附带跨端一致性测试向量 `ola-mobile/src/shared/ziwei/ziwei-vectors.json`（至少 5 组跨时区/晚子时/男女/闰月基准用例），PC、Android、iOS 单测均对照同一份向量断言一致。

---

## 2. PC 端 `Ola` 实施计划（Phase 2）

PC 端采用 **「内置扩展 `ola-ziwei` + 每日 Cron 推送 + 左侧常驻「紫微运势」入口/专属助手」** 架构。

### 2.1 内置扩展 `resources/extensions/ola-ziwei/`
参照 `resources/extensions/ola-local-model-hub/` 结构创建：
- `extension.json`：
  - `id`: `"ola-ziwei"`，`name`: `"紫微运势"`
  - `configSchema`：提供生辰档案可视化配置项（公历/农历、出生日期、出生时间、性别、城市/经度、是否启用真太阳时、每日推送开关、每日推送时间默认 `08:00`），作为设置页兜底入口
  - `tools`（全部 `readOnly` 标记准确，无需外网权限）：
    1. `ziwei_get_profile`：读取当前生辰档案（若未配置返回引导提示）
    2. `ziwei_set_profile`：校验并保存生辰档案到扩展本地配置
    3. `ziwei_natal_chart`：计算完整本命盘、十二宫主星、四化与格局
    4. `ziwei_daily_fortune`：计算指定日期（默认今日）的流年/流月/流日结构化星盘 JSON
    5. `ziwei_daily_push_now`：手动立即生成今日紫微运势并触发一次桌面通知（便于用户调试与体验）
  - `renderers`：
    - `renderers/ziwei-dashboard.html`：交互式「个人生辰配置 + 今日流日运势卡 + 十二宫简盘」扩展面板，支持表单直接保存档案、修改推送时间、一键点击「打开紫微运势对话」或「立即试推」。
- `index.js`：调用 `vendor/ziwei-core.cjs`，实现上述 5 个工具 handler，不泄露隐私字段到日志。

### 2.2 每日定时推送（接入 `src/main/cron/cron-scheduler.ts`）
- 当用户在生辰配置中开启「每日运势推送」并保存时间（如 `08:00`）时，自动注册/更新一条幂等 Cron 任务（固定 ID：`ola-ziwei-daily-fortune`）：
  1. 执行本地 `ziwei_daily_fortune(today)` 获取精确星盘 JSON；
  2. 可选读取当日待办/近期日程摘要作为上下文；
  3. 调用当前配置的轻量模型（回退主模型）生成 180–260 字「今日紫微运势」（包含：**今日总基调 / 事业学业 / 情绪沟通 / 宜与忌 / 吉时提醒**，末尾附一句轻量免责提示）；
  4. 按日期指纹 `ziwei:YYYY-MM-DD` 去重，避免电脑休眠唤醒后同一天重复推送；
  5. 写入「紫微运势」专属对话会话 + 触发 Electron 原生系统通知（`Notification`）+ 更新 `PendingInboxPopover` 未读提示，点击通知直接聚焦并打开该对话。

### 2.3 左侧常驻「紫微运势」入口 + 默认对话助手
- **专属 Soul / 助手预设**：在 `resources/souls/` 新增 `ziwei-fortune.md`（设定为温和、克制、重行动建议的紫微运势顾问，强约束“必须先调用 `ziwei_daily_fortune` / `ziwei_natal_chart` 工具再解读，严禁脱离星盘编造星曜”）。
- **左侧常驻导航**：在 `src/renderer/src/components/layout/WorkspaceSidebar.tsx` 增加常驻入口 **「紫微运势」**（带图标与未读红点）：
  - 点击后直接进入/复用到「紫微运势」专属对话视图；
  - 对话顶部提供快捷胶囊栏：「编辑生辰档案」（打开 `ziwei-dashboard` 面板或内联抽屉）、「今日运势」、「本月走势」、「查看本命盘」；
  - 首次进入且未填写生辰时，展示引导卡片，用户填完保存即可立即生成第一条今日运势。

### 2.4 PC 端验证门槛
- `npm run typecheck:node && npm run typecheck:runtime && npm run typecheck:web`
- `npm run verify:i18n` & `npm run format:check`
- 新增单元测试 `tests/extensions/ola-ziwei.test.ts`：覆盖排盘向量一致性、profile 校验、日期指纹去重、Cron 调度注册/取消。

---

## 3. 移动端 `ola-mobile` 实施计划（Phase 3，Android + iOS 双端对齐）

移动端核心解决四件事：**① 个人生辰档案配置入口；② 离线排盘引擎集成；③ 彻底修通系统级每日简报定时推送；④ 简报 UI 升级 + 左侧常驻「紫微运势」助手对话。**

### 3.1 根因诊断：为什么之前系统级简报没有正常推送？
基于现有代码核查，存在 4 个具体原因，本计划一并根治：
1. **默认开关关闭**：Android `BriefStore.kt:27` 与 iOS `BriefHomeView.swift:23` 中 `BriefSettings.automatic` 默认均为 `false`，用户若未手动深入开启，永远不会注册定时任务。
2. **缺少主动请求通知权限**：开启“每日推送”时未调用 Android 13+ `POST_NOTIFICATIONS` 动态申请与 iOS `UNUserNotificationCenter.requestAuthorization`，导致 `notificationsAllowed` 静默拦截。
3. **Android 调度抗杀不足**：`BriefRuntime.kt:61` 仅使用非精确 `AlarmManager.setAndAllowWhileIdle`，在国产 ROM / Doze 模式下容易被延迟或吞掉，且缺少 `WorkManager` 兜底及高优先级专属通知渠道。
4. **iOS 仅靠 `BGAppRefreshTask`**：`BriefHomeView.swift:740` 的 `BriefScheduler` 仅提交 `BGAppRefreshTask`，iOS 夜间经常直接跳过后台刷新，导致用户早晨根本收不到系统推送。

### 3.2 个人基础信息（生辰档案）配置与存储（Android + iOS）
- **存储模块**：
  - Android：`src/android/ola-runtime/app/src/main/java/com/olaai/mobile/assistant/UserBirthProfileStore.kt`（持久化到 `filesDir/profile/birth_profile.json`）
  - iOS：`src/ios/Services/UserBirthProfileStore.swift`（持久化到 `Application Support/OlaMobile/birth-profile.json`，标记 `isExcludedFromBackup = false` 或按用户隐私策略仅本机留存）
- **配置入口（双入口互通）**：
  1. **简报页顶部卡片**（Android `WorkspaceScreens.kt` 简报页 / iOS `BriefHomeView.swift`）：未配置时显示「完善个人生辰，开启每日紫微运势简报」引导卡；已配置时显示紧凑档案摘要（如 `1995-08-15 14:30 · 上海 · 真太阳时`）+「编辑」按钮。
  2. **「紫微运势」助手对话页右上角 / 快捷栏** & **设置 → 个人基础信息**：打开同一份生辰表单（公历/农历切换、出生日期、时间、性别、城市搜索/经度、真太阳时开关、一键清除）。

### 3.3 移动端离线排盘引擎（`src/shared/ziwei/ziwei-core.bundle.js`）
- **iOS**：新增 `src/ios/NativeOffloads/ZiweiEngine.swift`，使用系统自带 `JavaScriptCore`（`JSContext`）加载 `ziwei-core.bundle.js`，**零第三方依赖、离线毫秒级计算**。
- **Android**：新增 `src/android/ola-runtime/core/src/main/kotlin/com/olaai/mobile/core/ziwei/ZiweiEngine.kt`，优先以纯 Kotlin 实现核心历法/真太阳时/排盘（或复用轻量 JS 引擎），并用同一份 `src/shared/ziwei/ziwei-vectors.json` 跑单测保证与 PC/iOS 结果 100% 一致。

### 3.4 彻底修通系统级每日简报定时推送（Android + iOS）

#### Android 系统级推送加固（`BriefRuntime.kt` / `BriefStore.kt` / `TaskService.kt`）
1. **新增专属高优先级通知渠道**：在 `TaskService.ensureChannels` 注册 `CHANNEL_DAILY_BRIEF`（`IMPORTANCE_HIGH`，允许锁屏/横幅展示与提示音）。
2. **开启推送时强制引导权限**：用户在简报页开启「每日自动推送」或保存生辰档案并勾选开启每日运势时，若 Android 13+ 尚未授予 `POST_NOTIFICATIONS`，立即弹出系统权限申请；若被拒绝则展示跳转系统通知设置的快捷按钮。
3. **双保险调度机制**：
   - 主调度：`AlarmManager` 在具备精确闹钟权限（`canScheduleExactAlarms()`）时使用 `setExactAndAllowWhileIdle`，否则回退 `setAndAllowWhileIdle`；
   - 兜底调度：同步注册一条 `WorkManager` `PeriodicWorkRequest`（每 6 小时巡检一次当日是否已过设定时间且尚未生成今日简报，若未生成则立刻补跑并推送），并按 `dateKey (YYYY-MM-DD)` 做幂等去重，绝不重复推送。
4. **验证调试入口**：在简报设置页提供「发送一条测试系统通知（立即验证推送权限与渠道）」按钮，确保真机 1 秒可验证。

#### iOS 系统级推送加固（`BriefHomeView.swift` / `OlaMobileApp.swift`）
1. **主动请求通知权限**：用户打开「每日自动整理与推送」或保存生辰开启每日运势时，主动调用 `UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])`，并在未授权时提示前往系统设置。
2. **确定性 7 天预排本地通知（核心突破，保证每天准点必达）**：
   - 每次 App 启动、回前台、修改推送时间或修改生辰档案时，`BriefScheduler.rescheduleDailyNotifications()` 使用离线 `ZiweiEngine` 预先算出**未来 7 天**每天的流日关键星象与焦点提示，注册 7 条精确的 `UNCalendarNotificationTrigger(dateMatching: DateComponents(year, month, day, hour, minute), repeats: false)` 系统本地通知（identifier：`ola-daily-brief-YYYY-MM-DD`）；
   - 当 `BGAppRefreshTask` 有幸在后台唤醒并完成大模型深度简报生成时，直接用更丰富的 AI 简报摘要覆盖当天的 pending 通知（或推送更新）；若系统未给后台额度，**用户依然会在每天 08:00 准点收到包含今日流日星象的真实系统推送**，点开通知进入 App 后自动触发/展示完整 AI 融合简报！
3. **点击通知直达**：在 `UNUserNotificationCenterDelegate` 处理 `userInfo["target"] == "brief"` / `"ziwei_chat"`，点击通知直接路由到今日简报页或紫微运势对话。

### 3.5 移动端简报 UI 呈现升级
重构 Android 简报页与 iOS `BriefHomeView.swift` 的视觉层级（从纯配置表单升级为「阅读优先 + 配置折叠」的卡片流）：
1. **顶部问候与个人档案条**：动态问候（早/中/下午/晚上好）+ 日期/农历 + 个人生辰档案胶囊（未配置显示高亮引导按钮，已配置显示摘要与编辑入口）。
2. **「今日紫微运势」专属卡片**（当已配置生辰且 `includeDailyFortune = true` 时展示）：
   - 头部：今日流日落宫、流日四化标签（禄/权/科/忌彩色胶囊）、吉时提示；
   - 正文：AI 结合今日日程与流日星象生成的简明运势要点；
   - 底部操作：「向紫微运势追问今天」按钮（一键带入今日盘面上下文跳转紫微对话）+ 轻量免责声明。
3. **今日日程与任务简报卡片**：保留原有日程、未完成任务、定时计划与跨助手对话提炼。
4. **折叠式「推送与偏好设置」抽屉/区块**：集中管理每日推送开关、推送时间、通知权限状态检测徽章（「已授权 / 未授权·去开启」）、立即测试推送按钮。

### 3.6 左侧常驻「紫微运势」入口 + 默认内置对话助手
- **内置默认助手（双端对齐）**：
  - Android `AssistantStore.kt` & iOS `src/ios/Agent/Session/AssistantStore.swift` 新增内置预设助手：
    - `id`: `"ziwei-fortune"`
    - `name`: `"紫微运势"`
    - 专属 system prompt：每次对话自动注入用户生辰档案摘要 + 今日流日 JSON，指导模型结合真实盘面回答（不编造星曜，不给医疗/投资承诺）。
- **左侧侧边栏常驻入口**：
  - Android 侧边栏 / 助手列表 & iOS `ContentView+Sidebar.swift` 在左侧常驻展示 **「紫微运势」** 快捷入口（带未读红点与星盘图标），点击直接打开 `ziwei-fortune` 对话会话；
  - 严格保持 `scripts/tests/ios_navigation_skeleton_contract.py` 的五根路由契约不被破坏（同步更新契约测试如涉及新增侧边栏项）。

---

## 4. 分阶段排期与验收标准

| 阶段 | 范围 | 验收标准 |
| :--- | :--- | :--- |
| **Phase 0** | 本地浅克隆 `ziwei-doushu` + 协议核验 | 确认仅取 MIT 排盘代码；`THIRD_PARTY_NOTICES` 更新 |
| **Phase 1** | 打包 `ziwei-core.bundle.js` + `ziwei-vectors.json` | 5 组跨时区/晚子时/男女基准向量在 Node/iOS/Android 输出一致 |
| **Phase 2** | PC `Ola` 扩展 + Cron 每日推送 + 左侧常驻入口 | 生辰表单可编辑；Cron 每日准点弹系统通知；侧边栏可打开紫微对话；typecheck/i18n/biome/vitest 全绿 |
| **Phase 3** | Mobile `ola-mobile` 档案 + 简报 UI + 系统级推送修复 + 左侧紫微助手 | Android/iOS 均能弹出真实系统通知（含测试按钮验证）；简报页展示紫微运势卡；左侧常驻紫微运势可对话；所有契约测试 + Gradle + Swift 单测全绿 |
