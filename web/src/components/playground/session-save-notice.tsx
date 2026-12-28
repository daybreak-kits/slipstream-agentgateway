import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

import type { SessionSaveFailureReason } from "./sessions";

const REASON_GUIDANCE: Record<SessionSaveFailureReason, string> = {
  quota: "浏览器本机存储空间不足。",
  security: "浏览器不允许本站写入本机存储，可能是隐私模式或站点存储被禁用。",
  unavailable: "当前环境无法使用本机存储。",
  unknown: "浏览器本机存储暂时不可用。",
};

export interface SessionSaveNoticeProps {
  reason: SessionSaveFailureReason | null;
  onRetry: () => void;
}

/** 会话写入失败后的持续就地提示：说明数据仅本页有效、如何留住数据，并允许立即重试。 */
export function SessionSaveNotice({ reason, onRetry }: SessionSaveNoticeProps) {
  if (!reason) return null;
  return (
    <Alert variant="warning" data-slot="playground-save-warning" className="shrink-0">
      <AlertTitle>会话未能保存到本机</AlertTitle>
      <AlertDescription className="flex flex-wrap items-center gap-x-2 gap-y-1 text-2xs">
        <span>
          {REASON_GUIDANCE[reason]}
          当前改动仅在本页有效，刷新或关闭后会丢失；可以先导出备份，再重试保存。
        </span>
        <Button type="button" variant="secondary" size="sm" onClick={onRetry}>
          重试保存
        </Button>
      </AlertDescription>
    </Alert>
  );
}
