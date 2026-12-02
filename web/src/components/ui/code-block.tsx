import { Copy } from "lucide-react";

import { Button } from "@/components/ui/button";
import { copyText } from "@/lib/clipboard";
import { toast } from "@/lib/notify";

/**
 * 示例代码块：等宽正文 + 右上角图标按钮复制（成功「已复制」，失败「复制失败」）。
 *
 * 快速上手与签发弹窗共用同一形态，复制失败时提示手动抄录；不缓存任何明文。
 */
export function CodeBlock({ code, label }: { code: string; label: string }) {
  const copy = async () => {
    if (await copyText(code)) {
      toast.success("已复制");
    } else {
      toast.error("复制失败", {
        description: "浏览器剪贴板不可用或未授权，请手动选择下方示例复制。",
      });
    }
  };
  return (
    <div className="relative min-w-0 max-w-full">
      <pre className="max-w-full overflow-x-auto rounded-md border border-border bg-surface-2 py-3 pl-3 pr-10 text-2xs leading-5">
        <code className="font-mono text-body">{code}</code>
      </pre>
      <Button
        variant="ghost"
        size="icon"
        aria-label={"复制" + label}
        title={"复制" + label}
        className="absolute right-1.5 top-1.5 h-7 w-7"
        onClick={() => void copy()}
      >
        <Copy className="h-3.5 w-3.5" />
      </Button>
    </div>
  );
}
