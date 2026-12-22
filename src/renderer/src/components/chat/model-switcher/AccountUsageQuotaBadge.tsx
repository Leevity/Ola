import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'

export interface AccountUsageSnapshot {
  period: string
  used: number
  limit: number
  remaining: number
  bonusRemaining: number
  unlimited?: boolean
}

export function AccountUsageQuotaBadge({
  accountUsage
}: {
  accountUsage: AccountUsageSnapshot
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div className="mx-1 flex cursor-help items-center gap-1 rounded-md border border-border/20 bg-muted/30 px-2 py-1 text-[10px] font-medium text-muted-foreground transition-colors hover:bg-muted/50">
          <span>剩余 {accountUsage.remaining + accountUsage.bonusRemaining} 次</span>
        </div>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="w-52 space-y-1 p-2.5 text-xs">
        <div className="font-semibold">平台模型额度（{accountUsage.period}）</div>
        <div className="flex justify-between text-muted-foreground">
          <span>本月已用 / 额度</span>
          <span>
            {accountUsage.used} / {accountUsage.limit}
          </span>
        </div>
        <div className="flex justify-between text-muted-foreground">
          <span>月度剩余</span>
          <span>{accountUsage.remaining} 次</span>
        </div>
        {accountUsage.bonusRemaining > 0 && (
          <div className="flex justify-between font-medium text-amber-600 dark:text-amber-400">
            <span>赠送额度</span>
            <span>+{accountUsage.bonusRemaining} 次</span>
          </div>
        )}
      </TooltipContent>
    </Tooltip>
  )
}
