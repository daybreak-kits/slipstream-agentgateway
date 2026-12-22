import * as React from "react";

import { CONTROL_BOX, CONTROL_PADDING } from "@/components/ui/control-box";
import { cn } from "@/lib/utils";

export type TextareaProps = React.ComponentProps<"textarea">;

const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  // 文本域默认 3 行、可拖拽（规范 7.4）：高度由 rows 或调用方 min-h 决定，
  // 不套固定控件高度——旧实现把 CONTROL_HEIGHTS（h-9/h-8）套到 textarea 上，
  // CSS 固定高度会压过 rows，默认 3 行实际只有 36px 单行。
  ({ className, rows = 3, ...props }, ref) => {
    return (
      <textarea
        rows={rows}
        className={cn(
          // 控件盒与边框（规范 7.4）：强边框、圆角走 control 档、无阴影；
          // 聚焦描边由 index.css 的全局 :focus-visible 给（2px 外描边，偏移 2px）。
          CONTROL_BOX,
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
