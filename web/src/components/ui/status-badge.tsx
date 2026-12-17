import type { HTMLAttributes, ReactNode } from "react";

import { TONE_BADGE, TONE_DOT, type SemanticTone } from "@/lib/semantic-tone";
import { cn } from "@/lib/utils";

export interface StatusBadgeProps extends HTMLAttributes<HTMLSpanElement> {
  /** 语义五档，颜色只能经 semantic-tone 的单一来源映射（规范 2.3）。 */
  tone: SemanticTone;
  /** 状态文字：状态必须文字 + 图形双编码，不能只靠颜色（规范 2.3 / 7.6）。 */
  children: ReactNode;
}

/**
 * 状态徽章（规范 7.6 / 19.2，票 91）。
 *
 * 与 Badge 的分工：Badge 只做分类标签（类型、来源），状态一律用 StatusBadge——
 * 它强制 tone 来自语义五档、强制带文字、并自动补上状态圆点，避免「只有颜色没有文字」。
 */
export function StatusBadge({ tone, className, children, ...rest }: StatusBadgeProps) {
  return (
    <span
      data-slot="status-badge"
      data-tone={tone}
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-badge px-1.5 py-0.5 text-2xs font-medium",
        TONE_BADGE[tone],
        className,
      )}
      {...rest}
    >
      <span aria-hidden className={cn("h-1.5 w-1.5 shrink-0 rounded-full", TONE_DOT[tone])} />
      {children}
    </span>
  );
}
