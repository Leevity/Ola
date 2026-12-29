import React from 'react'
import type {
  TaskTicket,
  TaskTicketStatus
} from '../../../../shared/domain/assistant-workspace-task'

export interface ProjectAssistantSummary {
  assistantId: string
  name: string
  role?: string
  active?: boolean
}

export interface ProjectTasksAssistantsPanelProps {
  workspaceId: string
  assistants: readonly ProjectAssistantSummary[]
  tickets: readonly TaskTicket[]
  onSelectTicket?: (ticketId: string) => void
  onCreateTicket?: () => void
}

const STATUS_LABELS: Record<TaskTicketStatus, string> = {
  open: '待开始',
  in_progress: '进行中',
  waiting_approval: '待审批',
  blocked: '受阻',
  needs_review: '待复核',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消'
}

/**
 * WP-4.1 Desktop project view panel: "任务 / 助手".
 */
export const ProjectTasksAssistantsPanel: React.FC<ProjectTasksAssistantsPanelProps> = ({
  workspaceId,
  assistants,
  tickets,
  onSelectTicket,
  onCreateTicket
}) => {
  return (
    <div
      className="rounded-lg border border-border/60 bg-card/50 p-3 space-y-3"
      data-testid={`project-tasks-assistants-panel-${workspaceId}`}
    >
      <div className="flex items-center justify-between">
        <div className="text-xs font-semibold text-foreground">任务 / 助手</div>
        {onCreateTicket && (
          <button
            type="button"
            onClick={onCreateTicket}
            className="rounded px-2 py-0.5 text-[11px] bg-primary text-primary-foreground hover:opacity-90"
          >
            新建任务
          </button>
        )}
      </div>

      <div className="space-y-1">
        <div className="text-[11px] font-medium text-muted-foreground">关联助手</div>
        {assistants.length === 0 ? (
          <div className="text-[11px] text-muted-foreground">使用默认账号助手</div>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {assistants.map((a) => (
              <span
                key={a.assistantId}
                className="inline-flex items-center gap-1 rounded-full border border-border/50 px-2 py-0.5 text-[11px]"
              >
                <span>{a.name}</span>
                {a.role && <span className="text-muted-foreground">({a.role})</span>}
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="space-y-1.5">
        <div className="text-[11px] font-medium text-muted-foreground">
          任务工单 ({tickets.length})
        </div>
        {tickets.length === 0 ? (
          <div className="text-[11px] text-muted-foreground">当前工作区暂无任务工单</div>
        ) : (
          <ul className="space-y-1">
            {tickets.map((ticket) => (
              <li key={ticket.ticketId}>
                <button
                  type="button"
                  onClick={() => onSelectTicket?.(ticket.ticketId)}
                  className="w-full text-left rounded border border-border/40 px-2 py-1.5 hover:bg-muted/40 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-foreground truncate">
                      {ticket.title}
                    </div>
                    <div className="text-[10px] text-muted-foreground truncate">
                      助手: {ticket.assistantId} · 会话: {ticket.sessionIds.length}
                    </div>
                  </div>
                  <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                    {STATUS_LABELS[ticket.status] ?? ticket.status}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
