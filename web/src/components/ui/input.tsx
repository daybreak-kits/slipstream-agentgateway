import { forwardRef, type InputHTMLAttributes } from "react";

import { CONTROL_BOX, CONTROL_HEIGHTS, CONTROL_PADDING } from "@/components/ui/control-box";
import { cn } from "@/lib/utils";

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size"> {
  /** 高度档（规范 4.2）：md 36（默认）/ sm 32（表格行内、分页、紧凑筛选）。 */
  size?: keyof typeof CONTROL_HEIGHTS;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(
  function Input({ className, size = "md", ...rest }, ref) {
    return (
      <input
        ref={ref}
        className={cn(
          // 控件尺寸与边框（规范 7.4 / 4.2 / 2.2）：36 高（md 档）、强边框、圆角走 control 档；
          // 聚焦描边由 index.css 的全局 :focus-visible 给（2px 外描边，偏移 2px）。
          CONTROL_BOX,
          CONTROL_HEIGHTS[size],
          CONTROL_PADDING,
          "w-full placeholder:text-faint",
          className,
        )}
        {...rest}
      />
    );
  },
);
