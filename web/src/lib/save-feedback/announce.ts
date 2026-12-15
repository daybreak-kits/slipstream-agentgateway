import { isTimeoutError } from "@/lib/control-plane/errors";
import { toast } from "@/lib/notify";

import {
  SAVE_APPLIED_LABEL,
  SAVE_FAILED_LABEL,
  SAVE_UNCERTAIN_TEXT,
  SAVE_UNCERTAIN_TITLE,
  saveFailureReason,
  stripSuccessWord,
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

export function announceSaveFailed(error: unknown, description?: string): void {
  // 写超时（票 141）：结果不确定，不能说成「这次没有生效」，页面给的描述也一并让位。
  if (isTimeoutError(error)) {
    toast.warning(SAVE_UNCERTAIN_TITLE, { description: SAVE_UNCERTAIN_TEXT });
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
