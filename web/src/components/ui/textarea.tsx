import * as React from "react";

import { CONTROL_BOX, CONTROL_HEIGHTS, CONTROL_PADDING } from "@/components/ui/control-box";
import { cn } from "@/lib/utils";

export type TextareaProps = Omit<React.ComponentProps<"textarea">, "size"> & {
  /** 高度档（规范 4.2）：md 36（默认）/ sm 32（表格行内、紧凑筛选）。 */
  size?: keyof typeof CONTROL_HEIGHTS;
};

const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  // 文本域默认 3 行（规范 7.4）：不再用 min-h-[60px] 硬凑高度，也不给最小高度——
  // 内容超过 3 行时由 rows 或调用方拉高，行高是最低要求。
  ({ className, rows = 3, size = "md", ...props }, ref) => {
    return (
      <textarea
        rows={rows}
        className={cn(
          // 控件尺寸与边框（规范 7.4）：强边框、圆角走 control 档、无阴影；
          // 聚焦描边由 index.css 的全局 :focus-visible 给（2px 外描边，偏移 2px）。
          CONTROL_BOX,
          CONTROL_HEIGHTS[size],
          CONTROL_PADDING,
          "w-full py-2 placeholder:text-faint",
          className,
        )}
        ref={ref}
        {...props}
      />
    );
  },
);
Textarea.displayName = "Textarea";

export { Textarea };
