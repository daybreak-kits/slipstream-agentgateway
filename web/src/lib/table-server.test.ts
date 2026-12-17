import { describe, expect, it } from "vitest";

import { nextServerSort, serverPageIndex, serverPaging, serverSortParam } from "./table-server";

describe("表格服务端排序（票 52）", () => {
  it("第一次点表头升序，第二次降序，第三次取消", () => {
    const asc = nextServerSort(null, "name");
    expect(asc).toEqual({ columnId: "name", direction: "asc" });
    const desc = nextServerSort(asc, "name");
    expect(desc).toEqual({ columnId: "name", direction: "desc" });
    expect(nextServerSort(desc, "name")).toBeNull();
  });

  it("换一列排序时从升序开始", () => {
    expect(nextServerSort({ columnId: "name", direction: "desc" }, "created_at_ms")).toEqual({
      columnId: "created_at_ms",
      direction: "asc",
    });
  });

  it("排序参数按后端的「列名.方向」口径", () => {
    expect(serverSortParam({ columnId: "name", direction: "desc" })).toBe("name.desc");
    expect(serverSortParam(null)).toBeUndefined();
  });
});

describe("服务端分页页码（票 52）", () => {
  it("offset 除以页大小得到 0 起的页下标", () => {
    expect(serverPageIndex(0, 50)).toBe(0);
    expect(serverPageIndex(50, 25)).toBe(2);
  });

  it("页大小异常时不除零", () => {
    expect(serverPageIndex(10, 0)).toBe(10);
  });
});

describe("serverPaging：服务端分页对象的唯一拼装点（票 193）", () => {
  it("页码回调换算成 offset；其余字段原样带过", () => {
    const pages: number[] = [];
    const paging = serverPaging({
      offset: 0,
      pageSize: 20,
      total: 41,
      totalCapped: true,
      hasActiveFilters: true,
      toolbarEnd: "批量条",
      onPageChange: (page) => pages.push(page),
      onPageSizeChange: () => {},
    });
    expect(paging.mode).toBe("server");
    if (paging.mode !== "server") throw new Error("应为服务端分页");
    expect(paging.offset).toBe(0);
    expect(paging.total).toBe(41);
    expect(paging.totalCapped).toBe(true);
    expect(paging.hasActiveFilters).toBe(true);
    expect(paging.toolbarEnd).toBe("批量条");
    // 表格给的是 offset：第 3 页 → 40。
    paging.onOffsetChange(40);
    paging.onOffsetChange(20);
    expect(pages).toEqual([3, 2]);
  });

  it("直接给 offset 回调的列表原样使用，不做页码换算", () => {
    const offsets: number[] = [];
    const paging = serverPaging({
      offset: 0,
      pageSize: 20,
      total: 0,
      onOffsetChange: (offset) => offsets.push(offset),
      onPageSizeChange: () => {},
    });
    if (paging.mode !== "server") throw new Error("应为服务端分页");
    paging.onOffsetChange(40);
    expect(offsets).toEqual([40]);
  });

  it("页码口径只有一处：serverPageIndex 的换算", () => {
    const pages: number[] = [];
    const paging = serverPaging({
      offset: 0,
      pageSize: 25,
      total: 100,
      onPageChange: (page) => pages.push(page),
      onPageSizeChange: () => {},
    });
    if (paging.mode !== "server") throw new Error("应为服务端分页");
    paging.onOffsetChange(75);
    expect(pages).toEqual([serverPageIndex(75, 25) + 1]);
    expect(pages).toEqual([4]);
  });
});
