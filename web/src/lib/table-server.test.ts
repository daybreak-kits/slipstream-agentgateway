import { describe, expect, it } from "vitest";

import { nextServerSort, serverPageIndex, serverSortParam } from "./table-server";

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
