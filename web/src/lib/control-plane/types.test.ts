import { describe, expect, it } from "vitest";

import { LIST_TOTAL_CAP, listQueryString, paginateRows, unwrapList } from "./types";

describe("列表信封（票 52：统一返回 {items,total,total_capped,next_offset}）", () => {
  it("裸数组归一成信封", () => {
    expect(unwrapList([{ id: "a" }, { id: "b" }])).toEqual({
      items: [{ id: "a" }, { id: "b" }],
      total: 2,
      total_capped: false,
      next_offset: null,
    });
  });

  it("已是信封时原样保留 total/total_capped/next_offset", () => {
    const payload = {
      items: [{ id: "a" }],
      total: 10_000,
      total_capped: true,
      next_offset: 25,
    };
    expect(unwrapList(payload)).toEqual(payload);
  });

  it("旧信封缺 total_capped/next_offset 时补默认值", () => {
    expect(unwrapList({ items: [{ id: "a" }], total: 3 })).toEqual({
      items: [{ id: "a" }],
      total: 3,
      total_capped: false,
      next_offset: null,
    });
  });

  it("items 为空但带 total 时保留后端总数", () => {
    expect(unwrapList({ items: [], total: 7 })).toEqual({
      items: [],
      total: 7,
      total_capped: false,
      next_offset: null,
    });
  });
});

describe("listQueryString：与后端统一的列表请求参数", () => {
  it("没有参数时是空串", () => {
    expect(listQueryString()).toBe("");
    expect(listQueryString({})).toBe("");
  });

  it("按 page_size/offset/q/sort 口径拼串，筛选原样带入", () => {
    expect(
      listQueryString({
        pageSize: 25,
        offset: 50,
        q: " 上游 A ",
        sort: "name.asc",
        filters: { enabled: true, upstream_id: "up_01", skip: undefined, none: null },
      }),
    ).toBe(
      "?page_size=25&offset=50&q=%E4%B8%8A%E6%B8%B8+A&sort=name.asc&enabled=true&upstream_id=up_01",
    );
  });

  it("offset 0 与空白关键词不落进 query", () => {
    expect(listQueryString({ offset: 0, q: "   " })).toBe("");
  });

  it("筛选里的 false 要保留（关闭状态是有效条件）", () => {
    expect(listQueryString({ filters: { enabled: false } })).toBe("?enabled=false");
  });
});

describe("paginateRows：内存适配器按同一套服务端语义取一页", () => {
  const rows = Array.from({ length: 60 }, (_, index) => ({
    id: "r" + index,
    name: "模型 " + index,
    rank: 60 - index,
  }));

  it("默认第一页 50 条，next_offset 指向下一页", () => {
    const page = paginateRows(rows);
    expect(page.items).toHaveLength(50);
    expect(page.total).toBe(60);
    expect(page.next_offset).toBe(50);
    expect(page.total_capped).toBe(false);
  });

  it("翻到最后一页时 next_offset 为 null", () => {
    const page = paginateRows(rows, { offset: 50, pageSize: 25 });
    expect(page.items).toHaveLength(10);
    expect(page.next_offset).toBeNull();
  });

  it("关键词大小写不敏感，可指定匹配的文本列", () => {
    const page = paginateRows(rows, { q: "模型 1" }, (row) => row.name);
    expect(page.total).toBe(11);
    expect(page.items.map((row) => row.name)).toEqual([
      "模型 1",
      "模型 10",
      "模型 11",
      "模型 12",
      "模型 13",
      "模型 14",
      "模型 15",
      "模型 16",
      "模型 17",
      "模型 18",
      "模型 19",
    ]);
  });

  it("排序按「列名.方向」生效", () => {
    expect(
      paginateRows(rows, { sort: "rank.asc", pageSize: 3 }).items.map((row) => row.rank),
    ).toEqual([1, 2, 3]);
    expect(
      paginateRows(rows, { sort: "rank.desc", pageSize: 3 }).items.map((row) => row.rank),
    ).toEqual([60, 59, 58]);
  });

  it("总数封顶：超过 1 万条时 total=10000 且 total_capped 为真", () => {
    const many = Array.from({ length: LIST_TOTAL_CAP + 1 }, (_, index) => ({ id: String(index) }));
    const page = paginateRows(many, { pageSize: 25 });
    expect(page.total).toBe(LIST_TOTAL_CAP);
    expect(page.total_capped).toBe(true);
    expect(page.items).toHaveLength(25);
    expect(page.next_offset).toBe(25);
  });
});
