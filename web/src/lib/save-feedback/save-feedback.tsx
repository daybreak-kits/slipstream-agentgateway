import { useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ConflictNotice } from "@/components/ui/conflict-notice";
import { Spinner } from "@/components/ui/spinner";
import { errorMessage } from "@/lib/control-plane/errors";
import { cn } from "@/lib/utils";

import {
  SAVE_APPLIED_LABEL,
  SAVE_FAILED_LABEL,
  SAVE_FAILURE_FALLBACK,
  SAVE_INCONSISTENT_TEXT,
  SAVE_INCONSISTENT_TITLE,
  SAVE_SLOW_HINT,
  SAVE_UNCERTAIN_TEXT,
  type SaveFeedbackController,
  uncertainWriteTitle,
} from "./state";

export interface SaveFeedbackProps {
  feedback: SaveFeedbackController;
  /** 409 时「加载最新内容」：重新取服务端行并回填表单。 */
  onReload?: () => void | Promise<void>;
  reloading?: boolean;
  /** 409 冲突的补充说明；不传沿用 ConflictNotice 的默认文案。 */
  conflictDescription?: string;
  appliedTitle?: string;
  appliedVariant?: "success" | "warning";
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
  conflictDescription,
  appliedTitle = SAVE_APPLIED_LABEL,
  appliedVariant = "success",
  failedTitle = SAVE_FAILED_LABEL,
  className,
}: SaveFeedbackProps) {
  // 刷新核对可能真的要取三份最新文档：等它成功返回再解锁，失败保留锁定并就地说明。
  const [verifying, setVerifying] = useState(false);
  const [reloadError, setReloadError] = useState<string | null>(null);
  const busyReloading = reloading || verifying;
  const runReload = async (unlock: boolean) => {
    if (!onReload) {
      window.location.reload();
      return;
    }
    setVerifying(true);
    setReloadError(null);
    try {
      await onReload();
      if (unlock) feedback.reset();
    } catch (error) {
      setReloadError(errorMessage(error));
    } finally {
      setVerifying(false);
    }
  };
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
      <Alert variant={appliedVariant} className={className}>
        <AlertTitle>{appliedTitle}</AlertTitle>
        {feedback.appliedDescription !== null && (
          <AlertDescription>{feedback.appliedDescription}</AlertDescription>
        )}
        {appliedVariant === "warning" && onReload && (
          <AlertDescription>
            {reloadError !== null && <span role="alert">刷新核对失败：{reloadError}</span>}
            <Button
              variant="secondary"
              size="sm"
              loading={busyReloading}
              onClick={() => void runReload(true)}
            >
              刷新核对
            </Button>
          </AlertDescription>
        )}
      </Alert>
    );
  }

  if (feedback.phase === "inconsistent") {
    return (
      <Alert variant="warning" className={className}>
        <AlertTitle>{SAVE_INCONSISTENT_TITLE}</AlertTitle>
        <AlertDescription>
          <span>{SAVE_INCONSISTENT_TEXT}</span>
          {feedback.failureReason !== null && (
            <span data-slot="save-inconsistent-detail">服务端说明：{feedback.failureReason}</span>
          )}
          {reloadError !== null && <span role="alert">刷新核对失败：{reloadError}</span>}
          <Button
            variant="secondary"
            size="sm"
            loading={busyReloading}
            onClick={() => void runReload(true)}
          >
            刷新核对
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  if (feedback.phase === "uncertain") {
    // 结果不确定（超时/连接中断/响应丢失）不知道服务端做没做：先刷新核对，再解锁提交；
    // 没有可刷新的行时退回整页刷新。
    return (
      <Alert variant="warning" className={className}>
        <AlertTitle>{uncertainWriteTitle(feedback.error)}</AlertTitle>
        <AlertDescription>
          <span>{SAVE_UNCERTAIN_TEXT}</span>
          {reloadError !== null && <span role="alert">刷新核对失败：{reloadError}</span>}
          <Button
            variant="secondary"
            size="sm"
            loading={busyReloading}
            onClick={() => void runReload(true)}
          >
            刷新核对
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  if (feedback.conflict) {
    return (
      <>
        <ConflictNotice
          error={feedback.error}
          onReload={() => void runReload(false)}
          reloading={busyReloading}
          description={conflictDescription}
        />
        {reloadError !== null && (
          <Alert variant="danger" className={className}>
            <AlertTitle>加载最新内容失败</AlertTitle>
            <AlertDescription>
              {reloadError}；草稿仍在，可再次点击「加载最新内容」重试。
            </AlertDescription>
          </Alert>
        )}
      </>
    );
  }

  return (
    <Alert variant="danger" className={className}>
      <AlertTitle>{failedTitle}</AlertTitle>
      <AlertDescription>{feedback.failureReason ?? SAVE_FAILURE_FALLBACK}</AlertDescription>
    </Alert>
  );
}
