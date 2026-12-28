import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import { advanceIdempotencyKey, newIdempotencyKey } from "./idempotency-key";
import * as fundsWrite from "./funds-write";
import {
  batchFundsTarget,
  fundsWriteSignature,
  invalidateFundsCaches,
  submitAdjust,
  submitTopup,
  submitUserBatch,
} from "./funds-write";

function keySequence() {
  let sequence = 0;
  return () => "key-" + ++sequence;
}

describe("资金写幂等键：一份操作一个键（w5-d2-f01）", () => {
  it("同一轮、同一用户、同一金额与备注（忽略首尾空白）复用同一个键", () => {
    const generate = keySequence();
    const identity = {
      operation: "adjust" as const,
      round: 1,
      target: "usr_1",
      amountMicro: 5_000_000,
      note: "线下对账调增",
    };
    const first = advanceIdempotencyKey(null, fundsWriteSignature(identity), generate);
    expect(first.key).toBe("key-1");
    const same = advanceIdempotencyKey(
      first,
      fundsWriteSignature({ ...identity, note: "  线下对账调增  " }),
      generate,
    );
    expect(same.key).toBe(first.key);
    expect(generate()).toBe("key-2");
  });

  it("换轮次、换用户、换金额、换备注或换动作都会生成新键", () => {
    const base = fundsWriteSignature({
      operation: "adjust",
      round: 1,
      target: "usr_1",
      amountMicro: 5_000_000,
      note: "线下对账调增",
    });
    expect(
      fundsWriteSignature({
        operation: "adjust",
        round: 2,
        target: "usr_1",
        amountMicro: 5_000_000,
        note: "线下对账调增",
      }),
    ).not.toBe(base);
    expect(
      fundsWriteSignature({
        operation: "adjust",
        round: 1,
        target: "usr_2",
        amountMicro: 5_000_000,
        note: "线下对账调增",
      }),
    ).not.toBe(base);
    expect(
      fundsWriteSignature({
        operation: "adjust",
        round: 1,
        target: "usr_1",
        amountMicro: 6_000_000,
        note: "线下对账调增",
      }),
    ).not.toBe(base);
    expect(
      fundsWriteSignature({
        operation: "adjust",
        round: 1,
        target: "usr_1",
        amountMicro: -5_000_000,
        note: "线下对账调增",
      }),
    ).not.toBe(base);
    expect(
      fundsWriteSignature({
        operation: "adjust",
        round: 1,
        target: "usr_1",
        amountMicro: 5_000_000,
        note: "另一笔",
      }),
    ).not.toBe(base);
    expect(
      fundsWriteSignature({
        operation: "topup",
        round: 1,
        target: "usr_1",
        amountMicro: 5_000_000,
        note: "线下对账调增",
      }),
    ).not.toBe(base);
  });

  it("批量充值的对象键按选中集合排序去重：集合不变键稳定，集合变化换键", () => {
    expect(batchFundsTarget(["usr_b", "usr_a", "usr_b"])).toBe("usr_a,usr_b");
    expect(batchFundsTarget(["usr_a", "usr_b"])).toBe(batchFundsTarget(["usr_b", "usr_a"]));
    expect(batchFundsTarget(["usr_a", "usr_c"])).not.toBe(batchFundsTarget(["usr_a", "usr_b"]));
  });

  it("newIdempotencyKey 仍生成可用随机键", () => {
    expect(newIdempotencyKey()).not.toBe(newIdempotencyKey());
  });

  it("不再提供专用退款 helper 或 refund 操作类型；资金写只保留充值、通用调账、批量充值", () => {
    expect("submitRefund" in fundsWrite).toBe(false);
    const source = readFileSync(new URL("./funds-write.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/submitRefund|RefundWriteInput/);
    expect(source).toContain(
      'export type FundsWriteOperation = "topup" | "adjust" | "batch-topup";',
    );
  });
});

describe("资金写提交：通用调账同键重试、正负对称与适配器 spy", () => {
  it("adjust 正负金额都由同一 submitAdjust 发出：delta_micro 带符号、同内容第三参键稳定、换轮换键", async () => {
    const generate = keySequence();
    const identity = {
      operation: "adjust" as const,
      round: 1,
      target: "usr_1",
      amountMicro: 5_000_000,
      note: "线下对账纠错",
    };
    const held = advanceIdempotencyKey(null, fundsWriteSignature(identity), generate);
    const adapter = {
      adjust: vi.fn().mockResolvedValue({ ledger_id: "led_1", balance_after_micro: 6_000_000 }),
      refund: vi.fn(),
    };
    const vars = {
      userId: "usr_1",
      deltaMicro: 5_000_000,
      note: "线下对账纠错",
      idempotencyKey: held.key,
    };

    await submitAdjust(adapter, vars);
    await submitAdjust(adapter, vars);

    expect(adapter.adjust).toHaveBeenCalledTimes(2);
    for (const call of adapter.adjust.mock.calls) {
      expect(call[0]).toBe("usr_1");
      expect(call[1]).toEqual({
        delta_micro: 5_000_000,
        currency: "USD",
        note: "线下对账纠错",
      });
      expect(call[2]).toBe("key-1");
    }
    expect(adapter.adjust.mock.calls[0]?.[2]).toBe(adapter.adjust.mock.calls[1]?.[2]);
    expect(adapter.refund).not.toHaveBeenCalled();

    const next = advanceIdempotencyKey(
      held,
      fundsWriteSignature({ ...identity, round: 2 }),
      generate,
    );
    await submitAdjust(adapter, { ...vars, deltaMicro: -5_000_000, idempotencyKey: next.key });
    expect(adapter.adjust.mock.calls[2]?.[1]).toEqual({
      delta_micro: -5_000_000,
      currency: "USD",
      note: "线下对账纠错",
    });
    expect(adapter.adjust.mock.calls[2]?.[2]).toBe("key-2");
    expect(adapter.adjust.mock.calls[2]?.[2]).not.toBe(adapter.adjust.mock.calls[0]?.[2]);
    expect(adapter.refund).not.toHaveBeenCalled();
  });

  it("单笔充值/调账沿用带键调用且请求体不退化（扣减同样走 adjust）", async () => {
    const adapter = {
      topup: vi.fn().mockResolvedValue({ ledger_id: "led_t", balance_after_micro: 100 }),
      adjust: vi.fn().mockResolvedValue({ ledger_id: "led_a", balance_after_micro: 50 }),
    };
    await submitTopup(adapter, {
      userId: "usr_1",
      amountMicro: 100,
      note: "预充",
      idempotencyKey: "topup-key",
    });
    await submitAdjust(adapter, {
      userId: "usr_1",
      deltaMicro: -50,
      note: "纠错",
      idempotencyKey: "adjust-key",
    });

    expect(adapter.topup).toHaveBeenCalledWith(
      "usr_1",
      { amount_micro: 100, currency: "USD", note: "预充" },
      "topup-key",
    );
    expect(adapter.adjust).toHaveBeenCalledWith(
      "usr_1",
      { delta_micro: -50, currency: "USD", note: "纠错" },
      "adjust-key",
    );
  });

  it("批量充值的幂等键与选中 ids/金额/备注一起交给 batch；启停不带键保持原样", async () => {
    const adapter = {
      batch: vi
        .fn()
        .mockResolvedValue({ action: "topup", changed: ["usr_1"], missing: [], failed: [] }),
    };
    await submitUserBatch(adapter, ["usr_1", "usr_2"], {
      action: "topup",
      amountMicro: 500_000,
      note: "批量充值",
      idempotencyKey: "batch-key",
    });
    expect(adapter.batch).toHaveBeenCalledWith(
      { ids: ["usr_1", "usr_2"], action: "topup", amount_micro: 500_000, note: "批量充值" },
      "batch-key",
    );

    await submitUserBatch(adapter, ["usr_1"], { action: "disable" });
    expect(adapter.batch).toHaveBeenLastCalledWith(
      { ids: ["usr_1"], action: "disable" },
      undefined,
    );
  });
});

describe("F32：资金写成功后的统一缓存失效", () => {
  it("失效目标用户的账本（含全部筛选/分页子键）与余额、用户树、全局用户检索、报表/花费缓存", () => {
    const invalidateQueries = vi.fn(
      async (_filters: { queryKey: readonly unknown[] }) => undefined,
    );
    invalidateFundsCaches({ invalidateQueries }, ["usr_b", "usr_a", "usr_b", " "]);
    const keys = invalidateQueries.mock.calls.map((call) => call[0].queryKey);
    expect(keys).toEqual([
      ["user-ledger", "usr_b"],
      ["user-ledger", "usr_a"],
      ["admin-users-list"],
      ["admin-user-tree"],
      ["users"],
      ["reports"],
      ["bills"],
    ]);
  });

  it("批量充值按选中成员逐个失效账本；没有可解析的用户时退化为失效全部账本，不静默跳过", () => {
    const invalidateQueries = vi.fn(
      async (_filters: { queryKey: readonly unknown[] }) => undefined,
    );
    invalidateFundsCaches({ invalidateQueries }, []);
    const keys = invalidateQueries.mock.calls.map((call) => call[0].queryKey);
    expect(keys).toContainEqual(["user-ledger"]);
    expect(keys).toContainEqual(["reports"]);
  });
});
