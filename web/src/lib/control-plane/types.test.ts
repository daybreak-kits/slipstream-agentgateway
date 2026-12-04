import { describe, expect, it } from "vitest";

import { listQueryString, unwrapList } from "./types";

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
