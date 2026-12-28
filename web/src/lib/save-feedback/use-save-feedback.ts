import type { UseMutationResult } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { errorMessage } from "@/lib/control-plane/errors";

import {
  SAVE_SLOW_AFTER_MS,
  saveButtonLabel,
  saveFeedbackSnapshot,
  type SaveFeedbackController,
  type SaveMutationStatus,
  type SaveReload,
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
 *
 * F03：结果不确定/待核对后的「刷新核对」状态由这里统一持有并暴露 verify：
 * - 核对中 verifying=true（且 locked=true），父级提交按钮与核对按钮都不能重复触发；
 * - 只有 onReload（可能异步取数并收敛真实基线）成功返回后才 reset 回 idle 并解锁；
 * - onReload 同步/异步抛错时保留原错误、阶段、草稿与锁定，只记录 reloadError 供就地重试；
 * - 没有 onReload 的旧调用方保持兼容：退回整页刷新，不提前 reset。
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
  const [verifying, setVerifying] = useState(false);
  const [reloadError, setReloadError] = useState<string | null>(null);
  const verifyingRef = useRef(false);

  useEffect(() => {
    if (status !== "pending" || submittedAt <= 0) return;
    if (slowFor === submittedAt) return;
    const remaining = slowAfterMs - (Date.now() - submittedAt);
    const timer = setTimeout(() => setSlowFor(submittedAt), Math.max(0, remaining));
    return () => clearTimeout(timer);
  }, [status, submittedAt, slowAfterMs, slowFor]);

  const reset = () => {
    setReloadError(null);
    mutation.reset();
  };

  const verify = async (onReload?: SaveReload): Promise<boolean> => {
    if (verifyingRef.current) return false;
    if (!onReload) {
      if (typeof window !== "undefined") window.location.reload();
      return false;
    }
    verifyingRef.current = true;
    setVerifying(true);
    setReloadError(null);
    try {
      await onReload();
      reset();
      return true;
    } catch (error) {
      setReloadError(errorMessage(error));
      return false;
    } finally {
      verifyingRef.current = false;
      setVerifying(false);
    }
  };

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
    // 核对在途、以及「已写入但运行态未确认」的刷新核对失败时，父级提交也必须保持锁定。
    locked:
      snapshot.locked || verifying || (reloadError !== null && snapshot.phase === "applied"),
    pending: status === "pending",
    slow,
    buttonLabel: saveButtonLabel(status === "pending", idleButtonLabel),
    error: mutation.error,
    verifying,
    reloadError,
    verify,
    reset,
  };
}
