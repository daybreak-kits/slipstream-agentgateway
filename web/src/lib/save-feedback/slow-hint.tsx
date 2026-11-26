import { useEffect, useState } from "react";

import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

import { SAVE_SLOW_AFTER_MS, SAVE_SLOW_HINT } from "./state";

export interface SaveSlowHintProps {
  /** 按钮/请求是否处于等待态（一般传 mutation.isPending）。 */
  pending: boolean;
  slowAfterMs?: number;
  className?: string;
}

/**
 * 没有 mutation 对象可交给 useSaveFeedback 的弹窗/字段卡使用：
 * 等待超过 1 秒时在按钮旁说明「正在等基座网关确认，最长 30 秒」。
 * 有 mutation 的页面优先用 useSaveFeedback + SaveFeedback（它还带成功/失败）。
 */
export function SaveSlowHint({
  pending,
  slowAfterMs = SAVE_SLOW_AFTER_MS,
  className,
}: SaveSlowHintProps) {
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    if (!pending) {
      setSlow(false);
      return;
    }
    const timer = setTimeout(() => setSlow(true), slowAfterMs);
    return () => clearTimeout(timer);
  }, [pending, slowAfterMs]);

  if (!pending || !slow) return null;

  return (
    <p
      role="status"
      className={cn("flex flex-wrap items-center gap-1.5 text-2xs text-warning-text", className)}
    >
      <Spinner size="sm" label="等待基座网关确认" />
      <span>{SAVE_SLOW_HINT}</span>
    </p>
  );
}
