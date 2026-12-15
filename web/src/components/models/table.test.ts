import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ModelsTable, type ModelColumn, type ModelTableServer } from "./table";

/**
 * W11 票82 遗留 1：服务端搜索下的空态文案。
 *
 * 表格缺省说「没有匹配的模型」；但页面如果知道命中不在本表（例如只在自动注册组里），
 * 可以传 noMatch 覆盖成不绝对的说法。不传时必须逐字保持原样。
 */
interface Row {
  id: string;
  name: string;
}

interface Props {
  rows?: Row[];
  totalCount?: number;
  noMatch?: { title?: string; description?: string };
  server?: ModelTableServer;
  defaultHidden?: string[];
}

const baseColumns: ModelColumn<Row>[] = [
  { key: "name", label: "名称", cell: (row) => row.name, hideable: false },
  { key: "targets", label: "被引用", cell: () => "0" },
];

function render({ rows = [], totalCount = 0, noMatch, server, defaultHidden }: Props): string {
  return renderToStaticMarkup(
    createElement(ModelsTable<Row>, {
      columns: baseColumns,
      rows,
      totalCount,
      loading: false,
      error: null,
      storageKey: "slipstream.test.models",
      ...(defaultHidden === undefined ? {} : { defaultHidden }),
      searchText: "",
      onSearchChange: () => undefined,
      searchPlaceholder: "搜索",
      emptyText: "还没有手工新建的公开模型",
      onClearFilters: () => undefined,
      ...(noMatch === undefined ? {} : { noMatch }),
      ...(server === undefined ? {} : { server }),
    }),
  );
}

const searching: ModelTableServer = {
  offset: 0,
  pageSize: 50,
  total: 0,
  search: "glm",
  hasActiveFilters: true,
  onSearchChange: () => undefined,
  onOffsetChange: () => undefined,
  onPageSizeChange: () => undefined,
};

describe("ModelsTable 默认隐藏列（票 93：规范 6.7 列上限）", () => {
  it("传 defaultHidden：默认不露出的列不进表头", () => {
    const html = render({ defaultHidden: ["targets"] });
    expect(html).toContain("名称");
    expect(html).not.toContain("被引用");
  });

  it("不传 defaultHidden：全部可隐藏列默认露出（旧行为）", () => {
    const html = render({});
    expect(html).toContain("名称");
    expect(html).toContain("被引用");
  });
});

describe("ModelsTable 空态", () => {
  it("服务端搜索无匹配：缺省空态逐字保持「没有匹配的模型」", () => {
    const html = render({ server: searching });
    expect(html).toContain("没有匹配的模型");
    expect(html).toContain("换个关键词，或清除筛选查看全部。");
    expect(html).toContain("清除筛选");
  });

  it("传 noMatch：用页面自己的文案，不再出现绝对化的「没有匹配的模型」", () => {
    const html = render({
      server: searching,
      noMatch: {
        title: "主表没有匹配的公开模型",
        description: "命中的是自动注册行，结果在下方「自动注册」组里。",
      },
    });
    expect(html).toContain("主表没有匹配的公开模型");
    expect(html).toContain("命中的是自动注册行，结果在下方「自动注册」组里。");
    expect(html).not.toContain("没有匹配的模型");
  });

  it("只覆盖标题：描述仍走缺省说法", () => {
    const html = render({ server: searching, noMatch: { title: "主表无匹配" } });
    expect(html).toContain("主表无匹配");
    expect(html).toContain("换个关键词，或清除筛选查看全部。");
  });

  it("没有搜索词：走普通空态（emptyText），不受 noMatch 影响", () => {
    const html = render({
      server: { ...searching, search: "", hasActiveFilters: false },
      noMatch: { title: "主表没有匹配的公开模型" },
    });
    expect(html).toContain("还没有手工新建的公开模型");
    expect(html).not.toContain("没有匹配的模型");
  });
});

describe("列显隐存储格式统一（票 182）", () => {
  /** node 环境没有 localStorage：按用例注入内存实现，观察真实读写键。 */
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

  it("旧键（裸数组、无版本后缀）的列显隐迁移到新键后仍生效", () => {
    withStorage({ "slipstream.test.models": JSON.stringify(["targets"]) }, (store) => {
      const html = render({ rows: [{ id: "m1", name: "glm" }], totalCount: 1 });
      expect(html).toContain("名称");
      expect(html).not.toContain("被引用");
      // 迁移只回写新键，旧键保留（回滚可读）。
      expect(store.get("slipstream.test.models.v2")).toBe(JSON.stringify(["targets"]));
      expect(store.get("slipstream.test.models")).toBe(JSON.stringify(["targets"]));
    });
  });
});
