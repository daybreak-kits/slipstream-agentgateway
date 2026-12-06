import { describe, expect, it } from "vitest";

import { FILTER_COUNT_ALL_KEY, lookupFilterCounts, UNKNOWN_FILTER_COUNTS } from "./filter-counts";
import { SELECT_ALL_VALUE } from "./select-sentinels";

describe("有限集合筛选的命中数查表（票 103 / 规范 6.7）", () => {
  it("「全部」桶的键与 SELECT_ALL_VALUE 同值，不会与真实选项值冲突", () => {
    expect(FILTER_COUNT_ALL_KEY).toBe("__all__");
    expect(FILTER_COUNT_ALL_KEY).toBe(SELECT_ALL_VALUE);
  });

  it("没有计数（未到/出错/后端封顶返回空 groups）时整组未知，不拿 0 冒充", () => {
    for (const groups of [undefined, []]) {
      const lookup = lookupFilterCounts(groups);
      expect(lookup.known("status")).toBe(false);
      expect(lookup.countOf("status", "active")).toBeUndefined();
      expect(lookup.countOf("status", SELECT_ALL_VALUE)).toBeUndefined();
    }
    expect(UNKNOWN_FILTER_COUNTS.known("status")).toBe(false);
  });

  it("按维度分组查表；未知维度/未知选项返回 undefined，0 条如实返回 0", () => {
    const lookup = lookupFilterCounts([
      { key: "status", counts: { __all__: 12, active: 7, disabled: 0 } },
    ]);
    expect(lookup.known("status")).toBe(true);
    expect(lookup.known("role")).toBe(false);
    expect(lookup.countOf("status", "active")).toBe(7);
    expect(lookup.countOf("status", "disabled")).toBe(0);
    expect(lookup.countOf("status", "deleted")).toBeUndefined();
    expect(lookup.countOf("role", "admin")).toBeUndefined();
  });

  it("选项值是页面自己的「全部」哨兵（如 all）时查「全部」桶", () => {
    const lookup = lookupFilterCounts([
      { key: "enabled", counts: { __all__: 3, enabled: 2, disabled: 1 } },
    ]);
    expect(lookup.countOf("enabled", "all", "all")).toBe(3);
    expect(lookup.countOf("enabled", "enabled", "all")).toBe(2);
    // 默认「全部」值就是 SELECT_ALL_VALUE：日志页直接传选项值即可。
    expect(lookup.countOf("enabled", SELECT_ALL_VALUE)).toBe(3);
  });
});
