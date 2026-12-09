import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import type { VariantProps } from "class-variance-authority";

import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * 尺寸档（规范 4.2 / 7.6）：与 Button 同一套 sm 32 / md 36 / lg 40，
 * 另有一档 inline 24，只给标签内嵌的删除按钮（规范 7.6 的热区下限）。
 */
export type IconButtonSize = "inline" | "sm" | "md" | "lg";

export type IconButtonProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "aria-label" | "children" | "size"
> &
  Pick<VariantProps<typeof buttonVariants>, "variant"> & {
    /** 无障碍名称：纯图标按钮必须有（规范 7.2 / 19.2），类型层强制。 */
    "aria-label": string;
    /** 悬停提示；缺省跟随 aria-label，需要更长说明时显式传。 */
    title?: string;
    /** 尺寸档（规范 4.2 / 7.6）：inline 24（仅标签内嵌）/ sm 32 / md 36（默认）/ lg 40。 */
    size?: IconButtonSize;
    /** 图标本体（通常是一个 lucide 图标）。 */
    children: ReactNode;
  };

/** 盒子的高与宽同档；inline 是规范 7.6 的 24。 */
const BOX_BY_SIZE: Record<IconButtonSize, string> = {
  inline: "h-6 w-6",
  sm: "h-8 w-8",
  md: "h-9 w-9",
  lg: "h-10 w-10",
};

/**
 * 各档的字号：图标按 --icon-size 跟同排文字同宽（规范 7.11，项目取值见 DESIGN.md 21.1），
 * 所以 inline 档把字号降到 text-xs，图标就是 12，不会在 24 的盒子里顶满。
 */
const TEXT_BY_SIZE: Record<IconButtonSize, string> = {
  inline: "text-xs",
  sm: "text-sm",
  md: "text-sm",
  lg: "text-sm",
};

/**
 * 纯图标按钮（规范 4.2 / 7.2 / 19.2，票 91）：方形，变体与尺寸档与 Button 同一套。
 *
 * 尺寸封闭集合：inline 24（只给标签内嵌的删除按钮，规范 7.6）/ sm 32 / md 36（默认）/ lg 40。
 * 调用方不得用 className 改盒子尺寸，也不得给图标本身写尺寸类——图标由这里按
 * --icon-size 统一给（1em，见 index.css 与 DESIGN.md 21.1）。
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
      className={cn(
        buttonVariants({ variant, size: size === "inline" ? "sm" : size }),
        "px-0 [&_svg]:size-(--icon-size)",
        BOX_BY_SIZE[size],
        TEXT_BY_SIZE[size],
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
});
