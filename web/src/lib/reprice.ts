import type { RepriceSummary } from "@/generated/contract";
import { fmtMoneyAvg } from "@/lib/format";

/** 余额/账本的记账货币（美元）：补扣、充值、余额列都用它。 */
const BOOKKEEPING_CURRENCY = "USD";

/**
 * 改价后的自动补价反馈（W2 甲-5 / ADR-039 第 6 条）：补上价格并生效后，后端会把
 * 该模型「待补价」的历史请求按新价补算并补扣，随保存响应返回条数与补扣金额。
 * 设计（W10 票62 甲-2 价目页签）要求把这段写进成功提示，而不是只说「已保存」。
 *
 * 返回 null 表示没有可说的（没有补到条目），调用方保持原提示不变。
 */
export function repriceNote(reprice: RepriceSummary | null | undefined): string | null {
  if (reprice === null || reprice === undefined) return null;
  const events = reprice.events ?? 0;
  if (events === 0) return null;

  const parts = ["补算 " + events + " 条待补价"];
  const charge = reprice.charge_micro;
  // 补扣动的是用户余额：记账货币（spec §56 流水与余额按原货币记），不随报表币种折算。
  if (charge !== undefined && charge !== null)
    parts.push("补扣 " + fmtMoneyAvg(charge, BOOKKEEPING_CURRENCY));
  const free = reprice.free_events ?? 0;
  if (free > 0) parts.push("其中 " + free + " 条免费");
  const suspended = reprice.suspended_user_ids?.length ?? 0;
  if (suspended > 0) parts.push(suspended + " 个用户余额不足已停用");
  return parts.join("，");
}
