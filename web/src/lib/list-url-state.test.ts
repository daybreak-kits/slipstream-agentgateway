import { describe, expect, it } from "vitest";

import {
  parseListUrlState,
  writeListUrlState,
  type ListUrlStateOptions,
} from "./list-url-state";

const options: ListUrlStateOptions<{ q: string; status: "all" | "enabled" | "disabled" }> = {
  filterDefaults: { q: "", status: "all" },
  filterValues: { status: ["all", "enabled", "disabled"] },
  pageSizeOptions: [25, 50, 100, 200],
  sortableColumns: ["name", "created_at_ms", "updated_at_ms"],
};

const params = (query: string) => new URLSearchParams(query);

describe("列表 URL 状态解析（票 92，规范 13）", () => {
  it("空 query 全部回落默认：筛选取默认值、未排序、第 1 页、默认档位", () => {
    const state = parseListUrlState(params(""), options);
    expect(state.filters).toEqual({ q: "", status: "all" });
    expect(state.sort).toBeNull();
    expect(state.page).toBe(1);
    expect(state.pageSize).toBe(50);
    expect(state.offset).toBe(0);
  });

  it("从 URL 读回筛选、排序、页码与每页条数（刷新/分享不丢）", () => {
    const state = parseListUrlState(
      params("q=bigmodel&status=enabled&sort=name.desc&page=3&pageSize=100"),
      options,
    );
    expect(state.filters).toEqual({ q: "bigmodel", status: "enabled" });
    expect(state.sort).toEqual({ columnId: "name", direction: "desc" });
    expect(state.page).toBe(3);
    expect(state.pageSize).toBe(100);
    expect(state.offset).toBe(200);
  });

  it("非法取值回落默认：未知状态、未知排序列、非法方向、非正整数页码、不在档位的条数", () => {
    const state = parseListUrlState(
      params("status=broken&sort=pricing.asc&page=0&pageSize=33"),
      options,
    );
    expect(state.filters.status).toBe("all");
    expect(state.sort).toBeNull();
    expect(state.page).toBe(1);
    expect(state.pageSize).toBe(50);

    expect(parseListUrlState(params("sort=name.sideways"), options).sort).toBeNull();
    expect(parseListUrlState(params("page=-2"), options).page).toBe(1);
    expect(parseListUrlState(params("page=abc"), options).page).toBe(1);
    expect(parseListUrlState(params("pageSize=999"), options).pageSize).toBe(50);
  });

  it("默认每页 50（规范 6.7），不取档位第一项", () => {
    expect(options.pageSizeOptions[0]).toBe(25);
    expect(parseListUrlState(params(""), options).pageSize).toBe(50);
  });

  it("分页档位可显式覆盖默认值", () => {
    const state = parseListUrlState(params(""), { ...options, defaultPageSize: 100 });
    expect(state.pageSize).toBe(100);
    expect(parseListUrlState(params(""), { ...options, defaultPageSize: 100 }).pageSize).not.toBe(25);
  });

  it("与页签等其它 query 参数并存：解析只认自己的键", () => {
    const state = parseListUrlState(params("tab=models&q=abc"), options);
    expect(state.filters.q).toBe("abc");
    expect(state.filters.status).toBe("all");
  });
});

describe("列表 URL 状态写回（票 92，规范 13）", () => {
  it("默认值不写进 URL：筛选默认、未排序、第 1 页、默认档位都省略", () => {
    const next = writeListUrlState(params(""), {
      filters: { q: "", status: "all" },
      sort: null,
      page: 1,
      pageSize: 50,
      offset: 0,
    }, options);
    expect(next.toString()).toBe("");
  });

  it("非默认值写入 URL，并保留页签等无关参数", () => {
    const next = writeListUrlState(
      params("tab=models&role=admin"),
      {
        filters: { q: "bigmodel", status: "enabled" },
        sort: { columnId: "name", direction: "asc" },
        page: 3,
        pageSize: 100,
        offset: 200,
      },
      options,
    );
    expect(next.get("tab")).toBe("models");
    expect(next.get("role")).toBe("admin");
    expect(next.get("q")).toBe("bigmodel");
    expect(next.get("status")).toBe("enabled");
    expect(next.get("sort")).toBe("name.asc");
    expect(next.get("page")).toBe("3");
    expect(next.get("pageSize")).toBe("100");
  });

  it("清除条件时把对应键从 URL 删除（包括已有旧值）", () => {
    const next = writeListUrlState(
      params("q=abc&status=enabled&sort=name.asc&page=2&pageSize=100"),
      {
        filters: { q: "", status: "all" },
        sort: null,
        page: 1,
        pageSize: 50,
        offset: 0,
      },
      options,
    );
    for (const key of ["q", "status", "sort", "page", "pageSize"]) {
      expect(next.has(key)).toBe(false);
    }
  });

  it("写回与解析可往返：parse(write(parse(url))) 等于 parse(url)", () => {
    const url = params("tab=audits&q=abc&status=disabled&sort=created_at_ms.desc&page=2&pageSize=200");
    const parsed = parseListUrlState(url, options);
    const roundTrip = parseListUrlState(writeListUrlState(url, parsed, options), options);
    expect(roundTrip).toEqual(parsed);
  });
});
