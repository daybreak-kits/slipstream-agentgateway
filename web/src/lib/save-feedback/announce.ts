import { isUncertainWriteError } from "@/lib/control-plane/errors";
import { toast } from "@/lib/notify";

import {
  SAVE_APPLIED_LABEL,
  SAVE_FAILED_LABEL,
  SAVE_UNCERTAIN_TEXT,
  saveFailureReason,
  stripSuccessWord,
  uncertainWriteTitle,
} from "./state";

/**
 * 保存成功/失败的通知形态（票 59 乙-1）：没有就地结果区（弹窗关闭、行内动作）
 * 时用同一个封装的文案发通知——绿色「已生效」+ 结果，红色「这次没有生效」+ 原因。
 */
export function announceSaveApplied(description?: string | null): void {
  const text =
    description === null || description === undefined ? "" : stripSuccessWord(description);
  toast.success(SAVE_APPLIED_LABEL, text !== "" ? { description: text } : undefined);
}

/**
 * F04：同一错误对象只由 announceSaveFailed 报一次。传输层已不再为写失败弹 toast，
 * 这里再做一层认领幂等，避免调用方/全局兜底重复上报造成双提示。
 */
const announcedFailures = new WeakSet<object>();

export function announceSaveFailed(error: unknown, description?: string): void {
  if (error !== null && typeof error === "object") {
    if (announcedFailures.has(error)) return;
    announcedFailures.add(error);
  }
  // 结果不确定的写（票 141 / w5-d2-f01：超时、连接中断、响应丢失）：可能已入账，
  // 不能说成「这次没有生效」，页面给的描述也一并让位。
  if (isUncertainWriteError(error)) {
    toast.warning(uncertainWriteTitle(error), { description: SAVE_UNCERTAIN_TEXT });
    return;
  }
  const reason =
    description === undefined ? saveFailureReason(error) : stripSuccessWord(description);
  toast.error(SAVE_FAILED_LABEL, { description: reason });
}

/** 批量动作部分成功：没有「成功」二字，也不把自己说成全都没生效。 */
export function announceSavePartial(description: string): void {
  toast.warning("部分没有生效", { description: stripSuccessWord(description) });
}
