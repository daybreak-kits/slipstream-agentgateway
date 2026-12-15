import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ConflictNotice } from "@/components/ui/conflict-notice";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

import {
  SAVE_APPLIED_LABEL,
  SAVE_FAILED_LABEL,
  SAVE_FAILURE_FALLBACK,
  SAVE_SLOW_HINT,
  SAVE_UNCERTAIN_TEXT,
  SAVE_UNCERTAIN_TITLE,
  type SaveFeedbackController,
} from "./state";

export interface SaveFeedbackProps {
  feedback: SaveFeedbackController;
  /** 409 时「加载最新内容」：重新取服务端行并回填表单。 */
  onReload?: () => void;
  reloading?: boolean;
  appliedTitle?: string;
  failedTitle?: string;
  className?: string;
}

/**
 * 保存反馈的统一展示（票 59 乙-1）。
 *
 * - 等待未超过 1 秒：不渲染（按钮本身已显示「正在生效」）。
 * - 超过 1 秒：黄色说明「正在等基座网关确认，最长 30 秒」。
 * - 成功：绿色「已生效」+ 结果说明。
 * - 写超时：黄色「请求超时」+「服务端可能已生效」，带「刷新核对」；核对完（onReload）才解锁提交（票 141）。
 * - 失败：红色「这次没有生效」+ 原因；409 复用 ConflictNotice 与「加载最新内容」。
 */
export function SaveFeedback({
  feedback,
  onReload,
  reloading = false,
  appliedTitle = SAVE_APPLIED_LABEL,
  failedTitle = SAVE_FAILED_LABEL,
  className,
}: SaveFeedbackProps) {
  if (feedback.phase === "idle" || feedback.phase === "pending") return null;

  if (feedback.phase === "slow") {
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

  if (feedback.phase === "applied") {
    return (
      <Alert variant="success" className={className}>
        <AlertTitle>{appliedTitle}</AlertTitle>
        {feedback.appliedDescription !== null && (
          <AlertDescription>{feedback.appliedDescription}</AlertDescription>
        )}
      </Alert>
    );
  }

  if (feedback.phase === "uncertain") {
    // 超时不知道服务端做没做：先刷新核对，再解锁提交；没有可刷新的行时退回整页刷新。
    const verify = () => {
      if (!onReload) {
        window.location.reload();
        return;
      }
      onReload();
      feedback.reset();
    };
    return (
      <Alert variant="warning" className={className}>
        <AlertTitle>{SAVE_UNCERTAIN_TITLE}</AlertTitle>
        <AlertDescription>
          <span>{SAVE_UNCERTAIN_TEXT}</span>
          <Button variant="secondary" size="sm" loading={reloading} onClick={verify}>
            刷新核对
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  if (feedback.conflict) {
    return <ConflictNotice error={feedback.error} onReload={onReload} reloading={reloading} />;
  }

  return (
    <Alert variant="destructive" className={className}>
      <AlertTitle>{failedTitle}</AlertTitle>
      <AlertDescription>{feedback.failureReason ?? SAVE_FAILURE_FALLBACK}</AlertDescription>
    </Alert>
  );
}
