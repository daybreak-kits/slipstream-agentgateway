import { SUSPEND_THRESHOLD_MICRO } from "@/generated/contract";

/**
 * 余额不足（票 59 乙-7）：阈值就是后端的停用线 SUSPEND_THRESHOLD_MICRO
 * （api/src/l05_service/suspension.py，经 ops/contract/gen_ts.py 下发，票 189）。
 * 余额不大于阈值时，该用户的连接密钥调用返回 401（ADR-040），表现与密钥写错相同；
 * 充值回到阈值以上即恢复，不需要重新签发密钥。
 */

export const BALANCE_SHORTAGE_LABEL = "余额不足，调用已停";

/**
 * 行内按钮名（规范 9.4，票 157）：差额可正可负地改余额是「调账」，
 * 与「充值」是两件事（按钮原来叫「余额」，读起来像只读数字）。
 */
export const BALANCE_ADJUST_ACTION_LABEL = "调账";

export const BALANCE_SHORTAGE_HINT = "这个用户的连接密钥要等充值后才能调用。";

export function isBalanceInsufficient(balanceMicro: number | null | undefined): boolean {
  return (balanceMicro ?? 0) <= SUSPEND_THRESHOLD_MICRO;
}

/** 充值/调整后从「不足」回到线以上：提示「已恢复」。 */
export function recoveredFromShortage(
  beforeMicro: number | null | undefined,
  afterMicro: number | null | undefined,
): boolean {
  return isBalanceInsufficient(beforeMicro) && !isBalanceInsufficient(afterMicro);
}
