import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { DataTable } from "@/components/data-table";
import type { TableColumn } from "@/lib/table-columns";

interface Row {
  id: string;
  name: string;
}

const columns: TableColumn<Row>[] = [{ key: "name", label: "名称", cell: (row) => row.name }];

/** SSR 渲染（node 环境没有 jsdom）：只验证布局类，交互由页面冒烟覆盖。
 * 票 185：模型表并入通用数据表后，这组布局断言守着同一条回归线。 */
function renderTable(props: Partial<ComponentProps<typeof DataTable<Row>>> = {}): string {
  return renderToStaticMarkup(
    createElement(DataTable<Row>, {
      columns,
      data: [{ id: "r1", name: "第一行" }],
      storageKey: "slipstream.cols.models-layout-test",
      emptyText: "没有数据",
      onClearFilters: () => undefined,
      ...props,
    }),
  );
}

const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

describe("模型表默认模式（票 86 回归：不传 fill 时渲染不变）", () => {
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

describe("模型表填满模式（票 86 一屏布局；票 185 填满两档）", () => {
  it("根节点纵向 flex 吃满剩余高度，表体在 flex-1 区域内自己滚", () => {
    const html = renderTable({ fill: true });
    expect(html).toContain('class="flex h-full min-h-0 flex-1 flex-col gap-2"');
    // 默认档保留 3 行保底（票 125）：min-h-48。
    expect(html).toContain("min-h-48 flex-1 overflow-y-auto");
    expect(html).not.toContain("table-responsive");
    expect(html).not.toContain("space-y-2");
  });

  it("容器自己留了保底高度时传 fillFloor={false}，表体不再叠下限（模型页签 min-h-64）", () => {
    const html = renderTable({ fill: true, fillFloor: false });
    expect(html).toContain("min-h-0 flex-1 overflow-y-auto");
    expect(html).not.toContain("min-h-48");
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

describe("模型管理页列表对齐（票 93：规范 6.7 / 8.2 / 13 / 18）", () => {
  const modelsPage = read("../../pages/models.tsx");
  const publicTab = read("./public-models-tab.tsx");
  const upstreamTab = read("./upstream-models-tab.tsx");
  const clientKeysPage = read("../../pages/client_keys.tsx");

  it("页头唯一主操作按当前页签渲染，且页面认识 ?new=1（读一次后从地址去掉）", () => {
    expect(modelsPage).toContain("新建公开模型");
    expect(modelsPage).toContain("登记上游模型");
    expect(modelsPage).toContain("actions={headerActions}");
    // ?new=1 只有一份实现：页面只用 lib 里的 hook，不再各自抄 effect / ref / setSearchParams。
    expect(modelsPage).toContain(
      'import { useOpenNewFromQuery } from "@/lib/use-open-new-from-query"',
    );
    expect(modelsPage).toContain("useOpenNewFromQuery(openNew)");
    expect(modelsPage).not.toContain('searchParams.get("new")');
    // 上游模型的新建是抽屉：页头通过信号让页签打开，不在页面里重写抽屉动作。
    expect(modelsPage).toContain("<UpstreamModelsTab newRequest={newRequest} />");
    expect(upstreamTab).toContain("newRequest");
    expect(upstreamTab).toContain("handledNewRequest");
  });

  it("两个模型页签的列设置存储键分开（不再共用 slipstream.cols.models）", () => {
    expect(publicTab).toContain('storageKey="slipstream.cols.models.public"');
    expect(upstreamTab).toContain('storageKey="slipstream.cols.models.upstream"');
    expect(publicTab).not.toContain("tabKey=");
    expect(upstreamTab).not.toContain("tabKey=");
  });

  it("上游模型页签默认隐藏「被引用」，两个页签都不超过默认列上限", () => {
    // 上游：选择 + 模型/上游 + 类型/来源 + 公开状态 + 价格 + 参数 + 操作 = 7（含操作列此时隐藏了 targets）
    expect(upstreamTab).toContain('defaultHidden={["targets"]}');
    expect(publicTab).not.toContain("defaultHidden=");
  });

  it("两个模型页签的标识列在最左并用 identifier 标记（不冻结）", () => {
    for (const source of [publicTab, upstreamTab]) {
      expect(source).toContain('identifier: true');
      expect(source).toContain('width: "13rem"');
    }
  });

  it("两个模型页签的搜索/排序/翻页进 URL，已选条件以标签展示", () => {
    for (const source of [publicTab, upstreamTab]) {
      expect(source).toContain("useListUrlState(");
      expect(source).toContain("filterTags={<FilterTags");
      expect(source).toContain("onClearAll={listState.clearFilters}");
      expect(source).toContain('listState.setFilter("q", value)');
      expect(source).toContain("listState.setSort");
    }
    expect(publicTab).toContain("filterEmptyDescription(");
    expect(publicTab).toContain("currentFilterSentence(");
    expect(upstreamTab).toContain("filterEmptyDescription(");
  });

  it("连接密钥列表：新建进页头、?new=1 打开弹窗、筛选与排序进 URL、标识列在最左", () => {
    expect(clientKeysPage).toContain("新建密钥");
    expect(clientKeysPage).toContain(
      'import { useOpenNewFromQuery } from "@/lib/use-open-new-from-query"',
    );
    expect(clientKeysPage).toContain("useOpenNewFromQuery(openIssue)");
    expect(clientKeysPage).not.toContain('searchParams.get("new")');
    expect(clientKeysPage).toContain("setIssueOpen(true)");
    expect(clientKeysPage).toContain("useListUrlState(");
    expect(clientKeysPage).toContain("filterTags={<FilterTags");
    expect(clientKeysPage).toContain('identifier: true');
    // 新建入口不再挂在表格工具条上（只留页头这一个）。
    expect(clientKeysPage).not.toContain("toolbarEnd:");
  });
});

describe("模型管理页三个页签的一屏布局接线（票 86）", () => {
  const modelsPage = read("../../pages/models.tsx");
  const publicTab = read("./public-models-tab.tsx");
  const upstreamTab = read("./upstream-models-tab.tsx");

  it("页面根节点是纵向 flex，页头固定，页签用 TabBar 且只挂当前页签", () => {
    expect(modelsPage).toContain('className="flex h-full min-h-0 flex-col gap-4"');
    expect(modelsPage).toContain("shrink-0");
    // 票 193：页面页签统一 TabBar；只挂当前页签的内容——隐藏页签的表格留在 DOM 里会让
    // [data-slot="table-wrap"] 与工具条「筛选」出现多份（响应式矩阵 375/768 四例）。
    expect(modelsPage).toContain("<TabBar");
    expect(modelsPage).toContain('ariaLabel="模型管理分区"');
    expect(modelsPage).toMatch(/active === "public" \? <PublicModelsTab/);
    expect(modelsPage).not.toContain('"hidden"');
  });

  it("公开模型页签：主表吃剩余高度并内部滚动，自动注册组在主表下方自己滚", () => {
    expect(publicTab).toContain('className="flex min-h-0 flex-1 flex-col gap-3"');
    expect(publicTab).toMatch(/<DataTable[\s\S]{0,120}?fill/);
    // 主表容器留保底高度：组展开时压缩主表而不是把页面撑出滚动条。
    expect(publicTab).toContain("min-h-64");
    // 组内列表自己滚，页面不整体滚。
    expect(publicTab).toContain("max-h-72");
    expect(publicTab).toContain("overflow-y-auto");
  });

  it("上游模型页签：说明行固定，表格填满并内部滚动", () => {
    expect(upstreamTab).toContain('className="flex min-h-0 flex-1 flex-col gap-3"');
    expect(upstreamTab).toMatch(/<DataTable[\s\S]{0,120}?fill/);
  });

});

describe("模型页列定义引用在渲染间稳定（票 148）", () => {
  const publicTab = read("./public-models-tab.tsx");
  const upstreamTab = read("./upstream-models-tab.tsx");

  // 列定义是 DataTable 的 useMemo 依赖之一：每次渲染新建数组会让 visibleColumns 与
  // 整表列设置一起重算。两处都必须由 useMemo 产出，否则回到「每 30 秒轮询重建列定义」。
  it("公开模型页签的列定义来自 useMemo，不再每次渲染新建", () => {
    expect(publicTab).toMatch(/const columns = useMemo/);
    expect(publicTab).not.toContain("const columns: TableColumn<PublicModel>[] = [");
  });

  it("上游模型页签的列定义同样来自 useMemo", () => {
    expect(upstreamTab).toMatch(/const columns = useMemo/);
    expect(upstreamTab).not.toContain("const columns: TableColumn<UpstreamModel>[] = [");
  });

  it("自动组取数只有 loadAutoGroupPages 一处（并发与按需触发同源）", () => {
    expect(publicTab).toContain("loadAutoGroupPages(");
    // 组件里不再自己拼串行分页链。
    expect(publicTab).not.toContain("for (const offset of autoPageOffsets");
  });
});
