import { ApiError, conflictNoticeOf, errorMessage } from "@/lib/control-plane/errors";

/**
 * 保存反馈的统一文案与状态（票 59 乙-1）。
 *
 * 所有保存入口共用这一份状态机：请求发出后按钮「正在生效」，超过 1 秒追加
 * 「正在等基座网关确认，最长 30 秒」，成功「已生效」并说清结果，失败「这次没有生效」
 * 并写明原因。失败文案任何情况下都清洗掉「成功」二字。
 */

export const SAVE_PENDING_LABEL = "正在生效";
export const SAVE_SLOW_HINT = "正在等基座网关确认，最长 30 秒";
export const SAVE_APPLIED_LABEL = "已生效";
export const SAVE_FAILED_LABEL = "这次没有生效";
export const SAVE_SLOW_AFTER_MS = 1000;
export const SAVE_FAILURE_FALLBACK = "请求没有被基座网关确认，请稍后重试。";

export type SaveFeedbackPhase = "idle" | "pending" | "slow" | "applied" | "failed";
export type SaveMutationStatus = "idle" | "pending" | "success" | "error";

export interface SaveFeedbackSnapshot {
  phase: SaveFeedbackPhase;
  /** 成功时补充的结果说明，如「已关闭，移到了列表末尾」。 */
  appliedDescription: string | null;
  /** 失败原因（已清洗「成功」二字）。 */
  failureReason: string | null;
  /** 409（版本对不上或重名）交给 ConflictNotice 展示。 */
  conflict: boolean;
}

export interface SaveFeedbackController extends SaveFeedbackSnapshot {
  pending: boolean;
  slow: boolean;
  /** 保存按钮在等待态的文案是「正在生效」，其余状态回落到调用方给的文案。 */
  buttonLabel: string;
  error: unknown;
  reset: () => void;
}

const EMPTY_SNAPSHOT: SaveFeedbackSnapshot = {
  phase: "idle",
  appliedDescription: null,
  failureReason: null,
  conflict: false,
};

/** 等待是否已超过阈值（默认 1 秒）。 */
export function isSlowPending(
  submittedAt: number,
  now: number,
  slowAfterMs: number = SAVE_SLOW_AFTER_MS,
): boolean {
  if (!Number.isFinite(submittedAt) || submittedAt <= 0) return false;
  return now - submittedAt >= slowAfterMs;
}

/**
 * 失败/成功文案兜底：把「成功」二字从会展示的文本里拿掉（票 59 红线）。
 * 「未成功」「不成功」先换成语义等价的说法，避免留下「未」「不」半句。
 */
export function stripSuccessWord(text: string): string {
  return text
    .replace(/未成功/g, "没有生效")
    .replace(/不成功/g, "没有生效")
    .replace(/成功/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

/** 失败原因：优先用后端可读 message（含 details.errors），再清洗「成功」二字。 */
export function saveFailureReason(error: unknown): string {
  let text = errorMessage(error);
  if (error instanceof ApiError) {
    const lines = error.errorLines();
    if (lines.length > 0) text = error.message + "：" + lines.join("；");
  }
  const cleaned = stripSuccessWord(text);
  return cleaned === "" ? SAVE_FAILURE_FALLBACK : cleaned;
}

export function saveButtonLabel(pending: boolean, idleLabel = "保存"): string {
  return pending ? SAVE_PENDING_LABEL : idleLabel;
}

/** 纯函数状态机：React Query 的 status + 是否超时 → 展示快照。 */
export function saveFeedbackSnapshot(input: {
  status: SaveMutationStatus;
  slow: boolean;
  error?: unknown;
  appliedDescription?: string | null;
}): SaveFeedbackSnapshot {
  if (input.status === "pending") {
    return input.slow
      ? { ...EMPTY_SNAPSHOT, phase: "slow" }
      : { ...EMPTY_SNAPSHOT, phase: "pending" };
  }
  if (input.status === "success") {
    return {
      ...EMPTY_SNAPSHOT,
      phase: "applied",
      appliedDescription: input.appliedDescription ?? null,
    };
  }
  if (input.status === "error") {
    return {
      ...EMPTY_SNAPSHOT,
      phase: "failed",
      failureReason: saveFailureReason(input.error),
      conflict: conflictNoticeOf(input.error) !== null,
    };
  }
  return { ...EMPTY_SNAPSHOT };
}
