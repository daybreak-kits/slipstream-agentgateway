import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { TabBar, Tabs } from "./tabs";

const items = [
  { key: "overview", label: "概览", content: createElement("div", null, "概览内容") },
  { key: "members", label: "成员", content: createElement("div", null, "成员内容") },
];

/** SSR 渲染（node 环境没有 jsdom）：只验证布局类，交互由页面冒烟覆盖。 */
function renderTabs(props: Partial<Parameters<typeof Tabs>[0]> = {}): string {
  return renderToStaticMarkup(createElement(Tabs, { items, ...props }));
}

describe("Tabs 默认模式（票 80 回归：不传 fill 时渲染不变）", () => {
  it("根节点仍是 space-y-3，内容区不带任何填满布局类", () => {
    const html = renderTabs();
    expect(html).toContain("space-y-3");
    expect(html).not.toContain("flex h-full min-h-0 flex-1 flex-col gap-3");
    expect(html).not.toContain("min-h-0");
    expect(html).not.toContain("overflow-hidden");
  });

  it("页签条固定一行：不换行、不横向滚动（规范 8.2 / G-12）", () => {
    const html = renderTabs();
    expect(html).toContain("flex-nowrap");
    expect(html).not.toContain("flex-wrap");
    expect(html).not.toContain("overflow-x-auto");
    expect(html).not.toContain("overflow-x-scroll");
  });

  it("页签文字单行截断、完整页签名走 title（规范 8.2）", () => {
    const html = renderTabs();
    expect(html).toContain("truncate");
    expect(html).toContain('title="概览"');
    expect(html).toContain('title="成员"');
    // 截断靠子项自己收窄，不靠 overflow 裁切：聚焦外描边（offset 2px）才不会被裁掉。
    expect(html).not.toContain("overflow-hidden");
  });

  it("仍渲染页签触发器与选中页签的内容", () => {
    const html = renderTabs();
    expect(html).toContain("概览");
    expect(html).toContain("成员");
    expect(html).toContain("概览内容");
  });
});

describe("Tabs 填满模式（票 80 一屏布局）", () => {
  it("根节点纵向 flex 吃满剩余高度，内容区 min-h-0 flex-1 overflow-hidden", () => {
    const html = renderTabs({ fill: true });
    expect(html).toContain('class="flex h-full min-h-0 flex-1 flex-col gap-3"');
    expect(html).toContain('class="flex min-h-0 flex-1 flex-col overflow-hidden"');
    expect(html).not.toContain("space-y-3");
  });

  it("填满模式下页签条同样固定一行", () => {
    const html = renderTabs({ fill: true });
    expect(html).toContain("flex-nowrap");
    expect(html).not.toContain("overflow-x-auto");
  });
});

describe("TabBar（规范 8.2 / G-12：页签条固定一行）", () => {
  const barProps = {
    items: [
      { key: "trend", label: "趋势" },
      { key: "latency", label: "延迟" },
    ],
    value: "trend",
    onValueChange: () => undefined,
    ariaLabel: "看板图型",
  };

  it("固定一行、不横向滚动，且每个页签带完整名称 title", () => {
    const html = renderToStaticMarkup(createElement(TabBar, barProps));
    expect(html).toContain("flex-nowrap");
    expect(html).not.toContain("flex-wrap");
    expect(html).not.toContain("overflow-x-auto");
    expect(html).toContain('title="趋势"');
    expect(html).toContain('title="延迟"');
  });
});
