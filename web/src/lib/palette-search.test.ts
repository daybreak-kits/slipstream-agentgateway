import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import type { ListEnvelope } from "@/lib/control-plane/types";

import { filterHits, type SearchHit } from "./command-palette";
import {
  collectPalettePages,
  PALETTE_SEARCH_MAX_ITEMS,
  PALETTE_SEARCH_PAGE_SIZE,
  paletteEmptyMessage,
  paletteLimitNotice,
  palettePreviewNotice,
} from "./palette-search";

interface Row {
  id: string;
  name: string;
}

function envelope(
  items: Row[],
  nextOffset: number | null,
  total = 100,
): ListEnvelope<Row> {
  return { items, total, total_capped: false, next_offset: nextOffset };
}

function hits(rows: Row[]): SearchHit[] {
  return rows.map((row) => ({
    id: "upstream-" + row.id,
    label: row.name,
    detail: "https://example.test",
    path: "/upstreams/" + row.id,
    keywords: row.name,
  }));
}

describe("全局搜索对象多页拉全（F21）", () => {
  it("按 next_offset 循环拉全直到 null，后续页的名称也能被搜到", async () => {
    const pages = new Map<number, ListEnvelope<Row>>([
      [0, envelope([{ id: "u1", name: "第一页上游" }, { id: "u2", name: "第二页上游" }], 2, 6)],
      [2, envelope([{ id: "u3", name: "第三页上游" }, { id: "u4", name: "第四页上游" }], 4, 6)],
      [4, envelope([{ id: "u5", name: "分页深处名称" }, { id: "u6", name: "第六页上游" }], null, 6)],
    ]);
    const load = vi.fn(async ({ offset }: { offset: number; pageSize: number; signal: AbortSignal }) => {
      const page = pages.get(offset);
      if (!page) throw new Error("unexpected offset " + offset);
      return page;
    });

    const result = await collectPalettePages(load, { full: true, pageSize: 2, maxItems: 10 });
    expect(load).toHaveBeenCalledTimes(3);
    expect(load.mock.calls.map((call) => call[0].offset)).toEqual([0, 2, 4]);
    expect(load.mock.calls.every((call) => call[0].pageSize === 2)).toBe(true);
    expect(result.items.map((row) => row.id)).toEqual(["u1", "u2", "u3", "u4", "u5", "u6"]);
    expect(result.complete).toBe(true);
    expect(result.limited).toBe(false);
    expect(result.total).toBe(6);

    // 名称在第三页（offset=4）也命中，而不是只过滤首屏 2 条。
    expect(filterHits(hits(result.items), "分页深处名称").map((hit) => hit.id)).toEqual([
      "upstream-u5",
    ]);
    expect(result.items.some((row) => row.name.includes("分页深处名称"))).toBe(true);
  });

  it("空关键词预览只取第一页并明确标记还有更多，不把首屏截断当全量", async () => {
    const load = vi.fn(
      async (_args: { offset: number; pageSize: number; signal: AbortSignal }) =>
        envelope([{ id: "u1", name: "首屏一" }, { id: "u2", name: "首屏二" }], 2, 60),
    );
    const preview = await collectPalettePages(load, { full: false, pageSize: 2 });
    expect(load).toHaveBeenCalledTimes(1);
    expect(load.mock.calls[0]![0]).toMatchObject({ offset: 0, pageSize: 2 });
    expect(preview.items.map((row) => row.id)).toEqual(["u1", "u2"]);
    expect(preview.complete).toBe(false);
    expect(preview.limited).toBe(false);
    expect(palettePreviewNotice()).toContain("输入关键词");
    expect(palettePreviewNotice()).toContain("1,000");
  });

  it("达到每类上限停止翻页并标记结果不全，无命中时不谎称没有匹配", async () => {
    const offsets: number[] = [];
    const load = async ({ offset }: { offset: number; pageSize: number; signal: AbortSignal }) => {
      offsets.push(offset);
      return envelope(
        [
          { id: offset + "a", name: "记录" + offset + "a" },
          { id: offset + "b", name: "记录" + offset + "b" },
        ],
        offset + 2,
        10_000,
      );
    };
    const result = await collectPalettePages(load, { full: true, pageSize: 2, maxItems: 4 });
    expect(offsets).toEqual([0, 2]);
    expect(result.items).toHaveLength(4);
    expect(result.complete).toBe(false);
    expect(result.limited).toBe(true);

    expect(paletteEmptyMessage(["上游"])).not.toBe("没有匹配的结果");
    expect(paletteEmptyMessage(["上游"])).toContain("结果可能不全");
    expect(paletteEmptyMessage([])).toBe("没有匹配的结果");
    const notice = paletteLimitNotice(["上游", "用户"]);
    expect(notice).toContain("上游、用户");
    expect(notice).toContain("结果可能不全");
    expect(notice).toContain("1,000");
    expect(paletteLimitNotice([])).toBeNull();
    expect(PALETTE_SEARCH_MAX_ITEMS).toBe(1000);
    expect(PALETTE_SEARCH_PAGE_SIZE).toBe(200);
  });

  it("单页条数超过剩余上限时只截到上限并标记不全", async () => {
    const load = async () =>
      envelope(
        [
          { id: "1", name: "一" },
          { id: "2", name: "二" },
          { id: "3", name: "三" },
        ],
        null,
        3,
      );
    const result = await collectPalettePages(load, { full: true, pageSize: 3, maxItems: 2 });
    expect(result.items.map((row) => row.id)).toEqual(["1", "2"]);
    expect(result.complete).toBe(false);
    expect(result.limited).toBe(true);
  });

  it("next_offset 不前进或重复时停止，避免死循环并标记不全", async () => {
    const load = vi.fn(async () => envelope([{ id: "u1", name: "一" }], 0, 100));
    const first = await collectPalettePages(load, { full: true, pageSize: 2, maxItems: 10 });
    expect(load).toHaveBeenCalledTimes(1);
    expect(first.complete).toBe(false);
    expect(first.limited).toBe(true);

    const repeatedOffsets: number[] = [];
    const repeated = async ({ offset }: { offset: number; pageSize: number; signal: AbortSignal }) => {
      repeatedOffsets.push(offset);
      return envelope([{ id: "u" + offset, name: "行" + offset }], 2, 100);
    };
    const second = await collectPalettePages(repeated, { full: true, pageSize: 2, maxItems: 10 });
    expect(repeatedOffsets).toEqual([0, 2]);
    expect(second.items).toHaveLength(2);
    expect(second.complete).toBe(false);
    expect(second.limited).toBe(true);
  });

  it("请求失败向上抛出（交给查询错误态重试），不伪装成空结果", async () => {
    await expect(
      collectPalettePages(async () => Promise.reject(new Error("服务暂不可用")), { full: true }),
    ).rejects.toThrow("服务暂不可用");
  });

  it("取消信号：已取消不发请求；翻页中途取消抛 AbortError 且不再继续", async () => {
    const aborted = new AbortController();
    aborted.abort();
    const never = vi.fn(async () => envelope([], null));
    await expect(
      collectPalettePages(never, { full: true, signal: aborted.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(never).not.toHaveBeenCalled();

    const controller = new AbortController();
    const load = vi.fn(async ({ offset }: { offset: number; pageSize: number; signal: AbortSignal }) => {
      if (offset === 0) return envelope([{ id: "u1", name: "一" }], 2, 100);
      return envelope([{ id: "u2", name: "二" }], null, 100);
    });
    const pending = collectPalettePages(
      async (args) => {
        const page = await load(args);
        if (args.offset === 0) controller.abort();
        return page;
      },
      { full: true, pageSize: 2, maxItems: 10, signal: controller.signal },
    );
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("全局搜索组件接线：六类对象都走 usePaletteCollection，不再只取首屏 .items", () => {
    const component = readFileSync(
      new URL("../components/global-search.tsx", import.meta.url),
      "utf8",
    );
    expect(component).toContain("collectPalettePages");
    expect(component).toContain('full: mode === "all"');
    expect(component).toContain("paletteLimitNotice(limitedHeadings)");
    expect(component).toContain("paletteEmptyMessage(searchMode === \"all\" ? limitedHeadings : [])");
    // 六类资源的列表方法与信号透传都还在。
    for (const method of [
      "controlPlane.upstreams.list({ pageSize, offset }, { signal })",
      "controlPlane.models.listUpstreamModels({ pageSize, offset }, { signal })",
      "controlPlane.models.listPublicModels({ pageSize, offset }, { signal })",
      "controlPlane.clientKeys.list({ pageSize, offset }, { signal })",
      "controlPlane.users.list({ pageSize, offset }, { signal })",
      "controlPlane.roles.list({ pageSize, offset }, { signal })",
    ]) {
      expect(component).toContain(method);
    }
    expect(component).toContain("function usePaletteCollection<T>(");
    expect((component.match(/usePaletteCollection\(/g) ?? []).length).toBeGreaterThanOrEqual(6);
    expect(component).not.toContain("fetchRoles");
  });
});
