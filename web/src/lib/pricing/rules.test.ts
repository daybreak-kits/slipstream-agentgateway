import { describe, expect, it } from "vitest";

import {
  MAX_COST_MICRO,
  MAX_COST_USD_PER_1M,
  MAX_MARKUP_BP,
  MIN_MARKUP_RATIO,
  REQUIRED_MARKUP_EMPTY_ERROR,
  costMicroOf,
  deriveSpendMicroExact,
  markupBpOf,
  validateCostField,
  validateMarkupField,
  validateRequiredMarkupField,
} from "./rules";

describe("定价写入口径（ADR-086 / R10）：markup 量化到 bp", () => {
  it("合法区间 [0.00005, 100] 含端点，HALF_UP 量化到整数基点", () => {
    expect(validateMarkupField(MIN_MARKUP_RATIO)).toEqual({ value: "0.00005", error: null });
    expect(markupBpOf("0.00005")).toBe(1n);
    expect(markupBpOf("0.000050001")).toBe(1n);
    expect(markupBpOf("0.00015")).toBe(2n);
    expect(markupBpOf("0.00014999")).toBe(1n);
    expect(markupBpOf("1.00005")).toBe(10001n);
    expect(validateMarkupField("100")).toEqual({ value: "100", error: null });
    expect(markupBpOf("100")).toBe(MAX_MARKUP_BP);
    expect(markupBpOf("99.9999999")).toBe(MAX_MARKUP_BP);
  });

  it("小于最小正数或量化不足 1 bp 拒绝，并给出最小可填值", () => {
    const tooSmall = "markup 过小：四舍五入后不足 1 个基点（0.0001），最小为 0.00005";
    for (const value of ["0.00004", "0.000049999", "1e-9", "1e-100", "0.00001"]) {
      const result = validateMarkupField(value);
      expect(result.error, value).toBe(tooSmall);
      expect(result.value, value).toBeNull();
      expect(markupBpOf(value), value).toBeNull();
    }
  });

  it("超过 100、0、负数、非数字与非有限值都有可操作原因", () => {
    expect(validateMarkupField("100.00001")).toEqual({
      value: null,
      error: "markup 不能超过 100",
    });
    expect(validateMarkupField("1e1000000").error).toBe("markup 不能超过 100");
    expect(validateMarkupField("0").error).toBe("markup 必须大于 0（花费 = 成本 × 倍率）");
    expect(validateMarkupField("-1").error).toBe("markup 必须大于 0（花费 = 成本 × 倍率）");
    expect(validateMarkupField("abc").error).toBe("markup 必须是数字");
    expect(validateMarkupField("NaN").error).toBe("markup 必须是有限数字");
    expect(validateMarkupField(Infinity).error).toBe("markup 必须是有限数字");
  });

  it("空值表示不改该字段", () => {
    for (const value of [null, undefined, "", "   "]) {
      expect(validateMarkupField(value)).toEqual({ value: null, error: null });
    }
  });
});

describe("定价写入口径（ADR-086 / R10）：成本上限与 micro HALF_UP", () => {
  it("合法端点与极小/极大合法数", () => {
    expect(validateCostField("0", "成本")).toEqual({ value: "0", error: null });
    expect(costMicroOf("0")).toBe(0n);
    expect(validateCostField("1e-100", "成本")).toEqual({ value: "1e-100", error: null });
    expect(costMicroOf("1e-100")).toBe(0n);
    expect(validateCostField(MAX_COST_USD_PER_1M, "成本")).toEqual({
      value: MAX_COST_USD_PER_1M,
      error: null,
    });
    expect(costMicroOf(MAX_COST_USD_PER_1M)).toBe(MAX_COST_MICRO);
    expect(costMicroOf("0.0000005")).toBe(1n);
    expect(costMicroOf("0.0000015")).toBe(2n);
    expect(costMicroOf("1.005")).toBe(1_005_000n);
  });

  it("负数、超过上限、非数字与非有限值拒绝", () => {
    expect(validateCostField("-0.01", "cost_input_per_1m")).toEqual({
      value: null,
      error: "cost_input_per_1m 不能为负数",
    });
    const tooLarge = "成本 超出支持范围（最多 92233720368.547758 USD/1M 词元）";
    expect(validateCostField("92233720368.547759", "成本").error).toBe(tooLarge);
    expect(validateCostField("1e1000000", "成本").error).toBe(tooLarge);
    expect(validateCostField("abc", "成本").error).toBe("成本 必须是数字");
    expect(validateCostField("Infinity", "成本").error).toBe("成本 必须是有限数字");
  });
});

describe("派生售价精确预览：先按后端存库量化，再一次 HALF_UP 到 micro", () => {
  it("倍率先量化到 bp 再相乘，避免预览与实际相差 1 bp 的金额", () => {
    // 1.00005 -> 10001 bp（不是用未量化的 1.00005 直接相乘）
    expect(deriveSpendMicroExact("1", "1.00005")).toBe(1_000_100n);
    expect(deriveSpendMicroExact("0.01", "0.00005")).toBe(1n);
    expect(deriveSpendMicroExact("1", "100")).toBe(100_000_000n);
  });

  it("成本先量化到 micro；非法/越界输入不产出误导数值", () => {
    expect(deriveSpendMicroExact("0.0000005", "1")).toBe(1n);
    expect(deriveSpendMicroExact("1e-100", "100")).toBe(0n);
    expect(deriveSpendMicroExact("1", "0.00004")).toBeNull();
    expect(deriveSpendMicroExact("1", "100.00001")).toBeNull();
    expect(deriveSpendMicroExact("92233720368.547759", "1")).toBeNull();
    expect(deriveSpendMicroExact("-1", "1")).toBeNull();
    expect(deriveSpendMicroExact("", "1")).toBeNull();
    expect(deriveSpendMicroExact("1", "")).toBeNull();
  });

  it("极大合法端点用 BigInt 精确计算，不溢出也不提前舍入", () => {
    expect(deriveSpendMicroExact(MAX_COST_USD_PER_1M, "100")).toBe(9_223_372_036_854_775_800n);
    // 1 micro × 10001 / 10000 = 1.0001 -> HALF_UP 1 micro（未量化倍率会少算）
    expect(deriveSpendMicroExact("0.000001", "1.00005")).toBe(1n);
    // 2 micro × 15000 / 10000 = 3 micro；3 micro × 15000 / 10000 = 4.5 -> HALF_UP 5
    expect(deriveSpendMicroExact("0.000003", "1.5")).toBe(5n);
  });
});

describe("F18：始终提交的倍率字段必填与共享数值边界", () => {
  it("空串/空白/null 是必填错误，不再以「不改」放过", () => {
    for (const value of ["", "   ", null, undefined]) {
      expect(validateRequiredMarkupField(value)).toEqual({
        value: null,
        error: REQUIRED_MARKUP_EMPTY_ERROR,
      });
    }
  });

  it("非空输入完全复用 validateMarkupField 的区间与数字合法性", () => {
    expect(validateRequiredMarkupField("1.2000")).toEqual({ value: "1.2000", error: null });
    expect(validateRequiredMarkupField("0.00004").error).toContain("markup 过小");
    expect(validateRequiredMarkupField("-1").error).toBe(
      "markup 必须大于 0（花费 = 成本 × 倍率）",
    );
    expect(validateRequiredMarkupField("abc").error).toBe("markup 必须是数字");
    expect(validateRequiredMarkupField("Infinity").error).toBe("markup 必须是有限数字");
    expect(validateRequiredMarkupField("100.00001").error).toBe("markup 不能超过 100");
  });
});
