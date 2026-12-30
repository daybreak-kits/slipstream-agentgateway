import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { UpstreamModel } from "@/types";

import { UpstreamModelPriceFields } from "./upstream-model-price-fields";
import { UpstreamModelPriceSummary } from "./upstream-model-price-summary";
import { upstreamFormErrors } from "./upstream-model-form";

const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

const COST_FORM = {
  cost_input_per_1m: "2.0000",
  cost_output_per_1m: "8.0000",
  cache_read_per_1m: "0.2000",
  cache_write_per_1m: "0",
  markup: "1.2000",
};

function renderFields(options: {
  canCost?: boolean;
  form?: typeof COST_FORM;
  dirtyFields?: ReadonlySet<string>;
} = {}): string {
  const canCost = options.canCost ?? true;
  const form = options.form ?? COST_FORM;
  const dirtyFields = (options.dirtyFields ?? new Set<string>()) as ReadonlySet<
    "cost_input_per_1m" | "cost_output_per_1m" | "cache_read_per_1m" | "cache_write_per_1m" | "markup"
  >;
  return renderToStaticMarkup(
    createElement(UpstreamModelPriceFields, {
      canCost,
      form,
      errors: upstreamFormErrors(form, canCost),
      dirtyFields,
      onFieldChange: () => undefined,
      onResetField: () => undefined,
    }),
  );
}

function row(patch: Record<string, unknown> = {}): UpstreamModel {
  return {
    id: "um_01",
    name: "gpt-a",
    cost_input_per_1m: "2",
    cost_output_per_1m: "8",
    cache_read_per_1m: "0.1",
    cache_write_per_1m: "0",
    markup: "1.2000",
    ...patch,
  } as unknown as UpstreamModel;
}

describe("上游模型抽屉价格区：四桶成本输入与权限隐藏（规范 7.10 / 12 / 15.4）", () => {
  it("有 billing:cost 时渲染四个成本字段与倍率，标签带 / 1M，单位写 USD 而非元", () => {
    const html = renderFields({ dirtyFields: new Set(["cache_read_per_1m"]) });
    for (const label of [
      "输入成本 / 1M",
      "输出成本 / 1M",
      "缓存读取成本 / 1M",
      "缓存写入成本 / 1M",
      "倍率",
    ]) {
      expect(html).toContain(label);
    }
    for (const id of [
      "upstream-model-cost-input",
      "upstream-model-cost-output",
      "upstream-model-cache-read",
      "upstream-model-cache-write",
      "upstream-model-markup",
    ]) {
      expect(html).toContain(`id="${id}"`);
    }
    expect(html).toContain("USD / 1M 词元");
    expect(html).toContain("留空 = 未定价");
    expect(html).toContain("0 = 免费");
    expect(html).not.toMatch(/>元，留空/);
    expect(html).toContain('value="0.2000"');
    expect(html).toContain('value="0"');
    expect(html).toContain('data-dirty="true"');
  });

  it("缓存读取/写入非法值就地显示错误并关联 aria-invalid / aria-describedby / role=alert", () => {
    const invalid = {
      ...COST_FORM,
      cache_read_per_1m: "-1",
      cache_write_per_1m: "abc",
      markup: "",
    };
    const html = renderFields({ form: invalid });
    expect(html).toContain("缓存读取成本 不能为负数");
    expect(html).toContain("缓存写入成本 必须是数字");
    expect(html).toContain('id="upstream-model-cache-read-error"');
    expect(html).toContain('id="upstream-model-cache-write-error"');
    expect(html).toContain('aria-describedby="upstream-model-cache-read-error"');
    expect(html).toContain('aria-describedby="upstream-model-cache-write-error"');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('role="alert"');
  });

  it("无 billing:cost 时不渲染任何成本/倍率字段或数值，只留原因说明", () => {
    const html = renderFields({ canCost: false });
    expect(html).toContain("成本与倍率需要成本查看权限；当前账号不可见也不可改。");
    expect(html).not.toContain("<input");
    for (const text of [
      "输入成本 / 1M",
      "输出成本 / 1M",
      "缓存读取成本 / 1M",
      "缓存写入成本 / 1M",
      "upstream-model-cost-input",
      "upstream-model-cost-output",
      "upstream-model-cache-read",
      "upstream-model-cache-write",
      "upstream-model-markup",
      "2.0000",
      "8.0000",
      "0.2000",
    ]) {
      expect(html).not.toContain(text);
    }
  });
});

describe("上游模型价格摘要：入/出/缓存读/缓存写/倍率一致展示", () => {
  it("展示两行摘要并带完整 title：缓存读取与写入都可见，显式 0 显示 $0.0000/M 而非 -", () => {
    const html = renderToStaticMarkup(
      createElement(UpstreamModelPriceSummary, { model: row() }),
    );
    expect(html).toContain(
      'title="输入 $2.00/M · 输出 $8.00/M · 缓存读取 $0.10/M · 缓存写入 $0.0000/M · 倍率 ×1.20"',
    );
    expect(html).toContain("$2.00/M / $8.00/M · ×1.20");
    expect(html).toContain("缓存读 $0.10/M · 缓存写 $0.0000/M");
  });

  it("未定价或字段被权限裁剪时显示未设置 / -，不冒充 0 元", () => {
    const unpriced = row({
      cost_input_per_1m: null,
      cost_output_per_1m: null,
      cache_read_per_1m: null,
      cache_write_per_1m: null,
    });
    const html = renderToStaticMarkup(
      createElement(UpstreamModelPriceSummary, { model: unpriced }),
    );
    expect(html).toContain("未设置");
    expect(html).toContain("缓存读 - · 缓存写 -");
    expect(html).toContain("缓存读取 - · 缓存写入 -");
    expect(html).not.toContain("$0.00");

    const stripped = { id: "um_02", name: "gpt-stripped" } as unknown as UpstreamModel;
    const strippedHtml = renderToStaticMarkup(
      createElement(UpstreamModelPriceSummary, { model: stripped }),
    );
    expect(strippedHtml).toContain("未设置");
    expect(strippedHtml).not.toContain("$0.00");
  });

  it("上游模型页签与上游详情模型表共用同一摘要组件；主抽屉接入四桶表单与共享保存载荷", () => {
    const tab = read("./upstream-models-tab.tsx");
    const panel = read("../upstreams/models-panel.tsx");
    const drawer = read("./upstream-model-drawer.tsx");
    expect(tab).toContain("UpstreamModelPriceSummary");
    expect(tab).not.toContain("缓存 {fmtPricePerM(cost.cache_read_per_1m)}");
    expect(panel).toContain("UpstreamModelPriceSummary");
    expect(drawer).toContain("<UpstreamModelPriceFields");
    expect(drawer).toContain("buildUpstreamModelSaveBody");
    expect(drawer).toContain("upstreamFormOfRow");
    expect(drawer).toContain("upstreamInvalidReasons");
    expect(drawer).toContain("保存上游模型需要成本查看权限");
    // FB-04：不确定写锁定后，禁用条件还包含 saveUncertain。
    expect(drawer).toContain("disabled={invalid || !canCost || saveUncertain}");
    expect(drawer).toContain("if (!canCost)");
  });
});
