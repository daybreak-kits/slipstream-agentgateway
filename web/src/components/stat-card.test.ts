import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MetricCard } from "./stat-card";

/**
 * 指标卡对比行（W13 票 99 / 117）：
 * 数字下面独立一行「较上期 ±x%」，算不出时明说「无上期数据对比」；
 * 变化在 ±1% 以内时行首换成约等号、不给箭头、颜色中性；
 * 涨跌色由 lib/comparison 的展示映射（色/文案/方向）与 dashboard/comparison 的指标语义共同决定，
 * 卡片只负责取用与箭头方向；卡片因此不反向引用看板模块（规范 18.4 / G-10）。
 */

const render = (props: Parameters<typeof MetricCard>[0]) =>
  renderToStaticMarkup(createElement(MetricCard, props));

describe("指标卡对比行", () => {
  it("显示「较上期 +3.2%」并带上行箭头与成功色", () => {
    const html = render({
      label: "缓存",
      value: "41.5%",
      comparison: { kind: "change", deltaPct: 3.2, tone: "success", approximate: false },
    });
    expect(html.includes("较上期 +3.2%")).toBe(true);
    expect(html.includes("text-success-text")).toBe(true);
    expect(/lucide-arrow-up/.test(html)).toBe(true);
  });

  it("负值带负号与下行箭头；警示色由指标语义给（费用涨也是上行箭头但警示色）", () => {
    const falling = render({
      label: "P50 延迟",
      value: "234 ms",
      comparison: { kind: "change", deltaPct: -25, tone: "success", approximate: false },
    });
    expect(falling.includes("较上期 -25.0%")).toBe(true);
    expect(/lucide-arrow-down/.test(falling)).toBe(true);
    const warning = render({
      label: "费用",
      value: "¥12.34",
      comparison: { kind: "change", deltaPct: 12.5, tone: "warning", approximate: false },
    });
    expect(warning.includes("较上期 +12.5%")).toBe(true);
    expect(/lucide-arrow-up/.test(warning)).toBe(true);
    expect(warning.includes("text-warning-text")).toBe(true);
  });

  it("±1% 以内：行首是约等号图标、没有方向箭头、颜色中性", () => {
    const html = render({
      label: "费用",
      value: "¥12.34",
      comparison: { kind: "change", deltaPct: 0.6, tone: "neutral", approximate: true },
    });
    expect(html.includes("较上期 +0.6%")).toBe(true);
    expect(/lucide-equal-approximately/.test(html)).toBe(true);
    expect(/lucide-arrow-(?:up|down)/.test(html)).toBe(false);
    expect(html.includes("text-faint")).toBe(true);
    expect(html.includes("约等于")).toBe(true);
  });

  it("算不出时明说「无上期数据对比」，不硬给百分比与箭头", () => {
    const html = render({
      label: "词元",
      value: "565,920",
      comparison: { kind: "unavailable" },
    });
    expect(html.includes("无上期数据对比")).toBe(true);
    expect(html.includes("较上期")).toBe(false);
    expect(/lucide-arrow-(?:up|down)/.test(html)).toBe(false);
  });

  it("没有对比数据时整行不渲染", () => {
    const html = render({ label: "请求量", value: "1,234,567" });
    expect(html.includes("较上期")).toBe(false);
    expect(html.includes("无上期数据对比")).toBe(false);
  });

  it("对比值加载中显示占位骨架，不与旧值混排", () => {
    const html = render({
      label: "请求量",
      value: "1,234,567",
      comparisonPending: true,
    });
    expect(html.includes("animate-pulse")).toBe(true);
    expect(html.includes("较上期")).toBe(false);
  });
});
