import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { validateCostField, validateRequiredMarkupField } from "@/lib/pricing/rules";

import { draftErrors, draftInvalidReasons, draftValid } from "./upstream-prices-state";

const read = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");

const BASE = { input: "1.000000", output: "2.000000", markup: "1.2000" };

describe("F18：行价/缓存价/抽屉共用定价校验边界（负数、非法文本不再当空或通过）", () => {
  it("行价字段错误来自共享规则：负数、非法文本、Infinity、空倍率都给出原因并判非法", () => {
    expect(draftErrors({ ...BASE, input: "-0.01" }).input).toBe("入价 不能为负数");
    expect(draftErrors({ ...BASE, output: "-2" }).output).toBe("出价 不能为负数");
    expect(draftErrors({ ...BASE, input: "abc" }).input).toBe("入价 必须是数字");
    expect(draftErrors({ ...BASE, output: "Infinity" }).output).toBe("出价 必须是有限数字");
    expect(draftErrors({ ...BASE, markup: "0" }).markup).toContain("markup 必须大于 0");
    expect(draftErrors({ ...BASE, markup: "" }).markup).toBe(validateRequiredMarkupField("").error);
    expect(draftValid({ ...BASE, input: "abc" })).toBe(false);
    expect(draftInvalidReasons({ ...BASE, output: "-1", markup: "" })).toHaveLength(2);
    // 空成本是合法清空；0 成本是合法的零价，不是「空」也不是负数。
    expect(validateCostField("0", "入价")).toEqual({ value: "0", error: null });
    expect(draftValid({ ...BASE, input: "" })).toBe(true);
  });

  it("行内写入边界：mutation 前再次检查共享规则，旧 numeric/costValid 已删除", () => {
    const component = read("./upstream-prices.tsx");
    expect(component).toContain("const reasons = draftInvalidReasons(draft);");
    expect(component).toContain('return Promise.reject(new Error("价目校验未通过：" + reasons.join("；")));');
    expect(component).not.toContain("function numeric(");
    expect(component).not.toContain("costValid");
    expect(component).not.toContain("function costValid");
    const state = read("./upstream-prices-state.ts");
    expect(state).toContain("validateCostField(draft.input, \"入价\")");
    expect(state).toContain("validateCostField(draft.output, \"出价\")");
    expect(state).toContain("validateRequiredMarkupField(draft.markup)");
  });

  it("缓存价对话框读写字段都走 validateCostField，并在保存入口再次拦截非法/全空", () => {
    const cache = read("./cache-prices.tsx");
    expect(cache).toContain('validateCostField(read, "缓存读取成本")');
    expect(cache).toContain('validateCostField(write, "缓存写入成本")');
    expect(cache).toContain("const canSubmit = canCost && !invalid && !nothingFilled && target !== null;");
    expect(cache).toContain('if (invalid) throw new Error("先修正缓存价校验问题：" + invalidReasons.join("；"));');
    expect(cache).not.toContain("Number.isFinite(Number(text))");
    // 缓存价不另写数值规则：只引用共享 rules 的 validateCostField。
    expect(cache).not.toMatch(/function\s+(?:numeric|costValid|validCost)\b/);
  });

  it("上游模型抽屉成本四桶/倍率都走共享规则；空倍率是必填错误且保存显式提交，不再脏而不发", () => {
    const drawer = read("../models/upstream-model-drawer.tsx");
    const form = read("../models/upstream-model-form.ts");
    expect(form).toContain('validateCostField(form.cost_input_per_1m, "输入成本")');
    expect(form).toContain('validateCostField(form.cost_output_per_1m, "输出成本")');
    expect(form).toContain('validateCostField(form.cache_read_per_1m, "缓存读取成本")');
    expect(form).toContain('validateCostField(form.cache_write_per_1m, "缓存写入成本")');
    expect(form).toContain("validateRequiredMarkupField(form.markup)");
    expect(form).toContain("body.markup = form.markup.trim();");
    expect(drawer).not.toContain('if (initial === null || form.markup.trim() !== "")');
    expect(drawer).toContain("if (invalidReasons.length > 0) {");
    expect(drawer).toContain('return Promise.reject(new Error("先修正表单校验问题：" + invalidReasons.join("；")));');
    expect(drawer).toContain("<UpstreamModelPriceFields");
    expect(drawer).toContain("buildUpstreamModelSaveBody({");
  });

  it("批量改价与价目 JSON 解析复用同一校验；不再出现各写一套的数值函数", () => {
    const batch = read("./batch-price-dialog.tsx");
    expect(batch).toContain('validateCostField(input, "入价")');
    expect(batch).toContain('validateCostField(output, "出价")');
    expect(batch).toContain("validateMarkupField(markup)");
    const document = read("../../lib/pricing/document.ts");
    expect(document).toContain("validateCostField");
    expect(document).toContain("validateMarkupField");
    expect(document).not.toContain("Number.isFinite(Number(");
  });
});
