import { createElement, type ComponentProps } from "react";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { DataTable } from "./data-table";
import type { TableColumn } from "@/lib/table-columns";

/**
 * 捕获表格渲染出来的表头与行属性：排序与行点击的处理器就在这两处。
 * 源码正则断言不构成行为证据（票 185 回归），组件级用例直接调用组件真实产出的处理器。
 */
const captured = vi.hoisted(() => ({
  headers: [] as Array<Record<string, unknown>>,
  rows: [] as Array<Record<string, unknown>>,
}));
vi.mock("@/components/ui/table", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui/table")>();
  const react = await import("react");
  return {
    ...actual,
    TH: (props: ComponentProps<typeof actual.TH>) => {
      captured.headers.push(props as unknown as Record<string, unknown>);
      return react.createElement(actual.TH, props);
    },
    TR: (props: ComponentProps<typeof actual.TR>) => {
      captured.rows.push(props as unknown as Record<string, unknown>);
      return react.createElement(actual.TR, props);
    },
  };
});

interface Row {
  id: string;
  name: string;
  /** 密钥数：列设置用例的第二列用；其它用例的数据里没有这个字段。 */
  keyCount?: number;
}

/**
 * 页面列一律写 TableColumn（维护者 2026-12-16 裁定：DataTable 不再对外适配 TanStack 的
 * ColumnDef）：key = 列 id、label = 表头文案、cell 收到行对象；原来能排的列补 sortable + sortValue。
 */
const columns: TableColumn<Row>[] = [
  {
    key: "name",
    label: "名称",
    cell: (row) => row.name,
    sortable: true,
    sortValue: (row) => row.name,
  },
];
const Table = DataTable<Row>;

/** SSR 渲染（node 环境没有 jsdom）：只验证首屏结构与文案，交互仍由页面冒烟覆盖。 */
function render(props: Parameters<typeof Table>[0]): string {
  return renderToStaticMarkup(createElement(Table, props));
}

/**
 * 最小 DOM 替身：node 环境没有 jsdom，closest 只按标签名与 role 匹配
 * （ROW_CLICK_EXCLUDE 就是标签名与 [role='…'] 两类选择器）。
 */
interface FakeElement {
  tagName: string;
  role?: string;
  parent: FakeElement | null;
  closest(selector: string): FakeElement | null;
}

function fakeElement(
  tagName: string,
  role?: string,
  parent: FakeElement | null = null,
): FakeElement {
  const element: FakeElement = {
    tagName: tagName.toUpperCase(),
    role,
    parent,
    closest(selector: string) {
      const parts = selector.split(",").map((part) => part.trim());
      let node: FakeElement | null = element;
      while (node) {
        for (const part of parts) {
          const roleMatch = /^\[role='(.+)'\]$/.exec(part);
          if (roleMatch) {
            if (node.role === roleMatch[1]) return node;
          } else if (node.tagName === part.toUpperCase()) {
            return node;
          }
        }
        node = node.parent;
      }
      return null;
    },
  };
  return element;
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
        {
          key: "name",
          label: "名称",
          cell: (row) => row.name,
          sortable: true,
          sortValue: (row) => row.name,
        },
        {
          key: "id",
          label: "编号",
          cell: (row) => row.id,
          sortable: true,
          sortValue: (row) => row.id,
        },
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

  it("默认是紧凑档 32px（h-8，票 185 恢复的紧凑档），不改成两行式", () => {
    const html = render({ columns, data: rows });
    expect(html).toContain("h-8");
    expect(html).not.toContain("table-row-two-line");
  });
});

