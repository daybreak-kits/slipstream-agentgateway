/**
 * 余额不足（票 59 乙-7）：阈值 0.01 元 = 10000 micro。
 * 余额不大于阈值时，该用户的连接密钥调用返回 401（ADR-040），表现与密钥写错相同；
 * 充值回到阈值以上即恢复，不需要重新签发密钥。
 */
export const BALANCE_INSUFFICIENT_MICRO = 10_000;

export const BALANCE_SHORTAGE_LABEL = "余额不足，调用已停";

export const BALANCE_SHORTAGE_HINT = "这个用户的连接密钥要等充值后才能调用。";

export function isBalanceInsufficient(balanceMicro: number | null | undefined): boolean {
  return (balanceMicro ?? 0) <= BALANCE_INSUFFICIENT_MICRO;
}

/** 充值/调整后从「不足」回到线以上：提示「已恢复」。 */
export function recoveredFromShortage(
  beforeMicro: number | null | undefined,
  afterMicro: number | null | undefined,
): boolean {
  return isBalanceInsufficient(beforeMicro) && !isBalanceInsufficient(afterMicro);
}
