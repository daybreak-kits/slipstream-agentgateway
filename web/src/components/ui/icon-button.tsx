import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import type { VariantProps } from "class-variance-authority";

import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** 尺寸档（规范 4.2）：与 Button 同一套 sm 32 / md 36 / lg 40。 */
export type IconButtonSize = "sm" | "md" | "lg";

export type IconButtonProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "aria-label" | "children" | "size"
> &
  Pick<VariantProps<typeof buttonVariants>, "variant"> & {
    /** 无障碍名称：纯图标按钮必须有（规范 7.2 / 19.2），类型层强制。 */
    "aria-label": string;
    /** 悬停提示；缺省跟随 aria-label，需要更长说明时显式传。 */
    title?: string;
    /** 尺寸档（规范 4.2）：sm 32 / md 36（默认）/ lg 40；高度由 buttonVariants 给，这里只补同档宽度。 */
    size?: IconButtonSize;
    /** 图标本体（通常是一个 lucide 图标）。 */
    children: ReactNode;
  };

const WIDTH_BY_SIZE: Record<IconButtonSize, string> = {
  sm: "w-8",
  md: "w-9",
  lg: "w-10",
};

/**
 * 纯图标按钮（规范 4.2 / 7.2 / 19.2，票 91）：方形，变体与尺寸档与 Button 同一套。
 *
 * 尺寸封闭集合只有三档：sm 32（h-8 w-8）/ md 36（默认）/ lg 40。
 * 调用方不得用 className="h-6 w-6" 越界到 24/28——那是规范第 4.2 条之外的档位；
 * 需要更小的观感时收图标（如 svg 的 h-3 w-3），不要收按钮盒子。
 *
 * 与 Button 的差别只有三点：宽度跟高度同档、内容只放图标、aria-label 必填。
 * 缺 aria-label 在编译期就报错，不靠评审记得。
 */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { className, variant = "ghost", size = "md", title, type = "button", children, ...rest },
  ref,
) {
  const label = rest["aria-label"];
  return (
    <button
      ref={ref}
      type={type}
      title={title ?? label}
      className={cn(buttonVariants({ variant, size }), "px-0", WIDTH_BY_SIZE[size], className)}
      {...rest}
    >
      {children}
    </button>
  );
});
