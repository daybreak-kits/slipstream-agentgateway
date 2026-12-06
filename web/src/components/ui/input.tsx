import { forwardRef, type InputHTMLAttributes } from "react";

import { cn } from "@/lib/utils";

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  function Input({ className, ...rest }, ref) {
    return (
      <input
        ref={ref}
        className={cn(
          // 控件尺寸与边框（规范 7.4 / 4.2 / 2.2）：36 高（md 档）、强边框、圆角走 control 档；
          // 聚焦描边由 index.css 的全局 :focus-visible 给（2px 外描边，偏移 2px）。
          "h-9 w-full rounded-control border border-border-strong bg-surface px-2.5 text-2sm text-title placeholder:text-faint disabled:cursor-not-allowed disabled:opacity-50",
          className,
        )}
        {...rest}
      />
    );
  },
);
