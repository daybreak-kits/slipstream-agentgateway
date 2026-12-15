import { createElement } from "react";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { DataTable } from "./data-table";
import type { TableColumn } from "@/lib/table-columns";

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

/** node 环境没有 localStorage：按用例注入一个最小的内存实现，观察真实读写键。 */
function withStorage<T>(entries: Record<string, string>, fn: (store: Map<string, string>) => T): T {
  const store = new Map(Object.entries(entries));
  const globalWithStorage = globalThis as unknown as { localStorage?: unknown };
  const previous = globalWithStorage.localStorage;
  globalWithStorage.localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
  };
  try {
    return fn(store);
  } finally {
    globalWithStorage.localStorage = previous;
  }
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

describe("列设置存储键升版与默认隐藏列（票 92，迁移语义见票 182）", () => {
  const hideableColumns = [
    { accessorKey: "name", header: "名称" },
    {
      accessorKey: "keyCount",
      header: "密钥数",
      cell: (ctx: { getValue: () => unknown }) => `KEYCOUNT:${String(ctx.getValue())}`,
    },
  ];
  const data = [{ id: "r1", name: "上游甲", keyCount: 3 }];

  it("defaultHidden 的列默认不渲染，但仍出现在列设置菜单里（否则勾不回来）", () => {
    withStorage({}, () => {
      const html = render({
        columns: hideableColumns,
        data,
        storageKey: "slipstream.cols.test",
        defaultHidden: ["keyCount"],
      });
      expect(html).not.toContain("KEYCOUNT:3");
      expect(html).toContain("列设置");
    });
  });

  it("列设置读取升级后的键；旧键（未带版本后缀）不再读", () => {
    // 旧键藏「名称」、新键藏「密钥数」：只认新键，说明首页即渲染名称列、密钥数列隐藏。
    withStorage(
      {
        "slipstream.cols.test": JSON.stringify(["name"]),
        "slipstream.cols.test.v2": JSON.stringify(["keyCount"]),
      },
      () => {
        const html = render({ columns: hideableColumns, data, storageKey: "slipstream.cols.test" });
        expect(html).toContain("上游甲");
        expect(html).not.toContain("KEYCOUNT:3");
      },
    );
  });

  it("只有旧键时迁移到新键并沿用旧设置，不重置用户的列显隐（票 182）", () => {
    withStorage({ "slipstream.cols.test": JSON.stringify(["keyCount"]) }, (store) => {
      const html = render({ columns: hideableColumns, data, storageKey: "slipstream.cols.test" });
      expect(html).not.toContain("KEYCOUNT:3");
      expect(store.get("slipstream.cols.test.v2")).toBe(JSON.stringify(["keyCount"]));
    });
  });

  it("不传 storageKey 时 defaultHidden 仍在当前会话生效", () => {
    const html = render({ columns: hideableColumns, data, defaultHidden: ["keyCount"] });
    expect(html).not.toContain("KEYCOUNT:3");
  });

  it("filterTags 槽位渲染在工具条下方、表格上方（结果上方显示已选条件）", () => {
    const html = render({
      columns,
      data: [{ id: "r1", name: "甲" }],
      filterTags: createElement("div", null, "已选条件：启用"),
    });
    expect(html).toContain("已选条件：启用");
    expect(html.indexOf("已选条件：启用")).toBeLessThan(html.indexOf("<table"));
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
    expect(html).not.toContain("min-h-48 flex-1 overflow-y-auto");
  });

  it("fill=true：根节点吃满剩余高度、表格容器内部滚动、分页固定在滚动区外", () => {
    const html = render({
      columns,
      data: [{ id: "r1", name: "甲" }],
      paging: serverPaging,
      fill: true,
    });
    expect(html).toContain("flex h-full min-h-0 flex-1 flex-col gap-2");
    expect(html).toContain("min-h-48 flex-1 overflow-y-auto");
    expect(html).not.toContain("table-responsive");
    // 分页条不参与收缩，始终贴在表格滚动区外侧底部。
    expect(html).toContain("bg-surface shrink-0");
  });
});

