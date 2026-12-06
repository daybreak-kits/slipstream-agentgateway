import * as React from "react";

import { cn } from "@/lib/utils";

const Textarea = React.forwardRef<HTMLTextAreaElement, React.ComponentProps<"textarea">>(
  // 文本域默认 3 行（规范 7.4）：不再用 min-h-[60px] 硬凑高度，也不给最小高度——
  // 内容超过 3 行时由 rows 或调用方拉高，行高是最低要求。
  ({ className, rows = 3, ...props }, ref) => {
    return (
      <textarea
        rows={rows}
        className={cn(
          // 控件尺寸与边框（规范 7.4）：强边框、圆角走 control 档、无阴影；
          // 聚焦描边由 index.css 的全局 :focus-visible 给（2px 外描边，偏移 2px）。
          "w-full rounded-control border border-border-strong bg-surface px-3 py-2 text-sm placeholder:text-faint disabled:cursor-not-allowed disabled:opacity-50",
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