describe("行距档位（票 185 回归：迁走表格的表头从紧凑档 h-8 漂到 h-10）", () => {
  const rows = [{ id: "r1", name: "甲" }];

  /** 只看表头与表体的行高档位（分页条里的按钮也是 h-8，不能整段 HTML 匹配）。 */
  function tiers(html: string): { th: string; td: string } {
    return {
      th: (html.match(/<th\s[^>]*class="[^"]*"/) ?? [])[0] ?? "",
      td: (html.match(/<td\s[^>]*class="[^"]*"/) ?? [])[0] ?? "",
    };
  }

  it("默认是紧凑档：表头与表体同档 h-8（与合并前基线一致）", () => {
    const { th, td } = tiers(render({ columns, data: rows }));
    expect(/(?<![\w-])h-8(?![\w-])/.test(th)).toBe(true);
    expect(/(?<![\w-])h-8(?![\w-])/.test(td)).toBe(true);
    expect(/(?<![\w-])h-10(?![\w-])/.test(th + td)).toBe(false);
  });

  it("density=regular：表头与表体同档 h-10（票 185 之前就是这一档的表）", () => {
    const { th, td } = tiers(render({ columns, data: rows, density: "regular" }));
    expect(/(?<![\w-])h-10(?![\w-])/.test(th)).toBe(true);
    expect(/(?<![\w-])h-10(?![\w-])/.test(td)).toBe(true);
    expect(/(?<![\w-])h-8(?![\w-])/.test(th + td)).toBe(false);
  });
});

describe("列设置存储键升版与默认隐藏列（票 92；2026-12-16 裁定不做旧键兼容）", () => {
  const hideableColumns: TableColumn<Row>[] = [
    {
      key: "name",
      label: "名称",
      cell: (row) => row.name,
      sortable: true,
      sortValue: (row) => row.name,
    },
    {
      key: "keyCount",
      label: "密钥数",
      cell: (row) => `KEYCOUNT:${String(row.keyCount)}`,
      sortable: true,
      sortValue: (row) => row.keyCount ?? null,
    },
  ];
  const data: Row[] = [{ id: "r1", name: "上游甲", keyCount: 3 }];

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

describe("自定义工具条行（renderToolbar：页面自绘批量栏，列设置并入同一行）", () => {
  it("传 renderToolbar 时把列设置菜单交给调用方摆位，不再自建工具条行", () => {
    const html = render({
      columns,
      data: [{ id: "r1", name: "甲" }],
      storageKey: "slipstream.cols.render-toolbar",
      renderToolbar: (columnSettings) =>
        createElement(
          "div",
          { "data-slot": "custom-toolbar-row" },
          createElement("span", null, "自定义批量栏"),
          columnSettings,
        ),
    });
    const rowStart = html.indexOf('data-slot="custom-toolbar-row"');
    const settingsAt = html.indexOf('aria-label="列设置"');
    expect(rowStart).toBeGreaterThan(-1);
    expect(settingsAt).toBeGreaterThan(rowStart);
    expect(html.indexOf("自定义批量栏")).toBeLessThan(settingsAt);
    expect((html.match(/aria-label="列设置"/g) ?? [])).toHaveLength(1);
    expect(html).not.toContain('data-slot="toolbar-filters"');
  });

  it("自定义工具条里的列设置仍由 DataTable 持有：bodyView 时禁用并写明原因", () => {
    const html = render({
      columns,
      data: [{ id: "r1", name: "甲" }],
      storageKey: "slipstream.cols.render-toolbar-body-view",
      bodyView: createElement("div", null, "JSON-BODY"),
      renderToolbar: (columnSettings) =>
        createElement("div", { "data-slot": "custom-toolbar-row" }, columnSettings),
    });
    const rowStart = html.indexOf('data-slot="custom-toolbar-row"');
    const settingsAt = html.indexOf('aria-label="列设置"');
    expect(rowStart).toBeGreaterThan(-1);
    expect(settingsAt).toBeGreaterThan(rowStart);
    const trigger = /<button[^>]*aria-label="列设置"[^>]*>/.exec(html)?.[0] ?? "";
    expect(trigger).toContain('disabled=""');
    expect(trigger).toContain('title="JSON 视图下没有可配置的列"');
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

  it("服务端排序按列声明的 sortKey 判定：列 id 与后端字段不同名的列也能点表头", () => {
    captured.headers.length = 0;
    const sorts: Array<{ columnId: string; direction: "asc" | "desc" } | null> = [];
    render({
      // 价目表的模型列：列 id 是 model，后端排序字段是 name。
      columns: [{ key: "model", label: "模型", sortable: true, sortKey: "name", cell: () => "甲" }],
      data: [],
      paging: {
        mode: "server",
        offset: 0,
        pageSize: 25,
        total: 0,
        sort: null,
        sortableColumns: ["name"],
        onSortChange: (next) => sorts.push(next),
        onOffsetChange: () => undefined,
        onPageSizeChange: () => undefined,
      },
    });
    const header = captured.headers[0];
    expect(header).toBeDefined();
    // 表头可点：处理器交给页面，页面拿到的排序状态用后端字段名（sortKey），不是列 id。
    const toggle = header?.onClick as (() => void) | undefined;
    expect(toggle).toBeTypeOf("function");
    toggle?.();
    expect(sorts).toEqual([{ columnId: "name", direction: "asc" }]);
  });

  it("服务端模式没有 onClearFilters 时不渲染「没有匹配」分支，退回页面自己的空态", () => {
    const html = render({
      columns,
      data: [],
      paging: {
        mode: "server",
        offset: 0,
        pageSize: 25,
        total: 0,
        search: "zzz",
        onSearchChange: () => undefined,
        onOffsetChange: () => undefined,
        onPageSizeChange: () => undefined,
      },
      emptyText: "没有匹配的上游渠道",
      emptyDescription: "换个关键词，或清除筛选条件重试。",
      noMatch: { title: "没有匹配的数据" },
    });
    // 页面自己的空态与出口留着。
    expect(html).toContain("没有匹配的上游渠道");
    expect(html).not.toContain("没有匹配的数据");
    // 不渲染那个点了没反应的「清除筛选」按钮（服务端模式下表格清不掉页面侧的筛选）。
    expect(html).not.toContain(">清除筛选<");
  });

  it("页面给了 onClearFilters 才渲染「没有匹配」分支与清除出口", () => {
    const html = render({
      columns,
      data: [],
      paging: {
        mode: "server",
        offset: 0,
        pageSize: 25,
        total: 0,
        search: "zzz",
        onSearchChange: () => undefined,
        onOffsetChange: () => undefined,
        onPageSizeChange: () => undefined,
      },
      emptyText: "还没有配价",
      noMatch: { title: "没有匹配的数据" },
      onClearFilters: () => undefined,
    });
    expect(html).toContain("没有匹配的数据");
    expect(html).toContain("清除筛选");
    expect(html).not.toContain("还没有配价");
  });

  it("行点击统一排除行内控件（勾选框/链接/按钮/菜单项不冒泡成行点击）", () => {
    captured.rows.length = 0;
    const clicked: string[] = [];
    render({
      columns: [
        { key: "name", label: "名称", cell: () => "甲" },
        { key: "actions", label: "操作", hideable: false, sticky: "right", cell: () => "编辑" },
      ],
      data: [{ id: "r1", name: "甲" }],
      onRowClick: (row) => clicked.push(row.id),
    });
    const row = captured.rows.find((props) => typeof props.onClick === "function");
    const handler = row?.onClick as ((event: { target: unknown }) => void) | undefined;
    expect(handler).toBeTypeOf("function");
    // 行内链接：自己处理点击，不冒泡成整行跳转。
    handler?.({ target: fakeElement("a", undefined, fakeElement("td", undefined, fakeElement("tr"))) });
    expect(clicked).toHaveLength(0);
    // 行内勾选框与菜单项同样排除。
    handler?.({
      target: fakeElement("span", "checkbox", fakeElement("td", undefined, fakeElement("tr"))),
    });
    expect(clicked).toHaveLength(0);
    // 普通单元格：触发整行跳转。
    handler?.({ target: fakeElement("td", undefined, fakeElement("tr")) });
    expect(clicked).toEqual(["r1"]);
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

describe("DataTable 的 FB-13 刷新失败与 RED-04 键盘排序", () => {
  it("已有旧行时刷新失败：保留旧行、显示可能过期与重试，不再用错误行替换表体", () => {
    const html = render({
      columns,
      data: [{ id: "r1", name: "上次成功的旧行" }],
      error: "网络中断",
      onRetry: () => undefined,
    });
    expect(html).toContain("上次成功的旧行");
    expect(html).toContain("刷新失败，数据可能已过期");
    expect(html).toContain("网络中断");
    expect(html).toContain("重试");
    expect(html).toContain('data-testid="data-table-stale"');
    expect(html).not.toContain("加载失败：网络中断");
  });

  it("首次失败没有任何旧数据：仍进入加载失败错误态并给重试", () => {
    const html = render({ columns, data: undefined, error: "首次请求超时", onRetry: () => undefined });
    expect(html).toContain("加载失败：首次请求超时");
    expect(html).toContain("重试");
    expect(html).not.toContain('data-testid="data-table-stale"');
  });

  it("旧的成功结果为空数组时，hasData 能区分「空数据刷新失败」与首次失败", () => {
    const staleEmpty = render({ columns, data: [], hasData: true, error: "网络中断", onRetry: () => undefined });
    expect(staleEmpty).toContain("刷新失败，数据可能已过期");
    expect(staleEmpty).toContain("暂无数据");
    expect(staleEmpty).not.toContain("加载失败：网络中断");
    // 没有显式 hasData 且 data=[] 的旧调用仍保持首次错误语义，不被猜测成缓存。
    const initialEmpty = render({ columns, data: [], error: "首次失败" });
    expect(initialEmpty).toContain("加载失败：首次失败");
    expect(initialEmpty).not.toContain('data-testid="data-table-stale"');
  });

  it("可排序列头内部提供可聚焦 role=button；Enter/Space 走同一排序，IME 组字不触发", () => {
    captured.headers.length = 0;
    const sorts: Array<{ columnId: string; direction: "asc" | "desc" } | null> = [];
    render({
      columns: [{ key: "model", label: "模型", sortable: true, sortKey: "name", cell: () => "甲" }],
      data: [{ id: "r1", name: "甲" }],
      paging: {
        mode: "server",
        offset: 0,
        pageSize: 25,
        total: 1,
        sort: null,
        sortableColumns: ["name"],
        onSortChange: (next) => sorts.push(next),
        onOffsetChange: () => undefined,
        onPageSizeChange: () => undefined,
      },
    });
    const header = captured.headers[0] as { children?: { props?: Record<string, unknown> } } | undefined;
    const trigger = header?.children?.props as
      | { role?: string; tabIndex?: number; onKeyDown?: (event: Record<string, unknown>) => void }
      | undefined;
    expect(trigger?.role).toBe("button");
    expect(trigger?.tabIndex).toBe(0);
    expect(trigger?.onKeyDown).toBeTypeOf("function");
    const enter = { key: "Enter", preventDefault: vi.fn(), nativeEvent: { isComposing: false } };
    trigger?.onKeyDown?.(enter);
    expect(enter.preventDefault).toHaveBeenCalledOnce();
    expect(sorts).toEqual([{ columnId: "name", direction: "asc" }]);
    const space = { key: " ", preventDefault: vi.fn(), nativeEvent: { isComposing: false } };
    trigger?.onKeyDown?.(space);
    expect(space.preventDefault).toHaveBeenCalledOnce();
    expect(sorts).toHaveLength(2);
    // 输入法组合中的 Enter 与老内核 keyCode 229 只用于选词，不排序也不抢默认行为。
    const ime = { key: "Enter", preventDefault: vi.fn(), nativeEvent: { isComposing: true } };
    trigger?.onKeyDown?.(ime);
    trigger?.onKeyDown?.({ key: "Enter", preventDefault: vi.fn(), keyCode: 229 });
    expect(ime.preventDefault).not.toHaveBeenCalled();
    expect(sorts).toHaveLength(2);
    // 非激活键不消费默认行为。
    const tab = { key: "Tab", preventDefault: vi.fn() };
    trigger?.onKeyDown?.(tab);
    expect(tab.preventDefault).not.toHaveBeenCalled();
    expect(sorts).toHaveLength(2);
  });
});
