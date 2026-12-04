import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MemberPanel } from "./member-panel";
import {
  TREND_METRICS,
  availableTrendMetrics,
  resolveTrendMetric,
  type TimeseriesMember,
} from "./report-types";

/**
 * 看板趋势口径（W11 票 84）：
 * 1. 指标顺序 词元 → 请求 → 费用，打开看板默认看词元；
 * 2. 图形类型页签、指标块、成员列三块共用同一条 260px 右栏轨道；
 * 3. 成员名被截断时悬停给出全名。
 */

describe("趋势指标顺序（票 84：词元排第一位）", () => {
  it("芯片顺序是 词元 → 请求 → 费用", () => {
    expect(TREND_METRICS.map((option) => option.value)).toEqual([
      "tokens",
      "requests",
      "money",
    ]);
    expect(TREND_METRICS.map((option) => option.label)).toEqual(["词元", "请求", "费用"]);
  });

  it("没有花费权限时费用指标被裁掉，词元仍是第一项", () => {
    const options = availableTrendMetrics(() => false, "bar");
    expect(options.map((option) => option.value)).toEqual(["tokens", "requests"]);
  });

  it("有花费权限时费用指标排在最后", () => {
    const options = availableTrendMetrics(() => true, "bar");
    expect(options.map((option) => option.value)).toEqual([
      "tokens",
      "requests",
      "money",
    ]);
  });

  it("分流视图只画请求/词元两种可加权口径，且词元在前", () => {
    const options = availableTrendMetrics(() => true, "flow");
    expect(options.map((option) => option.value)).toEqual(["tokens", "requests"]);
  });
});

describe("选中指标回落（票 84：回落值同样是词元）", () => {
  it("选中项仍在可选集合里就原样保留", () => {
    const options = availableTrendMetrics(() => true, "bar");
    expect(resolveTrendMetric("money", options)).toBe("money");
  });

  it("分流下选中的费用回落到词元", () => {
    const options = availableTrendMetrics(() => true, "flow");
    expect(resolveTrendMetric("money", options)).toBe("tokens");
  });

  it("可选集合为空时也回落词元", () => {
    expect(resolveTrendMetric("requests", [])).toBe("tokens");
  });
});

describe("成员名悬停全名（票 84）", () => {
  it("截断的名字 span 带 title，行按钮的操作提示不变", () => {
    const label = "上游渠道/超长模型名称-abcdefghijklmnop";
    const members: TimeseriesMember[] = [
      {
        id: "m1",
        label,
        total: 10,
        share: 1,
        requests: 1,
        tokens: 2,
        cost_micro: 0,
        charge_micro: 0,
      },
    ];
    const html = renderToStaticMarkup(
      createElement(MemberPanel, {
        members,
        metric: "tokens",
        currency: undefined,
        hidden: [],
        onToggle: () => {},
        onShowAll: () => {},
      }),
    );
    expect(html).toContain(`title="${label}"`);
    expect(html).toContain("点击隐藏该成员");
  });
});

describe("右栏轨道（票 84：三块共用一条 260px 轨道）", () => {
  const source = readFileSync(fileURLToPath(new URL("./trend-panel.tsx", import.meta.url)), "utf8");
  // 常量住在共享模块（rail.ts），页面只引用；单一来源由这条断言守住。
  const railSource = readFileSync(fileURLToPath(new URL("./rail.ts", import.meta.url)), "utf8");

  it("轨道宽度常量唯一：页签条 260px，拆分列模板 260px", () => {
    expect(railSource).toContain('export const RAIL_WIDTH = "lg:w-[260px]";');
    expect(railSource).toContain('export const RAIL_SPLIT = "lg:grid-cols-[minmax(0,1fr)_260px]";');
    // 页面里不再自己写一份常量。
    expect(source).not.toContain('const RAIL_WIDTH = "lg:w-[260px]";');
    expect(source).not.toContain('const RAIL_SPLIT = "lg:grid-cols-[minmax(0,1fr)_260px]";');
    expect(source).toContain('import { RAIL_SPLIT, RAIL_WIDTH } from "./rail";');
  });

  it("三块都引用同一对常量：页签条、指标块（分流/柱形两处）、成员列", () => {
    expect(source.match(/\$\{RAIL_SPLIT\}/g)?.length).toBeGreaterThanOrEqual(3);
    expect(source).toContain("actionsClassName={RAIL_WIDTH}");
  });

  it("图形类型页签与指标芯片都撑满轨道：三等分，不再一边宽一边窄", () => {
    expect(source).toContain('className="-mb-px w-full [&>[role=tab]]:flex-1"');
    expect(source.match(/className="w-full"/g)?.length).toBeGreaterThanOrEqual(2);
    expect(source).toContain('aria-label="指标"');
    expect(source).toContain('aria-label="分流指标"');
  });

  it("旧的 180px 右栏宽度不再出现", () => {
    expect(source).not.toContain("180px");
  });
});
