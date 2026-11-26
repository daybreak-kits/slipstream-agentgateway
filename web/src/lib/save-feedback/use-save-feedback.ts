import type { UseMutationResult } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import {
  SAVE_SLOW_AFTER_MS,
  saveButtonLabel,
  saveFeedbackSnapshot,
  type SaveFeedbackController,
  type SaveMutationStatus,
} from "./state";

/** useSaveFeedback 只依赖 mutation 的这些字段，便于页面把任意 useMutation 接进来。 */
export type SaveMutationLike<TData, TVariables> = Pick<
  UseMutationResult<TData, Error, TVariables>,
  "status" | "submittedAt" | "error" | "data" | "variables" | "reset"
>;

export interface UseSaveFeedbackOptions<TData, TVariables> {
  /** 成功后的结果说明（必填才显示在「已生效」下面）。 */
  describeApplied?: (data: TData, variables: TVariables | undefined) => string | null;
  /** 非等待态时保存按钮的文案，默认「保存」。 */
  idleButtonLabel?: string;
  /** 超过多少毫秒出现「正在等基座网关确认」，默认 1000。 */
  slowAfterMs?: number;
}

/**
 * 通用保存反馈（票 59 乙-1）：读取 useMutation 的状态，产出按钮文案、等待态、
 * 成功/失败展示与 409 冲突标记。等待态按请求实际时长自然消失：请求在 200ms 内
 * 返回时不会出现「正在等确认」。
 */
export function useSaveFeedback<TData, TVariables>(
  mutation: SaveMutationLike<TData, TVariables>,
  options: UseSaveFeedbackOptions<TData, TVariables> = {},
): SaveFeedbackController {
  const { describeApplied, idleButtonLabel, slowAfterMs = SAVE_SLOW_AFTER_MS } = options;
  const status = mutation.status as SaveMutationStatus;
  const submittedAt = mutation.submittedAt;

  // 只在「本次提交」超过阈值时置位；下一次提交的 submittedAt 不同，状态自然重置。
  const [slowFor, setSlowFor] = useState<number | null>(null);
  useEffect(() => {
    if (status !== "pending" || submittedAt <= 0) return;
    if (slowFor === submittedAt) return;
    const remaining = slowAfterMs - (Date.now() - submittedAt);
    const timer = setTimeout(() => setSlowFor(submittedAt), Math.max(0, remaining));
    return () => clearTimeout(timer);
  }, [status, submittedAt, slowAfterMs, slowFor]);

  const slow = status === "pending" && submittedAt > 0 && slowFor === submittedAt;
  const appliedDescription =
    status === "success" && describeApplied
      ? describeApplied(mutation.data as TData, mutation.variables)
      : null;
  const snapshot = saveFeedbackSnapshot({
    status,
    slow,
    error: mutation.error,
    appliedDescription,
  });

  return {
    ...snapshot,
    pending: status === "pending",
    slow,
    buttonLabel: saveButtonLabel(status === "pending", idleButtonLabel),
    error: mutation.error,
    reset: mutation.reset,
  };
}
