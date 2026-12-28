import { describe, expect, it } from "vitest";

import {
  paginationRange,
  paginationTarget,
  resolvePagination,
  type PaginationInput,
} from "./pagination";
import { exactLastPage, hasMoreFromNextOffset } from "./table-server";

const base: PaginationInput = { page: 1, pageSize: 50, total: 10_000 };

describe("分页口径：精确总数与封顶估算（F20）", () => {
  it("精确 total：末页边界不变，当前页与跳页都回夹到精确末页", () => {
    const last = resolvePagination({ page: 4, pageSize: 25, total: 100 });
    expect(last.exact).toBe(true);
    expect(last.currentPage).toBe(4);
    expect(last.rangeTotalPages).toBe(4);
    expect(last.atLast).toBe(true);
    expect(last.canGoNext).toBe(false);
    expect(last.canGoLast).toBe(false);
    expect(last.pageStatus).toBe("第 4 / 4 页");
    expect(paginationTarget({ page: 4, pageSize: 25, total: 100 }, 99)).toBe(4);
    expect(paginationTarget({ page: 4, pageSize: 25, total: 100 }, 2)).toBe(2);

    const overflow = resolvePagination({ page: 99, pageSize: 25, total: 100 });
    expect(overflow.currentPage).toBe(4);
    expect(overflow.atLast).toBe(true);
  });

  it("封顶 total=10000 且 hasMore：不把估算的 200 页当末页，允许继续下一页", () => {
    const first = resolvePagination({ ...base, totalCapped: true, hasMore: true });
    expect(first.exact).toBe(false);
    expect(first.currentPage).toBe(1);
    expect(first.estimatedTotalPages).toBe(200);
    expect(first.atLast).toBe(false);
    expect(first.canGoNext).toBe(true);
    expect(first.canGoLast).toBe(false);
    expect(first.pageStatus).toBe("第 1 页");
    expect(first.pageStatus).not.toContain("/ 200");
    expect(paginationTarget({ ...base, totalCapped: true, hasMore: true }, 2)).toBe(2);
    expect(paginationTarget({ ...base, totalCapped: true, hasMore: true }, 250)).toBe(250);
  });

  it("封顶时 URL 深页（第 250 页）不因估算的 200 页被回夹，仍可再下一页", () => {
    const deep = resolvePagination({
      page: 250,
      pageSize: 50,
      total: 10_000,
      totalCapped: true,
      hasMore: true,
    });
    expect(deep.currentPage).toBe(250);
    expect(deep.estimatedTotalPages).toBe(200);
    expect(deep.rangeTotalPages).toBe(250);
    expect(deep.atLast).toBe(false);
    expect(deep.canGoNext).toBe(true);
    expect(deep.pageStatus).toBe("第 250 页");
    expect(paginationTarget({ page: 250, pageSize: 50, total: 10_000, totalCapped: true, hasMore: true }, 251)).toBe(251);
    expect(paginationTarget({ page: 250, pageSize: 50, total: 10_000, totalCapped: true, hasMore: true }, 1)).toBe(1);
  });

  it("封顶响应 next_offset=null（hasMore=false）才是真末页：下一页停、越界目标回夹当前页", () => {
    const input: PaginationInput = {
      page: 250,
      pageSize: 50,
      total: 10_000,
      totalCapped: true,
      hasMore: false,
    };
    const last = resolvePagination(input);
    expect(last.atLast).toBe(true);
    expect(last.canGoNext).toBe(false);
    expect(last.canGoLast).toBe(false);
    expect(last.currentPage).toBe(250);
    expect(paginationTarget(input, 251)).toBe(250);
    expect(paginationTarget(input, 999)).toBe(250);
    expect(paginationTarget(input, 1)).toBe(1);
  });

  it("封顶但 hasMore 未知时不武断当末页，仍允许下一页", () => {
    const unknown = resolvePagination({ ...base, totalCapped: true });
    expect(unknown.atLast).toBe(false);
    expect(unknown.canGoNext).toBe(true);
    expect(unknown.canGoLast).toBe(false);
  });

  it("封顶总数不足 1 万时仍按「以上」语义处理且不夹深页", () => {
    const view = resolvePagination({
      page: 3,
      pageSize: 50,
      total: 120,
      totalCapped: true,
      hasMore: true,
    });
    expect(view.currentPage).toBe(3);
    expect(view.rangeTotalPages).toBe(3);
    expect(view.atLast).toBe(false);
    expect(view.canGoNext).toBe(true);
  });

  it("页码序列保持既有窗口规则，并覆盖当前深页", () => {
    expect(paginationRange(1, 10)).toEqual([1, 2, 3, 4, 5, "ellipsis", 10]);
    const view = resolvePagination({
      page: 250,
      pageSize: 50,
      total: 10_000,
      totalCapped: true,
      hasMore: true,
    });
    expect(paginationRange(view.currentPage, view.rangeTotalPages)).toEqual([
      1,
      "ellipsis",
      246,
      247,
      248,
      249,
      250,
    ]);
  });
});

describe("后端分页信封字段契约辅助（F20）", () => {
  it("next_offset=null 才是末页；数字表示还有下一页；无响应时未知", () => {
    expect(hasMoreFromNextOffset({ next_offset: null })).toBe(false);
    expect(hasMoreFromNextOffset({ next_offset: 200 })).toBe(true);
    expect(hasMoreFromNextOffset({ next_offset: 0 })).toBe(true);
    expect(hasMoreFromNextOffset(undefined)).toBeUndefined();
    expect(hasMoreFromNextOffset(null)).toBeUndefined();
  });

  it("只有精确 total 才计算回夹末页；total_capped 一律不回夹", () => {
    expect(exactLastPage({ total: 120, total_capped: false }, 50)).toBe(3);
    expect(exactLastPage({ total: 0, total_capped: false }, 50)).toBe(1);
    expect(exactLastPage({ total: 10_000, total_capped: true }, 50)).toBeNull();
    expect(exactLastPage(undefined, 50)).toBeNull();
  });
});
