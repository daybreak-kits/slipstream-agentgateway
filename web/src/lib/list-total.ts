import { LIST_TOTAL_CAP } from "@/lib/control-plane/types";
import { fmtInt } from "./format";

/**
 * 列表总数文案（票 52）：未封顶是「总计 N 条」；封顶时写「总计 1 万条以上」，
 * 不再暗示精确数字（后端数到 1 万就停）。
 */
export function listTotalLabel(total: number, capped = false): string {
  if (!capped) return "总计 " + fmtInt(total) + " 条";
  if (total >= LIST_TOTAL_CAP) return "总计 1 万条以上";
  return "总计 " + fmtInt(total) + " 条以上";
}
