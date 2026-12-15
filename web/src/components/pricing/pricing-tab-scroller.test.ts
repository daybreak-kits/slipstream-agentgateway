import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { DataTable } from "@/components/data-table";
import type { TableColumn } from "@/lib/table-columns";

interface Row {
  id: string;
  name: string;
}

const columns: TableColumn<Row>[] = [{ key: "name", label: "名称", cell: (row) => row.name }];

/** SSR 渲染（node 环境没有 jsdom）：只看布局类，交互由页面冒烟覆盖。
 * 票 185：价目表并入通用数据表后，单滚动区靠 scroll="page" 表达。 */
function renderTable(): string {
  return renderToStaticMarkup(
    createElement(DataTable<Row>, {
      columns,
      data: [
        { id: "r1", name: "第一行" },
        { id: "r2", name: "第二行" },
      ],
      storageKey: "slipstream.cols.pricing-scroller-test",
      scroll: "page",
      emptyText: "没有数据",
      onClearFilters: () => undefined,
    }),
  );
}

const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

/** 纵向滚动类：出现一处就多一条滚动条（规范 6.2 每个方向同一时刻只能有一个滚动容器）。 */
const VERTICAL_SCROLL_CLASSES = ["overflow-y-auto", "table-responsive", "overflow-auto", "overflow-y-scroll"];

function verticalScrollerCount(markup: string): number {
  return VERTICAL_SCROLL_CLASSES.filter((name) => markup.includes(name)).length;
}

describe("价目表格（票 174：单滚动区，表体不自滚；票 185 并入通用数据表）", () => {
  it("表体不再自带纵向滚动，也不再套 table-responsive 的视口上限", () => {
    const html = renderTable();
    expect(html).not.toContain("table-responsive");
    expect(html).not.toContain("overflow-y-auto");
    expect(html).not.toContain("flex-1 overflow-y-auto");
  });

  it("表体保留保底高度，矮窗口下不塌成两三行", () => {
    expect(renderTable()).toContain("min-h-64");
  });

  it("横向滚动仍留在表体自身，不搬到外层", () => {
    expect(renderTable()).toContain("w-full overflow-x-auto");
  });
});

describe("价目页签（票 174：滚动只收在内容区一处）", () => {
  const pricingTab = read("./pricing-tab.tsx");

  it("页签根节点是纵向 flex，内容区吃满剩余高度（一屏布局）", () => {
    expect(pricingTab).toContain('className="flex min-h-0 flex-1 flex-col gap-3"');
  });

  it("内容区是唯一的纵向滚动容器", () => {
    expect(pricingTab).toContain('data-slot="pricing-sections"');
    expect(verticalScrollerCount(pricingTab)).toBe(1);
    expect(pricingTab).toContain("overflow-y-auto");
  });

  it("不再用选择器改写表体上限（旧实现把三段表体各自压成 30vh 的滚动区）", () => {
    expect(pricingTab).not.toContain("table-responsive");
    expect(pricingTab).not.toContain("30vh");
  });
});
