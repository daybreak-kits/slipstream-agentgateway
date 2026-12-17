import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * 详情字段行（票 193）：标签列宽、标签/值的排版只在这里写一次。
 *
 * 两种排布都是「一个字段」的合法形态，页面按版面选，不再各写一份：
 * - inline（缺省）：标签左、值右，标签列宽固定（详情页的信息块）；
 * - stack：标签在上、值在下（抽屉里两列并排的字段网格）。
 *
 * dl/dt/dd 语义：`DetailList` 是 dl，`DetailRow` 用 div 包住一对 dt/dd
 * （HTML 允许 dl 下用 div 分组）；字段之间的分隔线归 DetailRow 的 divided，
 * 行距由 DetailList 的 className（space-y-*）给，和各自原来的间距一致。
 */
/** 标签列宽：间距标尺的 w-24（96px）。全站详情行的标签列只认这一档。 */
const LABEL_CLASS = "w-24 shrink-0 pt-0.5 text-2xs text-faint";
const INLINE_ROW_CLASS = "flex items-start gap-3";
const STACK_ROW_CLASS = "min-w-0";

export function DetailList({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return <dl className={cn("flex flex-col", className)}>{children}</dl>;
}

export interface DetailRowProps {
  label: ReactNode;
  children: ReactNode;
  /** inline = 标签左、值右；stack = 标签上、值下。 */
  layout?: "inline" | "stack";
  /** 紧凑档：上下不留白（信息密度高的抽屉列表用）。 */
  dense?: boolean;
  /** 字段之间的分隔线（详情页信息块默认有；抽屉摘要没有）。 */
  divided?: boolean;
  /** 值的字号档：详情页 sm（14），抽屉摘要 xs（12）。 */
  valueSize?: "sm" | "xs";
  className?: string;
  valueClassName?: string;
}

export function DetailRow({
  label,
  children,
  layout = "inline",
  dense = false,
  divided = true,
  valueSize = "sm",
  className,
  valueClassName,
}: DetailRowProps) {
  if (layout === "stack") {
    return (
      <div className={cn(STACK_ROW_CLASS, className)}>
        <dt className="text-2xs text-faint">{label}</dt>
        <dd className={cn("mt-0.5 break-all text-2sm text-body", valueClassName)}>{children}</dd>
      </div>
    );
  }
  return (
    <div
      className={cn(
        INLINE_ROW_CLASS,
        dense ? "py-0" : "py-2",
        divided && "border-b border-border last:border-b-0",
        className,
      )}
    >
      <dt className={LABEL_CLASS}>{label}</dt>
      <dd
        className={cn(
          "min-w-0 flex-1 text-body",
          valueSize === "sm" ? "text-2sm" : "text-2xs",
          valueClassName,
        )}
      >
        {children}
      </dd>
    </div>
  );
}
