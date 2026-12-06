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

  it("工具栏右端动作与列设置排在同一行（权限裁剪后右侧不留空档，R02-010）", () => {
    const html = render({
      columns,
      data: [],
      storageKey: "slipstream.cols.test",
      paging: {
        mode: "server",
        offset: 0,
        pageSize: 25,
        total: 0,
        search: "",
        onSearchChange: () => undefined,
        searchPlaceholder: "搜索名称",
        toolbar: createElement("span", null, "状态筛选"),
        toolbarEnd: createElement("button", null, "新建密钥"),
        searchGrow: true,
        onOffsetChange: () => undefined,
        onPageSizeChange: () => undefined,
      },
    });
    // 页面主按钮进入工具条右端（不再单独占一行、把左侧留白留在上面）。
    expect(html).toContain("新建密钥");
    expect(html.indexOf("新建密钥")).toBeGreaterThan(html.indexOf("搜索名称"));
    expect(html.indexOf("列设置")).toBeGreaterThan(html.indexOf("新建密钥"));
    // 空位交给搜索框伸展，而不是留在右侧。
    expect(html).toContain("flex-1");
  });

  it("未声明 searchGrow 时保持原来的搜索框宽度与工具条布局", () => {
    const html = render({
      columns,
      data: [],
      paging: {
        mode: "server",
        offset: 0,
        pageSize: 25,
        total: 0,
        search: "",
        onSearchChange: () => undefined,
        searchPlaceholder: "搜索名称",
        onOffsetChange: () => undefined,
        onPageSizeChange: () => undefined,
      },
    });
    expect(html).toContain("max-w-64");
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

describe("DataTable 两行式行高（W10 票67）", () => {
  const rows = [{ id: "r1", name: "甲" }];

  it("rowHeight=two-line 时数据行使用 52px 行类", () => {
    const html = render({ columns, data: rows, rowHeight: "two-line" });
    expect(html).toContain("table-row-two-line");
  });

  it("默认是单行 40px（h-10，规范 4.3），不改成两行式", () => {
    const html = render({ columns, data: rows });
    expect(html).toContain("h-10");
    expect(html).not.toContain("table-row-two-line");
  });
});

describe("DataTable 填满模式（票 80）", () => {
  const serverPaging = {
    mode: "server" as const,
    offset: 0,
    pageSize: 25,
    total: 120,
    onOffsetChange: () => undefined,
    onPageSizeChange: () => undefined,
  };

  it("默认不传 fill：根节点保持 space-y-2、表体仍用 table-responsive 上限", () => {
    const html = render({ columns, data: [{ id: "r1", name: "甲" }], paging: serverPaging });
    expect(html).toContain("space-y-2");
    expect(html).not.toContain("flex h-full min-h-0 flex-1 flex-col gap-2");
    expect(html).toContain("table-responsive");
    expect(html).not.toContain("min-h-0 flex-1 overflow-y-auto");
  });

  it("fill=true：根节点吃满剩余高度、表格容器内部滚动、分页固定在滚动区外", () => {
    const html = render({
      columns,
      data: [{ id: "r1", name: "甲" }],
      paging: serverPaging,
      fill: true,
    });
    expect(html).toContain("flex h-full min-h-0 flex-1 flex-col gap-2");
    expect(html).toContain("min-h-0 flex-1 overflow-y-auto");
    expect(html).not.toContain("table-responsive");
    // 分页条不参与收缩，始终贴在表格滚动区外侧底部。
    expect(html).toContain("bg-surface shrink-0");
  });
});
