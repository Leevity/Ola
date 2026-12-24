/**
 * GENERATED FILE — DO NOT EDIT DIRECTLY.
 * Source of truth: contracts/router-contract.v5.json
 * Regenerate via: node scripts/sync-router-contract.mjs
 *
 * Boundary rule: pure TypeScript shared module.
 */

export interface RouterToolContract {
  type: 'function'
  function: {
    name: string
    description: string
  }
}

export const ROUTER_CONTRACT_SCHEMA_VERSION = 2 as const
export const ROUTER_CONTRACT_VERSION = "v5" as const
export const ROUTER_COMPATIBLE_VERSIONS: readonly string[] = ["v5","v4","v3"] as const
export const ROUTER_CONTRACT_SHA256 = "6eeabe0aed52642b83bd4e05a5ed5d7522444147db6de5da0028fba16eadc3c2" as const
export const ROUTER_CHAT_TEMPLATE = "qwen-tool-router.jinja" as const

export const ROUTER_SYSTEM_PROMPT = "你是 Ola 桌面终端的意图路由模型。根据用户的请求，从提供的工具中选择最合适的一个，返回工具调用。如果用户请求不属于任何工具，返回 unknown 工具。"

export const MOBILE_ROUTER_SYSTEM_PROMPT = "你是 Ola 移动端的意图路由模型。根据用户的请求，从提供的工具中选择最合适的一个，返回工具调用。如果用户请求不属于任何工具，返回 unknown 工具。"

export const ROUTER_TOOLS: readonly RouterToolContract[] = [
  {
    "type": "function",
    "function": {
      "name": "file_read",
      "description": "读取工作区某个文件的完整内容或指定区段"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "file_list",
      "description": "列出某个目录下的文件和子目录"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "file_write",
      "description": "新建文件或整体覆盖写入已有文件"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "file_edit",
      "description": "在文件内做精确字符串替换，把 old_string 改成 new_string"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "file_glob",
      "description": "按文件名 glob 通配符查找文件路径"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "file_grep",
      "description": "用正则搜索文件内容，返回命中文件/行/文本"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "notebook_edit",
      "description": "按 index 或 cell_id 编辑/插入/删除 Jupyter notebook 单元格"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "run_shell",
      "description": "在当前工作区执行一条 shell 命令，如 git/npm/node/python"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "run_shell_powershell",
      "description": "通过 Windows PowerShell 执行命令，仅 Windows 平台"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "monitor_process",
      "description": "把命令放后台运行并持续监控其输出"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "web_search",
      "description": "用搜索引擎在互联网上查资料/新闻/文档/概念"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "web_fetch",
      "description": "抓取一个或多个 URL 的页面正文，转 markdown/text/html"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "browser_open",
      "description": "在内置浏览器打开 URL，或前进/后退/刷新"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "browser_inspect",
      "description": "返回当前页面所有可点击/可输入元素的 CSS 选择器"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "browser_read",
      "description": "把当前页面正文转成 markdown/html，可限定区块"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "browser_screenshot",
      "description": "截取当前浏览器视口为 PNG"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "browser_click",
      "description": "点击当前页面某个元素（CSS 选择器或文本匹配）"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "browser_type",
      "description": "向页面输入框输入文字，可回车提交"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "browser_scroll",
      "description": "上下滚动当前页面"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "task_create",
      "description": "为当前会话创建一条任务，跟踪多步工作进度"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "task_get",
      "description": "按 taskId 查询任务详情"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "task_update",
      "description": "更新任务状态/标题/负责人/依赖"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "task_list",
      "description": "列出当前会话全部任务"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "goal_get",
      "description": "读取当前会话目标及 token 预算"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "goal_create",
      "description": "仅在用户或系统明确要求设定目标时创建，不得从普通任务推断"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "goal_update",
      "description": "标记目标为 complete 或 blocked"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "plan_enter",
      "description": "进入计划模式，先探索代码库再写实现计划"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "plan_exit",
      "description": "写完计划后退出计划模式，等待用户评审"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "cron_add",
      "description": "新建后台定时 Agent 任务，支持 at/every/cron 三种调度"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "cron_update",
      "description": "更新已有定时任务的调度/指令/启用状态"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "cron_remove",
      "description": "删除一个定时任务"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "cron_list",
      "description": "列出所有定时任务"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "notify_send",
      "description": "发送桌面 toast 通知"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "memory_list",
      "description": "列出全局/项目记忆根"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "memory_read",
      "description": "读取指定作用域记忆文件"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "memory_search",
      "description": "在 Ola 记忆库按关键词搜索，区别于搜项目代码的 file_grep"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "task_delegate",
      "description": "把多步独立任务委派给子代理"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "team_create",
      "description": "创建 Agent 团队"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "team_message",
      "description": "向团队发送消息"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "team_status",
      "description": "查看团队运行快照与状态"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "team_delete",
      "description": "删除一个团队"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "team_task_create",
      "description": "给团队创建任务"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "team_task_update",
      "description": "更新团队任务状态"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "canvas_operate",
      "description": "查看或修改节点画布（增/删/连线）"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "video_generate",
      "description": "创建异步视频生成任务"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "skill_load",
      "description": "按名称加载已安装技能的指令，仅当请求明确匹配某技能时用"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "codegraph_explore",
      "description": "在代码图谱里查询符号的定义/引用/调用者"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "login_to_site",
      "description": "用存储的凭据登录指定域名"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "widget_show",
      "description": "在回复内联展示可视化组件/图表/仪表盘"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "ask_user",
      "description": "向用户提问以澄清需求/收集偏好/请求决策"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "unknown",
      "description": "用户请求不属于任何已定义功能时返回"
    }
  }
]

