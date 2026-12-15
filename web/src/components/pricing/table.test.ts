import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PriceTable, type PriceColumn } from "./table";

/**
 * 票 182：列显隐存储从「三段共用一张 map（slipstream.cols.pricing）」改为
 * 「每段一个页面键（slipstream.cols.pricing.<section> + .v2）」，旧 map 一次性迁移。
 */
interface Row {
  id: string;
  name: string;
  cost: number;
}

const columns: PriceColumn<Row>[] = [
  { key: "name", label: "名称", cell: (row) => row.name },
  { key: "cost", label: "成本", align: "right", numeric: true, cell: (row) => `COST:${row.cost}` },
];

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

function render(sectionKey: string): string {
  return renderToStaticMarkup(
    createElement(PriceTable<Row>, {
      columns,
      rows: [{ id: "a", name: "alpha", cost: 7 }],
      totalCount: 1,
      sectionKey,
      searchText: "",
      onSearchChange: () => undefined,
      searchPlaceholder: "搜索",
      emptyText: "暂无数据",
      onClearFilters: () => undefined,
      rowKey: (row: Row) => row.id,
    }),
  );
}

describe("价目表列显隐存储（票 182）", () => {
  it("旧分段 map 里本段的隐藏列迁移到本段页面键后仍生效，且不写其它段", () => {
    withStorage({ "slipstream.cols.pricing": JSON.stringify({ upstream: ["cost"] }) }, (store) => {
      const html = render("upstream");
      expect(html).not.toContain("COST:7");
      expect(store.get("slipstream.cols.pricing.upstream.v2")).toBe(JSON.stringify(["cost"]));
      expect(store.has("slipstream.cols.pricing.public.v2")).toBe(false);
      expect(store.has("slipstream.cols.pricing.cache.v2")).toBe(false);
    });
  });

  it("旧 map 里别的段的隐藏列不影响本段（三段各存各的）", () => {
    withStorage({ "slipstream.cols.pricing": JSON.stringify({ upstream: ["cost"] }) }, (store) => {
      const html = render("public");
      expect(html).toContain("COST:7");
      expect(store.has("slipstream.cols.pricing.public.v2")).toBe(false);
    });
  });
});
