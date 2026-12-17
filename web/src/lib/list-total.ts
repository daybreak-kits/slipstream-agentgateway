import { LIST_TOTAL_CAP } from "@/lib/control-plane/types";
import { fmtInt } from "./format";

/**
 * 封顶文案里的「万」由 LIST_TOTAL_CAP 派生（票 189）：改常量，文案跟着变，
 * 不再有人手写一句「1 万」（后端数到上限就停，文案不该是第二份数字）。
 */
function cappedLabel(cap: number): string {
  const wan = cap / 10_000;
  return Number.isInteger(wan) && wan >= 1 ? `${wan} 万` : fmtInt(cap);
}

/**
 * 列表总数文案（票 52）：未封顶是「总计 N 条」；封顶时写「总计 <封顶数>条以上」，
 * 不再暗示精确数字（后端数到 LIST_TOTAL_CAP 就停）。
 */
export function listTotalLabel(total: number, capped = false): string {
  if (!capped) return "总计 " + fmtInt(total) + " 条";
  if (total >= LIST_TOTAL_CAP) return "总计 " + cappedLabel(LIST_TOTAL_CAP) + "条以上";
  return "总计 " + fmtInt(total) + " 条以上";
}
