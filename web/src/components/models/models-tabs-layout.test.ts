import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ModelsTable, type ModelColumn } from "./table";

interface Row {
  id: string;
  name: string;
}

const columns: ModelColumn<Row>[] = [{ key: "name", label: "名称", cell: (row) => row.name }];

/** SSR 渲染（node 环境没有 jsdom）：只验证布局类，交互由页面冒烟覆盖。 */
function renderTable(props: Partial<ComponentProps<typeof ModelsTable<Row>>> = {}): string {
  return renderToStaticMarkup(
    createElement(ModelsTable<Row>, {
      columns,
      rows: [{ id: "r1", name: "第一行" }],
      totalCount: 1,
      storageKey: "slipstream.cols.models-layout-test",
      tabKey: "test",
      searchText: "",
      onSearchChange: () => undefined,
      searchPlaceholder: "搜索名称",
      emptyText: "没有数据",
      onClearFilters: () => undefined,
      ...props,
    }),
  );
}

const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

describe("ModelsTable 默认模式（票 86 回归：不传 fill 时渲染不变）", () => {
  it("根节点仍是 space-y-2，表体仍是 table-responsive 自适应高度", () => {
    const html = renderTable();
    expect(html).toContain('class="space-y-2"');
    expect(html).toContain("table-responsive");
    expect(html).not.toContain("min-h-0");
    expect(html).not.toContain("flex-1");
  });

  it("筛选行与分页条不带 shrink-0（默认路径保持原样）", () => {
    const html = renderTable();
    // 按钮自身带 shrink-0 是 ui/button 的既有基类，这里只看筛选行容器与分页条容器。
    expect(html).not.toMatch(/class="flex flex-wrap items-center gap-2 shrink-0"/);
    expect(html).not.toMatch(/bg-surface shrink-0/);
  });
});

describe("ModelsTable 填满模式（票 86 一屏布局）", () => {
  it("根节点纵向 flex 吃满剩余高度，表体在 min-h-0 flex-1 区域内自己滚", () => {
    const html = renderTable({ fill: true });
    expect(html).toContain('class="flex h-full min-h-0 flex-1 flex-col gap-2"');
    expect(html).toContain("min-h-0 flex-1 overflow-y-auto");
    expect(html).not.toContain("table-responsive");
    expect(html).not.toContain("space-y-2");
  });

  it("筛选行与分页条 shrink-0 固定在滚动区上下", () => {
    const html = renderTable({ fill: true });
    // 筛选行（搜索框所在的行）与分页条各留一处 shrink-0。
    expect(html).toMatch(/class="flex flex-wrap items-center gap-2 shrink-0"/);
    expect(html).toMatch(/bg-surface shrink-0/);
  });

  it("横向滚动仍留在表格自身，不搬到外层", () => {
    const html = renderTable({ fill: true });
    expect(html).toContain("w-full overflow-x-auto");
  });
});

describe("模型管理页三个页签的一屏布局接线（票 86）", () => {
  const modelsPage = read("../../pages/models.tsx");
  const publicTab = read("./public-models-tab.tsx");
  const upstreamTab = read("./upstream-models-tab.tsx");
  const pricingTab = read("../pricing/pricing-tab.tsx");

  it("页面根节点是纵向 flex，页头固定，Tabs 走填满模式", () => {
    expect(modelsPage).toContain('className="flex h-full min-h-0 flex-col gap-4"');
    expect(modelsPage).toContain("shrink-0");
    expect(modelsPage).toContain("<Tabs");
    expect(modelsPage).toMatch(/<Tabs[\s\S]{0,400}?fill/);
  });

  it("公开模型页签：主表吃剩余高度并内部滚动，自动注册组在主表下方自己滚", () => {
    expect(publicTab).toContain('className="flex min-h-0 flex-1 flex-col gap-3"');
    expect(publicTab).toMatch(/<ModelsTable[\s\S]{0,120}?fill/);
    // 主表容器留保底高度：组展开时压缩主表而不是把页面撑出滚动条。
    expect(publicTab).toContain("min-h-64");
    // 组内列表自己滚，页面不整体滚。
    expect(publicTab).toContain("max-h-72");
    expect(publicTab).toContain("overflow-y-auto");
  });

  it("上游模型页签：说明行固定，表格填满并内部滚动", () => {
    expect(upstreamTab).toContain('className="flex min-h-0 flex-1 flex-col gap-3"');
    expect(upstreamTab).toMatch(/<ModelsTable[\s\S]{0,120}?fill/);
  });

  it("价目页签：三段价目在页签内部滚动，表格高度受控", () => {
    expect(pricingTab).toContain('className="flex min-h-0 flex-1 flex-col gap-3"');
    expect(pricingTab).toContain('data-slot="pricing-sections"');
    expect(pricingTab).toContain("overflow-y-auto");
    // 表体高度压到视口比例，避免三段表格把第一段分页顶出屏幕。
    expect(pricingTab).toContain("table-responsive");
  });
});
