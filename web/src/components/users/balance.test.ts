import { describe, expect, it } from "vitest";

import {
  BALANCE_INSUFFICIENT_MICRO,
  BALANCE_SHORTAGE_HINT,
  BALANCE_SHORTAGE_LABEL,
  isBalanceInsufficient,
  recoveredFromShortage,
} from "./balance";

describe("余额不足阈值", () => {
  it("阈值是 0.01 元（10000 micro）", () => {
    expect(BALANCE_INSUFFICIENT_MICRO).toBe(10_000);
  });

  it("0、负数与恰好 0.01 元算不足；0.010001 元不算", () => {
    expect(isBalanceInsufficient(0)).toBe(true);
    expect(isBalanceInsufficient(-1)).toBe(true);
    expect(isBalanceInsufficient(10_000)).toBe(true);
    expect(isBalanceInsufficient(10_001)).toBe(false);
  });

  it("缺省余额按 0 处理", () => {
    expect(isBalanceInsufficient(undefined)).toBe(true);
    expect(isBalanceInsufficient(null)).toBe(true);
  });

  it("从不足回到线以上才算恢复；一直充足或仍不足都不算", () => {
    expect(recoveredFromShortage(0, 10_000)).toBe(false);
    expect(recoveredFromShortage(0, 10_001)).toBe(true);
    expect(recoveredFromShortage(5_000, 100_000)).toBe(true);
    expect(recoveredFromShortage(100_000, 200_000)).toBe(false);
    expect(recoveredFromShortage(10_001, 20_000)).toBe(false);
  });

  it("文案包含票面要求的字样", () => {
    expect(BALANCE_SHORTAGE_LABEL).toContain("余额不足，调用已停");
    expect(BALANCE_SHORTAGE_HINT).toContain("充值");
  });
});
