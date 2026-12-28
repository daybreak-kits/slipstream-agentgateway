/**
 * 资金写的统一提交边界（w5-d2-f01）：幂等键与不确定结果保护只在这里和传输层定义一次。
 *
 * - 键跟着「这一份操作」走：操作类型、轮次、作用对象（单用户 id / 批量 ids）、
 *   金额、备注任一变化或重新打开弹窗（新轮次）就换新键；内容没变的重试复用同一个键。
 * - 提交函数强制把键作为 adapters 的第三参发出，避免某个弹窗只记得发金额却漏键。
 * - 结果是否不确定由 control-plane/errors 的 isUncertainWriteError 按传输错误码判定，
 *   这里只提供键的生成与带键提交，不在各弹窗各写一套。
 */
import type { UserBulk } from "@/generated/contract";

import type {
  BalanceResult,
  UserBatchResult,
  UsersOperations,
} from "./control-plane/operations/users";
import { useIdempotencyKey } from "./idempotency-key";

export type FundsWriteOperation = "topup" | "adjust" | "refund" | "batch-topup";

/** React Query 失效能力的最小形状（测试可传 spy，不依赖 Provider）。 */
export interface FundsCacheInvalidator {
  invalidateQueries(filters: { queryKey: readonly unknown[] }): unknown;
}

/**
 * 资金写成功后的统一缓存失效（F32）：余额、账本与派生报表读的是同一笔账，
 * 任一资金写（单笔充值、调账、退款、批量充值）成功都必须让它们重新取数。
 *
 * - 账本按用户失效 ["user-ledger", userId]，覆盖其所有筛选/分页子键；批量充值传全部选中成员。
 * - 余额与用户树来自 ["admin-users-list"] / ["admin-user-tree"]；全局检索用户列表是 ["users"]。
 * - 相关报表 ["reports"] 与用户花费 ["bills"] 按现有查询键前缀失效。
 * 只能在确认成功后调用：失败/不确定的写不能清掉上一次成功响应的缓存。
 */
export function invalidateFundsCaches(
  queryClient: FundsCacheInvalidator,
  userIds: Iterable<string>,
): void {
  const ids = Array.from(new Set(userIds)).filter((id) => id.trim() !== "");
  if (ids.length === 0) {
    void queryClient.invalidateQueries({ queryKey: ["user-ledger"] });
  } else {
    for (const userId of ids) {
      void queryClient.invalidateQueries({ queryKey: ["user-ledger", userId] });
    }
  }
  for (const queryKey of [
    ["admin-users-list"],
    ["admin-user-tree"],
    ["users"],
    ["reports"],
    ["bills"],
  ] as const) {
    void queryClient.invalidateQueries({ queryKey });
  }
}

export interface FundsWriteIdentity {
  operation: FundsWriteOperation;
  /** 每次重新打开弹窗算新一轮：新一轮是另一笔资金操作，不能复用上一轮的键。 */
  round: number;
  /** 资金写的作用对象：单用户 id，或批量选中的用户集合键（batchFundsTarget）。 */
  target: string;
  amountMicro: number | null;
  note: string;
}

/** 一份资金操作的身份签名：同轮、同对象、同金额、同备注（忽略首尾空白）得到同一个签名。 */
export function fundsWriteSignature(identity: FundsWriteIdentity): string {
  return JSON.stringify([
    identity.operation,
    identity.round,
    identity.target,
    identity.amountMicro,
    identity.note.trim(),
  ]);
}

/** 资金写的幂等键（复用 useIdempotencyKey）：同一份操作稳定复用，内容或轮次变则换新键。 */
export function useFundsWriteKey(identity: FundsWriteIdentity): string {
  return useIdempotencyKey(fundsWriteSignature(identity));
}

/** 批量充值的对象键：选中 ids 去重排序后拼接，选中集合不变键稳定，增删/换人即换键。 */
export function batchFundsTarget(ids: Iterable<string>): string {
  return Array.from(new Set(ids)).sort().join(",");
}

export interface RefundWriteInput {
  userId: string;
  amountMicro: number;
  note: string;
  idempotencyKey: string;
}

/** 退款：键必须作为第三参发给 users.refund，重试同键由服务端重放首次结果。 */
export function submitRefund(
  users: Pick<UsersOperations, "refund">,
  input: RefundWriteInput,
): Promise<BalanceResult> {
  return users.refund(
    input.userId,
    { amount_micro: input.amountMicro, note: input.note },
    input.idempotencyKey,
  );
}

export interface TopupWriteInput {
  userId: string;
  amountMicro: number;
  note: string;
  idempotencyKey: string;
}

export function submitTopup(
  users: Pick<UsersOperations, "topup">,
  input: TopupWriteInput,
): Promise<BalanceResult> {
  return users.topup(
    input.userId,
    { amount_micro: input.amountMicro, currency: "USD", note: input.note },
    input.idempotencyKey,
  );
}

export interface AdjustWriteInput {
  userId: string;
  deltaMicro: number;
  note: string;
  idempotencyKey: string;
}

export function submitAdjust(
  users: Pick<UsersOperations, "adjust">,
  input: AdjustWriteInput,
): Promise<BalanceResult> {
  return users.adjust(
    input.userId,
    { delta_micro: input.deltaMicro, currency: "USD", note: input.note },
    input.idempotencyKey,
  );
}

export interface UserBatchWriteInput {
  action: "enable" | "disable" | "topup";
  amountMicro?: number;
  note?: string;
  idempotencyKey?: string;
}

/** 批量动作：充值必须带键（由 TopupDialog 生成）；启停不带键，保持旧契约。 */
export function submitUserBatch(
  users: Pick<UsersOperations, "batch">,
  ids: Iterable<string>,
  input: UserBatchWriteInput,
): Promise<UserBatchResult> {
  const body: UserBulk = {
    ids: Array.from(ids),
    action: input.action,
    ...(input.amountMicro === undefined ? {} : { amount_micro: input.amountMicro }),
    ...(input.note === undefined || input.note === "" ? {} : { note: input.note }),
  };
  return users.batch(body, input.idempotencyKey);
}
