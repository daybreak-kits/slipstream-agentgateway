import { describe, expect, it } from "vitest";

import { appendOptionPage, TYPEAHEAD_PAGE_SIZE, typeaheadQuery } from "./async-options";

describe("输入即搜索下拉的取数（票 52）", () => {
  it("默认每页 25 条，关键词去掉首尾空白", () => {
    expect(TYPEAHEAD_PAGE_SIZE).toBe(25);
    expect(typeaheadQuery("  glm ", 0)).toEqual({ pageSize: 25, offset: 0, q: "glm" });
    expect(typeaheadQuery("   ", 0)).toEqual({ pageSize: 25, offset: 0 });
  });

  it("翻下一页时带上 offset", () => {
    expect(typeaheadQuery("glm", 25)).toEqual({ pageSize: 25, offset: 25, q: "glm" });
  });
});

describe("下一页结果合并（票 52）", () => {
  const key = (item: { id: string }) => item.id;

  it("按顺序追加", () => {
    expect(appendOptionPage([{ id: "a" }], [{ id: "b" }, { id: "c" }], key)).toEqual([
      { id: "a" },
      { id: "b" },
      { id: "c" },
    ]);
  });

  it("重复项只保留先出现的（后端翻页期间数据变动时不闪重）", () => {
    expect(appendOptionPage([{ id: "a" }, { id: "b" }], [{ id: "b" }, { id: "c" }], key)).toEqual([
      { id: "a" },
      { id: "b" },
      { id: "c" },
    ]);
  });
});
