import {
  ApiError,
  conflictNoticeOf,
  errorMessage,
  isUncertainWriteError,
} from "@/lib/control-plane/errors";

/**
 * 保存反馈的统一文案与状态（票 59 乙-1）。
 *
 * 所有保存入口共用这一份状态机：请求发出后按钮「正在生效」，超过 1 秒追加
 * 「正在等基座网关确认，最长 30 秒」，成功「已生效」并说清结果，失败「这次没有生效」
 * 并写明原因。失败文案任何情况下都清洗掉「成功」二字。
 *
 * 写超时单独成态（票 141）：超时不知道服务端做没做，既不是失败也不是成功，
 * 进入 uncertain 并锁住提交，直到用户刷新核对（reset）后才允许再提交。
 */

export const SAVE_PENDING_LABEL = "正在生效";
export const SAVE_SLOW_HINT = "正在等基座网关确认，最长 30 秒";
export const SAVE_APPLIED_LABEL = "已生效";
export const SAVE_FAILED_LABEL = "这次没有生效";
export const SAVE_SLOW_AFTER_MS = 1000;
export const SAVE_FAILURE_FALLBACK = "请求没有被基座网关确认，请稍后重试。";
/** 写超时的标题与说明（票 141）：超时后不能再说「这次没有生效」。 */
export const SAVE_UNCERTAIN_TITLE = "请求超时";
export const SAVE_UNCERTAIN_TEXT = "服务端可能已生效；请先刷新核对再决定是否重试。";
/** 连接中断/响应丢失也拿不到结果（w5-d2-f01）：标题按错误码区分，不把网络失败说成超时。 */
export const SAVE_NETWORK_UNCERTAIN_TITLE = "连接中断，结果不确定";
export const SAVE_RESPONSE_LOST_TITLE = "响应丢失，结果不确定";
/** 下发后外部网关状态无法确认且恢复上一版也失败（G1）：不是干净的“没有生效”。 */
export const SAVE_INCONSISTENT_TITLE = "线上配置状态待核对";
export const SAVE_INCONSISTENT_TEXT =
  "服务端未能确认本次下发，也未能恢复上一版；线上可能仍在运行本次候选。数据库保持保存前版本，草稿全部保留。请先刷新核对线上状态，再决定是否重试。";

export type SaveFeedbackPhase =
  "idle" | "pending" | "slow" | "applied" | "failed" | "inconsistent" | "uncertain";
export type SaveMutationStatus = "idle" | "pending" | "success" | "error";

/** 「刷新核对」的异步回读：只在最新基线与草稿收敛完成（或整页刷新退回）后返回/抛出。 */
export type SaveReload = () => void | Promise<unknown>;

/** 核对进行中的统一禁用原因（F03）：与「结果不确定待核对」分开说明，避免误以为仍可重提。 */
export const SAVE_VERIFYING_TEXT =
  "正在刷新核对服务端最新数据，完成前不能再次保存；请等待核对结果返回。";

export interface SaveFeedbackSnapshot {
  phase: SaveFeedbackPhase;
  /** 成功时补充的结果说明，如「已关闭，移到了列表末尾」。 */
  appliedDescription: string | null;
  /** 失败原因（已清洗「成功」二字）。 */
  failureReason: string | null;
  /** 409（版本对不上或重名）交给 ConflictNotice 展示。 */
  conflict: boolean;
  /** 写超时后的提交锁：刷新核对（reset）之前不允许再次提交。 */
  locked: boolean;
}

export interface SaveFeedbackController extends SaveFeedbackSnapshot {
  pending: boolean;
  slow: boolean;
  /** 保存按钮在等待态的文案是「正在生效」，其余状态回落到调用方给的文案。 */
  buttonLabel: string;
  error: unknown;
  /** 仅本次「刷新核对」在途时为 true；此时 locked 也为 true，父级提交按钮必须保持禁用。 */
  verifying: boolean;
  /** 上次核对读取失败的原因（成功或 reset 后清除）；失败时原保存错误与锁定保持。 */
  reloadError: string | null;
  /** 等待 onReload（可能是 Promise）完成后才 reset 回 idle 并解锁；失败保留原因返回 false。 */
  verify: (onReload?: SaveReload) => Promise<boolean>;
  /** 清掉 mutation 错误/核对失败状态（受控回 idle）；写成功由调用方 mutation 状态自行驱动。 */
  reset: () => void;
}

const EMPTY_SNAPSHOT: SaveFeedbackSnapshot = {
  phase: "idle",
  appliedDescription: null,
  failureReason: null,
  conflict: false,
  locked: false,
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

/** 结果不确定的写：标题（超时/连接中断/响应丢失）+ 统一说明。 */
export function uncertainWriteTitle(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "network_error") return SAVE_NETWORK_UNCERTAIN_TITLE;
    if (error.code === "response_lost") return SAVE_RESPONSE_LOST_TITLE;
  }
  return SAVE_UNCERTAIN_TITLE;
}

/** 后端明确报告外部网关既未确认生效、也未成功恢复上一版：锁住重提直到刷新核对。 */
export function isApplyStateInconsistent(error: unknown): boolean {
  if (!(error instanceof ApiError) || error.code !== "APPLY_FAILED") return false;
  // 配置回滚的同步确认失败分支用 restored=false 表示旧配置也没有恢复成功；
  // 兼容尚未写 state_inconsistent 标记的后端版本，不能把这种情况当“确定失败”解锁重提。
  return error.details.state_inconsistent === true || error.details.restored === false;
}

export function saveUncertainReason(error: unknown): string {
  return uncertainWriteTitle(error) + "，" + SAVE_UNCERTAIN_TEXT;
}

/** 失败原因：结果不确定的写（timeout/network_error/响应丢失）说清不确定；其余优先用后端可读 message（含 details.errors），再清洗「成功」二字。 */
export function saveFailureReason(error: unknown): string {
  if (isUncertainWriteError(error)) return saveUncertainReason(error);
  let text = errorMessage(error);
  if (error instanceof ApiError) {
    const lines = error.errorLines();
    if (lines.length > 0) {
      text = error.message + "：" + lines.join("；");
    } else if (typeof error.details.message === "string" && error.details.message.trim() !== "") {
      const detail = error.details.message.trim();
      if (!error.message.includes(detail)) text = error.message + "：" + detail;
    }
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
    if (isUncertainWriteError(input.error)) {
      return {
        ...EMPTY_SNAPSHOT,
        phase: "uncertain",
        failureReason: saveUncertainReason(input.error),
        locked: true,
      };
    }
    if (isApplyStateInconsistent(input.error)) {
      return {
        ...EMPTY_SNAPSHOT,
        phase: "inconsistent",
        failureReason: saveFailureReason(input.error),
        locked: true,
      };
    }
    return {
      ...EMPTY_SNAPSHOT,
      phase: "failed",
      failureReason: saveFailureReason(input.error),
      conflict: conflictNoticeOf(input.error) !== null,
    };
  }
  return { ...EMPTY_SNAPSHOT };
}
