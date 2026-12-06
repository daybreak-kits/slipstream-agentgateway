import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import type { VariantProps } from "class-variance-authority";

import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type IconButtonProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "aria-label" | "children"
> &
  Pick<VariantProps<typeof buttonVariants>, "variant"> & {
    /** 无障碍名称：纯图标按钮必须有（规范 7.2 / 19.2），类型层强制。 */
    "aria-label": string;
    /** 悬停提示；缺省跟随 aria-label，需要更长说明时显式传。 */
    title?: string;
    /** 图标本体（通常是一个 lucide 图标）。 */
    children: ReactNode;
  };

/**
 * 纯图标按钮（规范 4.2 / 7.2 / 19.2，票 91）：36×36 方形，变体与 Button 同一套。
 *
 * 与 Button 的差别只有三点：尺寸固定 md（36×36）、内容只放图标、aria-label 必填。
 * 缺 aria-label 在编译期就报错，不靠评审记得。
 */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { className, variant = "ghost", title, type = "button", children, ...rest },
  ref,
) {
  const label = rest["aria-label"];
  return (
    <button
      ref={ref}
      type={type}
      title={title ?? label}
      className={cn(buttonVariants({ variant }), "h-9 w-9 px-0", className)}
      {...rest}
    >
      {children}
    </button>
  );
});
