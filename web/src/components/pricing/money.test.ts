import { describe, expect, it } from "vitest";

import { deriveSpendMicro, deriveSpendMicroExact, priceMicro } from "./money";

describe("价目预览（R10）：deriveSpendMicro 按后端 Decimal 量化口径", () => {
  it("最小合法倍率 0.00005 即 1 bp：低价也不再误算成 0", () => {
    expect(deriveSpendMicro("0.01", "0.00005")).toBe(1);
    expect(deriveSpendMicro("0.01", "0.00004")).toBeNull();
    expect(deriveSpendMicro("0.01", "1e-9")).toBeNull();
  });

  it("倍率先 HALF_UP 到 bp 再乘，预览与存库后的派生价一致", () => {
    // 1.00005 -> 10001 bp；旧浮点直接相乘得到 1000050 micro，实际存库是 1000100。
    expect(deriveSpendMicro("1", "1.00005")).toBe(1_000_100);
    expect(deriveSpendMicroExact("1", "1.00005")).toBe(1_000_100n);
    expect(deriveSpendMicro("1", "1.000049999")).toBe(1_000_000);
  });

  it("边界：100 合法、超过 100 或成本越界不产出预览", () => {
    expect(deriveSpendMicro("1", "100")).toBe(100_000_000);
    expect(deriveSpendMicro("1", "100.00001")).toBeNull();
    expect(deriveSpendMicro("92233720368.547758", "1")).toBe(Number(92_233_720_368_547_758n));
    expect(deriveSpendMicro("92233720368.547759", "1")).toBeNull();
  });

  it("极小的合法成本量化为 0 micro，极大合法成本×100 用 BigInt 精确", () => {
    expect(deriveSpendMicro("1e-100", "100")).toBe(0);
    expect(deriveSpendMicroExact("92233720368.547758", "100")).toBe(9_223_372_036_854_775_800n);
    expect(deriveSpendMicro("92233720368.547758", "100")).toBe(Number(9_223_372_036_854_775_800n));
  });

  it("非法/未配置输入仍返回 null，不硬凑 0", () => {
    expect(deriveSpendMicro(null, "1")).toBeNull();
    expect(deriveSpendMicro("1", null)).toBeNull();
    expect(deriveSpendMicro("", "1")).toBeNull();
    expect(deriveSpendMicro("-0.01", "1")).toBeNull();
    expect(deriveSpendMicro("abc", "1")).toBeNull();
    expect(deriveSpendMicro("1", "abc")).toBeNull();
  });

  it("priceMicro 用十进制精确换算 micro", () => {
    expect(priceMicro("1.005")).toBe(1_005_000);
    expect(priceMicro("92233720368.547758")).toBe(Number(92_233_720_368_547_758n));
    expect(priceMicro("abc")).toBeNull();
    expect(priceMicro("")).toBeNull();
  });
});