describe("服务端分页切换每页条数（票 92 回归）", () => {
  it("只由页面的 onPageSizeChange 处理，DataTable 不再补 onOffsetChange(0)", () => {
    // 页面级 URL 状态下两次写 URL 会互相覆盖：补调 onOffsetChange(0) 会用旧档位（页码回 1
    // 那次写出的旧 pageSize）覆盖刚选的新档位，实测每页行数选 50 后 URL 又回到默认 25。
    // 现有 server 分页页面都在自己的 onPageSizeChange 里把页码/偏移回第 1 页。
    const source = readFileSync(new URL("./data-table.tsx", import.meta.url), "utf8");
    const start = source.indexOf("onPageSizeChange={(size) => {");
    expect(start).toBeGreaterThan(-1);
    const block = source.slice(start, source.indexOf("}}", start));
    expect(block).toContain("serverPaging.onPageSizeChange(size)");
    expect(block).not.toContain("onOffsetChange");
  });
});

describe("列设置挂到页面占位节点（日志页筛选行）", () => {
  it("传 columnSettingsPortal 时 DataTable 不渲染列设置，也不留空工具条", () => {
    const html = render({
      columns,
      data: [{ id: "r1", name: "甲" }],
      storageKey: "slipstream.cols.portal-test",
      columnSettingsPortal: "logs-column-settings",
    });
    // 菜单挂到页面节点里（服务端渲染没有 DOM，effect 取不到目标），表格自己不画按钮；
    // 工具条整行都不渲染，否则搬走后会在表格上方留一条空行。
    expect(html).not.toContain("列设置");
    expect(html).not.toContain("flex flex-wrap items-center gap-2");
  });

  it("不传 portal 时列设置仍在自己的工具条（其它页面行为不变）", () => {
    const html = render({
      columns,
      data: [{ id: "r1", name: "甲" }],
      storageKey: "slipstream.cols.portal-test",
    });
    expect(html).toContain("列设置");
    expect(html).toContain("flex flex-wrap items-center gap-2");
  });
});
describe("票 185：三套表格合并后的共用能力（模型表 / 价目表并入 DataTable）", () => {
  const serverPaging = {
    mode: "server" as const,
    offset: 0,
    pageSize: 25,
    total: 0,
    onOffsetChange: () => undefined,
    onPageSizeChange: () => undefined,
  };

  it("页面可以直接用 TableColumn 形态声明列（key/label/cell），不再需要专用表格组件", () => {
    const plainColumns: TableColumn<Row>[] = [
      { key: "name", label: "名称", cell: (row) => "PLAIN:" + row.name },
      { key: "amount", label: "金额", align: "right", numeric: true, cell: () => "1.00" },
    ];
    const html = render({
      columns: plainColumns,
      data: [{ id: "r1", name: "甲" }],
      storageKey: "slipstream.cols.plain-columns",
      paging: serverPaging,
    });
    expect(html).toContain("PLAIN:甲");
    // 列设置菜单按 label 列出可隐藏列（表头是函数也能拿到名字）。
    expect(html).toContain("列设置");
    expect(html).toContain("text-right");
  });

  it("无匹配空态：有筛选条件且当前为空时换成它，并给「清除筛选」出口", () => {
    const html = render({
      columns,
      data: [],
      paging: { ...serverPaging, search: "zzz", onSearchChange: () => undefined },
      noMatch: { title: "没有匹配的行", description: "换个关键词，或清除筛选查看全部。" },
      onClearFilters: () => undefined,
    });
    expect(html).toContain("没有匹配的行");
    expect(html).toContain("清除筛选");
  });

  it("没有筛选条件时仍是普通空态，不误报「没有匹配」", () => {
    const html = render({
      columns,
      data: [],
      paging: serverPaging,
      emptyText: "还没有配价",
      noMatch: { title: "没有匹配的行" },
      onClearFilters: () => undefined,
    });
    expect(html).toContain("还没有配价");
    expect(html).not.toContain("没有匹配的行");
  });

  it("fillFloor=false：填满模式不再给 3 行下限（模型页签自己留保底）", () => {
    const html = render({
      columns,
      data: [{ id: "r1", name: "甲" }],
      paging: serverPaging,
      fill: true,
      fillFloor: false,
    });
    expect(html).toContain("min-h-0 flex-1 overflow-y-auto");
    expect(html).not.toContain("min-h-48 flex-1 overflow-y-auto");
  });

  it('scroll="page"：表体不自滚，交给页面容器滚（价目页票 174 口径）', () => {
    const html = render({
      columns,
      data: [{ id: "r1", name: "甲" }],
      paging: serverPaging,
      scroll: "page",
    });
    expect(html).toContain("min-h-64");
    expect(html).not.toContain("table-responsive");
    expect(html).not.toContain("flex-1 overflow-y-auto");
  });

  it("bodyView：表体与分页换成页面视图，搜索与行尾动作让位，列设置禁用", () => {
    const html = render({
      columns,
      data: [{ id: "r1", name: "甲" }],
      storageKey: "slipstream.cols.body-view",
      paging: {
        ...serverPaging,
        search: "",
        onSearchChange: () => undefined,
        searchPlaceholder: "搜索模型名或上游",
        toolbarEnd: createElement("button", null, "批量配价"),
      },
      bodyView: createElement("div", null, "JSON-BODY"),
      viewToggle: createElement("button", null, "表格视图"),
    });
    expect(html).toContain("JSON-BODY");
    expect(html).not.toContain('data-testid="data-table-body"');
    expect(html).not.toContain("搜索模型名或上游");
    expect(html).not.toContain("批量配价");
    expect(html).toContain("表格视图");
    expect(html).toContain('title="JSON 视图下没有可配置的列"');
  });

  it("行点击统一排除行内控件（勾选框/链接/按钮/菜单项不冒泡成行点击）", () => {
    const source = readFileSync(new URL("./data-table.tsx", import.meta.url), "utf8");
    expect(source).toContain("ROW_CLICK_EXCLUDE");
    expect(source).toContain("closest(ROW_CLICK_EXCLUDE)");
  });

  it("价目旧分段 map 可经 storageLegacy 迁移到分段页面键（票 182 / 185）", () => {
    withStorage({ "slipstream.cols.pricing": JSON.stringify({ upstream: ["price"] }) }, (store) => {
      const html = render({
        columns: [
          { key: "name", label: "名称", cell: () => "甲" },
          { key: "price", label: "单价", cell: () => "PRICE:9.9" },
        ],
        data: [{ id: "r1", name: "甲" }],
        storageKey: "slipstream.cols.pricing.upstream",
        storageLegacy: { key: "slipstream.cols.pricing", section: "upstream" },
      });
      expect(html).not.toContain("PRICE:9.9");
      expect(store.get("slipstream.cols.pricing.upstream.v2")).toBe(JSON.stringify(["price"]));
    });
  });

  it("TableColumn 的 identifier 折进 meta：标识列拿到窄屏上限，且不产生左冻结（维护者 2026-12-15）", () => {
    const html = render({
      columns: [
        { key: "name", label: "名称", cell: () => "甲", identifier: true, width: "13rem" },
        { key: "other", label: "其它", cell: () => "乙" },
      ],
      data: [{ id: "r1", name: "甲" }],
    });
    // 上层 TableColumn 一旦漏折 identifier，375 档第一列就没有上限（实测 268px，把其它列挤出屏）。
    expect(html).toContain("max-sm:[max-width:var(--col-narrow-min)]");
    expect(html).toContain("--col-narrow-min");
    expect(html).not.toContain("lg:sticky lg:left-0");
  });
});
