import type { ComponentProps, ReactNode } from "react";

import { ActionButton, type ActionButtonProps } from "@/components/ui/action-button";
import { Button } from "@/components/ui/button";
import { ACTION_ICONS } from "@/lib/icons";
import { cn } from "@/lib/utils";

/**
 * 批量操作条（票 193）：容器、计数文案、按钮档位只在这里写一次。
 *
 * 位置按规范 7.7「放在工具条行尾」：`toolbar` 变体不套容器，直接作为 DataTable
 * 的 toolbarEnd 内容；没有工具条可挂的位置（树视图这类）用 `standalone` 变体。
 * 按钮档位按 DESIGN.md 第 4.2 条统一 md（36）：批量条与同排工具条控件同档。
 */
const TOOLBAR_CLASS = "flex flex-wrap items-center gap-2";
const STANDALONE_CLASS = "shrink-0 rounded-md border border-border bg-surface-2 px-2 py-1.5";

export interface BulkBarProps {
  count: number;
  /** 计数单位（如「位用户」「个」）；不传只说「已选 N」。 */
  unit?: string;
  /** 追加「（当前页）」：批量只作用当前页的列表用它说明范围。 */
  currentPage?: boolean;
  /** 动作按钮：一律用 BulkBarAction / BulkBarButton 保持档位一致。 */
  children: ReactNode;
  /** 清除选择：不传就不渲染「清除选择」（选择在表格里改的列表）。 */
  onClear?: () => void;
  /** 批量提交中：整条动作禁用（原因见 disabledReason）。 */
  disabled?: boolean;
  disabledReason?: string;
  /** toolbar = 工具条行尾（不套容器）；standalone = 表格上方独立的条。 */
  variant?: "toolbar" | "standalone";
  /** 行尾附加控件（如列设置菜单）：排在清除选择之后，靠右对齐；窄屏随整条一起换行，不挤压。 */
  end?: ReactNode;
}

export function BulkBar({
  count,
  unit,
  currentPage = false,
  children,
  onClear,
  disabled = false,
  disabledReason,
  variant = "toolbar",
  end,
}: BulkBarProps) {
  const suffix =
    (unit === undefined || unit === "" ? "" : " " + unit) + (currentPage ? "（当前页）" : "");
  const body = (
    <>
      <span className="text-2xs text-faint">
        已选 <span className="tnum font-medium text-title">{count}</span>
        {suffix}
      </span>
      {disabled && disabledReason ? (
        <span role="status" data-slot="bulk-disabled-reason" className="text-2xs text-warning-text">
          {disabledReason}
        </span>
      ) : null}
      {children}
      {onClear === undefined ? null : (
        <Button
          variant="ghost"
          disabled={disabled}
          title={disabled ? disabledReason : undefined}
          onClick={onClear}
        >
          <ACTION_ICONS.clear className="h-3.5 w-3.5" /> 清除选择
        </Button>
      )}
      {end === undefined || end === null ? null : (
        <div className="ml-auto flex shrink-0 items-center gap-2">{end}</div>
      )}
    </>
  );
  return variant === "standalone" ? (
    <div className={cn(TOOLBAR_CLASS, STANDALONE_CLASS)}>{body}</div>
  ) : (
    body
  );
}

/** 批量条里的语义动作按钮：档位固定 md（DESIGN.md 第 4.2 条），调用点不传 size。 */
export function BulkBarAction(props: Omit<ActionButtonProps, "size">) {
  return <ActionButton size="md" {...props} />;
}

/** 批量条里的普通按钮（如「批量改价」，要 primary 变体 + 图标）：档位同样固定 md。 */
export function BulkBarButton(props: Omit<ComponentProps<typeof Button>, "size">) {
  return <Button size="md" {...props} />;
}
