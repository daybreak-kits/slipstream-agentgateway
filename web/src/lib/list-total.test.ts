import { describe, expect, it } from "vitest";

import { listTotalLabel } from "./list-total";

describe("列表总数文案（票 52：封顶时显示「1 万条以上」）", () => {
  it("未封顶时是千分位整数 + 条", () => {
    expect(listTotalLabel(0)).toBe("总计 0 条");
    expect(listTotalLabel(1234)).toBe("总计 1,234 条");
  });

  it("封顶时写「1 万条以上」，不再展示具体数字", () => {
    expect(listTotalLabel(10_000, true)).toBe("总计 1 万条以上");
  });

  it("封顶但计数不到 1 万（后端口径异常）时仍标明「以上」", () => {
    expect(listTotalLabel(120, true)).toBe("总计 120 条以上");
  });
});
