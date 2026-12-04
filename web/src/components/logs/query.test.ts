import { describe, expect, it } from "vitest";

import { SELECT_ALL_VALUE } from "@/lib/select-sentinels";

import { applyLogQuickFilter, createDefaultLogFilters, STATUS_OPTIONS } from "./query";

describe("状态筛选选项（W11 票 79）", () => {
  it("首项文案说清筛的是响应状态", () => {
    const first = STATUS_OPTIONS[0];
    expect(first?.value).toBe(SELECT_ALL_VALUE);
    expect(first?.label).toBe("全部响应状态");
  });

  it("其余选项保持原有文案与顺序", () => {
    expect(STATUS_OPTIONS.map((option) => option.label)).toEqual([
      "全部响应状态",
      "全部错误",
      "全部成功",
      "2XX 成功",
      "4XX 客户端错误",
      "5XX 服务端错误",
    ]);
  });
});

describe("日志常用筛选（票 53）", () => {
  it("「失败请求」把状态切到 has_error=true，其他字段不动", () => {
    const draft = { ...createDefaultLogFilters(), keyword: "model:glm", model: "glm-5.3" };
    const next = applyLogQuickFilter(draft, "failed");
    expect(next.status).toBe("error");
    expect(next.keyword).toBe("model:glm");
    expect(next.model).toBe("glm-5.3");
    expect(draft.status).not.toBe("error");
  });
});
