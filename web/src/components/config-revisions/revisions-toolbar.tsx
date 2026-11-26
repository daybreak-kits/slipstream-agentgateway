import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

/**
 * 配置版本列表的开关（票 61）：默认只看人工下发的版本，打开后把
 * 「自动调整」与回滚记录一并列出；筛选条件交给后端，不在前端二次筛。
 */
export function RevisionsToolbar({
  showAll,
  onShowAllChange,
  className,
}: {
  showAll: boolean;
  onShowAllChange: (showAll: boolean) => void;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-wrap items-center justify-between gap-x-3 gap-y-1", className)}>
      <label className="flex items-center gap-2 text-2sm text-body">
        <Switch
          checked={showAll}
          onCheckedChange={onShowAllChange}
          aria-label="显示自动调整与回滚记录"
        />
        显示自动调整与回滚记录
      </label>
      <p className="text-2xs text-faint" data-slot="revisions-toolbar-hint">
        {showAll
          ? "已显示全部记录：人工下发、自动调整与回滚都在列表里。"
          : "默认只列人工下发的版本；自动调整与回滚记录默认收起。"}
      </p>
    </div>
  );
}
