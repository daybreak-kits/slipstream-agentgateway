import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ChartCard } from "./chart-card";

function render(props: Omit<Partial<ComponentProps<typeof ChartCard>>, "children" | "title"> = {}): string {
  const allProps = {
    title: "用量趋势",
    ...props,
    children: createElement("div", { "data-testid": "old-chart" }, "上次成功的旧图表"),
  } as ComponentProps<typeof ChartCard>;
  return renderToStaticMarkup(createElement(ChartCard, allProps));
}

describe("ChartCard 的 FB-13 刷新失败状态（RED-03）", () => {
  it("已有缓存数据时刷新失败：保留旧图，同时标明可能过期并提供重试", () => {
    const html = render({ hasData: true, error: new Error("网络中断"), onRetry: () => undefined });
    expect(html).toContain("上次成功的旧图表");
    expect(html).toContain("刷新失败，数据可能已过期");
    expect(html).toContain("网络中断");
    expect(html).toContain("重试");
    expect(html).toContain('data-testid="chart-card-stale"');
    expect(html).not.toContain("加载失败");
  });

  it("首次加载没有旧数据时仍显示加载失败，不渲染空图表假装有缓存", () => {
    const html = render({ error: new Error("首次请求失败"), onRetry: () => undefined });
    expect(html).toContain("加载失败");
    expect(html).toContain("首次请求失败");
    expect(html).toContain("重试");
    expect(html).not.toContain("上次成功的旧图表");
    expect(html).not.toContain('data-testid="chart-card-stale"');
  });

  it("无错误时正常渲染旧图/当前图，不显示过期提示", () => {
    const html = render({ hasData: true });
    expect(html).toContain("上次成功的旧图表");
    expect(html).not.toContain("刷新失败");
    expect(html).not.toContain('data-testid="chart-card-stale"');
  });
});
