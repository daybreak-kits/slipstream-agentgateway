import { describe, expect, it } from "vitest";

import { readCostFields, readCostText } from "./cost-fields";

describe("成本字段运行时读取（A10）：整键缺失不等于 0 或未定价", () => {
  it("无 billing:cost 的响应整键缺失时归一为 null，不抛错", () => {
    const stripped = { id: "m1", name: "gpt-a" } as unknown as Record<string, unknown>;
    expect(readCostText(stripped, "cost_input_per_1m")).toBeNull();
    expect(readCostText(stripped, "cache_read_per_1m")).toBeNull();
    expect(readCostText(stripped, "markup")).toBeNull();
    expect(readCostFields(stripped)).toEqual({
      cost_input_per_1m: null,
      cost_output_per_1m: null,
      cache_read_per_1m: null,
      cache_write_per_1m: null,
      markup: null,
    });
  });

  it("显式 null 是未定价，与整键缺失一样安全显示；字符串原样读取", () => {
    const row = {
      cost_input_per_1m: null,
      cost_output_per_1m: " 2.500000 ",
      cache_read_per_1m: "",
      cache_write_per_1m: 0,
      markup: "1.2000",
    };
    expect(readCostFields(row)).toEqual({
      cost_input_per_1m: null,
      cost_output_per_1m: "2.500000",
      cache_read_per_1m: null,
      cache_write_per_1m: "0",
      markup: "1.2000",
    });
  });

  it("畸形值不让组件崩，按 null 处理", () => {
    for (const bad of [undefined, NaN, Infinity, {}, [], true]) {
      expect(readCostText({ cost_input_per_1m: bad }, "cost_input_per_1m")).toBeNull();
    }
    expect(readCostText(null, "cost_input_per_1m")).toBeNull();
    expect(readCostText("oops", "cost_input_per_1m")).toBeNull();
  });
});
