import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { DataTable } from "./data-table";

interface Row {
  id: string;
  name: string;
}

const columns = [{ accessorKey: "name", header: "名称" }];
const Table = DataTable<Row>;

/** SSR 渲染（node 环境没有 jsdom）：只验证首屏结构与文案，交互仍由页面冒烟覆盖。 */
function render(props: Parameters<typeof Table>[0]): string {
  return renderToStaticMarkup(createElement(Table, props));
}

describe("DataTable 服务端模式（票 52）", () => {
  it("只显示当前页数据，并在分页条写「1 万条以上」", () => {
    const html = render({
      columns,
      data: [{ id: "r1", name: "第一页第一行" }],
      paging: {
        mode: "server",
        offset: 0,
        pageSize: 25,
        total: 10_000,
        totalCapped: true,
        onOffsetChange: () => undefined,
        onPageSizeChange: () => undefined,
      },
    });
    expect(html).toContain("第一页第一行");
    expect(html).toContain("总计 1 万条以上");
  });

  it("服务端搜索与页面自己的筛选控件都渲染在工具条里", () => {
    const html = render({
      columns,
      data: [],
      paging: {
        mode: "server",
        offset: 0,
        pageSize: 25,
        total: 3,
        search: "",
        onSearchChange: () => undefined,
        searchPlaceholder: "搜索名称",
        toolbar: createElement("span", null, "状态筛选"),
        onOffsetChange: () => undefined,
        onPageSizeChange: () => undefined,
      },
    });
    expect(html).toContain("搜索名称");
    expect(html).toContain("状态筛选");
    expect(html).toContain("总计 3 条");
  });

  it("服务端排序只在 sortableColumns 里的列上出现可点表头", () => {
    const html = render({
      columns: [
        { accessorKey: "name", header: "名称" },
        { accessorKey: "id", header: "编号" },
      ],
      data: [],
      paging: {
        mode: "server",
        offset: 0,
        pageSize: 25,
        total: 0,
        sort: { columnId: "name", direction: "desc" },
        sortableColumns: ["name"],
        onSortChange: () => undefined,
        onOffsetChange: () => undefined,
        onPageSizeChange: () => undefined,
      },
    });
    // 名称列处于降序，aria-sort 标明方向；编号列不在清单里，没有 aria-sort。
    expect(html).toContain('aria-sort="descending"');
    expect(html.match(/aria-sort=/g) ?? []).toHaveLength(1);
  });

  it("client 模式仍按本地数据切页（几行的小表不强制走服务端）", () => {
    const html = render({
      columns,
      data: [
        { id: "r1", name: "甲" },
        { id: "r2", name: "乙" },
      ],
      pageSize: 25,
    });
    expect(html).toContain("甲");
    expect(html).toContain("总计 2 条");
  });
});