export const MOBILE_ROUTER_TOOLS: readonly RouterToolContract[] = [
  {
    "type": "function",
    "function": {
      "name": "web_search",
      "description": "用搜索引擎在互联网上查资料/新闻/文档/概念"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "web_fetch",
      "description": "抓取一个或多个 URL 的页面正文，转 markdown/text/html"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "task_create",
      "description": "为当前会话创建一条任务，跟踪多步工作进度"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "task_get",
      "description": "按 taskId 查询任务详情"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "task_update",
      "description": "更新任务状态/标题/负责人/依赖"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "task_list",
      "description": "列出当前会话全部任务"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "goal_get",
      "description": "读取当前会话目标及 token 预算"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "goal_create",
      "description": "仅在用户或系统明确要求设定目标时创建，不得从普通任务推断"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "goal_update",
      "description": "标记目标为 complete 或 blocked"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "cron_add",
      "description": "新建后台定时 Agent 任务，支持 at/every/cron 三种调度"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "cron_update",
      "description": "更新已有定时任务的调度/指令/启用状态"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "cron_remove",
      "description": "删除一个定时任务"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "cron_list",
      "description": "列出所有定时任务"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "notify_send",
      "description": "发送本地或推送通知"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "memory_list",
      "description": "列出全局/项目记忆根"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "memory_read",
      "description": "读取指定作用域记忆文件"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "memory_search",
      "description": "在 Ola 记忆库按关键词搜索"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "task_delegate",
      "description": "把多步独立任务委派给子代理或远端桌面节点"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "mesh_pc_dispatch",
      "description": "将需要本机代码、终端或桌面环境的任务通过 Mesh 派发到已绑定的桌面 PC 或 ola-node 节点执行"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "skill_load",
      "description": "按名称加载已安装技能的指令，仅当请求明确匹配某技能时用"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "widget_show",
      "description": "在回复内联展示可视化组件/图表/仪表盘"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "ask_user",
      "description": "向用户提问以澄清需求/收集偏好/请求决策"
    }
  },
  {
    "type": "function",
    "function": {
      "name": "unknown",
      "description": "用户请求不属于任何已定义功能时返回"
    }
  }
]

export function isCompatibleRouterContractVersion(version: string | null | undefined): boolean {
  if (!version) return false
  return ROUTER_COMPATIBLE_VERSIONS.includes(version.trim())
}
