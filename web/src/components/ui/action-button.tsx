import { forwardRef } from "react";

import { Button, type ButtonProps } from "@/components/ui/button";
import { ACTION_ICONS, ACTION_TONES, type ActionIconKey } from "@/lib/icons";
import { toneText } from "@/lib/semantic-tone";
import { cn } from "@/lib/utils";

export interface ActionButtonProps extends Omit<ButtonProps, "variant" | "size"> {
  /** 动作动词：图标与语义色都由 lib/icons 的单一来源决定。 */
  action: ActionIconKey;
  variant?: ButtonProps["variant"];
  size?: ButtonProps["size"];
  iconClassName?: string;
}

/**
 * 行内语义动作按钮（spec §7）：启用=绿、关闭/冷却=琥珀、解除=绿、测试=蓝、删除=红、编辑=中性。
 * 默认「图标 + 文字」双编码，不只靠颜色；图标与色 tone 来自 lib/icons 单一来源，页面不再自拼。
 * 窄屏只保留图标：行内动作（size=sm，规范 4.2 的表格行内操作档）在 lg（1024）以下收成图标，
 * 避免冻结操作列撑满窄屏；文字仍在 DOM，可访问名走 aria-label。桌面端（>= 1024）保持双编码。
 */
export const ActionButton = forwardRef<HTMLButtonElement, ActionButtonProps>(function ActionButton(
  {
    action,
    variant = "ghost",
    size = "sm",
    className,
    iconClassName = "h-3.5 w-3.5",
    children,
    ...rest
  },
  ref,
) {
  const Icon = ACTION_ICONS[action];
  // 行内动作（sm 档）在 lg 以下只留图标：375 下四个「图标+文字」按钮会把冻结操作列撑到约 300px，
  // 640 至 1023 那一档表格仍是横向滚动、操作列冻结在尾部，留文字时操作列约占 80% 表宽（票 163）。
  // 文字仍保留在 DOM（lg 起显示），可访问名走 aria-label，读屏与自动化不受影响。更大一档（md）保留文字。
  const compactOnMobile = size === "sm";
  const textLabel = typeof children === "string" ? children : undefined;
  const accessibleLabel = rest["aria-label"] ?? textLabel;
  return (
    <Button
      ref={ref}
      variant={variant}
      size={size}
      aria-label={accessibleLabel}
      title={rest.title ?? textLabel}
      className={cn(toneText(ACTION_TONES[action]), className)}
      {...rest}
    >
      <Icon aria-hidden="true" className={iconClassName} />
      <span className={compactOnMobile ? "hidden lg:inline" : undefined}>{children}</span>
    </Button>
  );
});
