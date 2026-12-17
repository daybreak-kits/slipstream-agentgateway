import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * 列表筛选区的宽度档（规范 6.7 / 4.2）：调用点只选档，不写 w-*。
 *
 * xs 28（状态/角色这类短枚举）、sm 40（分类）、md 44（操作者）、lg 56（动作）。
 * 宽度只在这里维护，筛选控件按档取同一份尺寸。
 */
export const FILTER_CONTROL_WIDTH = {
  xs: "w-28",
  sm: "w-40",
  md: "w-44",
  lg: "w-56",
} as const;

export type FilterControlWidth = keyof typeof FILTER_CONTROL_WIDTH;

export function FilterControl({
  width = "sm",
  className,
  children,
}: {
  width?: FilterControlWidth;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      data-slot="filter-control"
      className={cn("min-w-0 shrink-0", FILTER_CONTROL_WIDTH[width], className)}
    >
      {children}
    </div>
  );
}
