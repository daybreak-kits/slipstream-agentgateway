import type { BatchFailureOut } from "@/generated/contract";

import { announceSaveApplied, announceSavePartial } from "./announce";

/**
 * 批量动作的回执口径（票 154）：后端每个批量端点都回 changed/missing/failed 三张单，
 * 上游渠道、公开模型、用户共用这一句话——「已变更 N 个；M 个已不存在；K 个没有生效：原因」。
 * 文案只在这里生成，避免三个域各写一份之后措辞漂移。
 */
export interface BatchOutcome {
  /** 生效的 id（本来就是目标状态的也算，幂等）。 */
  changed: string[];
  /** 已不存在（选完之后被别人删掉/软删的）。 */
  missing: string[];
  /** 逐条被拒的行与原因。 */
  failed: Pick<BatchFailureOut, "message">[];
}

/** 批量回执文案：全部生效只报条数，有落单就分段写清落单的那几家。 */
export function batchDescription(result: BatchOutcome): string {
  const notes: string[] = [];
  if (result.missing.length > 0) notes.push(result.missing.length + " 个已不存在");
  if (result.failed.length > 0)
    notes.push(
      result.failed.length + " 个没有生效：" + result.failed.map((item) => item.message).join("；"),
    );
  return "已变更 " + result.changed.length + " 个" + (notes.length > 0 ? "；" + notes.join("；") : "");
}

/**
 * 发通知：全中走「已生效」，有落单走「部分没有生效」。整批成败的批量删除被拒时后端直接
 * 返 409（文案里已写明哪行删不掉、为什么），走 onError，不会进到这里。
 */
export function reportBatchResult(result: BatchOutcome): void {
  const description = batchDescription(result);
  if (result.failed.length > 0 || result.missing.length > 0) announceSavePartial(description);
  else announceSaveApplied(description);
}
